import { describe, expect, it } from 'vitest';
import { auditCsv, filterAudit, mergeAudit, SYNC_USER } from './auditLog';
import type { AuditEntry, ConfigLogRow } from './api';

const a = (id: number, at: string, over: Partial<AuditEntry> = {}): AuditEntry => ({
  id, at, user: 'ana@contoso.com', area: 'Rules', action: 'Rule edited', target: `R-${id}`, details: '', outcome: 'Saved', ...over,
});
const s = (ts: string, over: Partial<ConfigLogRow> = {}): ConfigLogRow => ({
  ts: Date.parse(ts), source: 'rule_edit', item_key: 'R-1', outcome: 'Applied', message: '', ...over,
});

describe('mergeAudit', () => {
  it('merges user actions and sync outcomes newest first, within the window', () => {
    const items = mergeAudit(
      [a(1, '2026-12-07T10:00:00Z'), a(2, '2026-12-01T10:00:00Z')],
      [s('2026-12-07T10:01:00Z'), s('2026-12-07T09:00:00Z', { source: 'dataset_edit', outcome: 'Refused', item_key: 'ds1', message: 'table not found' })],
      Date.parse('2026-12-05T00:00:00Z'),
    );
    expect(items.map((x) => x.action)).toEqual(['Change applied', 'Rule edited', 'Change refused']);
    expect(items[0]).toMatchObject({ user: SYNC_USER, area: 'Rules', system: true });
    expect(items[2]).toMatchObject({ area: 'Datasets', target: 'ds1', details: 'table not found' });
  });
});

describe('filterAudit', () => {
  const items = mergeAudit([a(1, '2026-12-07T10:00:00Z'), a(2, '2026-12-07T11:00:00Z', { area: 'Quarantine', user: 'bo@contoso.com', action: 'Record assigned', details: 'to Ana' })],
    [s('2026-12-07T10:01:00Z')], 0);
  it('hides system rows unless asked', () => {
    expect(filterAudit(items, { area: 'ALL', user: 'ALL', text: '', system: false })).toHaveLength(2);
    expect(filterAudit(items, { area: 'ALL', user: 'ALL', text: '', system: true })).toHaveLength(3);
  });
  it('filters by area, user and free text', () => {
    expect(filterAudit(items, { area: 'Quarantine', user: 'ALL', text: '', system: true }).map((x) => x.action)).toEqual(['Record assigned']);
    expect(filterAudit(items, { area: 'ALL', user: 'ana@contoso.com', text: '', system: true })).toHaveLength(1);
    expect(filterAudit(items, { area: 'ALL', user: 'ALL', text: 'to ana', system: true })).toHaveLength(1);
  });
});

describe('auditCsv', () => {
  it('quotes cells with commas and quotes', () => {
    const csv = auditCsv(mergeAudit([a(1, '2026-12-07T10:00:00Z', { details: 'a, "b"' })], [], 0));
    expect(csv.split('\n')[1]).toBe('2026-12-07T10:00:00.000Z,ana@contoso.com,Rules,Rule edited,R-1,"a, ""b""",Saved');
  });
});
