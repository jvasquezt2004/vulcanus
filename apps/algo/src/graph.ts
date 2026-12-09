/** Graph algorithms over an edge list: shortest paths, spanning trees, order, components, flows. */

export interface Edge {
  source: string;
  target: string;
  weight: number;
}

/** A binary min-heap of [priority, item]. */
class Heap<T> {
  private items: [number, T][] = [];
  get size() {
    return this.items.length;
  }
  push(priority: number, item: T) {
    const a = this.items;
    a.push([priority, item]);
    let i = a.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent]![0] <= a[i]![0]) break;
      [a[parent], a[i]] = [a[i]!, a[parent]!];
      i = parent;
    }
  }
  pop(): [number, T] | undefined {
    const a = this.items;
    if (!a.length) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]![0] < a[m]![0]) m = l;
        if (r < a.length && a[r]![0] < a[m]![0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

export function nodesOf(edges: Edge[]): string[] {
  const seen = new Set<string>();
  for (const e of edges) {
    seen.add(e.source);
    seen.add(e.target);
  }
  return [...seen];
}

function adjacency(edges: Edge[], directed: boolean): Map<string, { to: string; weight: number }[]> {
  const adj = new Map<string, { to: string; weight: number }[]>();
  const add = (from: string, to: string, weight: number) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push({ to, weight });
  };
  for (const e of edges) {
    add(e.source, e.target, e.weight);
    if (!directed) add(e.target, e.source, e.weight);
    else if (!adj.has(e.target)) adj.set(e.target, []);
  }
  return adj;
}

/** Dijkstra from `from`; the path to `to`, or every reachable distance when `to` is absent. */
export function shortestPath(edges: Edge[], directed: boolean, from: string, to?: string) {
  if (edges.some((e) => e.weight < 0)) throw new Error("Negative weights are not supported (Dijkstra); remove them or shift all weights");
  const adj = adjacency(edges, directed);
  if (!adj.has(from)) throw new Error(`Node "${from}" is not in the graph`);
  if (to !== undefined && !adj.has(to)) throw new Error(`Node "${to}" is not in the graph`);
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, string>();
  const heap = new Heap<string>();
  heap.push(0, from);
  while (heap.size) {
    const [d, node] = heap.pop()!;
    if (d > (dist.get(node) ?? Infinity)) continue;
    if (node === to) break;
    for (const { to: next, weight } of adj.get(node) ?? []) {
      const nd = d + weight;
      if (nd < (dist.get(next) ?? Infinity)) {
        dist.set(next, nd);
        prev.set(next, node);
        heap.push(nd, next);
      }
    }
  }
  if (to === undefined) {
    return { from, distances: Object.fromEntries([...dist].sort((a, b) => a[1] - b[1])), unreachable: [...adj.keys()].filter((n) => !dist.has(n)) };
  }
  if (!dist.has(to)) return { from, to, reachable: false, distance: null, path: [] as string[] };
  const path = [to];
  while (path[0] !== from) path.unshift(prev.get(path[0]!)!);
  return { from, to, reachable: true, distance: dist.get(to)!, path };
}

/** Kruskal's minimum (or maximum) spanning forest. */
export function spanningTree(edges: Edge[], maximum = false) {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(x) !== root) {
      const next = parent.get(x)!;
      parent.set(x, root);
      x = next;
    }
    return root;
  };
  for (const node of nodesOf(edges)) parent.set(node, node);
  const sorted = [...edges].sort((a, b) => (maximum ? b.weight - a.weight : a.weight - b.weight));
  const chosen: Edge[] = [];
  for (const e of sorted) {
    const a = find(e.source);
    const b = find(e.target);
    if (a === b) continue;
    parent.set(a, b);
    chosen.push(e);
  }
  const roots = new Set(nodesOf(edges).map(find));
  return { edges: chosen, total_weight: chosen.reduce((s, e) => s + e.weight, 0), trees: roots.size };
}

/** Kahn's topological order of a directed graph, or one cycle when there is none. */
export function topologicalSort(edges: Edge[]) {
  const adj = adjacency(edges, true);
  const indegree = new Map<string, number>([...adj.keys()].map((n) => [n, 0]));
  for (const e of edges) indegree.set(e.target, indegree.get(e.target)! + 1);
  const ready = [...indegree].filter(([, d]) => d === 0).map(([n]) => n).sort();
  const order: string[] = [];
  while (ready.length) {
    const node = ready.shift()!;
    order.push(node);
    for (const { to } of adj.get(node)!) {
      indegree.set(to, indegree.get(to)! - 1);
      if (indegree.get(to) === 0) ready.push(to);
    }
  }
  if (order.length === adj.size) return { acyclic: true, order, cycle: null };
  return { acyclic: false, order: null, cycle: findCycle(adj, new Set(order)) };
}

