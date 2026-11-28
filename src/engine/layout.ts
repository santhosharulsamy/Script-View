import type { Analysis, CFGEdge, CFGNode } from './types';

export interface FlowPos {
  x: number;
  y: number;
  w: number;
  h: number;
  row: number;
  col: number;
}

export interface RoutedEdge {
  edge: CFGEdge;
  d: string;
  lx: number;
  ly: number;
  broken?: boolean;
}

export interface FlowLayout {
  pos: Record<string, FlowPos>;
  routed: RoutedEdge[];
  width: number;
  height: number;
  rows: number;
}

const NODE_W = 210;
const GAP_X = 26;
const GAP_Y = 54;

function nodeSize(n: CFGNode): { w: number; h: number } {
  if (n.kind === 'merge') return { w: 0, h: 18 };
  if (n.kind === 'entry' || n.kind === 'exit') return { w: NODE_W + 26, h: 52 };
  if (n.kind === 'cond' || n.kind === 'loop' || n.kind === 'case') return { w: NODE_W, h: 70 };
  return { w: NODE_W, h: 54 };
}

/** Longest-path ranking over forward edges. */
export function rankNodes(nodes: CFGNode[], edges: CFGEdge[]): Record<string, number> {
  const ids = nodes.map((n) => n.id);
  const rank: Record<string, number> = {};
  for (const id of ids) rank[id] = 0;
  const forward = edges.filter((e) => !e.back && rank[e.from] !== undefined && rank[e.to] !== undefined);
  for (let pass = 0; pass < Math.min(nodes.length, 120); pass++) {
    let changed = false;
    for (const e of forward) {
      if (rank[e.from] + 1 > rank[e.to] && rank[e.from] + 1 < nodes.length) {
        rank[e.to] = rank[e.from] + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return rank;
}

export function layoutFlow(nodes: CFGNode[], edges: CFGEdge[]): FlowLayout {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rank = rankNodes(nodes, edges);
  const rowsMap = new Map<number, CFGNode[]>();
  for (const n of nodes) {
    const r = rank[n.id] ?? 0;
    if (!rowsMap.has(r)) rowsMap.set(r, []);
    rowsMap.get(r)!.push(n);
  }
  const rowKeys = [...rowsMap.keys()].sort((a, b) => a - b);

  // Order rows by average predecessor order (one barycenter sweep).
  const preds = new Map<string, string[]>();
  for (const e of edges) {
    if (e.back) continue;
    if (!preds.has(e.to)) preds.set(e.to, []);
    preds.get(e.to)!.push(e.from);
  }
  const orderIndex = new Map<string, number>();
  for (const row of rowKeys) {
    const list = rowsMap.get(row)!.sort((a, b) => a.order - b.order);
    const scored = list.map((n) => {
      const ps = (preds.get(n.id) ?? []).map((p) => byId.get(p)?.order ?? 0).filter((v) => v !== undefined);
      const avg = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : n.order;
      return { n, key: avg };
    });
    scored.sort((a, b) => a.key - b.key || a.n.order - b.n.order);
    rowsMap.set(row, scored.map((s) => s.n));
    scored.forEach((s, i) => orderIndex.set(s.n.id, i));
  }

  const rowWidth = (row: number) => {
    const list = rowsMap.get(row) ?? [];
    return list.reduce((a, n) => a + nodeSize(n).w, 0) + GAP_X * Math.max(0, list.length - 1);
  };
  const widest = Math.max(...rowKeys.map((r) => rowWidth(r)), NODE_W);
  const width = widest + 70;

  const pos: Record<string, FlowPos> = {};
  let y = 60;
  rowKeys.forEach((row, ri) => {
    const list = rowsMap.get(row) ?? [];
    const rowH = Math.max(...list.map((n) => nodeSize(n).h), 30);
    let x = (width - rowWidth(row)) / 2;
    list.forEach((n, ci) => {
      const size = nodeSize(n);
      pos[n.id] = { x, y: y + (rowH - size.h) / 2, w: size.w, h: size.h, row: ri, col: ci };
      x += size.w + GAP_X;
    });
    y += rowH + GAP_Y;
  });

  const height = y + 40;
  const routed: RoutedEdge[] = [];

  for (const e of edges) {
    const a = pos[e.from];
    const b = pos[e.to];
    if (!a || !b) continue;
    const forward = b.y > a.y + a.h - 2;
    if (forward && !e.back) {
      const x1 = a.x + a.w / 2;
      const y1 = a.y + a.h;
      const x2 = b.x + b.w / 2;
      const y2 = b.y;
      const dy = Math.max(28, (y2 - y1) * 0.5);
      const offset = (orderIndex.get(e.from) ?? 0) % 2 === 0 ? 0 : 8;
      const c1x = x1 + (x2 - x1) * 0.18 + offset;
      const c1y = y1 + dy;
      const c2x = x2 - (x2 - x1) * 0.18 - offset;
      const c2y = y2 - dy * 0.55;
      routed.push({
        edge: e,
        d: `M${x1},${y1} C${c1x},${c1y} ${c2x},${c2y} ${x2},${y2 - 2}`,
        lx: (x1 + x2) / 2 + (x2 > x1 ? 10 : -10),
        ly: (y1 + y2) / 2,
      });
    } else if (Math.abs(b.y - a.y) < 4) {
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const mid = x1 + Math.max(30, Math.abs(x2 - x1) / 2);
      routed.push({
        edge: e,
        d: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2 - 2},${y2}`,
        lx: (x1 + x2) / 2,
        ly: y1 - 8,
      });
    } else {
      // back edge: arc around the left side
      const left = Math.min(a.x, b.x) - 46 - ((orderIndex.get(e.from) ?? 0) % 3) * 16;
      const x1 = a.x + Math.min(40, a.w / 3);
      const y1 = a.y + a.h / 2;
      const x2 = b.x - 2;
      const y2 = b.y + b.h / 2;
      routed.push({
        edge: e,
        d: `M${x1},${y1} C${left},${y1} ${left},${y2} ${x2},${y2}`,
        lx: left + 30,
        ly: (y1 + y2) / 2,
      });
    }
  }

  return { pos, routed, width, height, rows: rowKeys.length };
}

export interface CallNode {
  id: string;
  name: string;
  x: number;
  y: number;
  external: boolean;
  degree: number;
  complexity: number;
}

export interface CallEdge {
  from: string;
  to: string;
  recursive: boolean;
}

export interface CallLayout {
  nodes: CallNode[];
  edges: CallEdge[];
  width: number;
  height: number;
}

export function layoutCalls(analysis: Analysis): CallLayout {
  const fns = analysis.functions;
  const defined = new Set(fns.map((f) => f.name));
  const externals = new Map<string, number>();
  for (const c of analysis.calls) {
    const base = c.callee.split('.').pop() ?? c.callee;
    if (defined.has(base)) continue;
    const key = c.callee.includes('.') ? c.callee.split('.').slice(0, 2).join('.') : base;
    externals.set(key, (externals.get(key) ?? 0) + 1);
  }

  const width = 560;
  const height = 470;
  const nodes: CallNode[] = [];
  const radius = fns.length <= 1 ? 0 : Math.min(150, 46 + fns.length * 18);
  const cx = width / 2;
  const cy = height / 2 + 4;

  fns.forEach((f, i) => {
    const angle = (i / Math.max(1, fns.length)) * Math.PI * 2 - Math.PI / 2;
    nodes.push({
      id: f.name,
      name: f.name,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      external: false,
      degree: f.calls.length,
      complexity: f.complexity,
    });
  });
  [...externals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .forEach(([name, count], i, arr) => {
      const angle = (i / Math.max(1, arr.length)) * Math.PI * 2 + Math.PI / 4;
      nodes.push({
        id: name,
        name,
        x: cx + Math.cos(angle) * (radius + 96),
        y: cy + Math.sin(angle) * (radius + 96),
        external: true,
        degree: count,
        complexity: 0,
      });
    });

  const edges: CallEdge[] = [];
  const recursiveEdges = new Set<string>();
  for (const cycle of analysis.recursion) {
    for (let i = 0; i < cycle.length - 1; i++) recursiveEdges.add(`${cycle[i]}->${cycle[i + 1]}`);
  }
  for (const f of fns) {
    for (const callee of f.calls) {
      const base = callee.split('.').pop() ?? callee;
      if (nodes.some((n) => n.id === base) && !edges.some((e) => e.from === f.name && e.to === base)) {
        edges.push({ from: f.name, to: base, recursive: recursiveEdges.has(`${f.name}->${base}`) });
      }
    }
  }
  for (const c of analysis.calls) {
    const base = c.callee.split('.').pop() ?? c.callee;
    const ext = c.callee.includes('.') ? c.callee.split('.').slice(0, 2).join('.') : base;
    if (nodes.some((n) => n.id === ext && n.external) && !edges.some((e) => e.from === c.fn && e.to === ext)) {
      edges.push({ from: c.fn, to: ext, recursive: false });
    }
  }

  for (const n of nodes) {
    n.x = Math.max(52, Math.min(width - 52, n.x));
    n.y = Math.max(46, Math.min(height - 44, n.y));
  }

  return { nodes, edges, width, height };
}
