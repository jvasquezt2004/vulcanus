/** Known answers for every algorithm, and the CLI contract (list, --help, exit codes, catalog). */
import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { components, maxFlow, shortestPath, spanningTree, topologicalSort, type Edge } from "../src/graph";
import { assign, convexHull, jaroWinkler, levenshtein, nearest, schedule, similarity } from "../src/solvers";
import { splitCsv } from "../src/data";

const ROOT = path.join(import.meta.dir, "..");
const edges = (spec: string, weights = true): Edge[] =>
  spec.split(" ").map((e) => {
    const [a, b, w] = e.split(/[->:]+/);
    return { source: a!, target: b!, weight: weights && w ? Number(w) : 1 };
  });
const work = fs.mkdtempSync(path.join(os.tmpdir(), "algo-"));
const file = (name: string, text: string) => {
  const full = path.join(work, name);
  fs.writeFileSync(full, text);
  return full;
};
const cli = (...args: string[]) => {
  const out = Bun.spawnSync([process.execPath, path.join(ROOT, "src/index.ts"), ...args], { cwd: work });
  return { code: out.exitCode, json: () => JSON.parse(out.stdout.toString()), stdout: out.stdout.toString(), stderr: out.stderr.toString() };
};

describe("graphs", () => {
  const g = edges("A->B:4 A->C:2 C->B:1 B->D:5 C->D:8 D->E:3");

  test("shortest path, directed and not, and all distances", () => {
    expect(shortestPath(g, true, "A", "E")).toMatchObject({ distance: 11, path: ["A", "C", "B", "D", "E"] });
    expect(shortestPath(g, true, "E", "A")).toMatchObject({ reachable: false, path: [] });
    expect(shortestPath(g, false, "E", "A")).toMatchObject({ distance: 11 });
    expect(shortestPath(g, true, "A").distances).toEqual({ A: 0, C: 2, B: 3, D: 8, E: 11 });
    expect(() => shortestPath([{ source: "A", target: "B", weight: -1 }], true, "A", "B")).toThrow("Negative weights");
    expect(() => shortestPath(g, true, "Z")).toThrow('Node "Z"');
  });

  test("spanning tree and forest", () => {
    const mst = spanningTree(g);
    expect(mst.total_weight).toBe(11);
    expect(mst.edges).toHaveLength(4);
    expect(spanningTree(g, true).total_weight).toBe(4 + 8 + 5 + 3);
    expect(spanningTree(edges("A->B C->D")).trees).toBe(2);
  });

  test("topological order or a cycle", () => {
    const order = topologicalSort(g).order!;
    for (const e of g) expect(order.indexOf(e.source)).toBeLessThan(order.indexOf(e.target));
    const cyclic = topologicalSort(edges("A->B B->C C->A C->D"));
    expect(cyclic.acyclic).toBe(false);
    expect(cyclic.cycle!.slice(0, -1).sort()).toEqual(["A", "B", "C"]);
  });

  test("components and strongly connected components", () => {
    expect(components(edges("A->B C->D D->E"), false)).toEqual([["C", "D", "E"], ["A", "B"]]);
    expect(components(edges("A->B B->C C->A C->D D->E E->D"), true)).toEqual([["A", "B", "C"], ["D", "E"]]);
    // Deep chains must not overflow the stack.
    const chain = Array.from({ length: 20000 }, (_, i) => ({ source: `n${i}`, target: `n${i + 1}`, weight: 1 }));
    expect(components(chain, true)).toHaveLength(20001);
  });

  test("max flow matches the classic example, with a cut of equal capacity", () => {
    // CLRS 26.1: max flow 23.
    const clrs = edges("s->v1:16 s->v2:13 v2->v1:4 v1->v3:12 v3->v2:9 v2->v4:14 v4->v3:7 v3->t:20 v4->t:4");
    const result = maxFlow(clrs, "s", "t");
    expect(result.max_flow).toBe(23);
    expect(result.min_cut.reduce((s, e) => s + e.capacity, 0)).toBe(23);
  });
});

