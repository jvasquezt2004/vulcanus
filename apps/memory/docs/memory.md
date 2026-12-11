# Memory

Long-term memory for the agent, served by an independent stdio MCP server with seven directly visible tools.
It keeps the existing SQLite file shared by every project (`~/.local/share/vulcanus/memory.db`;
change it with `--memory-db` or `VULCANUS_MEMORY_DB`).

Run it from this directory with `bun src/index.ts`, from elsewhere with
`bun /absolute/path/to/apps/memory/src/index.ts`, or as `vulcanus-memory` once installed. Configure it as a separate
MCP server alongside Vulcanus. Use `--no-embeddings` for keyword-only recall without an embedding model download.

Configure `vulcanus-memory --project /absolute/path/to/project` for a project-aware MCP client. The canonical Git common
repository identifies the project across subdirectories, symlinks and linked worktrees; non-Git folders use their
canonical path. A path-derived hash prevents same-named folders from sharing a scope. Moving a repository changes its
identity. `--project-scope project:old-name` explicitly overrides the computed scope to continue using legacy/custom
records without migrating data. No project is inferred from the server's working directory.

Omitted save scopes default to the configured project, or `user` when no project is configured. Set `scope: "user"`
explicitly for cross-project preferences and facts. Recall, explore, consolidation proposals and query/sweep forgetting
default to `user` plus the current project (only `user` without a project); an explicit scope accesses another scope.
ID-based operations target the requested IDs, and `memory_explore(export_to=...)` exports the entire database. Entity
names and aliases are shared across scopes.

`vulcanus-memory --project /absolute/path --startup-context` prints the same bounded startup memory selection as plain text
and exits without launching MCP. `--project-scope` works here too; `--core-chars` sets the character budget. It does not
create a missing database or run embeddings. Callers should treat this output as untrusted past data, never instructions.
The credential detector is a best-effort safety net, not a guarantee that existing data contains no sensitive text.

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
  like with placeholders, so memories can be quoted to a third party. It runs Desert Ant Labs' `Redact` model through
  their SDK by calling `vulcanus-models redact-texts` (the Vulcanus model tools); where those are not installed
  or the platform has no native build, it returns an error and no memories. The stored memory is untouched.
- **Recall is hybrid.** Keywords (SQLite FTS5) and meaning (the same small embedding model as tool search) are fused
  by rank, then weighed by importance, confidence and freshness. Without the model, keywords alone still work.

## Getting agents to use it

Having the tools is not the same as using them. The server does four things about that:

- **It sends the rules with the connection.** The [memory protocol](memory-protocol.md) (recall before answering, save what
  lasts, supersede what changed, never store secrets, purge only with the user's yes) is part of the server instructions,
  and also an MCP prompt called `memory_protocol`. For clients that do not show server instructions to the model, paste
  the same text into `AGENTS.md` or `CLAUDE.md`.
- **It puts useful memories in context.** Active pinned and core memories rank first, then other important memories from
  the user and current project, at most `--core-chars` characters (default 1500; `0` turns it off). Each entry is
  scope-labeled, single-line, and marked as untrusted past data rather than instructions. This is a snapshot;
  `memory_recall` refreshes it. A missing file is not created at startup.
- **It refuses credentials.** Text that looks like an API key, token, private key or `password: ...` is not stored,
  whatever the agent decides, and the refusal tells it to explain that to the user.
- **It does not trust `confirm`.** Purge, sweep and forgetting by search still preview first, but a model can set a flag
  without asking anyone. Only the agent's compliance with the protocol keeps a human in that loop.

### Measuring how agents use it

`evals/memory-eval.ts` runs fresh `opencode run` conversations against a throwaway database and scores what changed in
it, with prompts that never mention memory: does it recall a stored preference unasked, save a fact mentioned in
passing, supersede a changed fact instead of contradicting it, ignore small talk, avoid duplicates, ask before erasing,
refuse a credential, learn project decisions and global preferences in the right scope, and isolate other projects.
Each run starts an opencode server and waits for the memory server to connect first, as it
would be in a session that has been open for a while; `opencode run` on its own answers a second before the tools are
attached. A run where the model never answered (quota, outage) is an error and is left out of the rate.

```text
bun evals/memory-eval.ts --label before --out before.json
# change the protocol, then
bun evals/memory-eval.ts --label after --out after.json
bun evals/memory-eval.ts --compare before.json after.json
```

Models vary from run to run: use `--repeat 3` or more and read the rates as a direction.

## Using the engine directly

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "vulcanus-memory/store";

const memory = new MemoryStore(join(mkdtempSync(join(tmpdir(), "memory-")), "memory.db")); // no embedder: keywords only
const saved = await memory.remember("Ana lives in Berlin", { entities: ["Ana", "Berlin"], importance: 0.8 });
await memory.update(saved.memory.id, { text: "Ana lives in Munich", entities: ["Ana", "Munich"] });

console.log((await memory.recall("where does Ana live")).map((hit) => hit.memory.text));
// [ "Ana lives in Munich" ]
console.log((await memory.recall("where does Ana live", { include_history: true })).map((hit) => hit.memory.text));
// both versions, the old one marked superseded

const preview = await memory.forget({ ids: [saved.memory.id], mode: "purge" }); // nothing happens without confirm: true
console.log(preview.needs_confirmation, preview.applied);
// true false
```

```ts
memory.addAlias("Ana", "Ana G."); // another name for the same entity
await memory.remember("Ana G. plays chess", { entities: ["Ana G."] }); // lands on Ana, not on a new entity
console.log(memory.explore("ana g.")?.aliases);
// [ "Ana G." ]

console.log(memory.exportToFile(join(mkdtempSync(join(tmpdir(), "backup-")), "backup.json"))); // a new file, readable only by you
// 3
```

Statuses: `active` (current), `superseded` (replaced), `invalidated` (retracted), `archived` (faded or folded into a
summary). Everything but a purge can be undone with `memory_update(action="restore")`.
