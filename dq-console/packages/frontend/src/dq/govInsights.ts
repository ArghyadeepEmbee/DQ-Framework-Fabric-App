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

export const wsName = (g: GovSummary, id: string) => g.workspaces.find((w) => w.id === id)?.name ?? id;
export const wsUrl = (id: string) => `${FABRIC_URL}/groups/${id}/list?experience=fabric-developer`;
