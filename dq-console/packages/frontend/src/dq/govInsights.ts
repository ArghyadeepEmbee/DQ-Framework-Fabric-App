// Governance insights computed from the data estate the server read with the user's own Fabric permissions.
import type { GovSummary } from './api';

export const FABRIC_URL = 'https://app.fabric.microsoft.com';
export const STALE_DAYS = 30;

/** "SemanticModel" -> "Semantic model", "KQLDatabase" -> "KQL database". */
const TYPE_NAMES: Record<string, string> = { GraphQLApi: 'GraphQL API', SQLEndpoint: 'SQL endpoint', SQLDatabase: 'SQL database', DataPipeline: 'Data pipeline' };
export const typeLabel = (t: string) => TYPE_NAMES[t] ??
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

// ---------------------------------------------------------------- item policy and cleanup
export const UNUSED_DAYS = 90;
/** Items Fabric creates together with another item, allowed whenever their parent type is allowed. */
export const COMPANIONS: Record<string, string[]> = {
  Lakehouse: ['SQLEndpoint', 'SemanticModel'], Warehouse: ['SemanticModel'], MirroredDatabase: ['SQLEndpoint'], MirroredWarehouse: ['SQLEndpoint'],
  Eventhouse: ['KQLDatabase'], SQLDatabase: ['SQLEndpoint', 'SemanticModel'],
};
export const effectiveAllowed = (allowed: string[]) => new Set([...allowed, ...allowed.flatMap((t) => COMPANIONS[t] ?? [])]);

type Policy = { workspaceId: string; allowedTypes: string[] };
type Item = GovSummary['items'][number];
/** Items whose type is not allowed by their workspace's item policy. */
export function policyViolations(g: GovSummary, policies: Policy[]): Item[] {
  const by = new Map(policies.filter((p) => p.allowedTypes.length).map((p) => [p.workspaceId, effectiveAllowed(p.allowedTypes)]));
  return g.items.filter((i) => by.has(i.workspaceId) && !by.get(i.workspaceId)!.has(i.type));
}

export type CleanupReason = 'policy' | 'never' | 'idle' | 'failing' | 'stale';
export const CLEANUP_LABEL: Record<CleanupReason, string> = {
  policy: 'Not allowed by item policy', never: 'Never run', idle: `Not run in ${UNUSED_DAYS}+ days`, failing: 'Every recent run failed', stale: `Not refreshed in ${UNUSED_DAYS}+ days`,
};
type RunInfo = { itemId: string; status: string; start: string; recent: number; recentFailed: number };
/** Items that look unused or broken, with the reasons. */
export function cleanupCandidates(g: GovSummary, runs: RunInfo[], policies: Policy[], now = Date.now()) {
  const old = (t: string) => !t || now - Date.parse(t) > UNUSED_DAYS * 86400000;
  const runOf = new Map(runs.map((r) => [r.itemId, r]));
  const modelOf = new Map(g.models.map((m) => [m.id, m]));
  const bad = new Set(policyViolations(g, policies).map((i) => i.id));
  const out: { item: Item; reasons: CleanupReason[] }[] = [];
  for (const i of g.items) {
    const reasons: CleanupReason[] = [];
    if (bad.has(i.id)) reasons.push('policy');
    const r = runOf.get(i.id);
    if (r && r.status !== 'NoAccess') {
      if (!r.status) reasons.push('never');
      else if (old(r.start)) reasons.push('idle');
      if (r.recent >= 3 && r.recentFailed === r.recent) reasons.push('failing');
    }
    const m = modelOf.get(i.id);
    if (m?.refreshable && old(m.lastRefresh)) reasons.push('stale');
    if (reasons.length) out.push({ item: i, reasons });
  }
  return out;
}

export const wsName = (g: GovSummary, id: string) => g.workspaces.find((w) => w.id === id)?.name ?? id;
export const wsUrl = (id: string) => `${FABRIC_URL}/groups/${id}/list?experience=fabric-developer`;
