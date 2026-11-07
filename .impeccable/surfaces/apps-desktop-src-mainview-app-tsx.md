---
version: 1
slug: "apps-desktop-src-mainview-app-tsx"
primary_target: "apps/desktop/src/mainview/App.tsx"
related_targets: []
---

# Surface: Vulcanus Desktop main window

Mode: Operate (working app). Code-led build: app screens are built code-first.

Scope: apps/desktop/src/mainview. Chat column (left) plus live folder board (right).

Audience and task: developers and non-technical people ("both, harness-aware") ask an agent for media work in the chat and watch the working folder fill on the board; they open outputs in place (audio plays, PDFs read, images view, folders enter). Harness and model are chosen in the chat through one dropdown sectioned by harness; a model from another harness starts a fresh chat.

Constraints: board is auto-arranged (pan, zoom, no user positions); only the chosen folder is exposed; tools auto-approve (always signalled); standard controls (select, buttons, tabs, breadcrumb) stay standard.

Unresolved: generated Vulcanus statue background lands later; light/dark tokens both defined.

## Direction contract

THESIS: An agent desk dressed as a torn-paper collage. The user's pinned statue-collage poster supplies the world: a slate-blue column for talking, a pinboard of paper clippings for the folder, one low-opacity marble Vulcanus behind both. Refuses the dark neon dev-tool shell and the same-size file-manager tile grid.

OWN-WORLD: Slate blue panels (hue ~240, chroma low), cool paper off-white (not cream), marble greys, black ink for lines and text; one ember orange used only for new files, running state and the send action. Type: Bodoni Moda for the wordmark and empty-state titles only, Geist for all UI, Geist Mono for paths, sizes and captions. Thin 1px grid lines on the board; clippings are paper with ragged edges (SVG displacement on a backing layer, never many-vertex clip-path), soft offset shadows, small deterministic rotation. Light first (daytime desk, long sessions), dark variant is deep slate ink.

STORY: The person asks, files appear as clippings with an ember "new" mark, they click to play, read, view or enter, and trust what the agent did because they saw it land.

FIRST VIEWPORT: 1440x900. Left 40% chat: header with Vulcanus wordmark and MCP/auto-approve badges, thread, composer whose model dropdown is sectioned by harness (Claude Code, Codex, OpenCode) beside the effort select. Right 60% board: toolbar with breadcrumb path in mono, folder picker, zoom and refresh; below it the grid-lined board with clippings (folders as tabbed slate folders, images, audio strips with play, PDF first pages, text excerpts) over the faint marble statue, the signature move being new files dropping onto the board with an ember mark.

FORM: user-pinned statue-collage world (position n/a, no roll). seed: none (unavailable)

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
