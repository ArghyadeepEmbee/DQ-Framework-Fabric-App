import { describe, expect, it } from 'vitest';
import { insights, typeLabel } from './govInsights';
import type { GovSummary } from './api';

const g: GovSummary = {
  generatedAt: '2026-12-07T10:00:00Z', viewer: 'ana@contoso.com', tokenUser: 'ana@contoso.com', tokenIsUser: true, truncated: false,
  workspaces: [
    { id: 'w1', name: 'Sales', role: 'Admin', licensing: 'Fabric', region: 'Southeast Asia', items: 3, noDescription: 2, error: '' },
    { id: 'w2', name: 'HR', role: 'Viewer', licensing: 'Pro', region: '', items: 1, noDescription: 0, error: '' },
  ],
  items: [
    { id: 'a', name: 'lh', type: 'Lakehouse', workspaceId: 'w1', hasDescription: false },
    { id: 'b', name: 'm1', type: 'SemanticModel', workspaceId: 'w1', hasDescription: true },
    { id: 'c', name: 'r1', type: 'Report', workspaceId: 'w1', hasDescription: false },
    { id: 'd', name: 'm2', type: 'SemanticModel', workspaceId: 'w2', hasDescription: true },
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
