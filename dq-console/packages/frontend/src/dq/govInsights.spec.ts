import { describe, expect, it } from 'vitest';
import { cleanupCandidates, effectiveAllowed, estateMatrix, insights, policyViolations, runGroup, runHealth, shade, typeLabel } from './govInsights';
import type { GovSummary } from './api';

const g: GovSummary = {
  generatedAt: '2026-12-07T10:00:00Z', viewer: 'ana@contoso.com', tokenUser: 'ana@contoso.com', tokenIsUser: true, truncated: false,
  workspaces: [
    { id: 'w1', name: 'Sales', role: 'Admin', licensing: 'Fabric', region: 'Southeast Asia', items: 3, noDescription: 2, error: '' },
    { id: 'w2', name: 'HR', role: 'Viewer', licensing: 'Pro', region: '', items: 1, noDescription: 0, error: '' },
  ],
  items: [
    { id: 'a', name: 'lh', type: 'Lakehouse', workspaceId: 'w1', hasDescription: false, tags: [] },
    { id: 'b', name: 'm1', type: 'SemanticModel', workspaceId: 'w1', hasDescription: true, tags: [] },
    { id: 'c', name: 'r1', type: 'Report', workspaceId: 'w1', hasDescription: false, tags: [] },
    { id: 'd', name: 'm2', type: 'SemanticModel', workspaceId: 'w2', hasDescription: true, tags: [] },
  ],
  models: [
    { id: 'b', name: 'm1', workspaceId: 'w1', owner: 'ana@contoso.com', refreshable: true, lastRefresh: '2026-12-07T08:00:00Z', lastStatus: 'Failed', lastError: 'creds', webUrl: '' },
    { id: 'd', name: 'm2', workspaceId: 'w2', owner: 'bo@contoso.com', refreshable: true, lastRefresh: '2026-10-01T08:00:00Z', lastStatus: 'Completed', lastError: '', webUrl: '' },
  ],
};

describe('governance insights', () => {
  const x = insights(g, 'ana@contoso.com', Date.parse('2026-12-07T12:00:00Z'));
  it('counts items by type, most first', () => expect(x.types).toEqual([{ type: 'SemanticModel', n: 2 }, { type: 'Lakehouse', n: 1 }, { type: 'Report', n: 1 }]));
  it('finds undocumented items and the documented share', () => { expect(x.noDesc.map((i) => i.id)).toEqual(['a', 'c']); expect(x.documented).toBe(50); });
  it('finds failed and stale refreshes, and the models the user owns', () => {
    expect(x.failed.map((m) => m.id)).toEqual(['b']);
    expect(x.stale.map((m) => m.id)).toEqual(['d']);
    expect(x.mine.map((m) => m.id)).toEqual(['b']);
  });
  it('counts workspaces by role', () => expect(x.roles).toEqual({ Admin: 1, Viewer: 1 }));
  it('labels item types', () => { expect(typeLabel('SemanticModel')).toBe('Semantic model'); expect(typeLabel('KQLDatabase')).toBe('KQL database'); expect(typeLabel('Lakehouse')).toBe('Lakehouse'); });
});

describe('estate matrix and run health', () => {
  const runs = [
    { itemId: 'p1', workspaceId: 'w1', status: 'Completed' }, { itemId: 'p2', workspaceId: 'w1', status: 'Failed' },
    { itemId: 'n1', workspaceId: 'w2', status: '' }, { itemId: 'n2', workspaceId: 'w2', status: 'InProgress' }, { itemId: 'n3', workspaceId: 'w2', status: 'Deduped' },
  ];
  it('groups Fabric job statuses', () => {
    expect(runGroup('Completed')).toBe('ok'); expect(runGroup('NotStarted')).toBe('running'); expect(runGroup('NoAccess')).toBe('never');
    expect(runHealth(runs)).toEqual({ ok: 1, failed: 1, running: 1, cancelled: 1, never: 1 });
  });
  it('builds one row per workspace, biggest first, with the rest folded into Other', () => {
    const m = estateMatrix(g, runs, 2);
    expect(m.types).toEqual(['SemanticModel', 'Lakehouse']);
    expect(m.rows.map((r) => r.ws.id)).toEqual(['w1', 'w2']);
    expect(m.rows[0].cells).toEqual({ SemanticModel: 1, Lakehouse: 1 });
    expect(m.rows[0].other).toBe(1);
    expect(m.hasOther).toBe(true);
    expect(m.rows[0].health.failed).toBe(1);
    expect(m.rows[1].health.never).toBe(1);
  });
  it('shades counts on a 0-5 scale', () => { expect(shade(0, 10)).toBe(0); expect(shade(1, 100)).toBe(1); expect(shade(100, 100)).toBe(5); });
});

describe('item policy and cleanup', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const h: GovSummary = { ...g, models: g.models.map((m) => (m.id === 'd' ? { ...m, lastRefresh: '2026-08-01T08:00:00Z' } : m)), items: [...g.items,
    { id: 'e', name: 'lh_sql', type: 'SQLEndpoint', workspaceId: 'w1', hasDescription: false, tags: [] },
    { id: 'p1', name: 'pl new', type: 'DataPipeline', workspaceId: 'w1', hasDescription: false, tags: [] },
    { id: 'p2', name: 'pl old', type: 'DataPipeline', workspaceId: 'w2', hasDescription: false, tags: [] },
    { id: 'p3', name: 'pl broken', type: 'DataPipeline', workspaceId: 'w2', hasDescription: false, tags: [] },
  ] };
  const policies = [{ workspaceId: 'w1', allowedTypes: ['Lakehouse', 'SemanticModel', 'DataPipeline'] }];
  it('allows companions of allowed types and flags the rest', () => {
    expect(effectiveAllowed(['Lakehouse']).has('SQLEndpoint')).toBe(true);
    expect(policyViolations(h, policies).map((i) => i.id)).toEqual(['c']); // the report in w1; w2 has no policy
  });
  it('finds never-run, idle, failing and stale items', () => {
    const runs = [
      { itemId: 'p1', status: '', start: '', recent: 0, recentFailed: 0 },
      { itemId: 'p2', status: 'Completed', start: '2026-06-01T00:00:00Z', recent: 2, recentFailed: 0 },
      { itemId: 'p3', status: 'Failed', start: '2026-12-06T00:00:00Z', recent: 5, recentFailed: 5 },
    ];
    const c = Object.fromEntries(cleanupCandidates(h, runs, policies, now).map((x) => [x.item.id, x.reasons]));
    expect(c).toEqual({ c: ['policy'], p1: ['never'], p2: ['idle'], p3: ['failing'], d: ['stale'] });
  });
});
