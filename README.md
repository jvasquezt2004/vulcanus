<p align="center">
  <img src="docs/screenshots/forge.webp" alt="A marble bust of Vulcan, god of the forge, cut out like torn paper with a hammer, tongs and anvil sketched in ink" width="720">
</p>

<h1 align="center">Vulcanus</h1>

<p align="center"><em>A forger needs the right tools for the job.</em></p>

Vulcan was the Roman god of the forge: the smith who made the gods' weapons, armor and tools. **Vulcanus is the forge
for your AI agent.**

Coding agents like Claude Code, Codex and OpenCode are remarkable at code, but most of the work people need done
isn't code. It's a folder of interviews that needs transcribing, a photo dump full of near-duplicates, a document
that can't be shared until the names are gone, a talk that should become three short clips. Vulcanus gives **any AI
harness** a workshop of ready-made tools for that kind of work, runs the models **on your machine**, and gives you a
desktop app where you can watch the work take shape.

<p align="center">
  <img src="docs/screenshots/hero.webp" alt="Vulcanus Desktop: a chat on the left where the agent transcribes a recording using the Vulcanus MCP, and on the right a board of the working folder where the new transcript has just landed, marked NEW" width="900">
</p>

## What your agent can do with it

| Ask for | The forge provides |
|---|---|
| "Transcribe these interviews and tell me who said what" | `transcribe_audio`, `get_word_timestamps`, `identify_speakers` |
| "What language is this recording? Are the ums and ahs worth cutting?" | `detect_language`, `find_filler_sounds` |
| "Cut the best moments out of this talk" | `create_video_clips` |
| "Take the names, phone numbers and addresses out before I share this" | `redact_personal_data`, `restore_personal_data` |
| "Find the duplicates in this photo dump, keep the best, crop it for a banner" | `find_duplicate_photos`, `analyze_photo`, `suggest_photo_crop`, `check_image_safety` |
| "Flag the abusive messages, and tell me what each channel is about" | `detect_toxic_content`, `classify_topics`, `summarize_channel_topics` |
| "Remember how I like my reports, and what we decided last week" | `memory_remember`, `memory_recall`, and five more: long-term memory shared by every project |

Seventeen model tools and a memory, with more to come. Every model and its limits is listed in
[apps/mcp/docs](apps/mcp/docs/README.md).

## Why a forge and not a pile of tools

- **Tools, not tokens.** Vulcanus starts with two gateway tools. `search_tools` finds matching model tools;
  the agent runs them through `call_tool` or, on supported older MCP clients, directly after discovery.
  The separate memory server exposes its seven tools directly.
- **One workshop for every harness.** Both are standard MCP servers, so the same tools and memory work in
  Claude Code, Codex, OpenCode, or any other MCP client.
- **Bring your own tools.** Vulcanus can sit in front of *other* MCP servers and fold them into the same
  searchable toolbox, so a dozen servers don't flood the agent's context:

  ```jsonc
  // servers.json, in the usual format (this server is just an example)
  { "mcpServers": { "notes": { "command": "npx", "args": ["-y", "some-notes-mcp"] } } }
  ```

  ```bash
  claude mcp add vulcanus --scope user -- uv run --project "$PWD/apps/mcp" vulcanus --config /path/to/servers.json
  ```

  The other server's tools show up in `search_tools` as `notes__<tool>` and run through `call_tool`.

  To use the searchable gateway without the Vulcanus model tools, run the shared toolkit's standalone server:

  ```bash
  uv run --project "$PWD/packages/mcp-toolkit" mcp-gateway --config /path/to/servers.json
  ```

  The gateway also discovers hidden tools from downstream servers built with the toolkit. Keep the memory MCP
  connected separately if its tools and protocol should remain directly available.
- **Everything local.** The models run on your machine and are downloaded once from Hugging Face. Your recordings,
  photos and documents don't go to a service to be processed.

## The desktop app: a workshop around your agents

The MCP works fine on its own. The desktop app adds the part that's hard to do in a terminal: **seeing the work**.
It doesn't replace your agents. It sits on top of the Claude Code, Codex and OpenCode CLIs you already have installed,
with your accounts, and attaches enabled capabilities to agent turns.

<table>
<tr>
<td width="38%" valign="top">
<img src="docs/screenshots/models.webp" alt="The model dropdown, sectioned by agent: Claude Code, Codex and OpenCode, each listing the models it reports">
<p><b>One dropdown, every harness.</b> Models and effort levels are asked of each CLI live, never hardcoded, so you
always see what is really available. Pick a model from another agent and a fresh chat begins.</p>
</td>
<td width="62%" valign="top">
<img src="docs/screenshots/menu.webp" alt="The folder board with a right-click menu offering open, cut, copy, rename, move to, compress, copy path and move to trash">
<p><b>A board of the folder the agent is working in.</b> Files appear as paper clippings the moment the agent
creates them, marked NEW. Click to select, double-click to open, drag onto a folder to move, right-click for the rest.</p>
</td>
</tr>
</table>

