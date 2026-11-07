# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Ships as a desktop app: an Electrobun shell hosting a React/Tailwind webview, Linux first. Design language is web, not native.)

## Users

Both developers and non-technical people, in one product:

- Developers and power users who already drive coding agents (Claude Code, Codex, OpenCode) and want to run the Vulcanus MCP's media jobs on local files.
- Editors and researchers who want to point an agent at a folder of recordings, scans and images and watch results appear, without caring which harness runs underneath.

Harness and model choice stay visible and honest for the first group; the folder view does most of the talking for the second.

## Product Purpose

Vulcanus Desktop puts a chat UI on top of existing coding-agent harnesses and keeps the Vulcanus MCP (local audio, video, image and text tools: transcribe, clip, redact, and so on) attached to every run. Beside the chat it shows the working folder as a live board, so the person sees files and folders the agent creates as they appear, and can open them (play audio, read PDFs, view images, enter folders).

Success: a person can ask for work in plain language, see the output land in the folder without leaving the window, and open it right there.

## Positioning

It is not another chat client and not a harness. It mounts on top of the harnesses a person already has installed, reads their live model lists, and pairs the conversation with a spatial, live view of the folder the agent is changing, with the Vulcanus MCP always on.

## Operating Context

- Chat runs on the user's installed CLIs (Claude Code, Codex, OpenCode), each driven through its own protocol; models and effort levels are asked of the harness live, never hardcoded.
- The agent works inside one user-chosen folder, with auto-approved tool use (a deliberate v1 policy, always visibly signalled).
- Files change while the user watches: the agent creates, edits and deletes files during a turn.

## Capabilities and Constraints

- One model dropdown inside the chat, sectioned by harness. Choosing a model from another harness starts a fresh chat (each harness keeps its own session); the folder view stays.
- Folder view is an auto-arranged board (no user-managed positions): pan and zoom, newly created files animate in and are marked new, folders can be entered, and a breadcrumb leads back.
- Previews: images shown, audio playable, PDFs readable, text/code readable, folders enterable. Other files show metadata.
- Files are served to the webview only from the chosen folder, over a localhost server with a per-launch token.
- Terminology: harness (the external agent CLI), model, effort, run, working folder, board.

## Brand Commitments

The user pinned an aesthetic: a surreal classical-statue collage in the vein of the supplied reference poster, with a statue of Vulcan (Roman god of the forge) as a low-opacity background image generated for this app.

## Evidence on Hand

- Reference poster supplied by the user (classical bust collage). Copied to `.impeccable/references/statue-collage.png` for future sessions.
- A Vulcanus statue background is being generated; none exists until it lands in `apps/desktop/src/mainview/assets/`.
- No logo, testimonials or usage data exist; do not invent any.

## Product Principles

1. The folder is the proof: what the agent did should be visible as files, not only as prose.
2. Honest about the machinery: show which harness, model and effort are running, and that tools auto-approve.
3. Live over static: changes appear as they happen.
4. Nothing hardcoded about the harnesses: ask them.
5. Local and bounded: only the chosen folder is ever exposed.

## Accessibility & Inclusion

No product-specific standard established. Keyboard operation of the chat and board, visible focus, reduced-motion support and sufficient contrast over the background image are baseline expectations.
