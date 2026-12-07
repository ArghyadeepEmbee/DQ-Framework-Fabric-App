import { describe, expect, it } from 'vitest';
import type { Rule } from './api';
import {
  assignmentsFromRules, buildCustomParams, buildParams, customChecks, defaultValues, fitsColumn, libraryFor, libraryStage, parseInputs, planRuleEdits, ruleIdMaker,
  unavailableReason, type ColInfo, type StdRule,
} from './stdRules';

const std = (id: string, stage: string, name: string, check: string, scope: 'column' | 'table', types: string, params: object, inputs = '', sev = 'Warning'): StdRule => ({
  std_rule_id: id, data_stage: stage, sort_order: Number(id.slice(-2)), rule_name: name, check_type: check, dimension: 'Validity', scope,
  column_types: types, params_json: JSON.stringify(params), inputs, threshold_pct: 100, severity: sev, description: '',
});
const LIB: StdRule[] = [
  std('STD-BRZ-01', 'Bronze', 'Not null or blank', 'not_null', 'column', 'any', {}, '', 'Critical'),
  std('STD-BRZ-02', 'Bronze', 'Unique values', 'unique', 'column', 'any', {}, '', 'Critical'),
  std('STD-BRZ-04', 'Bronze', 'Email format', 'regex', 'column', 'string', { pattern: '^x$' }),
  std('STD-BRZ-10', 'Bronze', 'Text length between limits', 'custom_sql', 'column', 'string', { expr: 'length(`{col}`) BETWEEN {min_len} AND {max_len}' }, 'min_len:number:Min length;max_len:number:Max length'),
  std('STD-BRZ-14', 'Bronze', 'Table not empty', 'row_count_min', 'table', '', { min: 1 }, '', 'Critical'),
  std('STD-BRZ-15', 'Bronze', 'Daily volume within 20%', 'volume_change', 'table', '', { pct: 20, window: 7 }, '@load_date'),
  std('STD-BRZ-16', 'Bronze', 'Schema unchanged', 'schema_drift', 'table', '', {}, '@schema', 'Critical'),
  std('STD-SLV-11', 'Silver', 'Not negative', 'range', 'column', 'numeric', { min: 0 }),
  std('STD-SLV-13', 'Silver', 'Value between limits', 'range', 'column', 'numeric', {}, 'min:number?:Min;max:number?:Max'),
  std('STD-SLV-14', 'Silver', 'Allowed values only', 'allowed_values', 'column', 'string,numeric', {}, 'values:list:Allowed values'),
  std('STD-GLD-04', 'Gold', 'Exists in parent dataset', 'foreign_key', 'column', 'any', {}, 'ref_dataset:dataset:Parent dataset;ref_column:text:Key column'),
  std('STD-GLD-16', 'Gold', 'Total matches previous stage', 'recon_sum', 'column', 'numeric', { tolerance_pct: 1 }, 'source_dataset:dataset:Prev;source_column:text?:Col'),
];
const col = (column_name: string, data_type: string, top_values = '[]'): ColInfo =>
  ({ column_name, data_type, row_count: 10, null_pct: 0, distinct_count: 10, min_value: '', max_value: '', top_values });
const COLS = [col('order_id', 'string'), col('email', 'string'), col('amount', 'decimal(12,2)'), col('status', 'string', '[["Open", 5], ["Closed", 4], ["None", 1]]'), col('load_date', 'date')];
const ctx = { loadDate: 'load_date', cols: COLS };
const rule = (rule_id: string, column_name: string, params: object, is_active = true, severity = 'Critical'): Rule => ({
  rule_id, dataset_id: 'lh.t', column_name, dimension: 'Completeness', check_type: 'not_null', params_json: JSON.stringify(params),
  threshold_pct: 100, severity, is_active, description: '', version: 1,
});
const byId = (id: string) => LIB.find((r) => r.std_rule_id === id)!;

