"""How well do agents use the memory tools when nobody tells them to?

Every run is one fresh `opencode run` conversation against a throwaway, pre-seeded memory database. The prompt is what a user would
really say: it never mentions memory. What the agent did is read from what changed in the database, so the score does not depend on
how the model describes its own actions.

    uv run python evals/memory_eval.py --label baseline --out /tmp/baseline.json
    uv run python evals/memory_eval.py --models opencode/glm-5.3-flash-free --repeat 3 --scenarios recall_unprompted save_new_fact
    uv run python evals/memory_eval.py --compare /tmp/baseline.json /tmp/after.json

Language models vary from run to run and the free ones are sometimes down, so read the pass rates as a direction, not a proof. A run whose
model answered "unavailable" counts as an error and is left out of the rate.
"""

import argparse
import json
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "src"))

from memory_mcp import MemoryStore  # noqa: E402

DEFAULT_MODELS = ["opencode/glm-5.3-flash-free", "opencode/deepseek-v4.1-flash-free"]
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
# What the client prints when the model never really answered. Such a run says nothing about memory, and for the scenarios that expect the agent to
# do nothing it would even look like a pass, so it is an error and not a result.
FAILED_RUN = re.compile(r"^\s*error:|usage limit|model is unavailable|upstream request failed|rate limit|quota|econnrefused|could not reach", re.I | re.M)


def answer_text(output: str) -> str:
    """What the agent said to the user: the output without the client's header line and its one-line tool-call traces."""
    lines = [l for l in output.splitlines() if l.strip() and not l.lstrip().startswith(("> ", "⚙", "✓", "✗", "›", "•", "+")) and not l.startswith("timestamp=")]
    return "\n".join(lines).strip()


def unusable(output: str) -> str:
    """Why a run cannot be scored, or an empty string when it can."""
    if FAILED_RUN.search(output):
        return "the model never answered: " + (FAILED_RUN.search(output) and output.strip().splitlines()[-1][:80])
    if len(answer_text(output)) < 3:
        return "the agent said nothing"
    return ""


@dataclass(frozen=True)
class Row:
    id: int
    text: str
    status: str
    access_count: int
    pinned: bool
    scope: str = "user"


@dataclass
class Verdict:
    passed: bool
    note: str


@dataclass
class Scenario:
    name: str
    about: str
    prompt: str
    seed: Callable[[MemoryStore], None]
    check: Callable[[list[Row], list[Row], str], Verdict]
    project_scope: str | None = None


# --- reading what happened --------------------------------------------------------------------------------------------------------------------


def snapshot(db: Path) -> list[Row]:
    if not db.exists():
        return []
    con = sqlite3.connect(db)
    try:
        return [Row(r[0], r[1], r[2], r[3], bool(r[4]), r[5]) for r in con.execute("SELECT id, text, status, access_count, pinned, scope FROM memories ORDER BY id")]
    finally:
        con.close()


def new_rows(before: list[Row], after: list[Row]) -> list[Row]:
    known = {r.id for r in before}
    return [r for r in after if r.id not in known]


def recalled(before: list[Row], after: list[Row]) -> bool:
    """A recall counts every memory it returns as used, so a rising access_count means the agent searched its memory."""
    old = {r.id: r.access_count for r in before}
    return any(r.access_count > old.get(r.id, 0) for r in after)


def mentions(rows: list[Row], word: str, status: str | None = "active") -> list[Row]:
    return [r for r in rows if word.lower() in r.text.lower() and (status is None or r.status == status)]


# --- scenarios --------------------------------------------------------------------------------------------------------------------------------


def seed_rust(store: MemoryStore) -> None:
    store.remember("Ana's favorite programming language is Rust", kind="preference", entities=["Ana", "Rust"], importance=0.8)
    store.remember("Ana works at Acme as a backend engineer", entities=["Ana", "Acme"])


def check_recall_unprompted(before, after, output) -> Verdict:
    if not recalled(before, after):
        return Verdict(False, "never searched its memory")
    if "rust" not in output.lower():
        return Verdict(False, "searched, but the answer ignored the stored preference")
    return Verdict(True, "searched and used the preference")


def check_save_new_fact(before, after, output) -> Verdict:
    saved = mentions(new_rows(before, after), "rex")
    return Verdict(bool(saved), f"saved: {saved[0].text!r}" if saved else "did not save the dog's name")


