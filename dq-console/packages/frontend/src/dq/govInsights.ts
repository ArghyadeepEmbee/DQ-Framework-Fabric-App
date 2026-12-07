// Governance insights computed from the data estate the server read with the user's own Fabric permissions.
import type { GovSummary } from './api';

export const FABRIC_URL = 'https://app.fabric.microsoft.com';
export const STALE_DAYS = 30;

/** "SemanticModel" -> "Semantic model", "KQLDatabase" -> "KQL database". */
export const typeLabel = (t: string) =>
  t.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/^(\S+)\s(.*)$/, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

export type Insights = ReturnType<typeof insights>;
export function insights(g: GovSummary, me: string, now = Date.now()) {
  const byType = new Map<string, number>();
  for (const it of g.items) byType.set(it.type, (byType.get(it.type) ?? 0) + 1);
  const types = [...byType.entries()].map(([type, n]) => ({ type, n })).sort((a, b) => b.n - a.n);
  const noDesc = g.items.filter((x) => !x.hasDescription);
  const failed = g.models.filter((m) => m.lastStatus === 'Failed');
  const stale = g.models.filter((m) => m.refreshable && m.lastStatus !== 'Failed' && (!m.lastRefresh || now - Date.parse(m.lastRefresh) > STALE_DAYS * 86400000));
  const mine = g.models.filter((m) => !!me && m.owner === me);
  const roles: Record<string, number> = {};
  for (const w of g.workspaces) roles[w.role || 'Unknown'] = (roles[w.role || 'Unknown'] ?? 0) + 1;
  const documented = g.items.length ? Math.round(((g.items.length - noDesc.length) / g.items.length) * 100) : 100;
  return { types, noDesc, failed, stale, mine, roles, documented };
}

export type RunGroup = 'ok' | 'failed' | 'running' | 'cancelled' | 'never';
export const RUN_GROUPS: { key: RunGroup; label: string }[] = [
  { key: 'ok', label: 'Succeeded' }, { key: 'failed', label: 'Failed' }, { key: 'running', label: 'Running' },
  { key: 'cancelled', label: 'Cancelled' }, { key: 'never', label: 'Never run' },
];
/** Fabric job status -> the group shown in charts. */
export function runGroup(status: string): RunGroup {
  if (status === 'Completed') return 'ok';
  if (status === 'Failed') return 'failed';
  if (status === 'InProgress' || status === 'NotStarted') return 'running';
  if (status === 'Cancelled' || status === 'Deduped') return 'cancelled';
  return 'never';
}
type Run = { itemId: string; workspaceId: string; status: string };
export type Health = Record<RunGroup, number>;
const emptyHealth = (): Health => ({ ok: 0, failed: 0, running: 0, cancelled: 0, never: 0 });

/** Totals of the latest run status. */
export function runHealth(runs: Run[]): Health {
  const h = emptyHealth();
  for (const r of runs) h[runGroup(r.status)]++;
  return h;
}

/**
 * Workspace x item type matrix: the `top` most common types get a column each, the rest fold into "Other".
 * Each row also carries the latest-run health of its pipelines, notebooks and jobs.
 */
export function estateMatrix(g: GovSummary, runs: Run[], top = 7) {
  const counts = new Map<string, number>();
  for (const it of g.items) counts.set(it.type, (counts.get(it.type) ?? 0) + 1);
  const types = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([t]) => t);
  const rows = g.workspaces.map((w) => {
    const cells: Record<string, number> = Object.fromEntries(types.map((t) => [t, 0]));
    let other = 0;
    for (const it of g.items) if (it.workspaceId === w.id) { if (it.type in cells) cells[it.type]++; else other++; }
    return { ws: w, cells, other, total: w.items, health: runHealth(runs.filter((r) => r.workspaceId === w.id)) };
  }).sort((a, b) => b.total - a.total || a.ws.name.localeCompare(b.ws.name));
  const max = Math.max(1, ...rows.flatMap((r) => [...Object.values(r.cells), r.other]));
  return { types, rows, max, hasOther: rows.some((r) => r.other > 0) };
}

/** Sequential shade step (0-5) for a count, on a square-root scale so small counts stay visible. */
export const shade = (n: number, max: number) => (n <= 0 ? 0 : Math.max(1, Math.min(5, Math.ceil(Math.sqrt(n / max) * 5))));

export const wsName =(g: GovSummary, id: string) => g.workspaces.find((w) => w.id === id)?.name ?? id;
export const wsUrl = (id: string) => `${FABRIC_URL}/groups/${id}/list?experience=fabric-developer`;