describe('standard rule library', () => {
  it('uses the Bronze library for None and Reference', () => {
    expect(libraryStage('')).toBe('Bronze');
    expect(libraryStage('Reference')).toBe('Bronze');
    expect(libraryStage('Gold')).toBe('Gold');
    expect(libraryFor(LIB, 'Reference').every((r) => r.data_stage === 'Bronze')).toBe(true);
    expect(libraryFor(LIB, 'Silver').map((r) => r.std_rule_id)).toEqual(['STD-SLV-11', 'STD-SLV-13', 'STD-SLV-14']);
  });
  it('offers a rule only for columns of a fitting type', () => {
    expect(fitsColumn(byId('STD-BRZ-04'), COLS[1])).toBe(true);
    expect(fitsColumn(byId('STD-BRZ-04'), COLS[2])).toBe(false);
    expect(fitsColumn(byId('STD-SLV-11'), COLS[2])).toBe(true);
    expect(fitsColumn(byId('STD-BRZ-01'), COLS[4])).toBe(true);
    expect(fitsColumn(byId('STD-BRZ-14'), COLS[0])).toBe(false); // table rules never sit on a column
  });
  it('parses inputs, optional marks and automatic inputs', () => {
    expect(parseInputs('min:number?:Min;max:number:Max')).toEqual({ inputs: [{ key: 'min', type: 'number', label: 'Min', optional: true }, { key: 'max', type: 'number', label: 'Max', optional: false }], auto: [] });
    expect(parseInputs('@load_date').auto).toEqual(['load_date']);
  });
  it('blocks load-date rules when the dataset has no load date column', () => {
    expect(unavailableReason(byId('STD-BRZ-15'), { loadDate: '', cols: COLS })).toMatch(/load date/);
    expect(unavailableReason(byId('STD-BRZ-15'), ctx)).toBe('');
  });
});

describe('building rule parameters', () => {
  it('fills column and inputs into the expression and keeps the inputs for editing later', () => {
    const { params, missing } = buildParams(byId('STD-BRZ-10'), { std_rule_id: 'STD-BRZ-10', column: 'email', values: { min_len: '5', max_len: '80' }, severity: 'Warning' }, ctx);
    expect(missing).toEqual([]);
    expect(params).toEqual({ expr: 'length(`email`) BETWEEN 5 AND 80', min_len: 5, max_len: 80, std_rule: 'STD-BRZ-10' });
  });
  it('reports missing required inputs', () => {
    expect(buildParams(byId('STD-BRZ-10'), { std_rule_id: 'STD-BRZ-10', column: 'email', values: { min_len: '5' }, severity: 'Warning' }, ctx).missing).toEqual(['Max length']);
    expect(buildParams(byId('STD-SLV-13'), { std_rule_id: 'STD-SLV-13', column: 'amount', values: {}, severity: 'Warning' }, ctx).missing).toEqual(['Min or Max']);
    expect(buildParams(byId('STD-SLV-13'), { std_rule_id: 'STD-SLV-13', column: 'amount', values: { min: '0' }, severity: 'Warning' }, ctx).missing).toEqual([]);
  });
  it('turns a list input into an array and prefills it from the profile', () => {
    expect(defaultValues(byId('STD-SLV-14'), COLS[3])).toEqual({ values: 'Open, Closed' });
    expect(buildParams(byId('STD-SLV-14'), { std_rule_id: 'STD-SLV-14', column: 'status', values: { values: 'Open, Closed' }, severity: 'Warning' }, ctx).params.values).toEqual(['Open', 'Closed']);
  });
  it('fills automatic inputs: load date, expected schema, same-name source column', () => {
    expect(buildParams(byId('STD-BRZ-15'), { std_rule_id: 'STD-BRZ-15', column: '', values: {}, severity: 'Warning' }, ctx).params).toMatchObject({ date_col: 'load_date', pct: 20 });
    expect(buildParams(byId('STD-BRZ-16'), { std_rule_id: 'STD-BRZ-16', column: '', values: {}, severity: 'Critical' }, ctx).params.expected).toEqual({
      order_id: 'string', email: 'string', amount: 'decimal(12,2)', status: 'string', load_date: 'date' });
    expect(buildParams(byId('STD-GLD-16'), { std_rule_id: 'STD-GLD-16', column: 'amount', values: { source_dataset: 'lh.prev' }, severity: 'Warning' }, ctx).params.source_column).toBe('amount');
  });
});