describe("solvers", () => {
  test("convex hull, area and perimeter", () => {
    const square = [
      [0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0],
    ].map(([x, y], i) => ({ id: String(i), x: x!, y: y! }));
    const hull = convexHull(square);
    expect(hull.hull.map((p) => p.id)).toEqual(["0", "1", "2", "3"]);
    expect(hull.area).toBe(4);
    expect(hull.perimeter).toBe(8);
  });

  test("nearest neighbours, euclidean and haversine", () => {
    const pts = [
      { id: "a", x: 0, y: 0 }, { id: "b", x: 1, y: 0 }, { id: "c", x: 5, y: 5 },
    ];
    expect(nearest(pts, pts, 1, "euclidean").map((r) => r.neighbors[0]!.id)).toEqual(["b", "a", "b"]);
    // Paris to London is about 344 km.
    const cities = [{ id: "paris", x: 2.3522, y: 48.8566 }, { id: "london", x: -0.1276, y: 51.5072 }];
    expect(nearest(cities, cities, 1, "haversine")[0]!.neighbors[0]!.distance).toBeCloseTo(344, -1);
  });

  test("string similarity", () => {
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(jaroWinkler("martha", "marhta")).toBeCloseTo(0.9611, 3);
    expect(similarity("Acme Corp.", "acme corp", "levenshtein")).toBeGreaterThan(0.85);
    expect(similarity("Smith, John", "John Smith", "token_set")).toBe(1);
    expect(similarity("José", "jose", "jaro_winkler")).toBe(1);
  });

  test("assignment, square, rectangular and maximizing", () => {
    expect(assign([[4, 1, 3], [2, 0, 5], [3, 2, 2]], false)).toEqual({ pairs: [[0, 1], [1, 0], [2, 2]], total: 5 });
    expect(assign([[1, 9, 9, 9], [9, 9, 2, 9]], false)).toEqual({ pairs: [[0, 0], [1, 2]], total: 3 });
    expect(assign([[1, 5], [4, 2]], true).total).toBe(9);
  });

  test("critical path schedule", () => {
    const plan = schedule([
      { id: "design", duration: 3, depends: [] },
      { id: "build", duration: 5, depends: ["design"] },
      { id: "docs", duration: 2, depends: ["design"] },
      { id: "ship", duration: 1, depends: ["build", "docs"] },
    ]);
    expect(plan.makespan).toBe(9);
    expect(plan.critical_path).toEqual(["design", "build", "ship"]);
    expect(plan.tasks.find((t) => t.id === "docs")).toMatchObject({ earliest_start: 3, slack: 3, critical: false });
    expect(() => schedule([{ id: "a", duration: 1, depends: ["b"] }, { id: "b", duration: 1, depends: ["a"] }])).toThrow("cycle");
  });

  test("CSV with quotes, CRLF and a BOM", () => {
    expect(splitCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });
});

describe("cli", () => {
  test("list, --help, errors and exit codes", () => {
    expect(cli("list").stdout).toContain("schedule_tasks");
    expect(cli("assign", "--help").stdout).toContain("--matrix");
    expect(cli("nope").code).toBe(2);
    expect(cli("shortest_path").code).toBe(2);
    const missing = cli("shortest_path", "--edges", "none.csv", "--from", "A");
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("No file at");
  });

  test("tools read CSV and JSON and can write their result to a file", () => {
    file("g.json", JSON.stringify([{ from: "a", to: "b", km: 2 }, { from: "b", to: "c", km: 3 }]));
    const result = cli("shortest_path", "--edges", "g.json", "--from", "a", "--to", "c", "--source-column", "from", "--target-column", "to", "--weight-column", "km", "--out", "r.json");
    expect(result.code).toBe(0);
    expect(result.json()).toMatchObject({ distance: 5, result_file: path.join(fs.realpathSync(work), "r.json") });
    file("m.csv", "worker,job1,job2\nann,3,1\nbob,2,4\n");
    expect(cli("assign", "--matrix", "m.csv").json()).toEqual({
      total: 3,
      assignments: [{ row: "ann", column: "job2", value: 1 }, { row: "bob", column: "job1", value: 2 }],
    });
    file("t.csv", "id,duration,depends\na,2,\nb,3,a\nc,1,a;b\n");
    expect(cli("schedule_tasks", "--tasks", "t.csv").json().makespan).toBe(6);
    file("q.txt", "Jon Smth\n");
    file("c.txt", "John Smith\nJane Doe\n");
    expect(cli("fuzzy_match", "--queries", "q.txt", "--candidates", "c.txt", "--top-k", "1").json().results[0].matches[0].candidate).toBe("John Smith");
  });

  test("the committed catalog matches the tools (regenerate: bun run catalog)", () => {
    const out = cli("catalog");
    expect(out.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"))).toEqual(out.json());
  });
});
