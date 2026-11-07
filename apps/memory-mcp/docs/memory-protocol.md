# Memory protocol

The rules an agent follows to use the [memory](memory.md) well. The server already sends them to every client in its
instructions (and as the MCP prompt `memory_protocol`). Some clients do not show server instructions to the model; for
those, paste this block into the file the client always reads: `AGENTS.md` (opencode, Codex and others) or `CLAUDE.md`
(Claude Code).

```text
LONG-TERM MEMORY. The memory_* tools are always in your tool list: call them directly, not through search_tools or call_tool.
- Recall first. Before answering anything that may depend on the user, their people, projects, preferences or prior decisions, call memory_recall. Default reads cover user and current project only; specify scope to read a different scope.
- Proactively call memory_remember for durable, non-obvious discoveries, decisions and their rationale, corrections and preferences that will help future work, even when inferred from investigation. Save one concise self-contained fact per call with relevant entities and source. Use scope='user' for facts, discoveries and preferences applicable across projects; project-specific discoveries belong in the current project. Do not save boilerplate, readily rediscoverable code, transient details, or raw conversation. Distinguish guesses from verified facts and set lower confidence for uncertainty; do not present guesses as fact.
- Respect privacy and minimization. Ask before retaining particularly sensitive personal information. Never store secrets: passwords, API keys, tokens, card or ID numbers, private keys; even if asked, say you will not keep them and suggest a password manager.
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