- **See results where they're made.** Images show, audio plays, PDFs are readable, and folders open without leaving
  the window. Plain-text transcripts wrap naturally across the viewer; source-code previews keep syntax highlighting.
- **Work like in a file explorer.** Create files with any extension, create folders, rename, cut, copy, paste, move by
  dragging, compress to zip, extract archives. Deleted files go to the system trash, and nothing is ever overwritten.
- **Honest about the machinery.** The header shows that the MCP is attached and that tool use is auto-approved
  inside the folder you chose.

<p align="center">
  <img src="docs/screenshots/viewer.webp" alt="A PDF open inside the board's panel" width="48%">
  <img src="docs/screenshots/dark.webp" alt="The same app in dark mode" width="48%">
</p>

## How it fits together

```
 ┌────────────────────────── Vulcanus Desktop ──────────────────────────┐
 │  Chat                                   Folder board                 │
 │  one model dropdown, sectioned by       the working folder as paper  │
 │  harness (models asked of each CLI)     clippings, live while the    │
 │                                         agent works                  │
 └───────────┬───────────────────────────────────────────▲──────────────┘
             │ spawns, per message                       │ files appear,
             ▼                                           │ play / read / open
   claude  ·  codex  ·  opencode  ──── MCP (stdio) ──►  mcp-gateway ──► enabled non-memory MCPs
   (your installed CLIs, your logins)                  └►  Memory MCP (direct)
```

Enabled, available non-memory capabilities are routed through one internal `mcp-gateway --mode proxy`.
The model calls `search_tools` with the request, receives matching tool schemas, then executes through `call_tool`.
Downstream processes still start for catalog discovery: this is not automatic prompt-based preselection or lazy server startup.
Enabled memory (capability ID `memory`) stays direct, preserving its seven tools, instructions, `memory_protocol` prompt,
and existing startup context. Disabled capabilities are not connected, including memory when disabled.

This configuration is supplied **for that run only**; nothing is written to your own Claude, Codex or OpenCode
configuration. Generated downstream configs are private temporary files outside the workspace.
Codex restarts when the logical capability configuration changes, not each turn or because a new temporary filename is generated.
Tool use is **auto-approved** inside the folder you choose, so pick folders accordingly.