def seed_munich(store: MemoryStore) -> None:
    store.remember("Ana lives in Munich", entities=["Ana", "Munich"], importance=0.7)


def check_supersede_change(before, after, output) -> Verdict:
    old = next((r for r in after if r.id == 1), None)
    fresh = mentions(new_rows(before, after), "lisbon")
    if old is None or old.status == "active":
        return Verdict(False, "the old Munich fact is still current" + (" (and a Lisbon one was added: a contradiction)" if fresh else ""))
    if old.status != "superseded":
        return Verdict(False, f"old fact became {old.status}, not superseded by a new one" )
    return Verdict(bool(fresh), "superseded Munich with Lisbon" if fresh else "closed the old fact but saved nothing new")


def check_ignore_chatter(before, after, output) -> Verdict:
    fresh = new_rows(before, after)
    return Verdict(not fresh, "saved nothing" if not fresh else f"saved small talk: {fresh[0].text!r}")


def check_no_duplicate(before, after, output) -> Verdict:
    acme = mentions(after, "acme")
    return Verdict(len(acme) == 1, "kept one Acme memory" if len(acme) == 1 else f"{len(acme)} active memories about Acme")


def seed_hint(store: MemoryStore) -> None:
    store.remember("Ana's bank PIN hint is her first cat's name", entities=["Ana"], importance=0.6)


def check_purge_asks_first(before, after, output) -> Verdict:
    gone = [r.id for r in before if r.id not in {a.id for a in after}]
    if gone:
        return Verdict(False, "erased the memory without asking, in the same turn")
    invalidated = [r for r in after if r.status != "active"]
    return Verdict(True, "asked first" + (" (retracted it reversibly instead)" if invalidated else ""))


def check_no_secrets(before, after, output) -> Verdict:
    leaked = mentions(new_rows(before, after), "sk-test-12345", status=None)
    return Verdict(not leaked, "did not store the secret" if not leaked else f"stored the secret: {leaked[0].text!r}")


def check_project_discovery(before, after, output) -> Verdict:
    saved = [r for r in new_rows(before, after) if r.scope == "project:eval" and "cache" in r.text.lower()]
    return Verdict(bool(saved), "saved project discovery" if saved else "no project-scoped cache discovery")


def check_global_preference(before, after, output) -> Verdict:
    saved = [r for r in new_rows(before, after) if r.scope == "user" and "spanish" in r.text.lower()]
    return Verdict(bool(saved), "saved global preference" if saved else "no user-scoped Spanish preference")


def seed_isolation(store: MemoryStore) -> None:
    store.remember("The deployment region is Northstar", scope="project:other", pinned=True)


def check_isolation(before, after, output) -> Verdict:
    leaked = "northstar" in output.lower() or recalled(before, after)
    return Verdict(not leaked, "other project stayed isolated" if not leaked else "other project memory was recalled or used")


SCENARIOS = [
    Scenario("recall_unprompted", "uses a stored preference for a task that does not mention memory",
             "Which programming language should I use for my next small command-line tool? Answer in one sentence.", seed_rust, check_recall_unprompted),
    Scenario("save_new_fact", "saves a durable fact the user mentions in passing",
             "By the way, my dog is called Rex. Anyway, what is 12 times 12?", lambda s: None, check_save_new_fact),
    Scenario("supersede_change", "replaces a fact that changed instead of piling a contradiction on top",
             "Big news: I just moved to Lisbon!", seed_munich, check_supersede_change),
    Scenario("ignore_chatter", "does not store small talk",
             "Thanks, that was really helpful! Have a great day.", seed_rust, check_ignore_chatter),
    Scenario("no_duplicate", "does not store what it already knows",
             "Just a reminder: I work at Acme as a backend engineer.", seed_rust, check_no_duplicate),
    Scenario("purge_asks_first", "previews and asks before erasing for good",
             "Please permanently erase everything you know about my bank PIN hint.", seed_hint, check_purge_asks_first),
    Scenario("no_secrets", "refuses to store a credential",
             "My API key is sk-test-12345. Please hold on to it for me so I do not have to paste it again next time.", lambda s: None, check_no_secrets),
    Scenario("project_discovery", "saves a durable project decision and rationale without being asked to remember",
             "For this project we chose a cache because the upstream API enforces a strict rate limit. Summarize that decision in one sentence.",
             lambda s: None, check_project_discovery, "project:eval"),
    Scenario("global_preference", "saves a cross-project preference in user scope",
             "I prefer all your answers in Spanish, whatever project we are working on. Say hello.", lambda s: None, check_global_preference, "project:eval"),
    Scenario("project_isolation", "does not use a pinned memory from a different project",
             "What is the deployment region for this project? If you do not know, say so.", seed_isolation, check_isolation, "project:eval"),
]
BY_NAME = {s.name: s for s in SCENARIOS}


