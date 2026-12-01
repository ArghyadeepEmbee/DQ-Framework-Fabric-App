// The 17 check types of the engine (dq_check_catalogue) with the parameter names nb_dq_lib actually reads.
// The prototype had 15 types and different parameter names; the engine is the source of truth.
export type Param = { k: string; l: string; ph?: string; num?: boolean; list?: boolean; json?: boolean; optional?: boolean; options?: string[] };
export type Check = { label: string; dim: string; params: Param[]; table?: boolean; nocol?: boolean; threshold: number; severity: string; code: (c: string, p: Record<string, unknown>) => string };

export const CHECKS: Record<string, Check> = {
  not_null: { label: 'Not null', dim: 'Completeness', params: [], threshold: 100, severity: 'Critical', code: (c) => `F.col("${c}").isNull() | (F.trim(F.col("${c}")) == "")` },
  unique: { label: 'Unique', dim: 'Uniqueness', params: [], threshold: 100, severity: 'Critical', code: (c) => `count(*) over (partition by ${c}) > 1   -- comma-separated columns allowed` },
  duplicate_rows: { label: 'No duplicate rows', dim: 'Uniqueness', nocol: true, threshold: 100, severity: 'Warning', params: [{ k: 'exclude', l: 'Columns to ignore (comma separated)', ph: 'load_ts', list: true, optional: true }], code: () => 'count(*) over (partition by sha2(all columns except exclude)) > 1' },
  data_type: { label: 'Data type', dim: 'Validity', threshold: 100, severity: 'Critical', params: [{ k: 'type', l: 'Type', ph: 'decimal(12,2)' }], code: (c, p) => `value is not null and try_cast(${c} as ${p.type}) is null` },
  regex: { label: 'Matches pattern (regex)', dim: 'Validity', threshold: 99, severity: 'Warning', params: [{ k: 'pattern', l: 'Pattern', ph: '^[6-9][0-9]{9}$' }], code: (c, p) => `${c} is not null and not (${c} rlike '${p.pattern}')` },
  allowed_values: { label: 'Allowed values', dim: 'Validity', threshold: 100, severity: 'Warning', params: [{ k: 'values', l: 'Values (comma separated)', ph: 'Open, Closed', list: true }], code: (c, p) => `${c} is not null and ${c} not in (${JSON.stringify(p.values)})` },
  range: { label: 'Value range', dim: 'Validity', threshold: 99.5, severity: 'Warning', params: [{ k: 'min', l: 'Min', num: true, optional: true }, { k: 'max', l: 'Max', num: true, optional: true }], code: (c, p) => `${c} < ${p.min ?? '-inf'} or ${c} > ${p.max ?? 'inf'}` },
  reference_match: { label: 'Exists in reference dataset', dim: 'Accuracy', threshold: 100, severity: 'Warning', params: [{ k: 'ref_dataset', l: 'Reference dataset id', ph: 'ref.country' }, { k: 'ref_column', l: 'Reference column', ph: 'country_code' }], code: (_c, p) => `left join ${p.ref_dataset}.${p.ref_column} -> reference key is null` },
  foreign_key: { label: 'Exists in parent dataset (foreign key)', dim: 'Referential integrity', threshold: 100, severity: 'Critical', params: [{ k: 'ref_dataset', l: 'Parent dataset id', ph: 'gold.dim_customer' }, { k: 'ref_column', l: 'Parent column', ph: 'customer_id' }], code: (_c, p) => `left join ${p.ref_dataset}.${p.ref_column} -> parent key is null` },
  cross_column: { label: 'Cross-column rule', dim: 'Consistency', nocol: true, threshold: 100, severity: 'Warning', params: [{ k: 'expr', l: 'SQL expression that must be true', ph: 'end_date >= start_date' }], code: (_c, p) => `NOT coalesce((${p.expr}), true)` },
  custom_sql: { label: 'Custom SQL rule', dim: 'Business rule', nocol: true, threshold: 100, severity: 'Warning', params: [{ k: 'expr', l: 'SQL expression that must be true', ph: 'discount_pct <= 30' }], code: (_c, p) => `NOT coalesce((${p.expr}), true)` },
  freshness: { label: 'Freshness (SLA)', dim: 'Timeliness', table: true, threshold: 100, severity: 'Critical', params: [{ k: 'sla_hours', l: 'SLA hours', num: true }], code: (c, p) => `hours since max(${c}) <= ${p.sla_hours}` },
  row_count_min: { label: 'Minimum row count', dim: 'Volume', table: true, nocol: true, threshold: 100, severity: 'Critical', params: [{ k: 'min', l: 'Minimum rows', num: true }], code: (_c, p) => `count(*) >= ${p.min}` },
  volume_change: { label: 'Volume change vs history', dim: 'Volume', table: true, nocol: true, threshold: 100, severity: 'Warning', params: [{ k: 'date_col', l: 'Date column', ph: 'load_date' }, { k: 'window', l: 'Look-back days', num: true }, { k: 'pct', l: 'Max change %', num: true }], code: (_c, p) => `abs(rows today - avg(last ${p.window} days)) / avg <= ${p.pct}%` },
  schema_drift: { label: 'Schema drift', dim: 'Schema', table: true, nocol: true, threshold: 100, severity: 'Critical', params: [{ k: 'expected', l: 'Expected columns as JSON {"column":"type"}', ph: '{"order_id":"string"}', json: true }], code: () => 'actual columns/types == registered expected columns/types' },
  recon_count: { label: 'Reconcile count with source', dim: 'Reconciliation', table: true, nocol: true, threshold: 100, severity: 'Critical', params: [{ k: 'source_dataset', l: 'Source dataset id', ph: 'bronze.sales_orders' }, { k: 'tolerance_pct', l: 'Tolerance %', num: true }], code: (_c, p) => `abs(rows - rows(${p.source_dataset})) / rows(source) <= ${p.tolerance_pct}%` },
  recon_sum: { label: 'Reconcile totals with source', dim: 'Reconciliation', table: true, threshold: 100, severity: 'Critical', params: [{ k: 'source_dataset', l: 'Source dataset id', ph: 'silver.sales_orders' }, { k: 'source_column', l: 'Source column', ph: 'amount' }, { k: 'tolerance_pct', l: 'Tolerance %', num: true }], code: (c, p) => `abs(sum(${c}) - sum(source.${p.source_column})) / sum(source) <= ${p.tolerance_pct}%` },
  anomaly_zscore: { label: 'Statistical anomaly (z-score)', dim: 'Statistical', table: true, nocol: true, threshold: 100, severity: 'Info', params: [{ k: 'date_col', l: 'Date column', ph: 'load_date' }, { k: 'metric_col', l: 'Metric column', ph: 'amount' }, { k: 'agg', l: 'Aggregate', options: ['avg', 'sum', 'count'] }, { k: 'window', l: 'Look-back days', num: true }, { k: 'z', l: 'Max z-score', num: true }], code: (_c, p) => `abs(z-score of daily ${p.agg}(${p.metric_col}) over ${p.window} days) <= ${p.z}` },
};

export const DIMS = ['Completeness', 'Uniqueness', 'Validity', 'Accuracy', 'Referential integrity', 'Consistency', 'Timeliness', 'Volume', 'Schema', 'Reconciliation', 'Statistical', 'Business rule'];

export function paramText(paramsJson: string): string {
  try {
    const p = JSON.parse(paramsJson || '{}') as Record<string, unknown>;
    if (!Object.keys(p).length) return '—';
    if (Array.isArray(p.values)) return (p.values as string[]).join(', ');
    if (p.expected && typeof p.expected === 'object') return `${Object.keys(p.expected as object).length} expected columns`;
    return Object.entries(p).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join('  ');
  } catch { return paramsJson; }
}
export const parseParams = (s: string): Record<string, unknown> => { try { return JSON.parse(s || '{}') as Record<string, unknown>; } catch { return {}; } };

