/** Geometry, string matching, assignment and scheduling. */

export interface Point {
  id: string;
  x: number;
  y: number;
}

/** Andrew's monotone chain: the hull counter-clockwise, with its area and perimeter. */
export function convexHull(points: Point[]) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = sorted.filter((p, i) => i === 0 || p.x !== sorted[i - 1]!.x || p.y !== sorted[i - 1]!.y);
  if (unique.length < 3) return { hull: unique, area: 0, perimeter: unique.length === 2 ? 2 * dist(unique[0]!, unique[1]!) : 0 };
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (const p of [...unique].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let area = 0;
  let perimeter = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    area += a.x * b.y - b.x * a.y;
    perimeter += dist(a, b);
  }
  return { hull, area: Math.abs(area) / 2, perimeter };
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/** The k nearest points to each query (Euclidean, or haversine kilometres for lon/lat). */
export function nearest(points: Point[], queries: Point[], k: number, metric: "euclidean" | "haversine") {
  const measure =
    metric === "haversine"
      ? (a: Point, b: Point) => {
          const rad = Math.PI / 180;
          const dLat = (b.y - a.y) * rad;
          const dLon = (b.x - a.x) * rad;
          const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.y * rad) * Math.cos(b.y * rad) * Math.sin(dLon / 2) ** 2;
          return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
        }
      : dist;
  return queries.map((query) => {
    const best: { id: string; distance: number }[] = [];
    for (const p of points) {
      if (p.id === query.id && p.x === query.x && p.y === query.y) continue;
      const d = measure(query, p);
      if (best.length < k || d < best[best.length - 1]!.distance) {
        let i = best.length;
        while (i > 0 && best[i - 1]!.distance > d) i--;
        best.splice(i, 0, { id: p.id, distance: d });
        if (best.length > k) best.pop();
      }
    }
    return { query: query.id, neighbors: best };
  });
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]!;
}

export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatch = new Array<boolean>(a.length).fill(false);
  const bMatch = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - window); j < Math.min(b.length, i + window + 1); j++) {
      if (bMatch[j] || a[i] !== b[j]) continue;
      aMatch[i] = bMatch[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let t = 0;
  for (let i = 0, j = 0; i < a.length; i++) {
    if (!aMatch[i]) continue;
    while (!bMatch[j]) j++;
    if (a[i] !== b[j]) t++;
    j++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

export type Method = "levenshtein" | "jaro_winkler" | "token_set";

const normalize = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const tokens = (text: string) => normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Similarity in [0, 1]. */
export function similarity(a: string, b: string, method: Method): number {
  const x = normalize(a);
  const y = normalize(b);
  if (method === "jaro_winkler") return jaroWinkler(x, y);
  if (method === "token_set") {
    // Order-insensitive: compare the sorted token sets, crediting a set contained in the other.
    const ta = new Set(tokens(a));
    const tb = new Set(tokens(b));
    const shared = [...ta].filter((t) => tb.has(t)).sort().join(" ");
    const onlyA = [...ta].filter((t) => !tb.has(t)).sort().join(" ");
    const onlyB = [...tb].filter((t) => !ta.has(t)).sort().join(" ");
    const lev = (p: string, q: string) => (p.length + q.length ? 1 - levenshtein(p, q) / Math.max(p.length, q.length) : 1);
    const left = [shared, onlyA].filter(Boolean).join(" ");
    const right = [shared, onlyB].filter(Boolean).join(" ");
    return Math.max(lev(left, right), shared ? Math.max(lev(shared, left), lev(shared, right)) : 0);
  }
  const longest = Math.max(x.length, y.length);
  return longest ? 1 - levenshtein(x, y) / longest : 1;
}

/** Hungarian algorithm (Kuhn-Munkres, O(n³)) on a possibly rectangular cost matrix. */
export function assign(costs: number[][], maximize: boolean): { pairs: [number, number][]; total: number } {
  const rows = costs.length;
  const cols = costs[0]?.length ?? 0;
  const n = Math.max(rows, cols);
  const top = Math.max(0, ...costs.flat());
  const cost = (i: number, j: number) => (i < rows && j < cols ? (maximize ? top - costs[i]![j]! : costs[i]![j]!) : 0);
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const p = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]!]! += delta;
          v[j]! -= delta;
        } else minv[j]! -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const pairs: [number, number][] = [];
  for (let j = 1; j <= n; j++) {
    const i = p[j]! - 1;
    if (i < rows && j - 1 < cols) pairs.push([i, j - 1]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return { pairs, total: pairs.reduce((s, [i, j]) => s + costs[i]![j]!, 0) };
}

export interface Task {
  id: string;
  duration: number;
  depends: string[];
}

/** Critical path method: earliest/latest times, slack, the critical path and the makespan. */
export function schedule(tasks: Task[]) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (byId.size !== tasks.length) throw new Error("Task ids must be unique");
  for (const t of tasks) {
    if (t.duration < 0) throw new Error(`Task "${t.id}" has a negative duration`);
    for (const d of t.depends) if (!byId.has(d)) throw new Error(`Task "${t.id}" depends on unknown task "${d}"`);
  }
  const order: string[] = [];
  const indegree = new Map(tasks.map((t) => [t.id, t.depends.length]));
  const children = new Map<string, string[]>(tasks.map((t) => [t.id, []]));
  for (const t of tasks) for (const d of t.depends) children.get(d)!.push(t.id);
  const ready = tasks.filter((t) => !t.depends.length).map((t) => t.id);
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const c of children.get(id)!) {
      indegree.set(c, indegree.get(c)! - 1);
      if (!indegree.get(c)) ready.push(c);
    }
  }
  if (order.length !== tasks.length) {
    throw new Error(`The dependencies have a cycle among: ${tasks.filter((t) => !order.includes(t.id)).map((t) => t.id).join(", ")}`);
  }
  const es = new Map<string, number>();
  for (const id of order) es.set(id, Math.max(0, ...byId.get(id)!.depends.map((d) => es.get(d)! + byId.get(d)!.duration)));
  const makespan = Math.max(0, ...tasks.map((t) => es.get(t.id)! + t.duration));
  const lf = new Map<string, number>();
  for (const id of [...order].reverse()) {
    lf.set(id, Math.min(makespan, ...children.get(id)!.map((c) => lf.get(c)! - byId.get(c)!.duration)));
  }
  const rows = order.map((id) => {
    const t = byId.get(id)!;
    const slack = lf.get(id)! - t.duration - es.get(id)!;
    return {
      id,
      duration: t.duration,
      earliest_start: es.get(id)!,
      earliest_finish: es.get(id)! + t.duration,
      latest_start: lf.get(id)! - t.duration,
      latest_finish: lf.get(id)!,
      slack,
      critical: Math.abs(slack) < 1e-9,
    };
  });
  // One critical chain from a start to the end, following zero-slack tight dependencies.
  const critical = new Set(rows.filter((r) => r.critical).map((r) => r.id));
  const path: string[] = [];
  let current = rows.find((r) => r.critical && r.earliest_start === 0 && !byId.get(r.id)!.depends.some((d) => critical.has(d)))?.id;
  while (current) {
    path.push(current);
    const finish = es.get(current)! + byId.get(current)!.duration;
    current = children.get(current)!.find((c) => critical.has(c) && Math.abs(es.get(c)! - finish) < 1e-9);
  }
  return { makespan, critical_path: path, tasks: rows };
}
