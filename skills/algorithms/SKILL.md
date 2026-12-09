---
name: algorithms
description: Solve graph, flow, geometry, matching, assignment and scheduling problems exactly with the Vulcanus algo CLI instead of writing the algorithm. Use for shortest paths or routes, spanning trees, dependency order or cycles, clusters and components, max flow and bottlenecks, convex hulls, nearest neighbours, fuzzy name matching or deduplication, worker-to-job assignment, and critical-path project schedules.
---

# Algorithms

Use the `algo` CLI through the shell instead of hand-writing these algorithms: it is exact, tested and fast. In Vulcanus, use the exact invocation prefix for `algo` from the app's CLI capability note (it may be `bun run .../apps/algo/src/index.ts` rather than a bare `vulcanus-algo`). Start with `algo list`, then `algo <tool> --help`.

Put the data in a file in the working folder first: CSV with a header row, JSON (an array of objects) or JSONL. Every tool prints one JSON result on stdout; errors go to stderr. Exit codes: 0 success, 1 failed (bad data, unknown node), 2 invalid arguments. Tools with large results take `--out result.json` to also save the full result.

| Problem | Tool | Input |
|---|---|---|
| Shortest route, cheapest chain, distance to every node | `shortest_path --edges e.csv --from A [--to B] [--directed]` | edges: `source,target,weight` |
| Cheapest network connecting everything; clusters | `minimum_spanning_tree --edges e.csv [--maximum]` | edges |
| Build/task order, prerequisite order, "is there a cycle?" | `topological_sort --edges e.csv` | directed edges (`a,b` = a before b) |
| Groups, islands, dependency cycles | `connected_components --edges e.csv [--directed]` | edges |
| Throughput, bottleneck, bipartite matching | `max_flow --edges e.csv --source s --sink t` | edges with capacity as weight |
| Enclosing polygon, area of a point cloud | `convex_hull --points p.csv` | `id,x,y` |
| Closest stores, k nearest neighbours, lon/lat distance | `nearest_neighbors --points p.csv [--queries q.csv] --k 3 [--metric haversine]` | `id,x,y` (x = longitude for haversine) |
| Match or deduplicate messy names | `fuzzy_match --queries q.txt --candidates c.txt [--method token_set]` | one string per line, or CSV/JSON + `--column` |
| Assign workers to jobs, optimal pairing | `assign --matrix costs.csv [--maximize]` | matrix: first column row ids, header column ids |
| Project plan, critical path, slack | `schedule_tasks --tasks t.csv` | `id,duration,depends` (depends: `a;b`) |

Column names are flags (`--source-column`, `--weight-column`, `--x-column`, `--id-column`, ...): map them instead of rewriting the file. Missing edge weights count as 1.

Report the answer with what it means for the user's question (the route, the bottleneck edges in the min cut, the critical tasks and their slack). Mention assumptions you made about the data, such as undirected edges or units. Shortest paths need non-negative weights; for very large point sets (over ~100k points × queries) say that nearest-neighbour search is brute force. If the CLI is unavailable or disabled, say so before writing your own implementation.
