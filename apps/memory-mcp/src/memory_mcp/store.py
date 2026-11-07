"""The memory engine. No MCP in here: it takes plain values and returns plain objects, so it can be tested and reused on its own.

Principles
- A fact is never overwritten: a newer one closes the validity window of the older one (`valid_to`), so history stays queryable.
- Status: active (current), superseded (replaced by a newer fact), invalidated (soft-forgotten), archived (swept or folded into a summary).
- Recall fuses keywords (FTS5) and meaning (embeddings) by rank, then follows entity links to related memories.
- The server has no language model: it finds candidates and the calling agent decides (is this a contradiction? what is the summary?).
"""

import json
import logging
import math
import os
import re
import sqlite3
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import wraps
from pathlib import Path

import numpy as np

from .embedder import Embedder

log = logging.getLogger("vulcanus_mcp")

KINDS = ("fact", "preference", "episode", "summary", "core")
HISTORY = ("active", "superseded", "invalidated", "archived")
DAY = 86400.0
RRF_K = 60
VEC_MIN = 0.25  # below this cosine a vector hit is noise, not a memory
SIMILAR_COS, SIMILAR_JACCARD = 0.55, 0.5  # when a new memory counts as "close to" an old one
CLUSTER_COS, CLUSTER_JACCARD = 0.8, 0.5  # when two memories are the same thing said twice
HALF_LIFE_DAYS = 30.0  # unused, unimportant memories fade by half every this many days; each recall stretches it
SWEEP_THRESHOLD = 0.05
CLUSTER_POOL = 400  # memories considered per scope when looking for clusters

STOPWORDS = frozenset("a an the and or not of to in on at is are was were be do does did what where who when how which that this it for with as by".split())

SCHEMA = """
CREATE TABLE IF NOT EXISTS memories (
    id            INTEGER PRIMARY KEY,
    text          TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'fact',
    scope         TEXT NOT NULL DEFAULT 'user',
    importance    REAL NOT NULL DEFAULT 0.5,
    confidence    REAL NOT NULL DEFAULT 1.0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'active',
    valid_from    REAL NOT NULL,
    valid_to      REAL,
    recorded_at   REAL NOT NULL,
    superseded_by INTEGER,
    source        TEXT,
    access_count  INTEGER NOT NULL DEFAULT 0,
    last_accessed REAL,
    embedding     BLOB
);
CREATE INDEX IF NOT EXISTS memories_status_scope ON memories(status, scope);
CREATE TABLE IF NOT EXISTS entities (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    norm TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS entity_aliases (
    alias_norm TEXT PRIMARY KEY,
    alias      TEXT NOT NULL,
    entity_id  INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_entities (
    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    PRIMARY KEY (memory_id, entity_id)
);
CREATE INDEX IF NOT EXISTS memory_entities_entity ON memory_entities(entity_id);
CREATE TABLE IF NOT EXISTS memory_sources (
    summary_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    source_id  INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    PRIMARY KEY (summary_id, source_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
"""
COLUMNS = ("m.id, m.text, m.kind, m.scope, m.importance, m.confidence, m.pinned, m.status, m.valid_from, m.valid_to, m.recorded_at, "
           "m.superseded_by, m.source, m.access_count, m.last_accessed")


SECRETS = [
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "a private key"),
    (re.compile(r"\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}"), "an API key"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "an AWS access key"),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}"), "a GitHub token"),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "a Slack token"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), "a JWT"),
    # "password: hunter2", "the api key is x9f3...": a value after the word, and the value has a digit or a symbol so "the token is expired" passes
    (re.compile(r"\b(?:pass(?:word|wd)?|pwd|secret|api[ _-]?key|token)\b\s*(?:is|=|:)\s*(?=\S*[\d!@#$%^&*])\S{6,}", re.I), "a credential"),
]


def looks_like_secret(text: str) -> str | None:
    """What the text looks like when it holds a credential. Only the obvious shapes: this is a safety net under the agent's judgement, not a scanner."""
    return next((what for pattern, what in SECRETS if pattern.search(text)), None)


def refuse_secrets(text: str) -> None:
    if what := looks_like_secret(text):
        raise MemoryStoreError(f"This looks like {what}, so it was not stored: memory is not a safe place for credentials. "
                               "Tell the user you will not keep it and suggest a password manager.")


class MemoryStoreError(ValueError):
    """The request cannot be done as asked; the message says why and what to do instead."""


def default_path() -> Path:
    if env := os.environ.get("VULCANUS_MEMORY_DB"):
        return Path(env).expanduser()
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "vulcanus" / "memory.db"


