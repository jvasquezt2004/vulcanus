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
| "This call was recorded in a coffee shop. Make it sound like a studio" | `enhance_speech` |
| "Cut this interview down, add karaoke captions and export a Reel" | `ffmpef`: `--cut`, `--caption --karaoke`, `--export --preset reels` (the video-editing skill routes the whole chain) |
| "Take the names, phone numbers and addresses out before I share this" | `redact_personal_data`, `restore_personal_data` |
| "Find the duplicates in this photo dump, keep the best, crop it for a banner" | `find_duplicate_photos`, `analyze_photo`, `suggest_photo_crop`, `check_image_safety` |
| "Flag the abusive messages, and tell me what each channel is about" | `detect_toxic_content`, `classify_topics`, `summarize_channel_topics` |
| "What's the cheapest route through these depots? Which tasks are on the critical path?" | `algo`: `shortest_path`, `schedule_tasks`, `assign`, `max_flow`, ... |
| "Is this A/B difference significant? Plan production to maximize profit" | `math`: `statistical_test`, `linear_regression`, `optimize_linear_program`, ... |
| "Profile this CSV, train a churn model and tell me how good it is" | `ml`: `profile_dataset`, `train_model`, `evaluate_predictions`, ... |
| "Remember how I like my reports, and what we decided last week" | `memory_remember`, `memory_recall`, and five more: long-term memory shared by every project |

Seventeen model tools, three CLIs of exact algorithms, math and tabular ML, a video and audio editing CLI, and a memory. The model tools run Desert Ant Labs' models through
their JavaScript SDK; every model, its size and its limits is listed in [apps/models](apps/models/README.md).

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
  claude mcp add tools --scope user -- bun run "$PWD/apps/gateway/src/index.ts" --config /path/to/servers.json
  ```

  The other server's tools show up in `search_tools` as `notes__<tool>` and run through `call_tool`. List the
  Vulcanus model server in the same file to search both (see [Install the MCP only](#install-the-mcp-only)).
  The Python toolkit's `mcp-gateway` takes the same config:

  ```bash
  uv run --project "$PWD/packages/mcp-toolkit" --extra mcp --extra gateway mcp-gateway --config /path/to/servers.json
  ```

  The gateway also discovers hidden tools from downstream servers built with the toolkit. Keep the memory MCP
  connected separately if its tools and protocol should remain directly available.
- **Everything local.** The models run on your machine and are downloaded once from Hugging Face. Your recordings,
  photos and documents don't go to a service to be processed.

## The desktop app: a workshop around your agents

The MCP works fine on its own. The desktop app adds the part that's hard to do in a terminal: **seeing the work**.
It doesn't replace your agents. It uses the Claude Code, Codex and OpenCode (2.4 or newer) CLIs you already have installed,
with separate private logins on Linux, and attaches enabled capabilities to agent turns.

<table>
<tr>
<td width="38%" valign="top">
<img src="docs/screenshots/models.webp" alt="The model dropdown, sectioned by agent: Claude Code and Codex listing the models they report, and OpenCode grouping its models by provider">
<p><b>One dropdown, every harness.</b> Models and effort levels are asked of each CLI live, never hardcoded, so you
always see what is really available. Pick a model from another agent and a fresh chat begins.</p>
</td>
<td width="62%" valign="top">
<img src="docs/screenshots/menu.webp" alt="The folder board with a right-click menu offering open, cut, copy, rename, move to, compress, copy path and move to trash">
<p><b>A board of the folder the agent is working in.</b> Files appear as cards the moment the agent
creates them, marked NEW. Click to select, double-click to open, drag onto a folder to move, right-click for the rest.</p>
</td>
</tr>
</table>

- **See results where they're made.** Images show, audio plays, PDFs are readable, and folders open without leaving
  the window. HTML reports and charts show a preview on their card and open fully interactive in the viewer,
  sandboxed with no network, no storage and no access to the app. Plain-text transcripts wrap naturally
  across the viewer; source-code previews keep syntax highlighting.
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
 │  one model dropdown, sectioned by       the working folder as cards, │
 │  harness (models asked of each CLI)     live while the agent works   │
 └───────────┬───────────────────────────────────────────▲──────────────┘
             │ spawns, per message                       │ files appear,
             ▼                                           │ play / read / open
   claude  ·  codex  ·  opencode  ── stdio bridge ──► host supervisor ──► mcp-gateway ──► enabled MCPs
   (sandboxed harnesses)                                                 └► Memory MCP (direct)
```

