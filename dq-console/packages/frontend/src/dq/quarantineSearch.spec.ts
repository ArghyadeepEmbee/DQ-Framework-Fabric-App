import { describe, expect, it } from 'vitest';
import { highlightParts, searchRank, type SearchFields } from './quarantineSearch';

type Row = { id: string } & SearchFields;
const row = (id: string, recordKey: string, extra: Partial<SearchFields> = {}): Row =>
  ({ id, recordKey, ruleId: 'R-CUS-016', datasetId: 'lh_sales.bronze.customer_master', labels: [], record: '', ...extra });
const ids = (rows: Row[], q: string) => searchRank(rows, q, (r) => r).map((r) => r.id);

describe('quarantine search', () => {
  const rows = [
    row('a', 'C00012'),
    row('b', 'X-C0001', { record: '{"city":"Pune"}' }),
    row('c', 'C0001'),
    row('d', 'C00010', { labels: ['Warning', 'Ravi Kumar'] }),
    row('e', 'G039', { ruleId: 'R-GEO-006', datasetId: 'lh_sales.bronze.geography_master', record: '{"state_code":"JH"}' }),
  ];

  it('returns the list unchanged when nothing is typed', () => {
    expect(ids(rows, '   ')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('puts the exact key first, then keys that start with it, then keys that contain it', () => {
    expect(ids(rows, 'c0001')).toEqual(['c', 'a', 'd', 'b']);
  });
  it('finds rules, datasets, labels and record values, ranked after the key', () => {
    expect(ids(rows, 'geo')).toEqual(['e']);
    expect(ids(rows, 'ravi')).toEqual(['d']);
    expect(ids(rows, 'pune')).toEqual(['b']);
    expect(ids(rows, 'JH')).toEqual(['e']);
  });
  it('needs every typed word to match', () => {
    expect(ids(rows, 'c0001 ravi')).toEqual(['d']);
    expect(ids(rows, 'c0001 nobody')).toEqual([]);
  });
  it('splits text around the typed words for highlighting', () => {
    expect(highlightParts('C00012', 'c0001')).toEqual([{ text: 'C0001', hit: true }, { text: '2', hit: false }]);
    expect(highlightParts('a.b', '.')).toEqual([{ text: 'a', hit: false }, { text: '.', hit: true }, { text: 'b', hit: false }]);
    expect(highlightParts('abc', '')).toEqual([{ text: 'abc', hit: false }]);
  });
});