def iso(t: float | None) -> str | None:
    return None if t is None else datetime.fromtimestamp(t, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_time(value: float | int | str | None) -> float | None:
    if value is None or isinstance(value, (int, float)):
        return None if value is None else float(value)
    try:
        t = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        raise MemoryStoreError(f"{value!r} is not an ISO date: use 2026-03-01 or 2026-03-01T12:00:00Z") from None
    return (t if t.tzinfo else t.replace(tzinfo=UTC)).timestamp()


def words(text: str) -> list[str]:
    return re.findall(r"\w+", text.casefold())


def squash(text: str) -> str:
    return " ".join(text.casefold().split())


def fts_query(text: str) -> str:
    """Every word quoted, so '-', quotes, AND/OR/NOT and brackets in what the agent typed are just words; any word may match (BM25 ranks the rest)."""
    found = words(text)
    return " OR ".join(f'"{w}"' for w in dict.fromkeys([w for w in found if w not in STOPWORDS] or found))


def jaccard(a: str, b: str) -> float:
    x, y = set(words(a)), set(words(b))
    return len(x & y) / len(x | y) if x | y else 0.0


def check_unit(name: str, value: float) -> float:
    if not 0.0 <= value <= 1.0:
        raise MemoryStoreError(f"{name} must be between 0 and 1, got {value}")
    return float(value)


@dataclass
class Memory:
    id: int
    text: str
    kind: str
    scope: str
    importance: float
    confidence: float
    pinned: bool
    status: str
    valid_from: float
    valid_to: float | None
    recorded_at: float
    superseded_by: int | None
    source: str | None
    access_count: int
    last_accessed: float | None
    entities: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = {k: getattr(self, k) for k in ("id", "text", "kind", "scope", "importance", "confidence", "pinned", "status", "superseded_by", "source",
                                            "access_count", "entities")}
        d |= {"valid_from": iso(self.valid_from), "valid_to": iso(self.valid_to), "recorded_at": iso(self.recorded_at),
              "last_accessed": iso(self.last_accessed)}
        return d


@dataclass
class Similar:
    memory: Memory
    similarity: float


@dataclass
class Remembered:
    memory: Memory
    created: bool  # False: the same text was already stored (entities were merged into it)
    similar: list[Similar] = field(default_factory=list)  # close, different memories: possible duplicates or contradictions


@dataclass
class Hit:
    memory: Memory
    score: float
    via: str | None = None  # the entity that linked this memory to a direct match; None for direct matches


@dataclass
class Updated:
    memory: Memory
    previous: Memory | None = None  # the memory that was closed, when the update superseded one


@dataclass
class Forgotten:
    mode: str
    memories: list[Memory]
    applied: bool
    needs_confirmation: bool
    missing: list[int] = field(default_factory=list)  # ids that do not exist
    skipped: list[int] = field(default_factory=list)  # ids that exist but cannot be invalidated (not active)


@dataclass
class Cluster:
    memories: list[Memory]
    entities: list[str]  # what the members have in common
    reason: str


def locked(fn):
    @wraps(fn)
    def wrapper(self, *args, **kwargs):
        with self._lock:
            return fn(self, *args, **kwargs)

    return wrapper


class MemoryStore:
    def __init__(self, path: Path | str, embedder: Embedder | None = None, clock: Callable[[], float] = time.time, auto_sweep: bool = False):
        """`auto_sweep`: once a day, inside a remember or recall call, archive the memories that faded (never purge; `update(action="restore")` undoes it)."""
        self.path, self.embedder, self.clock, self.auto_sweep = Path(path), embedder, clock, auto_sweep
        self._db: sqlite3.Connection | None = None
        self.auto_sweep_scopes = None
        self._lock = threading.RLock()

    # --- plumbing -------------------------------------------------------------------------------------------------------------------------------

    @property
    def db(self) -> sqlite3.Connection:
        """Opened on first use, so building a gateway never touches the user's data."""
        if self._db is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            db = sqlite3.connect(self.path, check_same_thread=False)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript(SCHEMA)
            self._db = db
            if self.embedder is not None:
                self.embedder.start()
        return self._db

    def close(self) -> None:
        with self._lock:
            if self._db is not None:
                self._db.close()
                self._db = None

    def _embed(self, texts: list[str]) -> np.ndarray | None:
        if self.embedder is None or not texts:
            return None
        try:
            return self.embedder.embed(texts)
        except Exception:  # noqa: BLE001 - a failing model must not take the memory down with it
            log.warning("memory embedding failed", exc_info=True)
            return None

    @staticmethod
    def _blob(vector: np.ndarray | None) -> bytes | None:
        return None if vector is None else np.asarray(vector, dtype=np.float32).tobytes()

    def _embed_pending(self) -> None:
        """Memories saved before the model finished loading get their vectors now."""
        for _ in range(8):
            rows = self.db.execute("SELECT id, text FROM memories WHERE embedding IS NULL LIMIT 256").fetchall()
            vectors = self._embed([r["text"] for r in rows]) if rows else None
            if vectors is None:
                return
            with self.db:
                self.db.executemany("UPDATE memories SET embedding = ? WHERE id = ?", [(self._blob(v), r["id"]) for v, r in zip(vectors, rows)])

    @locked
    def pending_embeddings(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM memories WHERE embedding IS NULL").fetchone()[0]

    def _hydrate(self, rows: Sequence[sqlite3.Row]) -> list[Memory]:
        ids = [r["id"] for r in rows]
        names: dict[int, list[str]] = defaultdict(list)
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            for link in self.db.execute(
                f"SELECT me.memory_id, e.name FROM memory_entities me JOIN entities e ON e.id = me.entity_id "
                f"WHERE me.memory_id IN ({','.join('?' * len(chunk))}) ORDER BY me.rowid", chunk):
                names[link["memory_id"]].append(link["name"])
        return [self._memory(r, names[r["id"]]) for r in rows]

    @staticmethod
    def _memory(row: sqlite3.Row, entities: list[str]) -> Memory:
        data = {k: row[k] for k in row.keys() if k in Memory.__dataclass_fields__}
        data["pinned"] = bool(data["pinned"])
        return Memory(**data, entities=entities)

    def _rows(self, ids: Iterable[int]) -> list[sqlite3.Row]:
        ids = list(dict.fromkeys(ids))
        rows: list[sqlite3.Row] = []
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            rows += self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE m.id IN ({','.join('?' * len(chunk))})", chunk).fetchall()
        order = {i: n for n, i in enumerate(ids)}
        return sorted(rows, key=lambda r: order[r["id"]])

    def _load(self, ids: Iterable[int]) -> list[Memory]:
        return self._hydrate(self._rows(ids))

    @locked
    def get(self, id: int) -> Memory | None:
        found = self._load([id])
        return found[0] if found else None

    def _require(self, id: int) -> Memory:
        memory = self.get(id)
        if memory is None:
            raise MemoryStoreError(f"memory {id} not found")
        return memory

    @locked
    def core_memories(self) -> list[Memory]:
        """What an agent should know before it asks: pinned memories (most important first), then those of kind core. Never creates the database."""
        if self._db is None and not self.path.exists():
            return []
        rows = self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE m.status = 'active' AND (m.pinned = 1 OR m.kind = 'core') "
                               f"ORDER BY m.pinned DESC, m.importance DESC, m.recorded_at DESC, m.id").fetchall()
        return self._hydrate(rows)

    @locked
    def startup_memories(self, scopes: Sequence[str], limit: int = 50) -> list[Memory]:
        """Select active, useful memories without embedding, touching, or creating a missing database."""
        if self._db is None and not self.path.exists():
            return []
        where, params = self._where(scope=scopes)
        rows = self.db.execute(
            f"SELECT {COLUMNS} FROM memories m WHERE {where} "
            "ORDER BY m.pinned DESC, (m.kind = 'core') DESC, m.importance DESC, m.recorded_at DESC, m.id LIMIT ?",
            [*params, limit],
        ).fetchall()
        return [m for m in self._hydrate(rows)
                if not looks_like_secret(m.text) and "\n" not in m.text and "\r" not in m.text
                and not re.search(r"(?:^|\s)(?:user|assistant|system):\s", m.text, re.I)]

    @locked
    def sources_of(self, id: int) -> list[Memory]:
        """The memories a summary was made from."""
        return self._load(r[0] for r in self.db.execute("SELECT source_id FROM memory_sources WHERE summary_id = ? ORDER BY source_id", (id,)))

    # --- entities -------------------------------------------------------------------------------------------------------------------------------

    def _find_entity(self, name: str) -> sqlite3.Row | None:
        """By its name or by any of its aliases, ignoring case and spacing."""
        norm = squash(name)
        return (self.db.execute("SELECT id, name FROM entities WHERE norm = ?", (norm,)).fetchone()
                or self.db.execute("SELECT e.id, e.name FROM entity_aliases a JOIN entities e ON e.id = a.entity_id WHERE a.alias_norm = ?", (norm,)).fetchone())

    def _aliases(self, entity_id: int) -> list[str]:
        return [r[0] for r in self.db.execute("SELECT alias FROM entity_aliases WHERE entity_id = ? ORDER BY rowid", (entity_id,))]

    def _entity(self, name: str) -> sqlite3.Row:
        found = self._find_entity(name)
        if found is None:
            raise MemoryStoreError(f"entity {name!r} not found; memory_explore without an entity lists the known ones")
        return found

    def _link(self, memory_id: int, names: Iterable[str]) -> None:
        for name in names:
            norm = squash(name)
            if not norm:
                continue
            row = self._find_entity(name)
            entity_id = row["id"] if row else self.db.execute("INSERT INTO entities(name, norm) VALUES (?, ?)", (" ".join(name.split()), norm)).lastrowid
            self.db.execute("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id) VALUES (?, ?)", (memory_id, entity_id))

    def _drop_orphan_entities(self) -> None:
        self.db.execute("DELETE FROM entities WHERE id NOT IN (SELECT entity_id FROM memory_entities)")

    def _insert(self, text: str, *, kind: str, scope: str, importance: float, confidence: float, pinned: bool, source: str | None,
                valid_from: float, status: str = "active", vector: np.ndarray | None = None) -> int:
        now = self.clock()
        memory_id = self.db.execute(
            "INSERT INTO memories(text, kind, scope, importance, confidence, pinned, status, valid_from, recorded_at, source, embedding) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (text, kind, scope, importance, confidence, int(pinned), status, valid_from, now, source, self._blob(vector))).lastrowid
        self.db.execute("INSERT INTO memories_fts(rowid, text) VALUES (?, ?)", (memory_id, text))
        return memory_id

    # --- search ---------------------------------------------------------------------------------------------------------------------------------

    def _where(self, *, scope=None, kind=None, entity=None, as_of=None, include_history=False) -> tuple[str, list]:
        clauses: list[str] = []
        params: list = []
        if as_of is not None:  # what was true then: current, replaced or retracted later, but not swept or folded away
            clauses.append("m.status IN ('active','superseded','invalidated') AND m.valid_from <= ? AND (m.valid_to IS NULL OR m.valid_to > ?)")
            params += [as_of, as_of]
        elif not include_history:
            clauses.append("m.status = 'active'")
        if scope:
            scopes = (scope,) if isinstance(scope, str) else tuple(scope)
            clauses.append(f"m.scope IN ({','.join('?' * len(scopes))})")
            params.extend(scopes)
        if kind:
            clauses.append("m.kind = ?")
            params.append(kind)
        if entity:
            found = self._find_entity(entity)
            clauses.append("m.id IN (SELECT memory_id FROM memory_entities WHERE entity_id = ?)")
            params.append(found["id"] if found else -1)
        return " AND ".join(clauses) or "1", params

    def _search(self, text: str, vector: np.ndarray | None, where: str, params: list, limit: int = 50) -> tuple[dict[int, float], dict[int, float]]:
        """({id: rank-fused score}, {id: cosine}) over keywords and, when a vector is given, meaning."""
        lexical: list[int] = []
        if match := fts_query(text):
            lexical = [r[0] for r in self.db.execute(
                f"SELECT memories_fts.rowid FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid WHERE memories_fts MATCH ? AND {where} "
                f"ORDER BY bm25(memories_fts) LIMIT ?", [match, *params, limit])]
        cosine: dict[int, float] = {}
        if vector is not None:
            rows = self.db.execute(f"SELECT m.id, m.embedding FROM memories m WHERE m.embedding IS NOT NULL AND {where}", params).fetchall()
            if rows:
                sims = np.vstack([np.frombuffer(r["embedding"], dtype=np.float32) for r in rows]) @ vector
                cosine = {r["id"]: float(s) for r, s in zip(rows, sims)}
        semantic = [i for i, s in sorted(cosine.items(), key=lambda kv: -kv[1])[:limit] if s >= VEC_MIN]
        fused: dict[int, float] = defaultdict(float)
        for ranking in (lexical, semantic):
            for rank, i in enumerate(ranking):
                fused[i] += 1.0 / (RRF_K + rank + 1)
        return dict(fused), cosine

    def retention(self, row: sqlite3.Row | Memory) -> float:
        """1 for pinned; otherwise how fresh a memory still is: halves every HALF_LIFE_DAYS since it was last used, stretched by how often it is used."""
        if row["pinned"] if isinstance(row, sqlite3.Row) else row.pinned:
            return 1.0
        get = (lambda k: row[k]) if isinstance(row, sqlite3.Row) else (lambda k: getattr(row, k))
        age = max(0.0, (self.clock() - (get("last_accessed") or get("recorded_at"))) / DAY)
        return 0.5 ** (age / (HALF_LIFE_DAYS * (1 + math.log1p(get("access_count")))))

    def _score(self, row: sqlite3.Row, relevance: float) -> float:
        return relevance * (0.6 + 0.4 * row["importance"]) * row["confidence"] * (0.7 + 0.3 * self.retention(row))

    def _similar(self, text: str, vector: np.ndarray | None, scope: str, exclude: int | None = None, limit: int = 5) -> list[Similar]:
        where, params = self._where(scope=scope)
        fused, cosine = self._search(text, vector, where, params, limit=30)
        out: list[tuple[float, int]] = []
        for row in self._rows(fused):
            if row["id"] == exclude:
                continue
            if row["id"] in cosine:
                sim, bar = cosine[row["id"]], SIMILAR_COS
            else:
                sim, bar = jaccard(text, row["text"]), SIMILAR_JACCARD
            if sim >= bar:
                out.append((sim, row["id"]))
        out.sort(reverse=True)
        memories = {m.id: m for m in self._load(i for _, i in out[:limit])}
        return [Similar(memories[i], round(s, 3)) for s, i in out[:limit]]

    # --- save -----------------------------------------------------------------------------------------------------------------------------------

    @locked
    def remember(self, text: str, *, kind: str = "fact", scope: str = "user", entities: Iterable[str] = (), importance: float = 0.5,
                 confidence: float = 1.0, pinned: bool = False, source: str | None = None, valid_from: float | str | None = None) -> Remembered:
        text = " ".join(text.split()) if "\n" not in text else text.strip()
        if not text:
            raise MemoryStoreError("text is empty")
        if kind not in KINDS:
            raise MemoryStoreError(f"kind must be one of {', '.join(KINDS)}, got {kind!r}")
        refuse_secrets(text)
        importance, confidence = check_unit("importance", importance), check_unit("confidence", confidence)
        scope = scope.strip() or "user"
        entities = list(entities)
        self._embed_pending()
        for row in self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE m.status = 'active' AND m.scope = ?", (scope,)):
            if squash(row["text"]) == squash(text):  # saying the same thing again adds nothing but possibly new links
                with self.db:
                    self._link(row["id"], entities)
                return Remembered(self._load([row["id"]])[0], created=False)
        vectors = self._embed([text])
        vector = None if vectors is None else vectors[0]
        similar = self._similar(text, vector, scope)
        with self.db:
            memory_id = self._insert(text, kind=kind, scope=scope, importance=importance, confidence=confidence, pinned=pinned, source=source,
                                     valid_from=parse_time(valid_from) or self.clock(), vector=vector)
            self._link(memory_id, entities)
        remembered = Remembered(self._load([memory_id])[0], created=True, similar=similar)
        self.sweep_if_due()
        return remembered

    # --- recover --------------------------------------------------------------------------------------------------------------------------------

    @locked
    def recall(self, query: str | None = None, *, scope: str | None = None, kind: str | None = None, entity: str | None = None,
               as_of: float | str | None = None, include_history: bool = False, limit: int = 8, hops: int = 1, touch: bool = True) -> list[Hit]:
        """Without a query: pinned memories first, then the most important. With one: keywords + meaning fused, ranked by relevance × importance ×
        confidence × freshness. `limit` counts direct matches; up to limit/2 more linked through shared entities follow (`hops` entity steps away)."""
        where, params = self._where(scope=scope, kind=kind, entity=entity, as_of=parse_time(as_of), include_history=include_history)
        self._embed_pending()
        if query is None or not query.strip():
            rows = self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE {where} ORDER BY m.pinned DESC, m.importance DESC, m.recorded_at DESC, m.id "
                                   f"LIMIT ?", [*params, limit]).fetchall()
            hits = [Hit(m, r["importance"]) for m, r in zip(self._hydrate(rows), rows)]
        else:
            vectors = self._embed([query])
            fused, _ = self._search(query, None if vectors is None else vectors[0], where, params)
            hits = []
            if fused:
                top = max(fused.values())
                ranked = sorted(((self._score(r, fused[r["id"]] / top), r) for r in self._rows(fused)), key=lambda p: -p[0])[:limit]
                memories = self._hydrate([r for _, r in ranked])
                hits = [Hit(m, round(s, 4)) for m, (s, _) in zip(memories, ranked)]
                hits += self._neighbours(hits, where, params, hops, max(1, limit // 2))
        if touch and hits:
            with self.db:
                self.db.executemany("UPDATE memories SET access_count = access_count + 1, last_accessed = ? WHERE id = ?",
                                    [(self.clock(), h.memory.id) for h in hits])
        if touch:  # a real recall, not the preview of a forget
            self.sweep_if_due()
        return hits

    def _neighbours(self, seeds: list[Hit], where: str, params: list, hops: int, cap: int) -> list[Hit]:
        seen = {h.memory.id for h in seeds}
        frontier = list(seen)
        found: list[Hit] = []
        for _ in range(hops):
            if not frontier or len(found) >= cap:
                break
            rows = self.db.execute(
                f"SELECT {COLUMNS}, e.name AS via FROM memory_entities a JOIN memory_entities b ON b.entity_id = a.entity_id AND b.memory_id != a.memory_id "
                f"JOIN memories m ON m.id = b.memory_id JOIN entities e ON e.id = a.entity_id "
                f"WHERE a.memory_id IN ({','.join('?' * len(frontier))}) AND {where} ORDER BY m.importance * m.confidence DESC, m.recorded_at DESC, m.id",
                [*frontier, *params]).fetchall()
            frontier = []
            for row in rows:
                if row["id"] in seen or len(found) >= cap:
                    continue
                seen.add(row["id"])
                frontier.append(row["id"])
                found.append(Hit(self._hydrate([row])[0], 0.0, via=row["via"]))
        return found

    # --- modify ---------------------------------------------------------------------------------------------------------------------------------

    @locked
    def update(self, id: int, *, action: str = "supersede", text: str | None = None, importance: float | None = None, confidence: float | None = None,
               pinned: bool | None = None, entities: Iterable[str] | None = None, valid_from: float | str | None = None, by: int | None = None) -> Updated:
        """supersede: a new memory replaces this one and the old one keeps its place in history (`by`: an existing memory replaces it, no new text
        needed). edit: change this one in place (typos, importance, pins, links). restore: bring back an invalidated or archived memory."""
        if action not in ("supersede", "edit", "restore"):
            raise MemoryStoreError("action must be supersede, edit or restore")
        old = self._require(id)
        if action == "restore":
            if old.status == "superseded":
                raise MemoryStoreError(f"memory {id} is superseded by #{old.superseded_by}; restore the newer one's history by updating that instead")
            if old.status == "active":
                raise MemoryStoreError(f"memory {id} is already active")
            with self.db:
                self.db.execute("UPDATE memories SET status = 'active', valid_to = NULL WHERE id = ?", (id,))
            return Updated(self._require(id))
        if old.status != "active":
            raise MemoryStoreError(f"memory {id} is {old.status}; only active memories can be updated (restore it first)")
        importance = old.importance if importance is None else check_unit("importance", importance)
        confidence = old.confidence if confidence is None else check_unit("confidence", confidence)
        text = None if text is None else text.strip()
        if text is not None and not text:
            raise MemoryStoreError("text is empty")
        if text is not None:
            refuse_secrets(text)
        entities = None if entities is None else list(entities)
        pinned = old.pinned if pinned is None else pinned
        if action == "edit":
            with self.db:
                self.db.execute("UPDATE memories SET importance = ?, confidence = ?, pinned = ? WHERE id = ?", (importance, confidence, int(pinned), id))
                if text is not None and text != old.text:
                    vectors = self._embed([text])
                    self.db.execute("UPDATE memories SET text = ?, embedding = ? WHERE id = ?", (text, self._blob(None if vectors is None else vectors[0]), id))
                    self.db.execute("DELETE FROM memories_fts WHERE rowid = ?", (id,))
                    self.db.execute("INSERT INTO memories_fts(rowid, text) VALUES (?, ?)", (id, text))
                if entities is not None:
                    self.db.execute("DELETE FROM memory_entities WHERE memory_id = ?", (id,))
                    self._link(id, entities)
                    self._drop_orphan_entities()
            return Updated(self._require(id))
        if by is not None:
            if by == id:
                raise MemoryStoreError("a memory cannot be superseded by itself")
            newer = self._require(by)
            if newer.status != "active":
                raise MemoryStoreError(f"memory {by} is {newer.status}; only an active memory can replace another")
            since = max(newer.valid_from, old.valid_from)
            with self.db:
                self.db.execute("UPDATE memories SET status = 'superseded', valid_to = ?, superseded_by = ?, pinned = 0 WHERE id = ?", (since, by, id))
            return Updated(newer, previous=self._require(id))
        if text is None:
            raise MemoryStoreError("superseding needs the new text (or `by`, an existing memory that replaces this one); to change only importance, confidence, pinned or entities use action='edit'")
        since = max(parse_time(valid_from) or self.clock(), old.valid_from)
        vectors = self._embed([text])
        with self.db:
            new_id = self._insert(text, kind=old.kind, scope=old.scope, importance=importance, confidence=confidence, pinned=pinned, source=old.source,
                                  valid_from=since, vector=None if vectors is None else vectors[0])
            self._link(new_id, old.entities if entities is None else entities)
            self.db.execute("UPDATE memories SET status = 'superseded', valid_to = ?, superseded_by = ?, pinned = 0 WHERE id = ?", (since, new_id, id))
        return Updated(self._require(new_id), previous=self._require(id))

    # --- forget ---------------------------------------------------------------------------------------------------------------------------------

    @locked
    def forget(self, *, ids: Sequence[int] | None = None, query: str | None = None, mode: str = "invalidate", scope: str | None = None,
               confirm: bool = False, threshold: float = SWEEP_THRESHOLD, limit: int = 10) -> Forgotten:
        """invalidate: the memory stops being current but stays in history (reversible). purge: erased for good, embedding included.
        sweep: archive every unpinned memory whose freshness × importance fell under `threshold`.
        Nothing is destroyed or changed in bulk without confirm=True; without it you get a preview of what would happen."""
        if mode not in ("invalidate", "purge", "sweep"):
            raise MemoryStoreError("mode must be invalidate, purge or sweep")
        missing: list[int] = []
        skipped: list[int] = []
        if mode == "sweep":
            memories = self.faded(scope, threshold)
            needs = True
        else:
            if (ids is None) == (query is None):
                raise MemoryStoreError("give either ids or a query to forget, not both and not neither")
            if ids is not None:
                found = self._load(ids)
                known = {m.id for m in found}
                missing = [i for i in dict.fromkeys(ids) if i not in known]
                if mode == "invalidate":
                    skipped = [m.id for m in found if m.status != "active"]
                    found = [m for m in found if m.status == "active"]
                memories = found
            else:
                memories = [h.memory for h in self.recall(query, scope=scope, hops=0, limit=limit, include_history=mode == "purge", touch=False)]
            needs = mode == "purge" or query is not None
        applied = bool(memories) and (confirm or not needs)
        if applied:
            now = self.clock()
            chosen = [m.id for m in memories]
            marks = ",".join("?" * len(chosen))
            with self.db:
                if mode == "purge":
                    self.db.execute(f"UPDATE memories SET superseded_by = NULL WHERE superseded_by IN ({marks})", chosen)
                    self.db.executemany("DELETE FROM memories_fts WHERE rowid = ?", [(i,) for i in chosen])
                    self.db.execute(f"DELETE FROM memories WHERE id IN ({marks})", chosen)
                    self._drop_orphan_entities()
                elif mode == "invalidate":
                    self.db.execute(f"UPDATE memories SET status = 'invalidated', valid_to = ?, pinned = 0 WHERE id IN ({marks})", [now, *chosen])
                else:
                    self.db.execute(f"UPDATE memories SET status = 'archived' WHERE id IN ({marks})", chosen)
        return Forgotten(mode, memories, applied, needs_confirmation=bool(memories) and needs and not confirm, missing=missing, skipped=skipped)

    @locked
    def faded(self, scope: str | None = None, threshold: float = SWEEP_THRESHOLD) -> list[Memory]:
        """Active, unpinned memories whose importance × freshness fell under `threshold`: what a sweep would archive."""
        where, params = self._where(scope=scope)
        rows = self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE {where} AND m.pinned = 0", params).fetchall()
        return self._hydrate([r for r in rows if r["importance"] * self.retention(r) < threshold])

    @locked
    def sweep_if_due(self, interval_days: float = 1.0) -> list[Memory]:
        """The automatic decay: archive what faded, at most once per `interval_days`, only when `auto_sweep` is on."""
        if not self.auto_sweep:
            return []
        now = self.clock()
        key = "last_sweep" if self.auto_sweep_scopes is None else "last_sweep:" + "|".join(self.auto_sweep_scopes)
        last = self.db.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        if last is not None and now - float(last[0]) < interval_days * DAY:
            return []
        doomed = self.faded(self.auto_sweep_scopes)
        with self.db:
            self.db.execute("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, str(now)))
            if doomed:
                self.db.execute(f"UPDATE memories SET status = 'archived' WHERE id IN ({','.join('?' * len(doomed))})", [m.id for m in doomed])
        return doomed

    # --- compress -------------------------------------------------------------------------------------------------------------------------------

    @locked
    def propose_consolidation(self, *, scope: str | None = None, group_by: str = "similarity", min_size: int = 2, threshold: float | None = None,
                              limit: int = 5) -> list[Cluster]:
        """Groups of memories that could become one summary. The agent writes the summary; commit_consolidation stores it."""
        if group_by not in ("similarity", "entity"):
            raise MemoryStoreError("group_by must be similarity or entity")
        min_size = max(2, min_size)
        self._embed_pending()
        where, params = self._where(scope=scope)
        rows = self.db.execute(f"SELECT {COLUMNS}, m.embedding FROM memories m WHERE {where} AND m.pinned = 0 ORDER BY m.recorded_at DESC, m.id DESC", params).fetchall()
        clusters: list[Cluster] = []
        if group_by == "entity":
            by_entity: dict[str, list[sqlite3.Row]] = defaultdict(list)
            names = {r["id"]: m.entities for r, m in zip(rows, self._hydrate(rows))}
            for r in rows:
                for name in names[r["id"]]:
                    by_entity[name].append(r)
            for name, members in by_entity.items():
                if len(members) >= min_size:
                    clusters.append(Cluster(self._hydrate(members[::-1]), [name], f"{len(members)} memories about {name}"))
        else:
            groups: dict[str, list[sqlite3.Row]] = defaultdict(list)
            for r in rows:
                if len(groups[r["scope"]]) < CLUSTER_POOL:
                    groups[r["scope"]].append(r)
            for members in groups.values():
                parent = list(range(len(members)))

                def find(x: int) -> int:
                    while parent[x] != x:
                        parent[x] = parent[parent[x]]
                        x = parent[x]
                    return x

                vecs = [None if r["embedding"] is None else np.frombuffer(r["embedding"], dtype=np.float32) for r in members]
                for i in range(len(members)):
                    for j in range(i + 1, len(members)):
                        if vecs[i] is not None and vecs[j] is not None:
                            close = float(vecs[i] @ vecs[j]) >= (threshold or CLUSTER_COS)
                        else:
                            close = jaccard(members[i]["text"], members[j]["text"]) >= (threshold or CLUSTER_JACCARD)
                        if close:
                            parent[find(i)] = find(j)
                buckets: dict[int, list[sqlite3.Row]] = defaultdict(list)
                for i, r in enumerate(members):
                    buckets[find(i)].append(r)
                for bucket in buckets.values():
                    if len(bucket) >= min_size:
                        mems = self._hydrate(bucket[::-1])
                        shared = [e for e in mems[0].entities if all(e in m.entities for m in mems)]
                        clusters.append(Cluster(mems, shared, f"{len(mems)} memories that say nearly the same thing"))
        clusters.sort(key=lambda c: -len(c.memories))
        return clusters[:limit]

    @locked
    def commit_consolidation(self, source_ids: Sequence[int], summary: str, *, importance: float | None = None) -> Memory:
        """Store the agent's summary of `source_ids`; the sources are archived (not deleted) and remembered as its provenance."""
        ids = list(dict.fromkeys(source_ids))
        if len(ids) < 2:
            raise MemoryStoreError("a summary needs at least two source memories")
        summary = summary.strip()
        if not summary:
            raise MemoryStoreError("summary is empty")
        refuse_secrets(summary)
        sources = [self._require(i) for i in ids]
        if bad := [m.id for m in sources if m.status != "active"]:
            raise MemoryStoreError(f"memories {bad} are not active; only active memories can be summarised")
        if len({m.scope for m in sources}) > 1:
            raise MemoryStoreError("the memories are in different scopes; summarise each scope on its own")
        importance = max(m.importance for m in sources) if importance is None else check_unit("importance", importance)
        vectors = self._embed([summary])
        with self.db:
            new_id = self._insert(summary, kind="summary", scope=sources[0].scope, importance=importance, confidence=min(m.confidence for m in sources),
                                  pinned=False, source=None, valid_from=self.clock(), vector=None if vectors is None else vectors[0])
            self._link(new_id, [e for m in sources for e in m.entities])
            self.db.executemany("INSERT INTO memory_sources(summary_id, source_id) VALUES (?, ?)", [(new_id, i) for i in ids])
            self.db.execute(f"UPDATE memories SET status = 'archived' WHERE id IN ({','.join('?' * len(ids))})", ids)
        return self._require(new_id)

    # --- entities & export ----------------------------------------------------------------------------------------------------------------------

    def _entity_summary(self, entity_id: int) -> dict:
        row = self.db.execute("SELECT name FROM entities WHERE id = ?", (entity_id,)).fetchone()
        count = self.db.execute("SELECT COUNT(*) FROM memory_entities WHERE entity_id = ?", (entity_id,)).fetchone()[0]
        return {"entity": row["name"], "aliases": self._aliases(entity_id), "memories": count}

    @locked
    def add_alias(self, entity: str, alias: str) -> dict:
        """Another name for an entity ('Ana G.' for 'Ana'): saving, recalling and exploring by it reach the same entity."""
        target = self._entity(entity)
        if not squash(alias):
            raise MemoryStoreError("alias is empty")
        other = self._find_entity(alias)
        if other is not None and other["id"] != target["id"]:
            raise MemoryStoreError(f"{alias!r} already names the entity {other['name']!r}; use action='merge' to combine the two")
        if other is None:
            with self.db:
                self.db.execute("INSERT INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)", (squash(alias), " ".join(alias.split()), target["id"]))
        return self._entity_summary(target["id"])

    @locked
    def rename_entity(self, entity: str, new_name: str) -> dict:
        """The entity gets a new display name; the old name keeps working as an alias."""
        target = self._entity(entity)
        norm = squash(new_name)
        if not norm:
            raise MemoryStoreError("new name is empty")
        other = self._find_entity(new_name)
        if other is not None and other["id"] != target["id"]:
            raise MemoryStoreError(f"{new_name!r} already names the entity {other['name']!r}; use action='merge' to combine the two")
        with self.db:
            self.db.execute("DELETE FROM entity_aliases WHERE alias_norm = ?", (norm,))  # renaming to one of its own aliases
            old_name, old_norm = target["name"], squash(target["name"])
            self.db.execute("UPDATE entities SET name = ?, norm = ? WHERE id = ?", (" ".join(new_name.split()), norm, target["id"]))
            if old_norm != norm:
                self.db.execute("INSERT OR IGNORE INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)", (old_norm, old_name, target["id"]))
        return self._entity_summary(target["id"])

    @locked
    def merge_entities(self, source: str, *, into: str) -> dict:
        """`source` and `into` were the same thing: its memories and aliases move to `into`, and its name becomes an alias of it."""
        src, dst = self._entity(source), self._entity(into)
        if src["id"] == dst["id"]:
            raise MemoryStoreError("an entity cannot be merged into itself")
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO memory_entities(memory_id, entity_id) SELECT memory_id, ? FROM memory_entities WHERE entity_id = ?",
                            (dst["id"], src["id"]))
            self.db.execute("UPDATE entity_aliases SET entity_id = ? WHERE entity_id = ?", (dst["id"], src["id"]))
            self.db.execute("DELETE FROM entities WHERE id = ?", (src["id"],))  # its links go with it (cascade)
            self.db.execute("INSERT OR IGNORE INTO entity_aliases(alias_norm, alias, entity_id) VALUES (?, ?, ?)", (squash(src["name"]), src["name"], dst["id"]))
        return self._entity_summary(dst["id"])

    @locked
    def export(self, include_history: bool = True) -> dict:
        """Everything as plain data (no embeddings: they are rebuilt from the text)."""
        where = "1" if include_history else "m.status = 'active'"
        rows = self.db.execute(f"SELECT {COLUMNS} FROM memories m WHERE {where} ORDER BY m.id").fetchall()
        kept = {r["id"] for r in rows}
        links: dict[int, list[int]] = defaultdict(list)
        for link in self.db.execute("SELECT entity_id, memory_id FROM memory_entities ORDER BY entity_id, memory_id"):
            if link["memory_id"] in kept:
                links[link["entity_id"]].append(link["memory_id"])
        entities = [{"name": e["name"], "aliases": self._aliases(e["id"]), "memories": links.get(e["id"], [])}
                    for e in self.db.execute("SELECT id, name FROM entities ORDER BY id") if links.get(e["id"])]
        sources = [{"summary": r["summary_id"], "source": r["source_id"]} for r in
                   self.db.execute("SELECT summary_id, source_id FROM memory_sources ORDER BY summary_id, source_id") if r["summary_id"] in kept and r["source_id"] in kept]
        return {"version": 1, "exported_at": iso(self.clock()), "memories": [m.to_dict() for m in self._hydrate(rows)], "entities": entities, "sources": sources}

    def export_to_file(self, path: Path | str, include_history: bool = True) -> int:
        """Write the export as JSON to a new file readable only by the user (it holds personal data); returns how many memories were written."""
        path = Path(path).expanduser()
        if path.exists():
            raise MemoryStoreError(f"{path} exists; choose a new file name (nothing is overwritten)")
        data = self.export(include_history)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file, ensure_ascii=False, indent=2)
        return len(data["memories"])

    # --- explore --------------------------------------------------------------------------------------------------------------------------------

    @locked
    def explore(self, entity: str | None = None, *, depth: int = 1, include_history: bool = False, limit: int = 20, scope=None) -> dict | None:
        """No entity: what the memory holds. With one: its memories (oldest first, with history on request) and the entities that appear beside it.
        None when that entity does not exist."""
        active_where, active_params = self._where(scope=scope)
        all_where, all_params = self._where(scope=scope, include_history=True)
        if entity is None:
            def count(column: str, only_active: bool) -> dict[str, int]:
                where, params = (active_where, active_params) if only_active else (all_where, all_params)
                return {r[0]: r[1] for r in self.db.execute(f"SELECT m.{column}, COUNT(*) FROM memories m WHERE {where} GROUP BY m.{column} ORDER BY m.{column}", params)}

            top = self.db.execute(
                f"SELECT e.name, COUNT(*) AS n FROM entities e JOIN memory_entities me ON me.entity_id = e.id JOIN memories m ON m.id = me.memory_id "
                f"WHERE {active_where} GROUP BY e.id ORDER BY n DESC, e.name LIMIT ?", [*active_params, limit]).fetchall()
            return {"counts": {"status": count("status", False), "kind": count("kind", True), "scope": count("scope", True)},
                    "pinned": self.db.execute(f"SELECT COUNT(*) FROM memories m WHERE {active_where} AND m.pinned = 1", active_params).fetchone()[0],
                    "entities": self.db.execute(f"SELECT COUNT(DISTINCT me.entity_id) FROM memory_entities me JOIN memories m ON m.id = me.memory_id WHERE {all_where}", all_params).fetchone()[0], "faded": len(self.faded(scope)),
                    "top_entities": [{"name": r["name"], "memories": r["n"]} for r in top]}
        row = self._find_entity(entity)
        if row is None:
            return None
        where, params = (all_where, all_params) if include_history else (active_where, active_params)
        ids = [r[0] for r in self.db.execute(
            f"SELECT m.id FROM memories m JOIN memory_entities me ON me.memory_id = m.id WHERE me.entity_id = ? AND {where} ORDER BY m.valid_from, m.id LIMIT ?",
            [row["id"], *params, limit])]
        if not ids:
            return None
        seen, frontier, related = {row["id"]}, {row["id"]}, []
        for step in range(1, max(1, depth) + 1):
            if not frontier:
                break
            found = self.db.execute(
                f"SELECT e.id, e.name, COUNT(DISTINCT a.memory_id) AS shared FROM memory_entities a JOIN memories m ON m.id = a.memory_id AND m.status = 'active' "
                f"JOIN memory_entities b ON b.memory_id = a.memory_id JOIN entities e ON e.id = b.entity_id WHERE a.entity_id IN ({','.join('?' * len(frontier))}) AND {active_where} "
                f"GROUP BY e.id ORDER BY shared DESC, e.name", [*frontier, *active_params]).fetchall()
            frontier = set()
            for f in found:
                if f["id"] not in seen:
                    seen.add(f["id"])
                    frontier.add(f["id"])
                    related.append({"name": f["name"], "shared": f["shared"], "depth": step})
        return {"entity": row["name"], "aliases": self._aliases(row["id"]), "memories": self._load(ids), "related": related}