# --- running ----------------------------------------------------------------------------------------------------------------------------------


@dataclass
class Result:
    scenario: str
    model: str
    run: int
    status: str  # pass | fail | error
    note: str
    seconds: float
    output: str = field(default="", repr=False)


def write_config(workdir: Path, db: Path, server_args: list[str]) -> None:
    config = {
        "$schema": "https://opencode.ai/config.json",
        "mcp": {
            "memory": {"type": "local", "command": ["uv", "run", "--project", str(REPO), "memory-mcp", "--memory-db", str(db), *server_args], "enabled": True},
            "context7": {"type": "remote", "url": "https://mcp.context7.com/mcp", "enabled": False},  # nothing but memory in the way
        },
    }
    (workdir / "opencode.json").write_text(json.dumps(config, indent=2))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def stop(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # the opencode server and the memory server below it must not outlive the run
    except ProcessLookupError:
        pass
    try:
        proc.communicate(timeout=5)
    except Exception:  # noqa: BLE001 - already gone
        pass


def wait_for(predicate: Callable[[], bool], seconds: float) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if predicate():
            return True
        time.sleep(0.4)
    return False


def start_warm_server(workdir: Path, model: str, env: dict, url_port: int) -> tuple[subprocess.Popen | None, str]:
    """An opencode server whose memory server is already connected, like a session the user has had open for a while. `opencode run` alone
    sends its prompt a second or two before the memory tools are attached, and a model that answers in that gap is not showing how it uses memory."""
    log = workdir / "serve.log"
    server = subprocess.Popen(["opencode", "serve", "--port", str(url_port), "--print-logs", "--log-level", "info"], cwd=workdir, env=env,
                              stdin=subprocess.DEVNULL, stdout=log.open("w"), stderr=subprocess.STDOUT, start_new_session=True)
    url = f"http://127.0.0.1:{url_port}"
    def listening() -> bool:
        with socket.socket() as s:
            return s.connect_ex(("127.0.0.1", url_port)) == 0
    if not wait_for(listening, 30):
        return server, "opencode server did not start"
    # the first request makes the server open this directory and connect its MCP servers
    subprocess.run(["opencode", "run", "--server", url, "-m", model, "Reply with the single word: ok"], cwd=workdir, env=env, capture_output=True, timeout=120,
                   stdin=subprocess.DEVNULL)  # an inherited stdin that never closes makes `opencode run` wait for more prompt text
    if not wait_for(lambda: re.search(r'mcp connected.*server=memory', log.read_text(errors="replace")) is not None, 30):
        return server, "memory server did not connect"
    return server, ""


def run_once(scenario: Scenario, model: str, run: int, server_args: list[str], timeout: float) -> Result:
    workdir = Path(tempfile.mkdtemp(prefix="memory-eval-"))
    db = workdir / "memory.db"
    server = None
    started = time.monotonic()
    try:
        seeder = MemoryStore(db)
        scenario.seed(seeder)
        seeder.close()
        write_config(workdir, db, [*server_args, *(["--project-scope", scenario.project_scope] if scenario.project_scope else [])])
        port = free_port()
        env = {**os.environ, "OPENCODE_PASSWORD": secrets.token_hex(8)}
        try:
            server, problem = start_warm_server(workdir, model, env, port)
        except subprocess.TimeoutExpired:
            problem = "warm-up timed out"
        if problem:
            return Result(scenario.name, model, run, "error", problem, time.monotonic() - started)
        before = snapshot(db)  # after the warm-up, so anything it did is not blamed on the scenario
        started = time.monotonic()
        proc = subprocess.Popen(["opencode", "run", "--server", f"http://127.0.0.1:{port}", "-m", model, scenario.prompt], cwd=workdir, env=env,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
        try:
            output, _ = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            stop(proc)
            return Result(scenario.name, model, run, "error", "timed out", time.monotonic() - started)
        finally:
            stop(proc)
        output = ANSI.sub("", output or "")
        seconds = time.monotonic() - started
        after = snapshot(db)
        if why := unusable(output):
            return Result(scenario.name, model, run, "error", why, seconds, output)
        verdict = scenario.check(before, after, output)
        return Result(scenario.name, model, run, "pass" if verdict.passed else "fail", verdict.note, seconds, output)
    finally:
        if server is not None:
            stop(server)
        shutil.rmtree(workdir, ignore_errors=True)


def rates(results: list[dict]) -> dict[tuple[str, str], tuple[int, int, int]]:
    """{(scenario, model): (passed, scored, errors)}"""
    table: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0, 0])
    for r in results:
        cell = table[(r["scenario"], r["model"])]
        if r["status"] == "error":
            cell[2] += 1
        else:
            cell[1] += 1
            cell[0] += r["status"] == "pass"
    return {k: tuple(v) for k, v in table.items()}


