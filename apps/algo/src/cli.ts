/** The tools and the CLI contract (list / catalog / <tool> --help / <tool> --flags), like vulcanus-charts. */
import * as fs from "node:fs";
import * as z from "zod";
import { runCli, type CliTool } from "vulcanus-kit";
import { column, InputError, numberOf, readMatrix, readRows, writeJson, type Row } from "./data";
import { components, maxFlow, shortestPath, spanningTree, topologicalSort, type Edge } from "./graph";
import { assign, convexHull, nearest, schedule, similarity, type Method, type Point } from "./solvers";

export const NAME = "algo";

const edgesArgs = {
  edges: z.string().describe("CSV or JSON file of edges, one per row: source and target node ids, and optionally a weight."),
  source_column: z.string().default("source").describe("Column holding each edge's start node."),
  target_column: z.string().default("target").describe("Column holding each edge's end node."),
  weight_column: z.string().default("weight").describe("Column holding each edge's weight (distance, cost, capacity); missing weights count as 1."),
};

function readEdges(args: { edges: string; source_column: string; target_column: string; weight_column: string }): Edge[] {
  const rows = readRows(args.edges);
  column(rows, args.source_column, args.edges);
  column(rows, args.target_column, args.edges);
  return rows.map((row) => ({
    source: String(row[args.source_column]),
    target: String(row[args.target_column]),
    weight: numberOf(row, args.weight_column, 1, args.edges),
  }));
}

function readPoints(file: string, x: string, y: string, id: string): Point[] {
  const rows = readRows(file);
  column(rows, x, file);
  column(rows, y, file);
  return rows.map((row: Row, i) => ({
    id: row[id] === undefined || row[id] === null ? String(i) : String(row[id]),
    x: numberOf(row, x, NaN, file),
    y: numberOf(row, y, NaN, file),
  })).filter((p) => {
    if (Number.isNaN(p.x) || Number.isNaN(p.y)) throw new InputError(`${file}: point ${p.id} has a missing coordinate`);
    return true;
  });
}

/** Results that may be large can be written to a file instead of stdout. */
const out = z.string().optional().describe("Also write the full result as JSON to this path (for large results).");
const save = <T extends object>(result: T, path?: string): T & { result_file?: string } =>
  path ? { ...result, result_file: writeJson(path, result) } : result;

function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (args: z.infer<z.ZodObject<S>>) => object): CliTool<any, any> {
  const schema = z.object(shape);
  return {
    name,
    description,
    argsSchema: schema as never,
    run: (args: unknown) => {
      try {
        return run(schema.parse(args) as never);
      } catch (error) {
        if (error instanceof InputError || error instanceof Error) throw new Error(error.message);
        throw error;
      }
    },
  };
}

