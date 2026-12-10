// Lineage: the "previous stage" links of the datasets drawn as a left-to-right graph. Pure functions.
export type LEdge = { from: string; to: string };
export type LNode = { id: string; col: number; row: number; x: number; y: number };
export type Layout = { nodes: LNode[]; width: number; height: number; columns: { col: number; label: string; x: number }[] };

export const NODE_W = 236, NODE_H = 104, GAP_X = 96, GAP_Y = 16, PAD = 12, HEAD = 26;
const RANK: Record<string, number> = { Bronze: 0, Silver: 1, Gold: 2 };
export const layerRank = (layer: string) => RANK[layer] ?? 0;

/** Edges previous stage -> dataset, only between datasets in the list (no self links, no duplicates). */
export function buildEdges(ids: string[], settings: { datasetId: string; previousStage: string }[]): LEdge[] {
  const have = new Set(ids), seen = new Set<string>(), out: LEdge[] = [];
  for (const s of settings) {
    if (!s.previousStage || s.previousStage === s.datasetId || !have.has(s.datasetId) || !have.has(s.previousStage)) continue;
    const k = `${s.previousStage}>${s.datasetId}`;
    if (!seen.has(k)) { seen.add(k); out.push({ from: s.previousStage, to: s.datasetId }); }
  }
  return out;
}

export const parentsOf = (id: string, edges: LEdge[]) => edges.filter((e) => e.to === id).map((e) => e.from);
export const childrenOf = (id: string, edges: LEdge[]) => edges.filter((e) => e.from === id).map((e) => e.to);

/** Everything upstream and downstream of a dataset (itself included). */
export function chainOf(id: string, edges: LEdge[]): Set<string> {
  const out = new Set([id]);
  const walk = (start: string, next: (x: string) => string[]) => { const stack = [start]; while (stack.length) for (const n of next(stack.pop()!)) if (!out.has(n)) { out.add(n); stack.push(n); } };
  walk(id, (x) => parentsOf(x, edges)); walk(id, (x) => childrenOf(x, edges));
  return out;
}

/** Column = the stage: a dataset is at least one column right of everything it is built from, and never left of its own layer. */
export function layout(ids: string[], edges: LEdge[], layerOf: (id: string) => string): Layout {
  const col = new Map<string, number>(), busy = new Set<string>();
  const colOf = (id: string): number => {
    const known = col.get(id); if (known !== undefined) return known;
    if (busy.has(id)) return layerRank(layerOf(id));                         // a loop in the links: stop here
    busy.add(id);
    const c = Math.max(layerRank(layerOf(id)), ...parentsOf(id, edges).map((p) => colOf(p) + 1));
    busy.delete(id); col.set(id, c); return c;
  };
  for (const id of ids) colOf(id);
  const maxCol = Math.max(0, ...ids.map((id) => col.get(id) ?? 0));
  const rowOf = new Map<string, number>();
  const nodes: LNode[] = [];
  const columns: Layout['columns'] = [];
  let height = PAD * 2 + HEAD + NODE_H;
  for (let c = 0; c <= maxCol; c++) {
    const here = ids.filter((id) => col.get(id) === c);
    const key = (id: string) => { const ps = parentsOf(id, edges).map((p) => rowOf.get(p)).filter((x): x is number => x !== undefined); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 1e6; };
    here.sort((a, b) => key(a) - key(b) || a.localeCompare(b));
    here.forEach((id, row) => { rowOf.set(id, row); nodes.push({ id, col: c, row, x: PAD + c * (NODE_W + GAP_X), y: PAD + HEAD + row * (NODE_H + GAP_Y) }); });
    height = Math.max(height, PAD * 2 + HEAD + here.length * (NODE_H + GAP_Y));
    const names = here.map((id) => layerOf(id)).filter(Boolean);
    const top = [...new Set(names)].sort((a, b) => names.filter((x) => x === b).length - names.filter((x) => x === a).length)[0];
    columns.push({ col: c, label: top ?? `Stage ${c + 1}`, x: PAD + c * (NODE_W + GAP_X) });
  }
  return { nodes, width: PAD * 2 + (maxCol + 1) * NODE_W + maxCol * GAP_X, height, columns };
}

/**
 * Where a failing dataset's problem comes from, by following the links upstream:
 * "origin" = it fails and nothing it is built from fails; "inherited" = a dataset it is built from fails too.
 */
export function problemOrigin(id: string, edges: LEdge[], failing: Set<string>): { kind: 'ok' | 'origin' | 'inherited'; from: string } {
  if (!failing.has(id)) return { kind: 'ok', from: '' };
  const up = parentsOf(id, edges).find((p) => failing.has(p));
  return up ? { kind: 'inherited', from: up } : { kind: 'origin', from: '' };
}

/** Cubic curve between the right edge of one node and the left edge of the next. */
export function edgePath(a: LNode, b: LNode): string {
  const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2, dx = Math.max(30, (x2 - x1) / 2);
  return `M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
}
