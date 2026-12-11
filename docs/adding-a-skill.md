# Adding a skill with a CLI or scripts

A **skill** is a folder with a `SKILL.md` that teaches the agent when and how to do something. When the skill needs
code, that code can live in one of two places, and the choice decides where it runs and how it gets its libraries:

| | **A. A CLI capability** (`apps/<name>/`) + a skill | **B. Scripts inside the skill** (`skills/<name>/scripts/`) |
|---|---|---|
| Runs | On the **host**, started by the desktop's supervisor; the agent reaches it through the bridge | **Inside the agent's sandbox**, from a read-only copy of the skill folder |
| Libraries | Anything: its own `package.json` or `pyproject.toml`, installed with `bun install` / `uv sync`, native addons included | Only what the sandbox has, plus packages a script downloads itself at run time (`uv run --script`, Bun auto-install) |
| Tests, typecheck, releases | Yes (`bun test`, `uv run pytest`, release archives, Homebrew) | No; keep scripts small |
| Use it for | Real tools: data processing, numerical work, anything with dependencies or worth testing | Glue: a template filler, a small formatter, a checklist script |

The repository's own skills all use **A**: [`skills/video-editing`](../skills/video-editing/SKILL.md) drives the Bun
CLI in [`apps/ffmpef`](../apps/ffmpef), [`skills/image-processing`](../skills/image-processing/SKILL.md) the one in
[`apps/image-processing`](../apps/image-processing), and [`skills/chart-selection`](../skills/chart-selection/SKILL.md)
the charts CLI in [`apps/charts`](../apps/charts). Prefer it whenever the code needs a library.

```text
apps/
  dates/                          A. a Bun CLI capability
    package.json                     its npm dependencies (+ release block)
    vulcanus-capability.json         how the desktop finds and runs it
    src/index.ts
    test/dates.test.ts
  holidays/                       A. a Python CLI capability
    pyproject.toml                   its PyPI dependencies
    uv.lock
    vulcanus-capability.json
    src/vulcanus_holidays/{__init__,main}.py
    tests/
skills/
  business-dates/                 the skill that teaches the agent to use them
    SKILL.md
    scripts/                         B. optional scripts that run in the sandbox
    references/                      optional longer docs the agent reads on demand
    assets/                          optional templates and data
```

Background: [skills/README.md](../skills/README.md) (skill format, discovery, sandbox mounts),
[adding-a-cli.md](adding-a-cli.md) (the manifest fields in full) and
[adding-an-mcp-server.md](adding-an-mcp-server.md) (when the tool should be an MCP server instead).

---

## A1. A Bun/TypeScript CLI with npm libraries

