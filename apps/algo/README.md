# vulcanus-algo

A CLI of exact algorithms for coding agents, so they run a tested implementation instead of writing one:
graphs, flows, geometry, string matching, assignment and scheduling over CSV/JSON files. Bun/TypeScript,
no dependencies beyond the shared `vulcanus-kit` CLI contract; the [algorithms skill](../../skills/algorithms/SKILL.md)
tells agents when to use it.

| Tool | Algorithm |
|---|---|
| `shortest_path` | Dijkstra (one target, or distances to every node) |
| `minimum_spanning_tree` | Kruskal with union-find (minimum or maximum; forests) |
| `topological_sort` | Kahn's algorithm, or one cycle when there is none |
| `connected_components` | BFS components; iterative Tarjan SCC for directed graphs |
| `max_flow` | Edmonds-Karp, with per-edge flow and a minimum cut |
| `convex_hull` | Andrew's monotone chain, area and perimeter |
| `nearest_neighbors` | k nearest, Euclidean or haversine km (brute force) |
| `fuzzy_match` | Jaro-Winkler, Levenshtein, token-set similarity (accent/case-insensitive) |
| `assign` | Hungarian algorithm, O(n³), rectangular matrices, minimize or maximize |
| `schedule_tasks` | Critical path method: earliest/latest times, slack, makespan |

```bash
cd apps/algo
bun src/index.ts list
bun src/index.ts shortest_path --help
bun src/index.ts shortest_path --edges roads.csv --from A --to E
bun run catalog      # regenerate catalog.json after changing a tool
bun test && bunx tsc --noEmit
```

Inputs are CSV (header row), JSON arrays of objects, or JSONL, relative to the working folder; column names
are flags (`--source-column`, `--x-column`, ...). Results are one JSON document on stdout (`--out` also writes
it to a file); errors go to stderr with exit code 1, invalid arguments exit with 2.

The desktop discovers it from `vulcanus-capability.json` (a CLI capability): `vulcanus-algo` on PATH, or
`bun run` on this checkout. Releases ship it as `vulcanus-algo` (see `scripts/release`).