| In this repository | What it is | Stack |
|---|---|---|
| [`apps/mcp`](apps/mcp) | Model tools and searchable MCP gateway | Python 3.13, [uv](https://docs.astral.sh/uv/) |
| [`apps/memory-mcp`](apps/memory-mcp) | Long-term memory MCP server | Python 3.13, uv |
| [`packages/vulcanus-redact`](packages/vulcanus-redact) | Redaction model shared by both servers | Python 3.13, uv |
| [`packages/mcp-toolkit`](packages/mcp-toolkit) | Reusable MCP tool framework and standalone searchable gateway | Python 3.13, uv |
| [`apps/vulcanus-ui`](apps/vulcanus-ui) | Desktop app | [Tauri 2](https://v2.tauri.app), Rust, React, Tailwind, shadcn/ui |

## Install the MCP only

Use this to add the Vulcanus tools to Claude Code, Codex, OpenCode or any other MCP client, without the desktop app.

**You need:** [uv](https://docs.astral.sh/uv/getting-started/installation/) (it fetches Python 3.13 for you).
Optional: `ffmpeg` for M4A, MP4 and other video or non-WAV audio input.

Models are downloaded **on first use** from Hugging Face and cached (1 MB to about 640 MB each; see
[the model list](apps/mcp/docs/README.md)). The first call to a tool is therefore slower than the rest.

### 1. Get the code

```bash
git clone https://github.com/<your-user>/vulcanus.git     # replace with this repository's URL
cd vulcanus
```

### 2. Add it to your agent

Run **one** of these from the repository root. `$PWD` is expanded when you run the command, so the stored path is
absolute.

**Claude Code**

```bash
claude mcp add vulcanus --scope user -- uv run --project "$PWD/apps/mcp" vulcanus
claude mcp add memory --scope user -- uv run --project "$PWD/apps/memory-mcp" memory-mcp
claude mcp list
```

`--scope user` makes it available in every project. Leave it out to add it to the current project only.

**Codex**

```bash
codex mcp add vulcanus -- uv run --project "$PWD/apps/mcp" vulcanus
codex mcp add memory -- uv run --project "$PWD/apps/memory-mcp" memory-mcp
codex mcp list
```

**OpenCode**

```bash
opencode mcp add vulcanus --global -- uv run --project "$PWD/apps/mcp" vulcanus
opencode mcp add memory --global -- uv run --project "$PWD/apps/memory-mcp" memory-mcp
opencode mcp list
```

`--global` writes to your global OpenCode config. Without it the server is added to the current project.

**Any other MCP client** (Cursor, Windsurf, Zed, ...): add this to its MCP configuration file.

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/mcp", "vulcanus"]
    },
    "memory": {
      "command": "uv",
      "args": ["run", "--project", "/absolute/path/to/vulcanus/apps/memory-mcp", "memory-mcp"]
    }
  }
}
```

### 3. Check it works

Start your agent and ask it something like *"use search_tools to find a tool that transcribes audio"*. It should list
`transcribe_audio` and friends. Then ask it to transcribe a file; the first run downloads the speech model.

### Server options

Pass options after each server's command. The gateway options are in
[apps/mcp/README.md](apps/mcp/README.md#options); memory options, including `--auto-sweep` and `--memory-db`,
are in [apps/memory-mcp/README.md](apps/memory-mcp/README.md).

To install the commands on `PATH` instead, from the repository root:

```bash
uv tool install --with ./packages/vulcanus-redact --with ./packages/mcp-toolkit ./apps/mcp
uv tool install --with ./packages/vulcanus-redact ./apps/memory-mcp
```

Each command installs its shared local packages along with the server.

Memory is stored in `~/.local/share/vulcanus/memory.db`, shared by every project. Change it with `--memory-db` or the
`VULCANUS_MEMORY_DB` environment variable.

The desktop passes its selected folder to the memory server and loads bounded global and project context when a
new chat starts. Outside the desktop, configure `memory-mcp --project /absolute/path/to/project` for each project;
without that option the server does not infer the project from its own working directory. See the
[memory MCP guide](apps/memory-mcp/README.md) for scope overrides and startup context.

## Run the desktop app

`apps/vulcanus-ui` is the Rust/Tauri 2 desktop app with React chat, folder board,
viewers, and visual design. It has no Bun backend or sidecar; Bun is only the frontend build tool.
The Python MCP servers remain separate. Linux x86_64 is the verification target.

Install [Rust](https://rustup.rs/) (1.90 or newer), [Bun](https://bun.sh/), at least one signed-in
agent CLI, and `uv`. Install the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/):

```bash
# Arch
sudo pacman -S --needed base-devel webkit2gtk-4.1 librsvg patchelf
# Debian / Ubuntu
sudo apt install build-essential libwebkit2gtk-4.1-dev libgtk-3-dev libssl-dev librsvg2-dev patchelf
```

Development runs and standalone binaries use the system's GStreamer plugins for playback.
Install these before running locally or building an AppImage (its codecs are copied from the build system):

```bash
# Arch
sudo pacman -S --needed gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav
# Debian / Ubuntu
sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav
```

ZIP and tar-family archives work natively, including LZMA/Deflate64 ZIP entries and GNU sparse TAR files.
Sparse holes are preserved without allocating the file's full logical size. Extraction remains path-bounded
and never overwrites existing entries. Extracting 7z/RAR requires `bsdtar` (`libarchive-tools` on Debian).

```bash
# From the repository root
uv sync --project packages/mcp-toolkit
uv sync --project apps/mcp
uv sync --project apps/memory-mcp
cd apps/vulcanus-ui
bun install
bun run dev
```

Build Linux installers with `bun run build`, or select one format with `bun run build --bundles deb`.
Outputs are under `src-tauri/target/release/bundle/`. Builds are unsigned; no automatic updater is configured.
On Arch, point the AppImage bundler at GStreamer's helper directory:
`GSTREAMER_HELPERS_DIR=/usr/lib/gstreamer-1.0 bun run build`.

The `.deb` and Fedora `.rpm` declare GStreamer codec dependencies; install them using `apt` or `dnf`
(not just `dpkg -i` or `rpm -i`) so dependencies are installed too:

```bash
sudo apt install "./src-tauri/target/release/bundle/deb/Vulcanus UI_0.1.0_amd64.deb"
# Fedora
sudo dnf install "./src-tauri/target/release/bundle/rpm/Vulcanus UI-0.1.0-1.x86_64.rpm"
```

Fedora's H.264 dependency uses the [fedora-cisco-openh264 repository](https://fedoraproject.org/wiki/OpenH264),
enabled by default on Fedora; it must remain available during installation.
AppImages bundle the build system's media framework and installed codecs rather than installing system plugins.
Codec availability still depends on that build system and the distribution's codec policies; no format is universally guaranteed.

Packaged apps discover separately installed MCP commands on PATH:

```bash
uv tool install ./packages/mcp-toolkit
uv tool install --with ./packages/vulcanus-redact --with ./packages/mcp-toolkit ./apps/mcp
uv tool install --with ./packages/vulcanus-redact ./apps/memory-mcp
```

Run these three installation commands from the repository root. The separate toolkit installation puts
`mcp-gateway` on the login `PATH`: installing it only as a dependency with `--with` does not guarantee its
console script is linked. In a checkout, the desktop instead runs
`uv run --project <repo>/packages/mcp-toolkit mcp-gateway`. No router capability manifest or extra flag is needed.

**Existing data.** On first launch, the app snapshots the most recently modified legacy profile under
`$XDG_DATA_HOME/dev.vulcanus.desktop/` (normally `~/.local/share/dev.vulcanus.desktop/`) into its own
`dev.vulcanus.ui` data directory. Settings, chat transcripts, agent session IDs, and user capability manifests
are retained. SQLite backup includes uncheckpointed WAL data. Existing Tauri files are never replaced; the
original profile is left intact. An import marker prevents subsequent re-imports. Malformed optional legacy
JSON is skipped with a warning. Changes to the legacy profile after import are not synchronized.

### First run

1. **Choose folder** in the board's toolbar. This is where the agent works and what the board shows.
2. Pick a model in the dropdown under the message box. It is sectioned by agent; choosing a model from a different
   agent starts a new chat.
3. Ask for something. Files the agent creates drop onto the board, marked NEW.
4. Open **Capability settings** in the chat header to enable or disable discovered capabilities. Changes apply on the
   next turn; changing them starts a new Codex session without the previous conversation context.

The switches control capabilities discovered by the desktop, not arbitrary MCP servers configured in each harness.
Claude Code runs with a strict desktop MCP configuration, so externally configured Claude MCPs are not attached.

The folder board works like a file explorer: click to select, double-click to open (images, audio, PDF, text and
video preview in place), drag onto a folder to move, right-click for rename, cut, copy, paste, compress, extract and
move to trash. Files go to the system trash, and nothing is ever overwritten.

## Troubleshooting

| You see | Cause and fix |
|---|---|
| A capability says **Unavailable** | Install its command on PATH, or install `uv` and point its documented override environment variable at its project directory. Use **Refresh** in Capability settings after installing it. |
| "Couldn't load models. Retry" for an agent | That agent isn't installed or isn't signed in. Run `claude`, `codex login` or `opencode auth login` once in a terminal, then retry. |
| Audio or video says "playback unavailable", or a particular format won't play | Install the GStreamer plugin sets listed above for development/direct binaries, then restart the app. For `.deb`/Fedora `.rpm`, install via `apt`/`dnf` so codec dependencies resolve. For AppImage, rebuild with the needed codecs installed on the build system. |
| First use of a tool is slow | The model is downloading. It is cached afterwards (Hugging Face cache, `~/.cache/huggingface`). |

## Develop

To add a tool or create another MCP project, follow the [MCP development guide](docs/adding-an-mcp-server.md).

```bash
# MCP
cd apps/mcp
uv sync
uv run pytest

