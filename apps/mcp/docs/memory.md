# Memory

Long-term memory for the agent, in one SQLite file shared by every project (`~/.local/share/vulcanus/memory.db`;
change it with `--memory-db` or `VULCANUS_MEMORY_DB`). It is served by seven tools that are always visible, like
`search_tools`.

| Tool | What it is for |
|---|---|
| `memory_remember` | save a fact, preference or event; returns similar memories so a contradiction is noticed |
| `memory_recall` | search by words and by meaning, follow links between memories, ask what was true on a past date |
| `memory_update` | a fact changed (the old one stays in history), fix a typo, or bring a memory back |
| `memory_forget` | retract (reversible), erase for good, or let old unused memories fade |
| `memory_consolidate` | compress: the server proposes groups, the agent writes the summary, the server stores it |
| `memory_explore` | an overview, everything known about one person, place or thing, or a JSON backup of the whole memory (`export_to`) |
| `memory_entity` | one thing under two names: add an alias, rename, or merge two entities |

## How it thinks

- **Nothing is overwritten.** Changing a fact closes the old one (`valid_to`) and links it to the new one, so
  "where did Ana live in March?" still has an answer.
- **The agent is the language model.** The server finds candidates (close memories, groups to merge) and the agent
  decides what they mean. The server never calls a model to write text.
- **Entities link memories.** Saving "Ana works at Acme" with entities `Ana` and `Acme` lets recalling Acme also
  bring up the other things known about Ana.
- **Forgetting needs consent.** Purging, sweeping and forgetting by search only preview until `confirm=true`.
- **Names are tidied, not guessed.** `Ana` and `Ana G.` stay separate until the agent adds an alias or merges them;
  after that, saving, recalling and exploring by either name reach the same entity.
- **Fading is automatic in ranking, optional in storage.** Unused, unimportant memories rank lower as they age
  (pinned ones never do). Start the server with `--auto-sweep` and, once a day, memories that faded completely are
  archived on their own. That is reversible and never deletes; erasing still needs a confirmed purge.
- **Personal data can be hidden on the way out.** `memory_recall(redact=true)` replaces names, emails, phones and the
  like with placeholders using the [Redact](models/redact.md) model, so memories can be quoted to a third party. The
  stored memory is untouched.
- **Recall is hybrid.** Keywords (SQLite FTS5) and meaning (the same small embedding model as tool search) are fused
  by rank, then weighed by importance, confidence and freshness. Without the model, keywords alone still work.

## Getting agents to use it

Having the tools is not the same as using them. The server does four things about that:

- **It sends the rules with the connection.** The [memory protocol](memory-protocol.md) (recall before answering, save what
  lasts, supersede what changed, never store secrets, purge only with the user's yes) is part of the server instructions,
  and also an MCP prompt called `memory_protocol`. For clients that do not show server instructions to the model, paste
  the same text into `AGENTS.md` or `CLAUDE.md`.
- **It puts the essentials in context.** Pinned memories and those of kind `core` are written into the instructions
  (most important first, one line each, at most `--core-chars` characters, default 1500; `0` turns it off), so the agent
  knows them without calling anything. They are labelled as data the user gave earlier and not as instructions, and each
  is cut to one short line, so a stored sentence cannot give orders. It is a snapshot from when the session started:
  `memory_recall` with no query refreshes it. The file is only read, never created, at startup.
- **It refuses credentials.** Text that looks like an API key, token, private key or `password: ...` is not stored,
  whatever the agent decides, and the refusal tells it to explain that to the user.
- **It does not trust `confirm`.** Purge, sweep and forgetting by search still preview first, but a model can set a flag
  without asking anyone. Only the agent's compliance with the protocol keeps a human in that loop.

### Measuring how agents use it

`evals/memory_eval.py` runs fresh `opencode run` conversations against a throwaway database and scores what changed in
it, with prompts that never mention memory: does it recall a stored preference unasked, save a fact mentioned in
passing, supersede a changed fact instead of contradicting it, ignore small talk, avoid duplicates, ask before erasing,
and refuse a credential. Each run starts an opencode server and waits for the memory server to connect first, as it
would be in a session that has been open for a while; `opencode run` on its own answers a second before the tools are
attached. A run where the model never answered (quota, outage) is an error and is left out of the rate.

```text
uv run python evals/memory_eval.py --label before --out before.json
# change the protocol, then
uv run python evals/memory_eval.py --label after --out after.json
uv run python evals/memory_eval.py --compare before.json after.json
```

Models vary from run to run: use `--repeat 3` or more and read the rates as a direction.

## Using the engine directly

```python
import tempfile
from pathlib import Path

from vulcanus.memory import MemoryStore

memory = MemoryStore(Path(tempfile.mkdtemp()) / "memory.db")   # no embedder: keywords only
saved = memory.remember("Ana lives in Berlin", entities=["Ana", "Berlin"], importance=0.8)
memory.update(saved.memory.id, text="Ana lives in Munich", entities=["Ana", "Munich"])

print([hit.memory.text for hit in memory.recall("where does Ana live")])
# ['Ana lives in Munich']
print([hit.memory.text for hit in memory.recall("where does Ana live", include_history=True)])
# both versions, the old one marked superseded

preview = memory.forget(ids=[saved.memory.id], mode="purge")        # nothing happens without confirm=True
assert preview.needs_confirmation and not preview.applied
```

```python
memory.add_alias("Ana", "Ana G.")                  # another name for the same entity
memory.remember("Ana G. plays chess", entities=["Ana G."])   # lands on Ana, not on a new entity
print(memory.explore("ana g.")["aliases"])
# ['Ana G.']

print(memory.export_to_file(Path(tempfile.mkdtemp()) / "backup.json"))   # a new file, readable only by you
# 3
```

Statuses: `active` (current), `superseded` (replaced), `invalidated` (retracted), `archived` (faded or folded into a
summary). Everything but a purge can be undone with `memory_update(action="restore")`.
