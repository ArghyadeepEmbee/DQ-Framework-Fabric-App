// The 18 check types of the engine (dq_check_catalogue) with the parameter names nb_dq_lib actually reads.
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
  // written on the Custom checks page: one SELECT over two or more datasets that returns the failing rows
  multi_table_sql: { label: 'Cross-table SQL check', dim: 'Business rule', nocol: true, threshold: 100, severity: 'Warning', params: [{ k: 'sql', l: 'SQL that returns the failing rows', ph: 'SELECT o.order_id FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id WHERE c.customer_id IS NULL' }], code: (_c, p) => `${String(p.sql ?? '')}   -- every row returned fails` },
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


export type Fix = { cause: string; steps: string[] };
/** Plain-language guidance for a failed rule. Generic by check type; it names the column, parameters and numbers of this rule. */
export function suggestedFix(check: string, col: string, p: Record<string, unknown>, m: { failed: number; checked: number; metric: number | null }): Fix {
  const c = col || 'the column';
  const rows = `${m.failed.toLocaleString()} of ${m.checked.toLocaleString()} rows`;
  const review = 'Open the failing records in Quarantine, correct them at the source, then mark them Fixed.';
  const rerun = 'After the source is fixed, re-run the check for this dataset to confirm the rule passes.';
  const F: Record<string, Fix> = {
    not_null: { cause: `${rows} have no value in ${c}.`, steps: [`Find why the source sends empty ${c} (missing field, failed join, optional form field).`, `Fill it at the source, or reject rows with empty ${c} at ingestion.`, review, rerun] },
    unique: { cause: `${rows} share a value of ${c} with another row.`, steps: [`Check whether the source re-sent the same record (a retry) or reused an id.`, 'Deduplicate in the Bronze to Silver step, keeping the latest or earliest row by load time.', review, rerun] },
    duplicate_rows: { cause: `${rows} are exact copies of another row.`, steps: ['Remove exact duplicates in the cleaning step (drop duplicates), and check the ingest job for retries.', rerun] },
    data_type: { cause: `${rows} in ${c} cannot be read as ${String(p.type ?? 'the expected type')}.`, steps: [`Find the values that do not convert (letters in numbers, wrong date format).`, 'Clean or cast them in the transform step, or correct the source format.', review, rerun] },
    regex: { cause: `${rows} in ${c} do not match the expected format.`, steps: ['Compare a failing sample with the pattern. If the pattern is too strict, loosen it in Rules; if the data is wrong, fix it at the source.', review, rerun] },
    allowed_values: { cause: `${rows} in ${c} hold a value outside the allowed list.`, steps: ['Decide whether the new value is valid. If it is, add it to the rule\'s allowed list; if not, correct the source or map it to an allowed value.', review, rerun] },
    range: { cause: `${rows} in ${c} are outside the range${p.min !== undefined ? ` (min ${p.min})` : ''}${p.max !== undefined ? ` (max ${p.max})` : ''}.`, steps: ['Check whether the values are errors (negative amounts, typos) or the limits are out of date.', 'Fix the data at the source, or update the limits in Rules.', review, rerun] },
    reference_match: { cause: `${rows} in ${c} are not in the reference list ${String(p.ref_dataset ?? '')}.`, steps: ['Check whether the reference list is missing a valid value (add it) or the data has a wrong code (correct it).', review, rerun] },
    foreign_key: { cause: `${rows} point to a ${String(p.ref_column ?? 'key')} that does not exist in ${String(p.ref_dataset ?? 'the parent table')}.`, steps: ['Load the missing parent rows first, or check the load order (parent before child).', 'If the child rows are wrong, correct the key at the source.', review, rerun] },
    cross_column: { cause: `${rows} break the rule "${String(p.expr ?? '')}".`, steps: ['Look at the failing rows to see which of the compared columns is wrong, and correct it at the source.', review, rerun] },
    custom_sql: { cause: `${rows} break the rule "${String(p.expr ?? '')}".`, steps: ['Review the failing rows against the business rule and correct the source, or confirm the rule is still right.', review, rerun] },
    freshness: { cause: `The newest ${c} is ${m.metric ?? '?'} hours old; the limit is ${String(p.sla_hours ?? 'the SLA')} hours.`, steps: ['Check that the load pipeline ran and finished, and look for failures upstream.', 'Re-run the load, then re-run the check. If the SLA is wrong for this table, change it on the dataset.'] },
    row_count_min: { cause: `The table has ${m.metric ?? '?'} rows; at least ${String(p.min ?? '?')} are expected.`, steps: ['Check for a partial or empty load (source outage, filter too strict, failed job).', 'Re-run the load, then re-run the check.'] },
    volume_change: { cause: `Row count changed ${m.metric ?? '?'}% against the recent average (limit ${String(p.pct ?? '?')}%).`, steps: ['Find out whether the change is real (a campaign, a holiday) or a load problem (duplicates, partial load).', 'If real, raise the limit in Rules. If not, fix the load and re-run.'] },
    schema_drift: { cause: `${m.metric ?? '?'} column(s) differ from the registered schema.`, steps: ['Find what changed (column added, removed or type changed) and whether it was planned.', 'If planned, update the expected columns in the rule. If not, ask the data team to restore the schema.'] },
    recon_count: { cause: `Row counts differ from ${String(p.source_dataset ?? 'the source')} by ${m.metric ?? '?'}%.`, steps: ['Check which rows were dropped or added in the step between the two tables (filters, joins, rejects).', 'Fix the step or explain the difference, then re-run.'] },
    recon_sum: { cause: `Totals of ${c} differ from ${String(p.source_dataset ?? 'the source')} by ${m.metric ?? '?'}%.`, steps: ['Look for rows lost or double counted between the two tables, or a changed calculation.', 'Fix the step, then re-run.'] },
    anomaly_zscore: { cause: `Today's ${String(p.agg ?? 'metric')} of ${String(p.metric_col ?? 'the metric')} is ${m.metric ?? '?'} standard deviations from normal.`, steps: ['Check whether the shift is real (a big order, a price change) or a data error.', 'If real, no action; otherwise fix the source and re-run.'] },
  };
  return F[check] ?? { cause: `${rows} failed this rule.`, steps: [review, rerun] };
}