# Memory MCP
cd ../memory-mcp
uv sync
uv run pytest

# Rust desktop
cd ../vulcanus-ui
bun run typecheck
bun run test              # Rust protocol, persistence, filesystem, and streaming boundaries
```

**Previewing the UI in a plain browser.** From `apps/vulcanus-ui`, `bun run dev:web` serves
`http://127.0.0.1:5174`. Outside Tauri it uses the explicitly synthetic in-memory preview in
`src/mainview/dev/mock-bridge.ts`. Production builds exclude that preview.

**Adding shadcn components** (from `apps/vulcanus-ui`; `@/` points at `src/mainview`):

```bash
npx shadcn@latest add card
bun install
```

## Repository layout

```
apps/
  mcp/        Python package `vulcanus`: models and MCP gateway (uv project)
  memory-mcp/ Independent long-term memory MCP (uv project)
  vulcanus-ui/ Rust/Tauri desktop app
    src-tauri/      native host, agent adapters, SQLite, filesystem, file server
    src/mainview/   React chat, folder board, viewers
    src/shared/     frontend request/event contracts
packages/
  mcp-toolkit/    Shared tool framework and standalone MCP gateway
  vulcanus-redact/ Shared redaction model
PRODUCT.md    who the app is for and what it must do
DESIGN.md     the visual system (slate, paper and ink; torn-paper clippings)
```

The background statue was generated with Codex from the reference in `.impeccable/references/`.

## Status

Early and moving fast. No license has been chosen yet.