The example is `vulcanus-dates`, a CLI that counts business days with the [`date-fns`](https://date-fns.org) library.

### 1. Create the project

`apps/dates/package.json`:

```json
{
  "name": "vulcanus-dates",
  "version": "0.1.0",
  "description": "Business-day arithmetic for coding agents as a CLI",
  "type": "module",
  "private": true,
  "bin": { "vulcanus-dates": "./src/index.ts" },
  "scripts": {
    "build": "bun build src/index.ts --outfile dist/index.js --target bun --minify",
    "test": "bun test",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "vulcanus-kit": "workspace:*",
    "zod": "^4.2.0"
  },
  "devDependencies": {
    "@types/bun": "^1.4.5",
    "typescript": "^5.6.0"
  },
  "vulcanus": {
    "release": {
      "desc": "Business-day arithmetic as a CLI",
      "command": "vulcanus-dates",
      "entries": ["src/index.ts"],
      "smoke": { "args": ["list"], "expect": "business_days" }
    }
  }
}
```

Copy `apps/image-processing/tsconfig.json` next to it, then add `"apps/dates"` to `workspaces` in the repository's root
`package.json`. Bun installs every workspace together, and `vulcanus-kit` resolves as `workspace:*`.

### 2. Install its libraries

Add libraries from the app's folder, so they are recorded in **its** `package.json` and the root `bun.lock`:

```bash
cd apps/dates
bun add date-fns             # a runtime dependency
bun add -d @types/some-lib   # a development-only dependency
cd ../.. && bun install      # after pulling, or when someone else added one
```

Commit `package.json` and `bun.lock`, never `node_modules/`. A package with an install script (native addons) must
also be listed in the root `trustedDependencies` (as `sharp` and `onnxruntime-node` are), or Bun skips its script.

### 3. Write the CLI

`apps/dates/src/index.ts`:

```ts
#!/usr/bin/env bun
/** vulcanus-dates <tool> --flags | list | <tool> --help */
import { differenceInBusinessDays, parseISO } from "date-fns";
import { z } from "zod";
import { runCli, type CliTool } from "vulcanus-kit";

const businessDaysArgs = z.object({
  start: z.string().describe("First day, ISO date (2026-01-05)."),
  end: z.string().describe("Last day, ISO date (2026-01-30)."),
});

const businessDays: CliTool<any, any> = {
  name: "business_days",
  description: "Count Monday-to-Friday days between two dates.",
  argsSchema: businessDaysArgs,
  run: (args: z.infer<typeof businessDaysArgs>) => ({
    business_days: differenceInBusinessDays(parseISO(args.end), parseISO(args.start)),
  }),
};

export async function cliMain(argv: string[]): Promise<number> {
  return await runCli("dates", [businessDays], {}, argv);
}

if (import.meta.main) process.exit(await cliMain(process.argv.slice(2)));
```

`runCli` from `vulcanus-kit` gives the contract every Vulcanus CLI shares:
- `list` and `<tool> --help`.
- A flag per schema field, with `start_date` written as `--start-date`, plus `--json` for nested arguments.
- One JSON result on stdout and errors on stderr.
- Exit codes 0 for success, 1 when the tool fails and 2 for invalid arguments.

```bash
bun apps/dates/src/index.ts list
bun apps/dates/src/index.ts business_days --start 2026-01-05 --end 2026-01-30   # {"business_days":19}
```

Add `test/dates.test.ts` that calls `cliMain([...])` or the tool's `run`, then `bun test` and `bunx tsc --noEmit`.

### 4. Register it with the desktop

`apps/dates/vulcanus-capability.json`:

```json
{
  "id": "dates",
  "kind": "cli",
  "name": "Business dates",
  "description": "Business-day arithmetic over ISO dates.",
  "command": "vulcanus-dates",
  "bun": "src/index.ts",
  "overrideEnv": "VULCANUS_DATES_PROJECT"
}
```

The desktop runs `vulcanus-dates` when it is on PATH. Otherwise it runs `bun run apps/dates/dist/index.js` (if built)
or the `bun` entry, from the checkout, so the libraries come from the workspace's `node_modules`. When the user has
no bun, the desktop's bundled one is used.

### 5. How its libraries ship

`bun run build` and the release (`scripts/release/package.ts`, from the `vulcanus.release` block) **bundle**
pure-JavaScript libraries such as `date-fns` into `dist/index.js`, so nothing else is installed for them. Native
addons and packages that read their own files cannot be bundled:
- List them in `external`. Each platform's archive installs them next to the bundle with `bun install --production`
  (see `apps/charts`: `@resvg/resvg-js`, `vega`).
- Use `files` for folders the bundle reads at run time (fonts, templates).
- Use `platforms` when a native library exists only for some platforms.

---

## A2. A Python CLI with PyPI libraries

The example is `vulcanus-holidays`, which lists public holidays with the
[`holidays`](https://pypi.org/project/holidays/) package. Python suits scientific and data libraries (numpy, scipy,
polars, scikit-learn).

### 1. Create the project

`apps/holidays/pyproject.toml`:

```toml
[project]
name = "vulcanus-holidays"
version = "0.1.0"
description = "Public holidays for coding agents as a CLI"
requires-python = ">=3.13"
dependencies = ["mcp-toolkit", "pydantic>=2.14"]

[project.scripts]
vulcanus-holidays = "vulcanus_holidays.main:main"

[tool.uv.sources]
mcp-toolkit = { path = "../../packages/mcp-toolkit", editable = true }

[build-system]
requires = ["uv_build>=0.13.7,<0.14.0"]
build-backend = "uv_build"
```

`mcp-toolkit` is needed with no extras: the base package only needs pydantic and is enough for a CLI. The `[mcp]`
extra is only for MCP servers.

### 2. Install its libraries

Each Python app has its own environment (`apps/holidays/.venv`) and lock (`uv.lock`). Python apps are not a shared
workspace like the Bun apps:

```bash
uv add --project apps/holidays holidays          # a runtime dependency → pyproject.toml + uv.lock
uv add --project apps/holidays --dev pytest      # a development dependency (the dev group)
uv sync --project apps/holidays                  # after pulling, or to rebuild .venv
```

Commit `pyproject.toml` and `uv.lock`, never `.venv/`.

For a library only some users or platforms need, use an extra and name it in the manifest. The desktop passes
`--extra` to `uv run`, and environment markers choose where it applies:

```toml
[project.optional-dependencies]
fast = ["polars>=1.20; platform_machine == 'arm64'"]
```

```json
"extras": ["fast"]
```

### 3. Write the CLI

`apps/holidays/src/vulcanus_holidays/main.py` (with an empty `__init__.py` beside it):

```python
import sys

from mcp_toolkit import Tool, run_cli
from pydantic import BaseModel, Field


class HolidaysArgs(BaseModel):
    country: str = Field(description="ISO 3166 country code, e.g. US, DE, MX.")
    year: int = Field(ge=1900, le=2100, description="Calendar year.")


class HolidaysResult(BaseModel):
    holidays: list[dict[str, str]]


class ListHolidays(Tool[HolidaysArgs, HolidaysResult]):
    name = "list_holidays"
    description = "List the public holidays of a country in a year."

    def run(self, args: HolidaysArgs) -> HolidaysResult:
        import holidays  # heavy imports go inside run, so `list` and `--help` stay instant

        days = holidays.country_holidays(args.country, years=args.year)
        return HolidaysResult(holidays=[{"date": d.isoformat(), "name": n} for d, n in sorted(days.items())])


def main() -> None:
    raise SystemExit(run_cli("holidays", [ListHolidays()], sys.argv[1:]))
```

```bash
uv run --project apps/holidays vulcanus-holidays list
uv run --project apps/holidays vulcanus-holidays list_holidays --country MX --year 2026
```

`run_cli` follows the same contract as the Bun CLIs (`list`, `--help`, flags from the pydantic model, JSON on stdout,
exit codes 0/1/2). Add tests under `tests/` and run `uv run --project apps/holidays pytest`.

### 4. Register it with the desktop

`apps/holidays/vulcanus-capability.json`:

```json
{
  "id": "holidays",
  "kind": "cli",
  "name": "Public holidays",
  "description": "Public holidays by country and year.",
  "command": "vulcanus-holidays",
  "overrideEnv": "VULCANUS_HOLIDAYS_PROJECT"
}
```

Because the project has a `pyproject.toml`, the desktop runs it as `uv run --project <checkout>/apps/holidays
vulcanus-holidays`. It runs on the host, so uv installs or updates the dependencies from `uv.lock` on first use; the
user installs nothing by hand.

### 5. How its libraries ship

The desktop build bundles manifests, not Python environments. To use the CLI without a checkout, install it with its
libraries as a uv tool (it then resolves on PATH):

```bash
uv tool install --with ./packages/mcp-toolkit ./apps/holidays
```

---

## A3. Other languages

The bridge only passes argv, stdio and the exit code, so any executable works: a Go or Rust binary on PATH, or an
interpreter plus a script through the manifest's `args` (relative paths resolve against the project). Its libraries
are whatever that toolchain installs at build time. See [adding-a-cli.md §5](adding-a-cli.md#5-other-languages-typescriptbun-node-go).

---

## Write the skill

`skills/business-dates/SKILL.md`:

```markdown
---
name: business-dates
description: Count business days and look up public holidays with the Vulcanus dates and holidays CLIs instead of calculating calendars by hand. Use for deadlines in working days, SLAs, payroll periods and "is this a holiday in <country>?".
---

# Business dates

Use the `dates` and `holidays` CLIs through the shell. In Vulcanus, use the exact invocation prefix for each from
the app's CLI capability note (it may be `bun run .../apps/dates/src/index.ts` or
`uv run --project .../apps/holidays vulcanus-holidays` rather than a bare command). Start with `<cli> list`, then
`<cli> <tool> --help`.

| Question | Command |
|---|---|
| Working days between two dates | `dates business_days --start 2026-01-05 --end 2026-01-30` |
| Public holidays of a country | `holidays list_holidays --country MX --year 2026` |

Each command prints one JSON result; errors go to stderr (exit 1 bad data, 2 bad arguments). Subtract the holidays
that fall on weekdays when the user asks for working days in a specific country, and say which country and year you
assumed. If a CLI is unavailable or disabled, say so before computing anything yourself.
```

Rules (checked by the desktop; an invalid skill shows as unavailable):
- `name` matches the folder: 1–64 lowercase ASCII letters, digits or single hyphens.
- `description` is non-empty and at most 1024 bytes. It is all the agent sees before opening the skill, so say
  **what** the skill does and **when** to use it.
- At most 2048 files and 64 MiB per skill. No symlinks.

Writing the body:
- Point at the CLI's own `list`/`--help` instead of copying every flag; help never goes stale.
- Never hard-code an install path. The desktop gives each turn the exact invocation prefix of every enabled CLI;
  `dates ...` in a skill means that prefix plus the arguments.
- Say where inputs go (files in the working folder), what comes back, how to report it, and what to do when the CLI
  is missing.

The skill appears in **Capabilities and skills** on the next turn; no restart is needed. Its enable switch is
independent of the CLI's.

---

## B. Scripts inside the skill

For small glue, ship the code in the skill folder and tell the agent to run it, with a path relative to `SKILL.md`:

```markdown
To fill the report template, run `python scripts/fill_report.py data.csv report.md` from this skill's folder
(resolve `scripts/` relative to this SKILL.md) and write the output to the working folder.
```

These scripts run **inside the sandbox**, with the agent's permissions:
- **The skill folder is a read-only copy.** Write outputs to the working folder or `/tmp`, never next to the script.
  Executable bits are kept.
- **`python`** is the sandbox's CPython 3.13 with only NumPy, pandas, python-dateutil and six. It is read-only and
  has no pip, so `pip install` cannot work.
- **`sh` and the usual commands** (`ls`, `grep`, `sed`, …) are available.
- **`bun`, `node`, `uv` and `git`** are available read-only when they are on the user's login PATH. Check before
  relying on them.
- **Internet** is available. Each harness has a private, writable HOME, used for caches.

So a script **cannot carry installed libraries**: a `node_modules/` or `.venv/` would break the 2048-file and
no-symlink limits, and the folder is read-only anyway. When it needs a library, choose one of these:

1. **Python, with dependencies declared in the script ([PEP 723](https://peps.python.org/pep-0723/)) and
   `uv run --script`.** uv installs them into the private HOME's cache on the first run (internet needed), and later
   runs reuse it. It uses the sandbox's Python 3.13 (it never downloads another), so `requires-python` must accept
   3.13. Pin versions:

   ```python
   # /// script
   # requires-python = ">=3.12"
   # dependencies = ["humanize==4.12.3"]
   # ///
   import sys

   import humanize

   print(humanize.naturalsize(int(sys.argv[1])))
   ```

   Run it with `uv run --script scripts/size.py 123456789`.

2. **Bun, with auto-install.** With no `node_modules` around, Bun downloads imported packages into the private
   HOME's cache on first use. Pin versions in the import itself:

   ```ts
   import { format } from "date-fns@4.1.0";
   console.log(format(new Date(), "yyyy-MM-dd"));
   ```

   Run it with `bun scripts/today.ts`. Do not ship a `package.json` or `node_modules` with the skill.

Both were tested inside the real macOS sandbox. Linux gives uv and Bun the same private HOME, cache and internet
access, but they were not run there. Both depend on `uv`/`bun` being installed and on internet access at first use,
and every harness keeps its own cache. When a script grows beyond glue, or several skills need the same code, move it
into a CLI capability (path A): dependencies installed ahead of time, tests, and no first-run download.

---

## Installed apps

- **Skills** in `skills/` are bundled when the desktop is built. To add one to an installed app without rebuilding,
  put the folder in the app's data folder under `skills/` (the settings dialog lists the discovery folders), or use
  **Import folder** in **Capabilities and skills**.
- **Bun CLIs** with a `vulcanus.release` block are published as per-platform archives and in the Homebrew tap by the
  release workflow (`scripts/release/`), and found on PATH as `vulcanus-<name>`.
- **Python CLIs** are installed with `uv tool install` (above).
- **Manifests** for capabilities the build doesn't know about can be dropped into the data folder under
  `capabilities/<id>.json`.

## Checklist

- [ ] The CLI follows the contract: `list`, `--help`, JSON on stdout, errors on stderr, exit codes 0/1/2.
- [ ] Libraries are recorded: `package.json` + `bun.lock` (Bun), or `pyproject.toml` + `uv.lock` (Python).
      Nothing installed is committed.
- [ ] Tests pass: `bun test` and `bunx tsc --noEmit`, or `uv run pytest`.
- [ ] `vulcanus-capability.json` is in the app folder. Bun apps are added to the root `workspaces` and have a `bun`
      entry.
- [ ] `skills/<name>/SKILL.md` has a valid `name` and a description saying what and when, and it refers to the CLI
      by name, not by path.
- [ ] In the desktop, **Capabilities and skills** lists the CLI (labelled **CLI**) and the skill as available. A real
      request makes the agent use the command.
- [ ] Docs: the app's README, plus the repository README's table of apps.
