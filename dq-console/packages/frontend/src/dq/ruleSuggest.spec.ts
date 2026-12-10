import { describe, expect, it } from 'vitest';
import { suggestRules } from './ruleSuggest';
import { buildCustomParams, type ColInfo } from './stdRules';

const col = (column_name: string, data_type: string, o: Partial<ColInfo> = {}): ColInfo =>
  ({ column_name, data_type, row_count: 1000, null_pct: 0, distinct_count: 900, min_value: '', max_value: '', top_values: '[]', ...o });
const COLS: ColInfo[] = [
  col('order_id', 'string', { distinct_count: 1000 }), col('email', 'string', { null_pct: 3 }), col('mobile', 'string'),
  col('status', 'string', { distinct_count: 3, top_values: JSON.stringify([['Open', 500], ['Closed', 400], ['Held', 100]]) }),
  col('quantity', 'int', { min_value: '1', max_value: '40' }), col('discount_pct', 'int', { min_value: '0', max_value: '60' }),
  col('order_date', 'date'), col('ship_date', 'date'), col('_ingested_at', 'timestamp'),
];
const S = suggestRules(COLS, { pk: ['order_id'], slaHours: 24, existing: new Set() });
const by = (key: string) => S.find((x) => x.key === key);

describe('rule suggestions from a profile', () => {
  it('suggests the key rules as Critical', () => {
    expect(by('order_id|unique')).toMatchObject({ recommended: true });
    expect(by('order_id|unique')!.build(1).severity).toBe('Critical');
    expect(by('order_id|not_null')).toBeTruthy();
  });
  it('suggests formats from column names', () => {
    expect(by('email|regex')!.build(1).values.pattern).toContain('@');
    expect(by('mobile|regex')!.build(1).values.pattern).toBe('^[6-9][0-9]{9}$');
  });
  it('turns a low-cardinality column into allowed values', () => {
    expect(by('status|allowed_values')!.build(1).values.values).toBe('Open, Closed, Held');
  });
  it('suggests ranges, and a percentage range for percent-like columns', () => {
    expect(by('quantity|range')!.build(1).values).toEqual({ min: '0' });
    expect(by('discount_pct|range')!.build(1).values).toEqual({ min: '0', max: '100' });
  });
  it('suggests freshness on the load timestamp, a table floor and schema drift', () => {
    expect(by('_ingested_at|freshness')!.build(1).values.sla_hours).toBe('24');
    expect(by('|row_count_min')!.build(1).values.min).toBe('500');
    expect(JSON.parse(by('|schema_drift')!.build(1).values.expected)).toMatchObject({ order_id: 'string', quantity: 'int' });
  });
  it('relates two date columns', () => {
    expect(by('|cross_column')!.build(1).values.expr).toBe('ship_date >= order_date');
  });
  it('only marks the broadly useful ones as recommended', () => {
    expect(by('email|not_null')).toBeUndefined();                  // 3% empty: not suggested
    expect(by('mobile|not_null')!.recommended).toBe(false);
    expect(by('|cross_column')!.recommended).toBe(false);
  });
  it('skips what is already picked', () => {
    const t = suggestRules(COLS, { pk: ['order_id'], slaHours: 24, existing: new Set(['order_id|unique', '|schema_drift']) });
    expect(t.some((x) => x.key === 'order_id|unique' || x.key === '|schema_drift')).toBe(false);
  });
  it('builds picks that are complete, so they save without edits', () => {
    for (const s of S) expect({ key: s.key, missing: buildCustomParams(s.build(1)).missing }).toEqual({ key: s.key, missing: [] });
  });
  it('gives each added pick its own id', () => {
    expect(S[0].build(1).std_rule_id).not.toBe(S[0].build(2).std_rule_id);
  });
});
