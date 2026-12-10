# Vulcanus skills

To add a skill that runs a CLI or its own scripts, and to give that code its libraries (Bun or Python), see [docs/adding-a-skill.md](../docs/adding-a-skill.md).

Put one folder per skill here. Vulcanus discovers these folders automatically in development and bundles them when you build the desktop app. This directory is deliberately named `skills/`: external harnesses do not automatically discover it as a project skills directory.

```text
skills/
  interview-summary/
    SKILL.md
    references/       # optional
    scripts/          # optional
    assets/           # optional
```

A minimal `interview-summary/SKILL.md`:

```markdown
---
name: interview-summary
description: Summarize interview transcripts into themes, supporting quotes, and open questions. Use when asked to analyze one or more interviews.
---

Read the selected transcripts. Group findings by theme, attribute quotes to the
speaker and source file, and distinguish evidence from interpretation. Save the
report as a Markdown file in the working folder. Ask for clarification when the
requested audience or output is unclear.
```

Use standard YAML frontmatter with a `name` and a non-empty `description`. Folded and quoted YAML descriptions work. Names must match the folder and contain 1–64 lowercase ASCII letters, digits, or hyphens, without consecutive, leading, or trailing hyphens. Descriptions may contain at most 1024 UTF-8 bytes. Other frontmatter is preserved for the harness to interpret; avoid harness-specific options if the skill should work everywhere.

Reference scripts and assets relative to `SKILL.md`. Copy the complete skill folder, including any resources it needs. Symlinks and special files are rejected; copy their contents instead. Each skill is limited to 2048 files, 64 MiB, and 16 directory levels. Invalid skills appear as unavailable in settings without preventing valid skills from loading.

## Using and adding skills

Open **Capabilities and skills** from the chat header, then use the **Skills** section:

- **View** shows the skill's instructions, original `SKILL.md`, bundled file list, and source folder.
- **Create skill** lets you enter a name, a description of when to use it, and Markdown instructions. Vulcanus generates `SKILL.md` and saves it in its own data folder.
- **Import folder** opens a native folder picker. Choose the individual folder containing `SKILL.md`; Vulcanus validates and copies the complete folder, including scripts, references, and assets. It does not move or modify the original. Symlinks and invalid skills are rejected. Existing names, including bundled skills, are never overwritten through this flow.
- Use the switches to enable or disable skills. New skills are enabled by default. Ask for a relevant task; the harness chooses which skill to use and reads its instructions and resources when needed.

You can also add a skill folder directly here or to a discovery folder listed in settings, then click **Refresh**. Creating and importing are local operations; they do not install anything into your normal harness configuration. Completed imports become visible all at once, so agent turns cannot discover partially copied skills.

Discovery also runs before every turn, so adding, editing, removing, or disabling a skill does not require restarting the development app. It affects the next turn; an active turn retains its original snapshot. Editing an enabled skill's bundled files also counts as a change. Changing available skills starts a fresh harness session; the UI retains the chat transcript, but earlier conversation context is not passed to the new session. Disabling a skill cannot erase instructions already read or outputs already created.

## Installed applications

Repository skills are included in the application at build time. To add skills to an installed application without rebuilding, put them in the app's data folder under `skills/` (on a default Linux installation: `~/.local/share/dev.vulcanus.ui/skills/`). The settings dialog lists the actual discovery folders. Data-folder skills override repository or bundled skills with the same name, including when the overriding skill is invalid. Remove the override to use the bundled version again.

## Isolation and lifetime

On Linux, Vulcanus copies only enabled, valid skills into a private snapshot and mounts it read-only at the harness's native discovery directory inside its sandbox:

| Harness | Directory inside the sandbox |
|---|---|
| Claude Code | `/home/sandbox/.claude/skills/` |
| Codex | `/home/sandbox/.agents/skills/` |
| OpenCode | `/home/sandbox/.config/opencode/skills/` |

The app does not install skills into your host harness directories or the chosen working folder. Sibling snapshots and original skill sources are not exposed through the skill mount. Scripts use the sandbox's existing tools and dependencies; adding a skill does not install extra packages or enable MCP servers.

Temporary snapshots live until their processes exit. Codex's app-server retains its snapshot between turns so resources stay available; unchanged skill contents reuse the server. Closing Vulcanus stops its processes and releases their snapshots. The source skills and saved enable/disable choices remain for the next app launch. Running a harness normally outside Vulcanus receives none of these mounts.

Other platforms retain the app's existing unconfined execution. Vulcanus supplies a temporary catalog of enabled skill names, descriptions, and file paths with each turn, instructing the agent to read relevant skills on demand. It still does not modify host discovery folders, but this fallback is prompt-based and does not provide Linux's read-only mount isolation.

Native discovery references: [Claude Code skills](https://code.claude.com/docs/en/skills), [Codex skills](https://developers.openai.com/codex/skills/), and [OpenCode skills](https://opencode.ai/docs/skills/).