The sandboxed harness reaches capabilities through a small stdio bridge over a private socket.
MCP servers and CLI capabilities run **on the host** with your environment; agent-written scripts stay sandboxed.
That is how a model MCP can use its own dependencies and extras (see [Host capabilities](#host-capabilities-mcp-servers-and-clis)).

Enabled, available non-memory capabilities are routed through one internal `mcp-gateway --mode proxy`.
The model calls `search_tools` with the request, receives matching tool schemas, then executes through `call_tool`.
Downstream processes still start for catalog discovery: this is not automatic prompt-based preselection or lazy server startup.
To keep agents from scripting what a tool already does, a new session's first prompt also carries a short note from the app
(not shown in the chat) telling the agent to call `search_tools` before writing code; it is added only when the router is active.
Enabled memory (capability ID `memory`) stays direct, preserving its seven tools, instructions, `memory_protocol` prompt,
and existing startup context. Disabled capabilities are not connected, including memory when disabled.

This configuration is supplied **for that run only**; nothing is written to your host Claude, Codex or OpenCode
configuration. Generated downstream configs are private temporary files outside the workspace and read-only to agents.
Codex restarts when the logical capability configuration changes, not each turn or because a new temporary filename is generated.
Tool use is **auto-approved** inside the folder you choose, so pick folders accordingly.

### Skills available only through Vulcanus

Add standard skill folders (`<name>/SKILL.md`, plus optional scripts, references, and assets) to the repository's
[`skills/`](skills/README.md) directory. Vulcanus discovers them before each turn and exposes enabled skills to
Claude Code, Codex, and OpenCode for automatic selection. **Capabilities and skills** in the chat header provides
on/off switches, validation errors, and the discovery folders. Use **View** to read a skill, **Create skill** to
write one in the app, or **Import folder** to copy an existing skill with its resources. Created and imported skills
live in Vulcanus's own data folder, so you can add them without rebuilding. Existing skills are never overwritten.

On Linux, enabled skills are read-only mounts inside the harness's private sandbox home. Host harness settings
and working-folder discovery directories are untouched. Changes apply on the next turn and start a fresh harness
session while preserving the displayed chat transcript. Closing Vulcanus removes access through its processes;
normal harness sessions receive no mounts. The macOS app grants the harness read-only access to a temporary snapshot
and lists its skills in the prompt. See the [skill guide](skills/README.md) for the format, lifetime, and supported resources.

| In this repository | What it is | Stack |
|---|---|---|
| [`apps/models`](apps/models) | Model tools MCP server and CLI (audio, text, images) over the [Desert Ant Labs](https://desertant.com/) JavaScript SDK | Bun, TypeScript; macOS on Apple silicon or Linux |
| [`apps/gateway`](apps/gateway) | Searchable MCP gateway (`search_tools` / `call_tool`; preferred by the desktops) | Bun, TypeScript |
| [`apps/algo`](apps/algo) | Algorithms CLI: shortest paths, spanning trees, flows, components, hulls, nearest neighbours, fuzzy matching, assignment, scheduling | Bun, TypeScript |
| [`apps/math`](apps/math) | Math CLI: linear systems, matrices, hypothesis tests, regression, spectra, LP/MIP | Python 3.13, uv (numpy, scipy) |
| [`apps/ml`](apps/ml) | Tabular ML CLI: profiling, SQL over files, training with cross-validation, prediction, evaluation | Python 3.13, uv (polars, scikit-learn) |
| [`apps/memory`](apps/memory) | Long-term memory MCP server (Bun port; preferred by the desktops) | Bun, TypeScript |
| [`apps/memory-mcp`](apps/memory-mcp) | Long-term memory MCP server (Python fallback) | Python 3.13, uv |
| [`apps/charts-mcp`](apps/charts-mcp) | Chart CLI and optional MCP server (scatter, bubble, line, bar, pie, contour, heatmap, imshow, ternary, log, error-bar, box, histogram and distribution charts) | Python 3.13, uv |
| [`apps/media-mcp`](apps/media-mcp) | Media model MCP server and CLI: background removal | Python 3.13, uv; MLX on Apple Silicon, ONNX Runtime elsewhere |
| [`apps/ffmpef`](apps/ffmpef) | Video and audio editing CLI over a bundled ffmpeg binary: cut/join, captions and karaoke, B-roll, grids, loops, redaction, stabilization, loudness, platform exports | Bun, TypeScript |
| [`packages/mcp-toolkit`](packages/mcp-toolkit) | Reusable MCP tool framework and standalone searchable gateway | Python 3.13, uv |
| [`apps/vulcanus-ui`](apps/vulcanus-ui) | Desktop app (Linux) | [Tauri 2](https://v2.tauri.app), Rust, React, Tailwind, shadcn/ui |
| [`apps/vulcanus-macos`](apps/vulcanus-macos) | Native macOS app | SwiftUI, Swift 6, [GRDB](https://github.com/groue/GRDB.swift), [Textual](https://github.com/gonzalezreal/textual), [Yams](https://github.com/jpsim/Yams) |

## Install the MCP only

Use this to add the Vulcanus tools to Claude Code, Codex, OpenCode or any other MCP client, without the desktop app.

**You need:** [Bun](https://bun.sh) 1.3+, and macOS on Apple silicon or Linux (x64, arm64) for the model tools:
Desert Ant Labs' native runtime exists only for those. Optional: `ffmpeg` for MP3, M4A, MP4 and other non-WAV input.
The memory server falls back to its Python version through [uv](https://docs.astral.sh/uv/getting-started/installation/).

Models are downloaded **on first use** from Hugging Face and cached (1 MB to about 640 MB each; see
[the model list](apps/models/README.md)). The first call to a tool is therefore slower than the rest.

### 1. Get the code

```bash
git clone https://github.com/<your-user>/vulcanus.git     # replace with this repository's URL
cd vulcanus
bun install                                               # the Bun workspace: models, gateway, memory, charts
```

### 2. Add it to your agent

Run **one** of these from the repository root. `$PWD` is expanded when you run the command, so the stored path is
absolute.

**Claude Code**

```bash
claude mcp add vulcanus --scope user -e DESERT_ANT_API_KEY=your-key -- bun run "$PWD/apps/models/src/index.ts"
claude mcp add memory --scope user -- bun run "$PWD/apps/memory/src/index.ts"
claude mcp list
```

`DESERT_ANT_API_KEY` is optional: without it Desert Ant's SDK runs in development mode (see
[Models & attribution](#models--attribution)).

`--scope user` makes it available in every project. Leave it out to add it to the current project only.

**Codex**

```bash
codex mcp add vulcanus --env DESERT_ANT_API_KEY=your-key -- bun run "$PWD/apps/models/src/index.ts"
codex mcp add memory -- bun run "$PWD/apps/memory/src/index.ts"
codex mcp list
```

**OpenCode**

```bash
opencode mcp add vulcanus --global -- bun run "$PWD/apps/models/src/index.ts"
opencode mcp add memory --global -- bun run "$PWD/apps/memory/src/index.ts"
opencode mcp list
```

`--global` writes to your global OpenCode config. Without it the server is added to the current project.

**Any other MCP client** (Cursor, Windsurf, Zed, ...): add this to its MCP configuration file.

```json
{
  "mcpServers": {
    "vulcanus": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/vulcanus/apps/models/src/index.ts"],
      "env": { "DESERT_ANT_API_KEY": "your-key" }
    },
    "memory": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/vulcanus/apps/memory/src/index.ts"]
    }
  }
}
```

### 3. Check it works

Start your agent and ask it to transcribe an audio file: it should call `transcribe_audio`, and the first run downloads
the speech model. Added this way the agent sees all seventeen model tools at once; to keep its context small, put the
model server behind the searchable gateway instead (two tools, `search_tools` and `call_tool`), as the desktop does:

```jsonc
// servers.json
{ "mcpServers": { "vulcanus": { "command": "bun", "args": ["run", "/absolute/path/to/vulcanus/apps/models/src/index.ts"],
  "catalog": "/absolute/path/to/vulcanus/apps/models/catalog.json" } } }
```

```bash
claude mcp add tools --scope user -- bun run "$PWD/apps/gateway/src/index.ts" --config /path/to/servers.json
```

### Server options

Model-server settings (API key, idle unload, model cache) are in [apps/models/README.md](apps/models/README.md);
memory options, including `--auto-sweep` and `--memory-db`, are in [apps/memory-mcp/README.md](apps/memory-mcp/README.md).

The Python memory server is the fallback where Bun is unavailable:

```bash
uv tool install ./apps/memory-mcp
```

`memory_recall(redact=true)` in either memory server runs Desert Ant Labs' Redact model through their SDK, by calling
`vulcanus-models` (on PATH, `VULCANUS_MODELS_DIR`, or the checkout's `apps/models`). Without it, redacted recall
returns an error rather than the memories.

Memory is stored in `~/.local/share/vulcanus/memory.db`, shared by every project. Change it with `--memory-db` or the
`VULCANUS_MEMORY_DB` environment variable.

The desktop passes its selected folder to the memory server and loads bounded global and project context when a
new chat starts. Outside the desktop, configure `memory-mcp --project /absolute/path/to/project` for each project;
without that option the server does not infer the project from its own working directory. See the
[memory MCP guide](apps/memory-mcp/README.md) for scope overrides and startup context.

## Run the desktop app

`apps/vulcanus-ui` is the Rust/Tauri 2 desktop app with React chat, folder board,
viewers, and visual design. It has no Bun backend or sidecar; Bun is only the frontend build tool.
The Python MCP servers remain separate. Linux x86_64 is the verification target; the bundled sandbox runtime also
supports Linux aarch64. On macOS, use the native app instead
([Run the macOS app](#run-the-macos-app)): this build does not run agents there.

Install [Rust](https://rustup.rs/) (1.90 or newer), [Bun](https://bun.sh/), and at least one
agent CLI (OpenCode must be 2.4 or newer). Desktop preparation bundles its own pinned `uv`; it does not install it globally.
The separate MCP-only/development commands above still require `uv` on your host.
Install the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/):

```bash
# Arch
sudo pacman -S --needed base-devel webkit2gtk-4.1 librsvg patchelf bubblewrap passt util-linux
# Debian / Ubuntu
sudo apt install build-essential libwebkit2gtk-4.1-dev libgtk-3-dev libssl-dev librsvg2-dev patchelf bubblewrap passt util-linux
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
bun install
uv sync --project packages/mcp-toolkit --extra mcp --extra gateway
uv sync --project apps/memory-mcp
uv sync --project apps/charts-mcp
uv sync --project apps/media-mcp
cd apps/vulcanus-ui
bun install
bun run dev
```

Build Linux installers with `bun run build`, or select one format with `bun run build --bundles deb`.
Outputs are under `src-tauri/target/release/bundle/`. Builds are unsigned; no automatic updater is configured.
On Arch, point the AppImage bundler at GStreamer's helper directory:
`GSTREAMER_HELPERS_DIR=/usr/lib/gstreamer-1.0 bun run build`.

**macOS** has its own native app; see [Run the macOS app](#run-the-macos-app).

The `.deb` and Fedora `.rpm` require distro `bubblewrap`, `passt` (supplies `pasta`), and `util-linux` (supplies `setpriv`), plus
existing GStreamer codec dependencies. Install with `apt` or `dnf` (not just `dpkg -i` or `rpm -i`) so dependencies resolve:

```bash
sudo apt install "./src-tauri/target/release/bundle/deb/Vulcanus UI_0.1.0_amd64.deb"
# Fedora
sudo dnf install "./src-tauri/target/release/bundle/rpm/Vulcanus UI-0.1.0-1.x86_64.rpm"
```

On Arch, build a **native pacman package** from the checkout instead of installing a `.deb`:

```bash
# From apps/vulcanus-ui; builds the current working tree
cd packaging
makepkg -si
```

The local `packaging/PKGBUILD` declares `bubblewrap`, `passt`, `util-linux`, the GUI libraries and codecs as runtime dependencies.
It requires Bun/Rust build packages and network access for build dependencies. It is not an AUR publication;
the repository has not selected a redistribution license.

Inspect the generated packages' dependency metadata before distributing them:

```bash
dpkg-deb -f "src-tauri/target/release/bundle/deb/Vulcanus UI_0.1.0_amd64.deb" Depends
rpm -qp --requires "src-tauri/target/release/bundle/rpm/Vulcanus UI-0.1.0-1.x86_64.rpm"
pacman -Qip packaging/vulcanus-ui-0.1.0-1-*.pkg.tar.zst
```

Fedora's H.264 dependency uses the [fedora-cisco-openh264 repository](https://fedoraproject.org/wiki/OpenH264),
enabled by default on Fedora; it must remain available during installation.
AppImages bundle the build system's media framework and installed codecs rather than installing system plugins.
Codec availability still depends on that build system and the distribution's codec policies; no format is universally guaranteed.

**AppImage does not install host sandbox helpers.** Before launching it, install `bubblewrap`, `passt` and `util-linux` using
your distro's package manager (`sudo pacman -S bubblewrap passt util-linux`, `sudo apt install bubblewrap passt util-linux`, or
`sudo dnf install bubblewrap passt util-linux`). A compatible kernel and distro policy must permit the required unprivileged
namespaces, and Linux TUN support must provide the `/dev/net/tun` character device.
These host requirements apply to every Linux package format. TUN is exposed only to trusted networking setup,
not the agent's `/dev`. Missing helpers/TUN or denied namespace setup block Linux agent execution;
there is no unsandboxed fallback.
Do not disable AppArmor/SELinux/kernel protections, add SUID bits, or install a privileged daemon to work around a failure.

`bun run prepare` (also used by development and production builds) packages **uv 0.13.7** at
`sandbox-runtime/uv`, selecting only the Linux target architecture. Other builds download no runtime.
The official [immutable release](https://github.com/astral-sh/uv/releases/tag/0.13.7) archives are checked against
these committed SHA256 pins **before extraction**; the extracted executable is independently checked on every preparation:

| Official release archive | SHA256 |
|---|---|
| [`uv-x86_64-unknown-linux-musl.tar.gz`](https://github.com/astral-sh/uv/releases/download/0.13.7/uv-x86_64-unknown-linux-musl.tar.gz.sha256) | `287491da03f2a785c70fa75b13e1f849918c2f2b5415fe84876b8214eeb792f9` |
| [`uv-aarch64-unknown-linux-musl.tar.gz`](https://github.com/astral-sh/uv/releases/download/0.13.7/uv-aarch64-unknown-linux-musl.tar.gz.sha256) | `2d3ec076a0c4c0e8250bb6418c44080828b544f1a3be0b6e46adf9fb6923de45` |

Checksum provenance is the official release's checksum assets and matching GitHub release API digests, not a mutable
installer script. The resource includes uv's MIT license and a manifest recording its version, URL and hashes.

Packaged apps discover separately installed MCP commands on PATH:

```bash
uv tool install "./packages/mcp-toolkit[mcp,gateway]"
uv tool install ./apps/memory-mcp
```

Run these installation commands from the repository root. The Bun capabilities (`vulcanus-models`,
`vulcanus-gateway`, `vulcanus-memory`, `vulcanus-charts`) are found on PATH by the same names, or run from a
checkout with `bun` after `bun install`. The separate toolkit installation puts
`mcp-gateway` on the login `PATH`: installing it only as a dependency with `--with` does not guarantee its
console script is linked. In a checkout, the desktop instead runs
`uv run --project <repo>/packages/mcp-toolkit --extra mcp --extra gateway mcp-gateway`. No router capability manifest or extra flag is needed.

**Existing data.** On first launch, the app snapshots the most recently modified legacy profile under
`$XDG_DATA_HOME/dev.vulcanus.desktop/` (normally `~/.local/share/dev.vulcanus.desktop/`) into its own
`dev.vulcanus.ui` data directory. Settings, chat transcripts, agent session IDs, and user capability manifests
are retained. SQLite backup includes uncheckpointed WAL data. Existing Tauri files are never replaced; the
original profile is left intact. An import marker prevents subsequent re-imports. Malformed optional legacy
JSON is skipped with a warning. Changes to the legacy profile after import are not synchronized.
On Linux, the next turn starts a new private harness session rather than resuming an imported host session.
The visible transcript and original host history remain intact.

### Host capabilities (MCP servers and CLIs)

MCP servers and CLI capabilities run **on the host**, not inside the harness sandbox. The desktop starts a host
supervisor in the app process; discovery registers each capability's real command there (`bun run ...` or
`uv run --project ...`), with the user's environment plus any values set for it in Settings (such as the Desert Ant
Labs API key). That is what lets a model server load its native libraries and project environment. The sandboxed harness receives only a small bridge
command: it connects to a private Unix socket (granted by exact path in the Seatbelt/bubblewrap policy) and
forwards stdio to the host process. Agent-written scripts still run through the harness's own shell and private
Python runtime, inside the sandbox.

Host execution is the default for every discovered capability wherever agents are sandboxed (Linux, and the macOS app). A manifest can opt back into
in-sandbox execution with `"runtime": "sandbox"` (for trusted, dependency-free tools). The supervisor only launches commands registered by id during
discovery — a bridge cannot ask it to run an arbitrary executable. Host capabilities inherit your HOME, credentials
and uv configuration, so only enable capabilities you trust.

The bridge is language-agnostic: any executable that speaks MCP over stdio, or any CLI that reads argv and writes
files, connects the same way. See the [CLI guide](docs/adding-a-cli.md#5-other-languages-typescript-bun-node-go)
for compiled Bun binaries and `bun run`/`node`/`python` scripts, and the
[MCP guide](docs/adding-an-mcp-server.md#make-the-sdk-server-a-desktop-capability) for non-Python servers.

### Linux harness sandbox

On Linux, sandboxing is **mandatory** for the harness itself, including persistent Codex app-server and model
discovery. MCP servers, the router and startup-context commands run on the host through the bridge above.
[Bubblewrap](https://github.com/containers/bubblewrap) provides the namespace/filesystem boundary;
distro [pasta](https://passt.top/builds/latest/web/passt.1.html) supplies internet access through a private network namespace.
`setpriv` from `util-linux` clears the trusted networking helper's setup capabilities before the inner workload sandbox starts.
This is not a VM, a domain allowlist or an outbound-data filter: an agent can send data it can read to internet services.

Agents receive the selected workspace read/write at its original absolute path, private per-harness HOME/state/cache,
and explicit read-only application/tool/runtime grants—not your whole HOME or host authentication.
Host Docker, SSH-agent, D-Bus and display sockets are not granted. Host-capable Unix sockets and datagram socketpairs
are denied; connected stream/seqpacket pairs remain available for asyncio and Rust subprocesses.
Keep application/runtime storage outside the writable workspace; overlapping grants are rejected.
The trusted desktop itself remains outside this agent boundary.

On launch the app prepares the sandbox in the background (the header shows "Preparing sandbox…"). It provisions
application-owned **Python 3.13.17, NumPy 2.5.4 and pandas 3.1.1** with the bundled uv, not global Python/pip.
The first launch downloads roughly 100 MB from python-build-standalone and PyPI (hash-checked against the committed lock);
later launches only re-verify the runtime. The download can be cancelled in **Capability settings**, which also
offers a manual retry if preparation failed or was cancelled. It is not retried automatically. It does not install OS packages or change host
security policy. Missing helpers, unsupported hosts or failed isolation are shown there and prevent Linux agent launches.
Private profiles live under the app data directory at `sandbox/profiles/{claude,codex,opencode,python}`; managed Python
lives at `sandbox/runtime`. Profiles persist across runs, but no host login or credential files are copied.
The memory MCP uses a separate sandbox-owned database shared across these harness profiles; the host memory database is untouched.

Sign in separately through the same sandbox boundary (the installed binary must be on PATH):

Usage: `vulcanus-ui sandbox [--cwd PATH] <prepare|status|claude|codex|opencode|python> [args...]`.

```bash
# Optional terminal setup/status instead of the settings dialog
vulcanus-ui sandbox prepare
vulcanus-ui sandbox status
# Each harness uses its own private profile
vulcanus-ui sandbox claude auth login
vulcanus-ui sandbox codex login --device-auth
vulcanus-ui sandbox opencode auth login
vulcanus-ui sandbox --cwd /absolute/path/to/workspace python -c 'import numpy, pandas; print(numpy.__version__, pandas.__version__)'
```

For a checkout use `src-tauri/target/debug/vulcanus-ui` after building; for AppImage use its executable in place of
`vulcanus-ui`. Refresh capability/model discovery after logging in. Existing host CLI logins remain separate.
Capability settings supplies copyable commands using the actual executable path, including development builds.
For Claude, open the displayed URL in your browser and paste the returned code into the terminal if prompted.
For Codex, enable device-code login in account/workspace security settings if required.
For OpenCode, choose an API-key, device-code or manual authorization-code method; host browser callbacks are not forwarded.

### First run

1. On Linux, the header's **Sandbox** badge is for the agent's own scripts. Wait for it if you plan to let the
   agent write code, then sign in with the sandbox CLI commands above (**Capability settings** shows copyable ones).
   MCP servers and CLI capabilities run on the host and do not use that private Python runtime.
2. **Choose folder** in the board's toolbar. This is where the agent works and what the board shows.
3. Pick a model in the dropdown under the message box. It is sectioned by agent; choosing a model from a different
   agent starts a new chat.
4. Ask for something. Files the agent creates drop onto the board, marked NEW.
5. Use **Capability settings** in the chat header to enable or disable discovered capabilities. Changes apply on the
   next turn. Changing CLI capabilities or skills starts a fresh session for every harness; MCP changes do so for Codex.
   Previous messages stay visible, but the new session starts without earlier conversation context.

The switches control capabilities discovered by the desktop, not arbitrary MCP servers configured in each harness.
Claude Code runs with a strict desktop MCP configuration, so externally configured Claude MCPs are not attached.

The folder board works like a file explorer: click to select, double-click to open (images, audio, PDF, text and
video preview in place), drag onto a folder to move, right-click for rename, cut, copy, paste, compress, extract and
move to trash. HTML files show a preview of the page on their card; open one to use it. Those pages run in a sandboxed frame with an opaque origin and
a `sandbox allow-scripts` CSP — inline scripts and styles work, but they get no network, no storage, no same-origin
reads and no Tauri APIs. A page that pulls a library from a CDN will render partially; **Open with…** in a real browser
still works for those. Files go to the system trash, and nothing is ever overwritten.

## Run the macOS app

`apps/vulcanus-macos` is a native SwiftUI version of the desktop app for macOS 15 and later, with Liquid Glass on
macOS 26. It has the same features as the Tauri app (chat on Claude Code, Codex and OpenCode, the folder board and
viewer, capabilities, skills and the Seatbelt sandbox) and reads and writes the same chat transcripts and settings.
The backend is Swift too (`VulcanusKit/Sources/VulcanusCore`), ported from the Rust host; the Tauri app remains the
Linux client.

**You need:** Xcode 16 or newer and at least one agent CLI (OpenCode must be 2.4 or newer). The MCP servers are found the same way as for the Tauri
app (a checkout, or `uv tool install` as in [Host capabilities](#host-capabilities-mcp-servers-and-clis)).

```bash
# From the repository root
open apps/vulcanus-macos/Vulcanus.xcodeproj           # then Run (⌘R)

# Or from the terminal
cd apps/vulcanus-macos
xcodebuild -scheme Vulcanus -configuration Release -derivedDataPath build/DerivedData build
open build/DerivedData/Build/Products/Release/Vulcanus.app
```

The Release build is universal (Apple silicon and Intel) and self-contained: a build phase
(`scripts/bundle-resources.sh`) copies the repository's `skills/`, the capability manifests, and the pinned **uv
0.13.7**, downloaded once and checked against pinned archive and executable SHA-256 digests
(`scripts/prepare-uv.sh`, from the official release's checksums), then combined into one universal executable. Without network, Debug builds continue with
the `uv` on your PATH; Release builds fail rather than ship an unverified runtime. Builds are signed ad hoc with the
hardened runtime, and not notarized: copy the app to `/Applications` and approve the first launch under System
Settings, Privacy & Security. The app icon is generated from the statue artwork by `scripts/make-icon.swift`.

Data lives in `~/Library/Application Support/dev.vulcanus.macos`. On first launch the app copies (never moves) the
Tauri app's macOS data from `dev.vulcanus.ui`: chats, settings, capability manifests, created skills and the private
sandbox logins. Imported chats start a new harness session on their next message; the transcript stays visible.

Agents run inside a deny-by-default Seatbelt profile, described in [macOS harness sandbox](#macos-harness-sandbox)
below. **Settings (⌘,)** manages capabilities, skills, the private Python
runtime and, if you want a login only the sandbox has, the sandboxed harness logins ("Sign In in Terminal"). The same
headless commands exist as in the Tauri app, on the app binary:

```bash
/Applications/Vulcanus.app/Contents/MacOS/Vulcanus sandbox status
/Applications/Vulcanus.app/Contents/MacOS/Vulcanus sandbox claude auth login
```

### macOS harness sandbox

In the macOS app, sandboxing is **mandatory** for the harness itself (harness and Codex app-server); capabilities run
on the host through the bridge described in [Host capabilities](#host-capabilities-mcp-servers-and-clis). macOS has no mount, PID or network
namespaces, so confinement is one deny-by-default [Seatbelt](https://developer.apple.com/library/archive/documentation/Security/Conceptual/AppSandboxDesignGuide/AboutAppSandbox/AboutAppSandbox.html)
profile applied with the system's `/usr/bin/sandbox-exec`. The kernel enforces it on the harness and everything it
spawns, and a child can only tighten it. Seatbelt is the mechanism behind Apple's App Sandbox and Chromium's renderer
sandbox; `sandbox-exec` is its command-line front end. Apple marks that tool deprecated, but it is SIP-protected, ships
with every macOS release and is how several agent CLIs confine commands; there is nothing to install.
As on Linux, this is not a VM and not an outbound-data filter: an agent can send data it can read to internet services.

What the agent gets, compared with the Tauri app on Linux:

| | Linux | macOS |
|---|---|---|
| Filesystem | Private mount namespace; the host does not exist | Same policy by path: only the workspace, the harness's private profile and shared memory are writable; only the Python runtime, resolved tools, system essentials and the commands in `/bin` and `/usr/bin` (`ls`, `cat`, `grep`, …) are readable. Denied paths report `Operation not permitted` instead of being absent |
| HOME | `/home/sandbox` (remapped) | The private profile directory itself, under `~/Library/Application Support/dev.vulcanus.macos/sandbox/profiles/<harness>` |
| Temp files | Private `/tmp` | `HOME/tmp`. The per-user temp directory shared with the host is never writable, so a hostile agent cannot poison the caches other tools keep there |
| Internet and DNS | Through a private network namespace | Allowed |
| Host loopback services (databases, dev servers) | Unreachable | Unreachable for Claude Code, Codex and Python, which also cannot run their own local servers because macOS has a single network stack. **OpenCode is the exception**: its private server listens on a random loopback port, so its profile may use loopback except for every port a host process was already listening on and OpenCode's own background-service port (that server is unsandboxed and holds your provider credentials). A host service that starts *after* an OpenCode run begins, and root-owned listeners the snapshot cannot see, are not covered |
| Host Unix sockets | Denied | Denied, except the DNS resolver and the app's host-capability bridge socket |
| Environment | Cleared and rebuilt | Cleared and rebuilt |
| Skills | Read-only mounts at each harness's native path | Read-only snapshot listed in the prompt |
| If the app is force-killed | Agent processes die with it | macOS has no parent-death signal: processes stop when a turn ends or the app quits normally, but after a force-kill a stray one can linger until you stop it in Activity Monitor |

Tools are resolved from your login `PATH` and granted read-only as whole installations, never your HOME: Homebrew
formulae (the binary's own `Cellar` directory and the libraries it links), nvm, fnm, mise and asdf installs, and venvs
with their base interpreter. Libraries linked through `@rpath`, `@loader_path` or `@executable_path` are resolved
against the tool's own rpaths; a tool that needs anything else outside its installation fails inside the sandbox rather
than widening the grant. `git` resolves to the real binary in the Command Line Tools, not the `/usr/bin/git` shim, whose lookup cache
lives in the host-shared temp directory.

**Logins.** If you are signed in on your Mac, you do not sign in again: each agent's login is shared with its private
profile when it starts. A sandboxed agent can read the login it is given.

- **Codex** and **Claude Code**: the login file (Codex) or Keychain item (Claude Code; macOS may ask you to allow
  access) is copied into the profile, refresh token included.
- **OpenCode**: API keys are copied as they are. Sign-ins whose tokens expire arrive **without their refresh token**.
  Your own OpenCode renews them on the Mac, using a request that is refused before it reaches a model, and the app
  replaces the sandbox's copy, also during long runs. Signing out on the Mac removes the copy. Sign-ins of MCP servers
  are not shared. This uses `opencode auth export` and OpenCode 2's server API.

**OpenCode providers.** The sandbox's OpenCode has its own private config. On every launch the providers in your
`~/.config/opencode/opencode.json` (both the `provider` and `providers` keys), including any API keys written there, are
copied into it; MCP servers and other settings stay on the host. Providers whose address points at this computer
(`127.0.0.1`, `localhost` or `::1`, for example an MLX or Ollama server) also get their ports re-opened. Remove a
provider from your host config and it disappears from the sandbox too. Keys that the config reads from environment
variables or other files (`{env:…}`, `{file:…}`) do not resolve inside the sandbox.

On launch the app prepares the sandbox in the background: application-owned **Python 3.13.17, NumPy 2.5.4 and
pandas 3.1.1** from the hash lock built into the app (`SeatbeltSandbox.swift`, Apple silicon and Intel wheels),
provisioned with the bundled uv. The first launch downloads roughly 100 MB; progress, cancel and retry live in
**Settings (⌘,) › Sandbox**, which also offers **Sign In in Terminal** for each harness. The same commands work on the
app binary (`Vulcanus sandbox status`, `prepare`, `claude`, `codex`, `opencode`, `python`). Logins are separate from your host's: the sandbox cannot see your host keychain,
`~/.claude` or other credentials, so each harness signs in once inside it.

Tests: `cd apps/vulcanus-macos/VulcanusKit && swift test` (add `VULCANUS_LIVE=1` for the checks that talk to the
installed CLIs, prepare a real runtime in a temporary folder, or use the Trash).

## Troubleshooting

| You see | Cause and fix |
|---|---|
| A capability says **Unavailable** | Install its command on your login PATH (or use `args`/`overrideEnv` in its manifest); desktop Linux and macOS builds bundle uv as a fallback. Host capabilities do not depend on sandbox readiness. Use **Refresh** in Capability settings. |
| "Couldn't load models. Retry" for an agent | Check sandbox readiness in Capability settings on Linux, then sign in with `vulcanus-ui sandbox claude`, `vulcanus-ui sandbox codex login` or `vulcanus-ui sandbox opencode auth login` and retry. In the macOS app, sign in with the agent's own CLI on your Mac and retry; **Settings (⌘,) › Sandbox › Sign In in Terminal** signs in to the sandbox alone. |
| Audio or video says "playback unavailable", or a particular format won't play | Install the GStreamer plugin sets listed above for development/direct binaries, then restart the app. For `.deb`/Fedora `.rpm`, install via `apt`/`dnf` so codec dependencies resolve. For AppImage, rebuild with the needed codecs installed on the build system. |
| First use of a tool is slow | The model is downloading and is cached afterwards. Host capabilities use your normal Hugging Face cache and login; scripts the agent writes use the private sandbox cache. |
| The agent says it has no `search_tools`, or a capability says **Prepare this server first** | This only affects capabilities with `"runtime": "sandbox"` in their manifest (the default is `"host"`). Sandboxed projects are read-only and need a one-time `uv sync --project ...` from the repository root: `packages/mcp-toolkit`, `apps/memory-mcp`, `apps/charts-mcp`. Host capabilities install their own dependencies and extras on demand. |
| The Vulcanus model tools say **Not available on this computer** | Desert Ant Labs' native runtime exists for macOS on Apple silicon and Linux (x64, arm64) only; Intel Macs cannot run them. |
| Linux sandbox is not ready | Install distro `bubblewrap`, `passt` and `util-linux`, ensure Linux TUN is present at `/dev/net/tun`, then prepare the runtime in Capability settings. If namespaces are denied, use a supported host policy; never disable kernel/LSM protections or retry unconfined. |

## Develop

To add a skill backed by a CLI or by its own scripts, including how to install their Bun or Python libraries, follow the [skill guide](docs/adding-a-skill.md).
For independent file operations and scriptable library environments, follow the [CLI capability guide](docs/adding-a-cli.md).
For live sessions, loaded models or shared in-memory results, follow the [MCP development guide](docs/adding-an-mcp-server.md).
The desktop uses charts through its CLI and the chart-selection skill; the chart MCP entry point remains available for external clients.

```bash
# Bun workspace (models, gateway, memory, charts, kit) — from the repository root
bun install
cd apps/models && bun test && bunx tsc --noEmit

# Memory MCP (Python fallback)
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
  models/     Model tools MCP server and CLI over the Desert Ant Labs JS SDK (Bun)
  gateway/    Searchable MCP gateway (Bun)
  memory/     Long-term memory MCP (Bun; preferred)
  memory-mcp/ Long-term memory MCP (uv project; fallback)
  charts/     Chart CLI (Bun; preferred)
  charts-mcp/ Chart CLI and optional MCP server (uv project; fallback)
  media-mcp/  Media model MCP server and CLI (uv project)
  vulcanus-ui/ Rust/Tauri desktop app
    src-tauri/      native host, agent adapters, SQLite, filesystem, file server
    src/mainview/   React chat, folder board, viewers
    src/shared/     frontend request/event contracts
packages/
  mcp-toolkit/    Shared Python tool framework and standalone MCP gateway
  vulcanus-kit/   Shared TS tool/catalog/search helpers
  vulcanus-ort/   Optional TS embeddings helper
PRODUCT.md    who the app is for and what it must do
DESIGN.md     the visual system (slate, paper and ink; torn-paper clippings)
```

The background statue was generated with Codex from the reference in `.impeccable/references/`.

## Models & attribution

All model weights are downloaded on first use directly from Hugging Face and run locally on your machine. Nothing is bundled in this repository.

- **[Desert Ant Labs](https://desertant.com/) (`apps/models`):** The local audio, vision and text models (`Voz`, `Ear`, `Who`, `Align`, `Uhm`, `Clear`, `Tongue`, `Toxic`, `Redact`, `Emo`, `Gist`, `Eye`, `Moderator`) run through Desert Ant Labs' official JavaScript SDK (`@desert-ant-labs/*`) and its native runtime. They are released under the [Desert Ant Labs Source-Available License](https://license.desertant.com/) (free below 100,000 monthly active devices per platform, with attribution; commercial license required above that threshold). The SDK sends anonymous license events to count devices; set your key from platform.desertant.com in **Capabilities settings** (or `DESERT_ANT_API_KEY`) to attribute them to your account, otherwise it runs in development mode. `Clear` is based on DeepFilterNet 3 (MIT), fine-tuned by Desert Ant Labs. `Voz` runs NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0). See [apps/models/README.md](apps/models/README.md) for the full model table. Memory's `memory_recall(redact=true)` uses `Redact` through the same SDK (it calls `vulcanus-models`); no model runs outside it.
- **Eraser (`apps/media-mcp`):** First-party 3.9M-parameter (16 MB) background-removal model ([`JvasquezT/eraser`](https://huggingface.co/JvasquezT/eraser), CC BY-NC 4.0), running natively on MLX (Apple Silicon) and ONNX Runtime elsewhere. See [apps/media-mcp/README.md](apps/media-mcp/README.md).
- **Search & memory embeddings:** `intfloat/multilingual-e5-small` (gateway search) and `sentence-transformers/all-MiniLM-L6-v2` (long-term memory), both downloaded on demand and optional (`--no-embeddings`).

## Status

Early and moving fast. No license has been chosen yet.

### Architecture (Bun + Python)

Core MCP infrastructure and most capabilities run on **[Bun](https://bun.sh/)**: the gateway, memory, charts, the model tools (on Desert Ant Labs' JavaScript SDK) and the `algo` CLI. The desktops ship a checksum-pinned `bun` with single-file builds of the gateway and memory, and keep the router and memory processes warm between turns. Scientific and tabular CLIs (`math`, `ml`), the Eraser media model and the memory/charts fallbacks stay opt-in **Python (`uv`)** projects. See [docs/architecture-migration.md](docs/architecture-migration.md) for the roadmap and what is left.

### Releases and Homebrew

Pushing a `v<version>` tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml): every Bun capability is packaged per platform (darwin-arm64, linux-x64, linux-arm64) with SHA-256 sums, published on the GitHub release, and turned into Homebrew formulas (`depends_on "oven-sh/bun/bun"`) pushed to the tap when `HOMEBREW_TAP_TOKEN` is set. Locally:

```bash
bun scripts/release/package.ts --version 0.1.0            # dist/release/*.tar.gz + release-<platform>.json + SHA256SUMS
bun scripts/release/formulas.ts --repo owner/vulcanus     # dist/release/Formula/*.rb
```

With the tap published: `brew install <owner>/vulcanus/vulcanus-models` (or `-gateway`, `-memory`, `-charts`, `-algo`); the desktops find them on PATH.