function findCycle(adj: Map<string, { to: string }[]>, done: Set<string>): string[] {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    for (const { to } of adj.get(node) ?? []) {
      if (done.has(to)) continue;
      if (state.get(to) === 1) return [...stack.slice(stack.indexOf(to)), to];
      if (!state.has(to)) {
        const found = visit(to);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };
  for (const node of adj.keys()) {
    if (!done.has(node) && !state.has(node)) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return [];
}

/** Connected components (undirected) or strongly connected components (directed, Tarjan). */
export function components(edges: Edge[], directed: boolean): string[][] {
  const adj = adjacency(edges, directed);
  if (!directed) {
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const start of adj.keys()) {
      if (seen.has(start)) continue;
      const group: string[] = [];
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const node = queue.pop()!;
        group.push(node);
        for (const { to } of adj.get(node)!) if (!seen.has(to)) (seen.add(to), queue.push(to));
      }
      out.push(group.sort());
    }
    return out.sort((a, b) => b.length - a.length);
  }
  // Iterative Tarjan: deep graphs must not overflow the call stack.
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  for (const root of adj.keys()) {
    if (index.has(root)) continue;
    const work: [string, number][] = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1]!;
      const [node, i] = frame;
      if (i === 0) {
        index.set(node, counter);
        low.set(node, counter);
        counter++;
        stack.push(node);
        onStack.add(node);
      }
      const next = adj.get(node)![i];
      if (next) {
        frame[1]++;
        if (!index.has(next.to)) work.push([next.to, 0]);
        else if (onStack.has(next.to)) low.set(node, Math.min(low.get(node)!, index.get(next.to)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1]![0];
        low.set(parent, Math.min(low.get(parent)!, low.get(node)!));
      }
      if (low.get(node) === index.get(node)) {
        const group: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          group.push(member);
        } while (member !== node);
        out.push(group.sort());
      }
    }
  }
  return out.sort((a, b) => b.length - a.length);
}

/** Edmonds-Karp maximum flow (edge weights are capacities), with the flow per edge and a minimum cut. */
export function maxFlow(edges: Edge[], source: string, sink: string) {
  if (source === sink) throw new Error("source and sink must differ");
  if (edges.some((e) => e.weight < 0)) throw new Error("Capacities must be non-negative");
  const nodes = nodesOf(edges);
  if (!nodes.includes(source)) throw new Error(`Node "${source}" is not in the graph`);
  if (!nodes.includes(sink)) throw new Error(`Node "${sink}" is not in the graph`);
  const cap = new Map<string, Map<string, number>>();
  const at = (a: string) => cap.get(a) ?? (cap.set(a, new Map()), cap.get(a)!);
  for (const e of edges) {
    at(e.source).set(e.target, (at(e.source).get(e.target) ?? 0) + e.weight);
    if (!at(e.target).has(e.source)) at(e.target).set(e.source, 0);
  }
  const original = new Map([...cap].map(([a, m]) => [a, new Map(m)]));
  let value = 0;
  for (;;) {
    const prev = new Map<string, string>([[source, source]]);
    const queue = [source];
    while (queue.length && !prev.has(sink)) {
      const node = queue.shift()!;
      for (const [next, c] of cap.get(node)!) {
        if (c > 1e-12 && !prev.has(next)) {
          prev.set(next, node);
          queue.push(next);
        }
      }
    }
    if (!prev.has(sink)) break;
    let push = Infinity;
    for (let v = sink; v !== source; v = prev.get(v)!) push = Math.min(push, cap.get(prev.get(v)!)!.get(v)!);
    for (let v = sink; v !== source; v = prev.get(v)!) {
      const u = prev.get(v)!;
      cap.get(u)!.set(v, cap.get(u)!.get(v)! - push);
      cap.get(v)!.set(u, cap.get(v)!.get(u)! + push);
    }
    value += push;
  }
  // The source side of a minimum cut: what the residual graph still reaches.
  const reach = new Set([source]);
  const queue = [source];
  while (queue.length) {
    const node = queue.shift()!;
    for (const [next, c] of cap.get(node)!) if (c > 1e-12 && !reach.has(next)) (reach.add(next), queue.push(next));
  }
  const flows: { source: string; target: string; flow: number; capacity: number }[] = [];
  for (const [a, targets] of original) {
    for (const [b, capacity] of targets) {
      if (capacity <= 0) continue;
      const flow = Math.max(0, capacity - cap.get(a)!.get(b)!);
      if (flow > 1e-12) flows.push({ source: a, target: b, flow, capacity });
    }
  }
  const cut = [...original].flatMap(([a, targets]) =>
    [...targets].filter(([b, c]) => c > 0 && reach.has(a) && !reach.has(b)).map(([b, c]) => ({ source: a, target: b, capacity: c })),
  );
  return { source, sink, max_flow: value, flows, min_cut: cut, source_side: [...reach].sort() };
}