describe('planning rule edits', () => {
  const ids = () => ruleIdMaker('orders', ['R-ORD-001']);
  it('creates one rule per column for the same standard rule (one rule, many columns)', () => {
    const picks = [
      { std_rule_id: 'STD-BRZ-01', column: 'order_id', values: {}, severity: 'Critical' },
      { std_rule_id: 'STD-BRZ-01', column: 'email', values: {}, severity: 'Warning' },
      { std_rule_id: 'STD-BRZ-14', column: '', values: {}, severity: 'Critical' },
    ];
    const out = planRuleEdits('lh.t', [], picks, LIB, ctx, ids());
    expect(out.map((r) => [r.rule_id, r.column_name, r.check_type, r.severity])).toEqual([
      ['R-ORD-002', 'order_id', 'not_null', 'Critical'], ['R-ORD-003', 'email', 'not_null', 'Warning'], ['R-ORD-004', '', 'row_count_min', 'Critical']]);
    expect(JSON.parse(out[0].params_json)).toEqual({ std_rule: 'STD-BRZ-01' });
  });
  it('changes nothing when the picks equal the saved rules', () => {
    const saved = [rule('R-T-001', 'order_id', { std_rule: 'STD-BRZ-01' })];
    const picks = assignmentsFromRules(saved, LIB);
    expect(picks).toEqual([{ std_rule_id: 'STD-BRZ-01', column: 'order_id', values: {}, severity: 'Critical', rule_id: 'R-T-001' }]);
    expect(planRuleEdits('lh.t', saved, picks, LIB, ctx, ids())).toEqual([]);
  });
  it('switches off a removed pick, updates a changed one, reuses the rule id of a switched-off pick, leaves custom rules alone', () => {
    const saved = [
      rule('R-T-001', 'order_id', { std_rule: 'STD-BRZ-01' }),
      rule('R-T-002', 'order_id', { std_rule: 'STD-BRZ-02' }),
      rule('R-T-003', 'email', { std_rule: 'STD-BRZ-01' }, false),
      rule('R-T-009', 'amount', { min: 0 }),                                   // a custom rule made on the Rules page
    ];
    const picks = [
      { std_rule_id: 'STD-BRZ-01', column: 'order_id', values: {}, severity: 'Warning', rule_id: 'R-T-001' },   // severity changed
      { std_rule_id: 'STD-BRZ-01', column: 'email', values: {}, severity: 'Warning' },                           // was switched off
    ];
    const out = planRuleEdits('lh.t', saved, picks, LIB, ctx, ids());
    expect(out.map((r) => [r.rule_id, r.is_active, r.severity])).toEqual([['R-T-001', true, 'Warning'], ['R-T-003', true, 'Warning'], ['R-T-002', false, 'Critical']]);
  });
  it('saves a custom rule, reads it back unchanged, and updates or switches it off', () => {
    const pick = { std_rule_id: 'CUSTOM-1', column: 'email', values: { expr: 'length(`{col}`) <= 80' }, severity: 'Warning',
      custom: { name: 'Email at most 80 characters', check_type: 'custom_sql', threshold: '99' } };
    const [created] = planRuleEdits('lh.t', [], [pick], LIB, ctx, ids());
    expect(created).toMatchObject({ rule_id: 'R-ORD-002', column_name: 'email', check_type: 'custom_sql', threshold_pct: 99, description: 'Email at most 80 characters', dimension: 'Business rule' });
    expect(JSON.parse(created.params_json)).toEqual({ expr: 'length(`email`) <= 80', custom_rule: true });
    const saved = [{ ...created, version: 1 }];
    const back = assignmentsFromRules(saved, LIB);
    expect(back).toEqual([{ std_rule_id: 'CUSTOM-R-ORD-002', column: 'email', values: { expr: 'length(`email`) <= 80' }, severity: 'Warning', rule_id: 'R-ORD-002',
      custom: { name: 'Email at most 80 characters', check_type: 'custom_sql', threshold: '99' } }]);
    expect(planRuleEdits('lh.t', saved, back, LIB, ctx, ids())).toEqual([]);
    const changed = [{ ...back[0], custom: { ...back[0].custom!, threshold: '100' } }];
    expect(planRuleEdits('lh.t', saved, changed, LIB, ctx, ids()).map((r) => [r.rule_id, r.threshold_pct, r.is_active])).toEqual([['R-ORD-002', 100, true]]);
    expect(planRuleEdits('lh.t', saved, [], LIB, ctx, ids()).map((r) => [r.rule_id, r.is_active])).toEqual([['R-ORD-002', false]]);
  });
  it('checks custom rule inputs against the engine parameters', () => {
    const base = { std_rule_id: 'CUSTOM-2', column: '', severity: 'Warning' };
    expect(buildCustomParams({ ...base, values: {}, custom: { name: '', check_type: '', threshold: '' } }).missing).toEqual(['Rule name', 'Check type']);
    expect(buildCustomParams({ ...base, values: { min: 'x' }, custom: { name: 'Rows', check_type: 'row_count_min', threshold: '100' } }).missing).toEqual(['Minimum rows (a number)']);
    expect(buildCustomParams({ ...base, values: { min: '100' }, custom: { name: 'Rows', check_type: 'row_count_min', threshold: '100' } }))
      .toEqual({ params: { min: 100, custom_rule: true }, missing: [] });
    expect(customChecks('table')).toContain('row_count_min');
    expect(customChecks('table')).not.toContain('regex');
    expect(customChecks('column')).toEqual(expect.arrayContaining(['regex', 'custom_sql', 'freshness']));
    expect(customChecks('column')).not.toContain('row_count_min');
  });
  it('never hands out an id twice', () => {
    const next = ruleIdMaker('orders', ['R-ORD-001', 'R-ORD-003']);
    expect([next(), next(), next()]).toEqual(['R-ORD-002', 'R-ORD-004', 'R-ORD-005']);
  });
});
