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

- **Tools, not tokens.** An agent that loads fifty tool descriptions up front wastes its context before it starts.
  Vulcanus begins with nine tools. The agent calls `search_tools` with what it wants to do and the matching tools
  appear. The workshop can grow without the agent getting slower or more confused.
- **One workshop for every harness.** It's a standard MCP server, so the same tools and the same memory work in
  Claude Code, Codex, OpenCode, or any other client that speaks MCP. Switch agents without losing your tools.
- **Bring your own tools.** Vulcanus can sit in front of *other* MCP servers and fold them into the same
  searchable toolbox, so a dozen servers don't flood the agent's context:

  ```jsonc
  // servers.json, in the usual format (this server is just an example)
  { "mcpServers": { "notes": { "command": "npx", "args": ["-y", "some-notes-mcp"] } } }
  ```

  ```bash
  claude mcp add vulcanus --scope user -- uvx --from "$PWD/apps/mcp" vulcanus --config /path/to/servers.json
  ```

  The other server's tools show up in `search_tools` as `notes__<tool>` and run through `call_tool`.
- **Everything local.** The models run on your machine and are downloaded once from Hugging Face. Your recordings,
  photos and documents don't go to a service to be processed.

## The desktop app: a workshop around your agents

The MCP works fine on its own. The desktop app adds the part that's hard to do in a terminal: **seeing the work**.
It doesn't replace your agents. It sits on top of the Claude Code, Codex and OpenCode CLIs you already have installed,
with your accounts, and attaches the Vulcanus MCP to every message.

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

- **See results where they're made.** Images show, audio plays, PDFs are readable, text and code are highlighted, and
  folders open, all without leaving the window.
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
   claude  ·  codex  ·  opencode  ──── MCP (stdio) ──►  Vulcanus MCP
   (your installed CLIs, your logins)                   (local models + memory)
```

The MCP is handed to each agent **for that run only**. Nothing is written to your own Claude, Codex or OpenCode
configuration. Tool use is **auto-approved** inside the folder you choose, so pick folders accordingly.

| In this repository | What it is | Stack |
|---|---|---|
| [`apps/mcp`](apps/mcp) | The **MCP server**: the models, the gateway and the memory | Python 3.13, [uv](https://docs.astral.sh/uv/) |
| [`apps/desktop`](apps/desktop) | The **desktop app** on top of your agents | [Electrobun](https://electrobun.dev), React, Tailwind, shadcn/ui |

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
claude mcp add vulcanus --scope user -- uvx --from "$PWD/apps/mcp" vulcanus
claude mcp list
```

`--scope user` makes it available in every project. Leave it out to add it to the current project only.

**Codex**

```bash
codex mcp add vulcanus -- uvx --from "$PWD/apps/mcp" vulcanus
codex mcp list
```

**OpenCode**

```bash
opencode mcp add vulcanus --global -- uvx --from "$PWD/apps/mcp" vulcanus
opencode mcp list
```

`--global` writes to your global OpenCode config. Without it the server is added to the current project.

**Any other MCP client** (Cursor, Windsurf, Zed, ...): add this to its MCP configuration file.

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "uvx",
      "args": ["--from", "/absolute/path/to/vulcanus/apps/mcp", "vulcanus"]
    }
  }
}
```

### 3. Check it works

Start your agent and ask it something like *"use search_tools to find a tool that transcribes audio"*. It should list
`transcribe_audio` and friends. Then ask it to transcribe a file; the first run downloads the speech model.

### Other ways to install the server

- **Install once instead of using `uvx`.** This puts a `vulcanus` command on your PATH, which also lets the desktop
  app find the server wherever it is installed:

  ```bash
  uv tool install ./apps/mcp
  claude mcp add vulcanus --scope user -- vulcanus      # or: codex mcp add vulcanus -- vulcanus
  ```

  Update later with `uv tool install --reinstall ./apps/mcp`.

- **Straight from GitHub, no clone.** Works once the repository is pushed, because the server lives in a
  subdirectory:

  ```bash
  claude mcp add vulcanus --scope user -- \
    uvx --from "git+https://github.com/<your-user>/vulcanus#subdirectory=apps/mcp" vulcanus
  ```

- **Options.** Anything after `vulcanus` is passed to the server, for example `--auto-sweep` or `--memory-db`.
  The full list is in [apps/mcp/README.md](apps/mcp/README.md#options).

Memory is stored in `~/.local/share/vulcanus/memory.db`, shared by every project. Change it with `--memory-db` or the
`VULCANUS_MEMORY_DB` environment variable.

## Install the desktop app

**Platform.** Linux x86_64 is what it is built and tested on (Arch with Hyprland). macOS and Windows are not tested.

**You need**

- At least one agent CLI, installed and signed in: [Claude Code](https://docs.claude.com/en/docs/claude-code),
  [Codex](https://github.com/openai/codex) (`codex login`) or [OpenCode](https://opencode.ai) (`opencode auth login`).
  The model dropdown lists whichever are present.
- [uv](https://docs.astral.sh/uv/getting-started/installation/), so the app can start the MCP.
- The webview libraries Electrobun uses:

  ```bash
  sudo pacman -S gtk3 webkit2gtk-4.1 libayatana-appindicator librsvg                    # Arch
  sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 librsvg2-2  # Debian, Ubuntu
  ```

- Optional, for the features that need them:
  - `gst-plugins-good` (Arch) or `gstreamer1.0-plugins-good` (Debian): **audio and video playback in the app.**
    Without it, audio and video cards say "playback unavailable" and offer your system player.
  - `zip`, `unzip` and `bsdtar` (`libarchive-tools` on Debian): compress and extract in the board.

### Option A: build an installer and install it

```bash
# 1. The Hutch CLI, the build tool Electrobun uses (official installer; restart the terminal afterwards)
curl -fsSL https://hutch.blackboard.sh/hutch/install.sh | sh

