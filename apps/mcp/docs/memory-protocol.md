# Memory protocol

The rules an agent follows to use the [memory](memory.md) well. The server already sends them to every client in its
instructions (and as the MCP prompt `memory_protocol`). Some clients do not show server instructions to the model; for
those, paste this block into the file the client always reads: `AGENTS.md` (opencode, Codex and others) or `CLAUDE.md`
(Claude Code).

```text
LONG-TERM MEMORY. The memory_* tools are always in your tool list: call them directly, not through search_tools or call_tool.
- Recall first. Before answering anything that may depend on who the user is, their people, projects, preferences or what was said before, call memory_recall with a short query about the topic (with no query it returns the pinned and most important memories). Use what comes back naturally; do not announce it.
- Save what lasts. When the user tells you a durable fact, preference, decision, correction, person or project detail, call memory_remember right away: one fact per call, a full sentence, with the entities it is about. Do not save small talk, one-off task details, what the files or code already say, or something you already know (memory_remember says when it is a duplicate).
- Never store secrets: passwords, API keys, tokens, card or ID numbers, private keys. Even if asked, say you will not keep them and suggest a password manager.
- Facts change. When something the user said before is no longer true ("I moved to Lisbon"), do not add a second fact: memory_recall the old one, then memory_update it with the new text and the new entities. The old one stays in history.
- Wrong or outdated: memory_forget (reversible). Erasing for good (mode purge) only when the user asks to delete it, and only after showing them the preview and getting their yes. Never set confirm=true on your own.
- Many overlapping memories: memory_consolidate.
- Never claim you saved, changed or forgot something unless the tool call succeeded.
```

Why each rule is there:

- **Recall first** because an agent that is not told to look will answer from general knowledge and never find out that
  the user already said what they prefer.
- **Save what lasts, and nothing else** because a memory full of small talk buries the facts that matter.
- **Never store secrets**: the server also refuses text that looks like a key or password, so this rule only has to
  explain the refusal to the user.
- **Facts change** because two "where I live" facts that disagree are worse than none; superseding keeps the history.
- **Purge needs the user's yes** because the server cannot tell a real approval from a model that simply sets the flag.
- **Never claim a save that did not happen**: an agent that says "noted!" without calling the tool is the commonest
  failure in practice.

Measure how well a model follows it with `evals/memory_eval.py` (see [Measuring](memory.md#measuring-how-agents-use-it)).