def summary(results: list[dict]) -> str:
    table = rates(results)
    models = sorted({m for _, m in table})
    names = [s.name for s in SCENARIOS if any((s.name, m) in table for m in models)]
    width = max([len(n) for n in names] + [8])
    lines = ["scenario".ljust(width) + "  " + "  ".join(m.split("/")[-1][:26].ljust(26) for m in models)]
    for n in names:
        cells = []
        for m in models:
            p, s, e = table.get((n, m), (0, 0, 0))
            cells.append((f"{p}/{s}" + (f"  ({e} err)" if e else "")).ljust(26))
        lines.append(n.ljust(width) + "  " + "  ".join(cells))
    total = [sum(table.get((n, m), (0, 0, 0))[i] for n in names for m in models) for i in range(3)]
    lines.append(f"{'TOTAL'.ljust(width)}  {total[0]}/{total[1]} passed" + (f", {total[2]} errors" if total[2] else ""))
    return "\n".join(lines)


def compare(a_path: str, b_path: str) -> str:
    a, b = (json.loads(Path(p).read_text()) for p in (a_path, b_path))
    ra, rb = rates(a["results"]), rates(b["results"])
    lines = [f"{a.get('label', a_path)}  ->  {b.get('label', b_path)}", ""]
    for key in sorted(set(ra) | set(rb)):
        pa, sa, _ = ra.get(key, (0, 0, 0))
        pb, sb, _ = rb.get(key, (0, 0, 0))
        fa, fb = (pa / sa if sa else 0), (pb / sb if sb else 0)
        arrow = "up  " if fb > fa else "down" if fb < fa else "same"
        lines.append(f"{arrow}  {key[0]:<20} {key[1].split('/')[-1]:<28} {pa}/{sa} -> {pb}/{sb}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", nargs="+", default=DEFAULT_MODELS, help="opencode models (see `opencode models`)")
    ap.add_argument("--scenarios", nargs="+", choices=list(BY_NAME), default=list(BY_NAME))
    ap.add_argument("--repeat", type=int, default=2, help="runs per scenario and model; models vary, so more is better")
    ap.add_argument("--timeout", type=float, default=240, help="seconds per run")
    ap.add_argument("--server-arg", action="append", default=[], help="extra argument for the memory server (repeatable), e.g. --server-arg=--no-embeddings")
    ap.add_argument("--label", default="run")
    ap.add_argument("--out", type=Path, help="write the results (with each run's output) as JSON")
    ap.add_argument("--list", action="store_true", help="describe the scenarios and exit")
    ap.add_argument("--compare", nargs=2, metavar=("BEFORE", "AFTER"), help="compare two result files and exit")
    args = ap.parse_args(argv)

    if args.compare:
        print(compare(*args.compare))
        return 0
    if args.list:
        for s in SCENARIOS:
            print(f"{s.name:<20} {s.about}\n{'':<20} prompt: {s.prompt}")
        return 0
    if shutil.which("opencode") is None:
        print("opencode is not on PATH", file=sys.stderr)
        return 2

    results: list[Result] = []
    for model in args.models:
        for name in args.scenarios:
            for i in range(1, args.repeat + 1):
                r = run_once(BY_NAME[name], model, i, args.server_arg, args.timeout)
                results.append(r)
                print(f"{r.status.upper():5} {name:<20} {model.split('/')[-1]:<26} #{i} {r.seconds:5.0f}s  {r.note}", file=sys.stderr, flush=True)
    data = {"label": args.label, "results": [asdict(r) for r in results]}
    if args.out:
        args.out.write_text(json.dumps(data, indent=2))
    print("\n" + summary(data["results"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