# 2. The MCP, so the installed app can find it on your PATH
uv tool install ./apps/mcp

# 3. Build the app
cd apps/desktop
hutch install
hutch run build

# 4. Install it
tar xzf artifacts/linux-x64-Vulcanus-Setup.tar.gz
./installer
```

The installer extracts the app to `~/.local/share/` and creates a desktop shortcut. The build is unsigned and has no
auto-update; to update, build and install again.

### Option B: run it from the repository

Best while developing. The app finds the MCP in `apps/mcp` by itself.

```bash
curl -fsSL https://hutch.blackboard.sh/hutch/install.sh | sh     # once
cd apps/mcp && uv sync && cd ../desktop
hutch install
hutch run dev:hmr          # dev with hot reload (use `hutch run dev` without it)
```

### First run

1. **Choose folder** in the board's toolbar. This is where the agent works and what the board shows.
2. Pick a model in the dropdown under the message box. It is sectioned by agent; choosing a model from a different
   agent starts a new chat.
3. Ask for something. Files the agent creates drop onto the board, marked NEW.

The folder board works like a file explorer: click to select, double-click to open (images, audio, PDF, text and
video preview in place), drag onto a folder to move, right-click for rename, cut, copy, paste, compress, extract and
move to trash. Files go to the system trash, and nothing is ever overwritten.

## Troubleshooting

| You see | Cause and fix |
|---|---|
| **MCP off** badge in the header | The app couldn't start the server. It needs `uv`, and either this repository (`apps/mcp` next to `apps/desktop`), the `VULCANUS_MCP_DIR` variable pointing at a checkout of `apps/mcp`, or a `vulcanus` command on your PATH (`uv tool install ./apps/mcp`). |
| "Couldn't load models. Retry" for an agent | That agent isn't installed or isn't signed in. Run `claude`, `codex login` or `opencode auth login` once in a terminal, then retry. |
| Audio or video says "playback unavailable" | WebKitGTK lacks GStreamer's `autoaudiosink`. Install `gst-plugins-good` (see above). |
| First use of a tool is slow | The model is downloading. It is cached afterwards (Hugging Face cache, `~/.cache/huggingface`). |
| `hutch: command not found` | Restart the terminal after installing Hutch, or add `~/.hutch/bin` to your PATH. |

## Develop

```bash
# MCP
cd apps/mcp
uv sync
uv run pytest

# Desktop
cd apps/desktop
hutch run typecheck        # both TypeScript configs
bun test src               # file operations and the file server's path safety
```

**Previewing the UI in a plain browser.** `hutch run hmr` serves the webview on `http://localhost:5173`. Outside
Electrobun it uses an in-memory mock (`src/mainview/dev/mock-bridge.ts`: fake agents and models, a fake folder with
audio, PDFs and images, a scripted agent turn, working file operations). The mock is dev-only and is never part of a
build.

**Adding shadcn components** (from `apps/desktop`; `@/` points at `src/mainview`):

```bash
npx shadcn@latest add card
rm -f package-lock.json && hutch install     # shadcn installs with npm; re-sync hutch.lock
```

## Repository layout

```
apps/
  mcp/        Python package `vulcanus`: models, MCP server, memory (uv project)
  desktop/    Electrobun app
    src/bun/        main process: agent adapters (claude, codex, opencode), file operations, file server
    src/mainview/   webview: chat, folder board, viewers
    src/shared/     types shared by both sides
PRODUCT.md    who the app is for and what it must do
DESIGN.md     the visual system (slate, paper and ink; torn-paper clippings)
```

The background statue was generated with Codex from the reference in `.impeccable/references/`.

## Status

Early and moving fast. No license has been chosen yet.