export const TOOLS: CliTool<any, any>[] = [
  tool(
    "shortest_path",
    "Find the shortest (least total weight) path between two nodes of a graph, or the distance to every node from one start (Dijkstra). For routes, dependency distances, cheapest chains; weights must be non-negative.",
    {
      ...edgesArgs,
      from: z.string().describe("Start node id."),
      to: z.string().optional().describe("End node id; leave out for the distance to every reachable node."),
      directed: z.boolean().default(false).describe("Edges go only from source to target."),
      out,
    },
    (a) => save(shortestPath(readEdges(a), a.directed, a.from, a.to), a.out),
  ),
  tool(
    "minimum_spanning_tree",
    "Connect every node with the least total edge weight (Kruskal): cheapest network, clustering by cutting the longest tree edges. Returns the chosen edges, their total and how many separate trees (forest) there are.",
    { ...edgesArgs, maximum: z.boolean().default(false).describe("Maximum instead of minimum spanning tree."), out },
    (a) => save(spanningTree(readEdges(a), a.maximum), a.out),
  ),
  tool(
    "topological_sort",
    "Order the nodes of a directed graph so every edge points forward (build order, task order, course prerequisites), or report a cycle that makes it impossible.",
    { ...edgesArgs, out },
    (a) => save(topologicalSort(readEdges(a)), a.out),
  ),
  tool(
    "connected_components",
    "Group the nodes of a graph into connected components (undirected), or strongly connected components (directed, Tarjan): clusters, islands, dependency cycles. Largest first.",
    { ...edgesArgs, directed: z.boolean().default(false).describe("Strongly connected components of the directed graph."), out },
    (a) => {
      const groups = components(readEdges(a), a.directed);
      return save({ count: groups.length, sizes: groups.map((g) => g.length), components: groups }, a.out);
    },
  ),
  tool(
    "max_flow",
    "Maximum flow from a source to a sink where edge weights are capacities (Edmonds-Karp), with the flow on each edge and a minimum cut: throughput, bottlenecks, bipartite matching.",
    {
      ...edgesArgs,
      source: z.string().describe("Node the flow starts from."),
      sink: z.string().describe("Node the flow ends at."),
      out,
    },
    (a) => save(maxFlow(readEdges(a), a.source, a.sink), a.out),
  ),
  tool(
    "convex_hull",
    "The convex hull of 2D points (smallest convex polygon containing them), counter-clockwise, with its area and perimeter.",
    {
      points: z.string().describe("CSV or JSON file of points."),
      x_column: z.string().default("x").describe("Column with the x coordinate (or longitude)."),
      y_column: z.string().default("y").describe("Column with the y coordinate (or latitude)."),
      id_column: z.string().default("id").describe("Column with a point id; row numbers when absent."),
    },
    (a) => convexHull(readPoints(a.points, a.x_column, a.y_column, a.id_column)),
  ),
  tool(
    "nearest_neighbors",
    "For each query point, the k nearest points of a set: Euclidean, or haversine kilometres for longitude/latitude. Without queries, each point's nearest other points.",
    {
      points: z.string().describe("CSV or JSON file of the points to search."),
      queries: z.string().optional().describe("CSV or JSON file of query points (same columns); leave out to query every point against the others."),
      k: z.number().int().min(1).max(1000).default(5).describe("How many neighbours per query."),
      metric: z.enum(["euclidean", "haversine"]).default("euclidean").describe("haversine: x is longitude and y latitude, in degrees; distances in km."),
      x_column: z.string().default("x").describe("Column with the x coordinate (or longitude)."),
      y_column: z.string().default("y").describe("Column with the y coordinate (or latitude)."),
      id_column: z.string().default("id").describe("Column with a point id; row numbers when absent."),
      out,
    },
    (a) => {
      const points = readPoints(a.points, a.x_column, a.y_column, a.id_column);
      const queries = a.queries ? readPoints(a.queries, a.x_column, a.y_column, a.id_column) : points;
      return save({ metric: a.metric, results: nearest(points, queries, a.k, a.metric) }, a.out);
    },
  ),
  tool(
    "fuzzy_match",
    "Match messy strings to the closest candidates (names, products, addresses): Jaro-Winkler, Levenshtein or order-insensitive token-set similarity, accent and case insensitive. Returns the top candidates per query with a score in [0, 1].",
    {
      queries: z.string().describe("Text file with one query per line, or CSV/JSON with a `column`."),
      candidates: z.string().describe("Text file with one candidate per line, or CSV/JSON with a `column`."),
      column: z.string().default("name").describe("Column to read from CSV/JSON inputs."),
      method: z.enum(["jaro_winkler", "levenshtein", "token_set"]).default("token_set").describe("token_set ignores word order and extra words; jaro_winkler favours shared prefixes; levenshtein counts edits."),
      top_k: z.number().int().min(1).max(100).default(3).describe("Candidates returned per query."),
      min_score: z.number().min(0).max(1).default(0).describe("Drop candidates scoring below this."),
      out,
    },
    (a) => {
      const list = (file: string) =>
        /\.(csv|json|jsonl|ndjson)$/i.test(file)
          ? readRows(file).map((r) => String(r[a.column] ?? ""))
          : fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l: string) => l.trim());
      const candidates: string[] = list(a.candidates);
      const results = list(a.queries).map((query: string) => ({
        query,
        matches: candidates
          .map((candidate) => ({ candidate, score: Math.round(similarity(query, candidate, a.method as Method) * 1e4) / 1e4 }))
          .filter((m) => m.score >= a.min_score)
          .sort((x, y) => y.score - x.score)
          .slice(0, a.top_k),
      }));
      return save({ method: a.method, results }, a.out);
    },
  ),
  tool(
    "assign",
    "Optimal one-to-one assignment (Hungarian algorithm): workers to jobs, riders to drivers, rows to columns, minimizing (or maximizing) total cost. The matrix may be rectangular; the smaller side is fully assigned.",
    {
      matrix: z.string().describe("CSV cost matrix: header row of column ids, first column the row ids, numeric cells."),
      maximize: z.boolean().default(false).describe("Maximize the total (scores, profits) instead of minimizing cost."),
    },
    (a) => {
      const { rows, columns, values } = readMatrix(a.matrix);
      const { pairs, total } = assign(values, a.maximize);
      return { total, assignments: pairs.map(([i, j]) => ({ row: rows[i]!, column: columns[j]!, value: values[i]![j]! })) };
    },
  ),
  tool(
    "schedule_tasks",
    "Critical path scheduling: from tasks with durations and dependencies, the earliest and latest start/finish of each, its slack, the critical path and the total duration (makespan).",
    {
      tasks: z.string().describe("CSV or JSON file of tasks: an id, a duration and the ids it depends on."),
      id_column: z.string().default("id").describe("Column with the task id."),
      duration_column: z.string().default("duration").describe("Column with the task duration."),
      depends_column: z.string().default("depends").describe("Column with the ids it waits for, separated by ; | or spaces (or a JSON array)."),
    },
    (a) => {
      const rows = readRows(a.tasks);
      column(rows, a.id_column, a.tasks);
      column(rows, a.duration_column, a.tasks);
      return schedule(
        rows.map((row) => {
          const raw = row[a.depends_column];
          const depends = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[;|,\s]+/).filter(Boolean);
          return { id: String(row[a.id_column]), duration: numberOf(row, a.duration_column, 0, a.tasks), depends };
        }),
      );
    },
  ),
];

export async function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  return await runCli(NAME, TOOLS, {}, argv);
}
