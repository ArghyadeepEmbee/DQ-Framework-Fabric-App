// Data layer for the DQ console: DAX reads from DQ Model, edits to sqldb_dq_config, jobs through Functions.
// No sample data anywhere: every value shown comes from these calls.
import { querySemanticModel } from '@/hooks/use-semantic-model-query';
import { getRayfinClient } from '@/lib/rayfin-client';
import type { ColInfo, StdRule } from './stdRules';

export const LAKEHOUSE_NAME = 'lh_dq'; // the home lakehouse of the DQ tables (results, config)
export const HOME_WORKSPACE_ID = '6d46ec7d-3f23-41a9-aca2-78efe8b12cc9'; // DQ-Dev, the central hub
export const REPORT_URL =
  'https://app.fabric.microsoft.com/groups/6d46ec7d-3f23-41a9-aca2-78efe8b12cc9/reports/9362fbc5-d6fe-4d76-9f3f-ab94082a2083';

export type Row = Record<string, unknown>;

/** Runs a DAX query on DQ Model and returns plain row objects. Throws with the connector's category + message. */
export async function dax(query: string): Promise<Row[]> {
  const r = await querySemanticModel('dqmodel', query);
  if (r.status === 'error') {
    const e = new Error(`${r.error.category}: ${r.error.message}`);
    (e as Error & { category?: string }).category = r.error.category;
    throw e;
  }
  // DAX returns names like [dataset_id] or dq_result[run_id]; keep only the bare column name
  const cols = r.table.columns.map((c) => c.name.replace(/^.*\[(.*)\]$/, '$1'));
  return r.table.rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

export const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v));
export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
export const dateKey = (v: unknown): string => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return str(v).slice(0, 10);
};
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

// ---------------------------------------------------------------- types
export type Dataset = {
  dataset_id: string; lakehouse: string; schema_name: string; table_name: string; layer: string; primary_key: string;
  owner_email: string; sla_hours: number; load_date_column: string; domain: string; pii_columns: string; is_active: boolean;
  workspace_id: string; lakehouse_id: string;
  /** when the dataset was first registered (UTC ISO text from dq_dataset.onboarded_at); '' when unknown */
  onboarded_at?: string;
  /** saved in the app but not yet copied into the DQ tables (the next check run does it) */
  pending_sync?: boolean;
};
export type Rule = {
  rule_id: string; dataset_id: string; column_name: string; dimension: string; check_type: string; params_json: string;
  threshold_pct: number; severity: string; is_active: boolean; description: string; version: number;
  pending_sync?: boolean;
};
export type ScoreRow = {
  run_date: string; run_id: string; dataset_id: string; status: string; dq_score: number; rules_total: number;
  rules_failed: number; critical_failed_rules: string; has_critical_failure: boolean;
};
export type ResultRow = {
  run_id: string; rule_id: string; dataset_id: string; dimension: string; check_type: string; column_name: string;
  severity: string; records_checked: number; records_failed: number; pass_pct: number; metric_value: number | null;
  threshold_pct: number; status: string; sample_failed_keys: string; error_message: string; run_date: string;
};
export type QuarantineRow = {
  run_id: string; rule_id: string; dataset_id: string; record_key: string; record_json: string; failure_reason: string;
  remediation_status: string; run_date: string;
};
export type DimRow = { run_date: string; dataset_id: string; dimension: string; dimension_score: number; rules_failed: number; rules_total: number };

// ---------------------------------------------------------------- reads
export async function loadDatasets(): Promise<Dataset[]> {
  const rows = await dax(`EVALUATE SELECTCOLUMNS(dq_dataset,
    "dataset_id",dq_dataset[dataset_id],"lakehouse",dq_dataset[lakehouse],"schema_name",dq_dataset[schema_name],
    "table_name",dq_dataset[table_name],"layer",dq_dataset[layer],"domain",dq_dataset[domain],"primary_key",dq_dataset[primary_key],
    "owner_email",dq_dataset[owner_email],"sla_hours",dq_dataset[sla_hours],"load_date_column",dq_dataset[load_date_column],
    "pii_columns",dq_dataset[pii_columns],"is_active",dq_dataset[is_active],"workspace_id",dq_dataset[workspace_id],"lakehouse_id",dq_dataset[lakehouse_id],
    "onboarded_at",dq_dataset[onboarded_at])
    ORDER BY [dataset_id]`);
  return rows.map((r) => ({
    dataset_id: str(r.dataset_id), lakehouse: str(r.lakehouse) || LAKEHOUSE_NAME, schema_name: str(r.schema_name) || 'dbo',
    table_name: str(r.table_name), layer: str(r.layer), domain: str(r.domain), primary_key: str(r.primary_key),
    owner_email: str(r.owner_email), sla_hours: num(r.sla_hours), load_date_column: str(r.load_date_column),
    pii_columns: str(r.pii_columns), is_active: r.is_active === true || r.is_active === 'true' || r.is_active === 1,
    workspace_id: str(r.workspace_id), lakehouse_id: str(r.lakehouse_id), onboarded_at: str(r.onboarded_at),
  })).sort(byNewest);
}

/** UTC timestamp text (no zone suffix, as Spark writes it) -> epoch ms; NaN when empty. */
export const utcMs = (t: string | undefined) => (t ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`) : NaN);
/** Most recently onboarded first; datasets without a date last, by name. */
export function byNewest(a: { dataset_id: string; onboarded_at?: string }, b: { dataset_id: string; onboarded_at?: string }) {
  const ta = utcMs(a.onboarded_at), tb = utcMs(b.onboarded_at);
  if (Number.isNaN(ta) !== Number.isNaN(tb)) return Number.isNaN(ta) ? 1 : -1;
  if (!Number.isNaN(ta) && ta !== tb) return tb - ta;
  return a.dataset_id.localeCompare(b.dataset_id);
}

export type PendingDatasetEdit = { edit_id: number; dataset_id: string; kind: 'delete' | 'save'; lakehouse: string; layer: string; at: string };
/**
 * Dataset edits saved in sqldb_dq_config that the sync has not applied yet. The app uses them to show a delete or an
 * onboarding at once (the request is durable), while nb_dq_config_sync applies it in the background.
 */
export async function loadPendingDatasetEdits(): Promise<PendingDatasetEdit[]> {
  const rows = await (await cfg()).DatasetEdit.findMany(['editId', 'datasetId', 'domain', 'lakehouse', 'layer', 'modifiedAt'], { applied: { eq: false } });
  return rows.map((r) => ({
    edit_id: Number(r.editId), dataset_id: str(r.datasetId), kind: str(r.domain).startsWith(DELETE_MARK) ? 'delete' as const : 'save' as const,
    lakehouse: str(r.lakehouse), layer: str(r.layer), at: r.modifiedAt instanceof Date ? r.modifiedAt.toISOString() : str(r.modifiedAt),
  })).sort((a, b) => a.edit_id - b.edit_id);
}

export async function loadRules(): Promise<Rule[]> {
  const rows = await dax(`EVALUATE TOPN(1000, SELECTCOLUMNS(dq_rule,
    "rule_id",dq_rule[rule_id],"dataset_id",dq_rule[dataset_id],"column_name",dq_rule[column_name],"dimension",dq_rule[dimension],
    "check_type",dq_rule[check_type],"params_json",dq_rule[params_json],"threshold_pct",dq_rule[threshold_pct],
    "severity",dq_rule[severity],"is_active",dq_rule[is_active],"description",dq_rule[description],"version",dq_rule[version]),
    [rule_id], ASC)`);
  return rows.map((r) => ({
    rule_id: str(r.rule_id), dataset_id: str(r.dataset_id), column_name: str(r.column_name), dimension: str(r.dimension),
    check_type: str(r.check_type), params_json: str(r.params_json), threshold_pct: num(r.threshold_pct), severity: str(r.severity),
    is_active: r.is_active === true || r.is_active === 'true' || r.is_active === 1, description: str(r.description), version: num(r.version),
  }));
}

/** One row per dataset and day (latest run of the day), most recent 60 days. */
export async function loadScores(): Promise<ScoreRow[]> {
  const rows = await dax(`EVALUATE TOPN(600, SELECTCOLUMNS(dq_score_daily,
    "run_date",dq_score_daily[run_date],"run_id",dq_score_daily[run_id],"dataset_id",dq_score_daily[dataset_id],
    "status",dq_score_daily[status],"dq_score",dq_score_daily[dq_score],"rules_total",dq_score_daily[rules_total],
    "rules_failed",dq_score_daily[rules_failed],"critical_failed_rules",dq_score_daily[critical_failed_rules],
    "has_critical_failure",dq_score_daily[has_critical_failure]), [run_date], DESC)`);
  return rows.map((r) => ({
    run_date: dateKey(r.run_date), run_id: str(r.run_id), dataset_id: str(r.dataset_id), status: str(r.status),
    dq_score: num(r.dq_score), rules_total: num(r.rules_total), rules_failed: num(r.rules_failed),
    critical_failed_rules: str(r.critical_failed_rules), has_critical_failure: r.has_critical_failure === true || r.has_critical_failure === 'true',
  // TOPN does not guarantee row order: sort here so index 0 is always the most recent day
  })).sort((a, b) => b.run_date.localeCompare(a.run_date));
}

/** Every check run (dq_run), newest first: one row per dataset per run, with its exact end time (UTC text). */
export type RunRow = {
  run_id: string; pipeline_run_id: string; dataset_id: string; run_date: string; end_ts: string; status: string; dq_score: number;
  rules_total: number; rules_failed: number; critical_failed_rules: string;
};
export async function loadRuns(): Promise<RunRow[]> {
  const rows = await dax(`EVALUATE TOPN(3000, SELECTCOLUMNS(dq_run,
    "run_id",dq_run[run_id],"pipeline_run_id",dq_run[pipeline_run_id],"dataset_id",dq_run[dataset_id],"run_date",dq_run[run_date],
    "end_ts",dq_run[end_ts],"status",dq_run[status],"dq_score",dq_run[dq_score],"rules_total",dq_run[rules_total],
    "rules_failed",dq_run[rules_failed],"critical_failed_rules",dq_run[critical_failed_rules]), [end_ts], DESC)`);
  return rows.map((r) => ({
    run_id: str(r.run_id), pipeline_run_id: str(r.pipeline_run_id), dataset_id: str(r.dataset_id), run_date: dateKey(r.run_date),
    end_ts: str(r.end_ts), status: str(r.status), dq_score: num(r.dq_score), rules_total: num(r.rules_total), rules_failed: num(r.rules_failed),
    critical_failed_rules: str(r.critical_failed_rules),
  })).filter((r) => r.end_ts).sort((a, b) => utcMs(b.end_ts) - utcMs(a.end_ts));
}

/** Results of ONE rule over all its runs (for the rule filter's trend). */
export async function loadRuleResults(ruleId: string): Promise<ResultRow[]> {
  const rows = await dax(`EVALUATE TOPN(1000, SELECTCOLUMNS(FILTER(dq_result, dq_result[rule_id] = ${q(ruleId)}),
    "run_id",dq_result[run_id],"rule_id",dq_result[rule_id],"dataset_id",dq_result[dataset_id],"dimension",dq_result[dimension],
    "check_type",dq_result[check_type],"column_name",dq_result[column_name],"severity",dq_result[severity],
    "records_checked",dq_result[records_checked],"records_failed",dq_result[records_failed],"pass_pct",dq_result[pass_pct],
    "metric_value",dq_result[metric_value],"threshold_pct",dq_result[threshold_pct],"status",dq_result[status],
    "sample_failed_keys",dq_result[sample_failed_keys],"error_message",dq_result[error_message],"run_date",dq_result[run_date]),
    [run_date], DESC)`);
  return rows.map(toResult);
}
const toResult = (r: Row): ResultRow => ({
  run_id: str(r.run_id), rule_id: str(r.rule_id), dataset_id: str(r.dataset_id), dimension: str(r.dimension),
  check_type: str(r.check_type), column_name: str(r.column_name), severity: str(r.severity),
  records_checked: num(r.records_checked), records_failed: num(r.records_failed), pass_pct: num(r.pass_pct),
  metric_value: r.metric_value === null || r.metric_value === undefined ? null : num(r.metric_value),
  threshold_pct: num(r.threshold_pct), status: str(r.status), sample_failed_keys: str(r.sample_failed_keys),
  error_message: str(r.error_message), run_date: dateKey(r.run_date),
});

export async function loadDimensions(): Promise<DimRow[]> {
  const rows = await dax(`EVALUATE TOPN(1500, SELECTCOLUMNS(dq_dimension_daily,
    "run_date",dq_dimension_daily[run_date],"dataset_id",dq_dimension_daily[dataset_id],"dimension",dq_dimension_daily[dimension],
    "dimension_score",dq_dimension_daily[dimension_score],"rules_failed",dq_dimension_daily[rules_failed],"rules_total",dq_dimension_daily[rules_total]),
    [run_date], DESC)`);
  return rows.map((r) => ({ run_date: dateKey(r.run_date), dataset_id: str(r.dataset_id), dimension: str(r.dimension),
    dimension_score: num(r.dimension_score), rules_failed: num(r.rules_failed), rules_total: num(r.rules_total) }));
}

/** Results of specific runs (one run id per dataset). */
export async function loadResults(runIds: string[]): Promise<ResultRow[]> {
  if (!runIds.length) return [];
  const list = runIds.map(q).join(',');
  const rows = await dax(`EVALUATE TOPN(3000, SELECTCOLUMNS(FILTER(dq_result, dq_result[run_id] IN {${list}}),
    "run_id",dq_result[run_id],"rule_id",dq_result[rule_id],"dataset_id",dq_result[dataset_id],"dimension",dq_result[dimension],
    "check_type",dq_result[check_type],"column_name",dq_result[column_name],"severity",dq_result[severity],
    "records_checked",dq_result[records_checked],"records_failed",dq_result[records_failed],"pass_pct",dq_result[pass_pct],
    "metric_value",dq_result[metric_value],"threshold_pct",dq_result[threshold_pct],"status",dq_result[status],
    "sample_failed_keys",dq_result[sample_failed_keys],"error_message",dq_result[error_message],"run_date",dq_result[run_date]),
    [rule_id], ASC)`);
  return rows.map((r) => ({
    run_id: str(r.run_id), rule_id: str(r.rule_id), dataset_id: str(r.dataset_id), dimension: str(r.dimension),
    check_type: str(r.check_type), column_name: str(r.column_name), severity: str(r.severity),
    records_checked: num(r.records_checked), records_failed: num(r.records_failed), pass_pct: num(r.pass_pct),
    metric_value: r.metric_value === null || r.metric_value === undefined ? null : num(r.metric_value),
    threshold_pct: num(r.threshold_pct), status: str(r.status), sample_failed_keys: str(r.sample_failed_keys),
    error_message: str(r.error_message), run_date: dateKey(r.run_date),
  }));
}

export async function loadQuarantine(runIds: string[]): Promise<QuarantineRow[]> {
  if (!runIds.length) return [];
  const list = runIds.map(q).join(',');
  const rows = await dax(`EVALUATE TOPN(200, SELECTCOLUMNS(FILTER(dq_quarantine, dq_quarantine[run_id] IN {${list}}),
    "run_id",dq_quarantine[run_id],"rule_id",dq_quarantine[rule_id],"dataset_id",dq_quarantine[dataset_id],
    "record_key",dq_quarantine[record_key],"record_json",dq_quarantine[record_json],"failure_reason",dq_quarantine[failure_reason],
    "remediation_status",dq_quarantine[remediation_status],"run_date",dq_quarantine[run_date]),
    [rule_id], ASC)`);
  return rows.map((r) => ({ run_id: str(r.run_id), rule_id: str(r.rule_id), dataset_id: str(r.dataset_id), record_key: str(r.record_key),
    record_json: str(r.record_json), failure_reason: str(r.failure_reason), remediation_status: str(r.remediation_status) || 'New', run_date: dateKey(r.run_date) }));
}

/** Open quarantine records: only the newest run of each dataset (older runs repeat the same bad rows) and not Fixed/Accepted. */
export async function loadQuarantineCounts(latestRunIds: string[]): Promise<{ dataset_id: string; rule_id: string; n: number }[]> {
  if (!latestRunIds.length) return [];
  const list = latestRunIds.map(q).join(',');
  const rows = await dax(`EVALUATE TOPN(500, SUMMARIZECOLUMNS(dq_quarantine[dataset_id], dq_quarantine[rule_id],
    FILTER(ALL(dq_quarantine[run_id], dq_quarantine[remediation_status]), dq_quarantine[run_id] IN {${list}}
      && NOT(dq_quarantine[remediation_status] IN {"Fixed", "Accepted"})),
    "n", COUNTROWS(dq_quarantine)), [n], DESC)`);
  return rows.map((r) => ({ dataset_id: str(r['dq_quarantine[dataset_id]'] ?? r.dataset_id), rule_id: str(r['dq_quarantine[rule_id]'] ?? r.rule_id), n: num(r.n ?? r['[n]']) }));
}

/** The standard rule library of all stages (lh_dq.dq_standard_rule, written by nb_dq_standard_rules). */
export async function loadStandardRules(): Promise<StdRule[]> {
  const rows = await dax(`EVALUATE SELECTCOLUMNS(FILTER(dq_standard_rule, dq_standard_rule[is_active]),
    "std_rule_id", dq_standard_rule[std_rule_id], "data_stage", dq_standard_rule[data_stage], "sort_order", dq_standard_rule[sort_order],
    "rule_name", dq_standard_rule[rule_name], "check_type", dq_standard_rule[check_type], "dimension", dq_standard_rule[dimension],
    "scope", dq_standard_rule[scope], "column_types", dq_standard_rule[column_types], "params_json", dq_standard_rule[params_json],
    "inputs", dq_standard_rule[inputs], "threshold_pct", dq_standard_rule[threshold_pct], "severity", dq_standard_rule[severity],
    "description", dq_standard_rule[description]) ORDER BY [data_stage], [sort_order]`);
  return rows.map((r) => ({
    std_rule_id: str(r.std_rule_id), data_stage: str(r.data_stage), sort_order: num(r.sort_order), rule_name: str(r.rule_name),
    check_type: str(r.check_type), dimension: str(r.dimension), scope: str(r.scope) === 'table' ? 'table' : 'column',
    column_types: str(r.column_types), params_json: str(r.params_json), inputs: str(r.inputs), threshold_pct: num(r.threshold_pct),
    severity: str(r.severity), description: str(r.description),
  }));
}

/**
 * Latest profile of a dataset (one row per column). The app's own profiles (SQL endpoint, dbo.cfg_profile) come first;
 * otherwise dq_profile in the DQ Model (profiles made by the notebook). Empty when the dataset was never profiled.
 */
export async function loadProfile(datasetId: string): Promise<ColInfo[]> {
  const mine = await (await fns()).latestProfile.invoke({ datasetId }).catch(() => [] as ColInfo[]);
  const model = await loadModelProfile(datasetId).catch(() => [] as ColInfo[]);
  if (!mine.length) return model;
  if (!model.length) return mine;
  return utcMs(mine[0].profiled_at) >= utcMs(model[0].profiled_at) ? mine : model;   // the newer of the two
}
async function loadModelProfile(datasetId: string): Promise<ColInfo[]> {
  const id = q(datasetId);
  // the latest timestamp is computed once, outside FILTER: inside it CALCULATE would see only the current row (context transition)
  const rows = await dax(`EVALUATE VAR latest = CALCULATE(MAX(dq_profile[profiled_at]), dq_profile[dataset_id] = ${id})
    RETURN SELECTCOLUMNS(FILTER(dq_profile, dq_profile[dataset_id] = ${id} && dq_profile[profiled_at] = latest),
    "profiled_at", dq_profile[profiled_at], "column_name", dq_profile[column_name], "data_type", dq_profile[data_type], "row_count", dq_profile[row_count],
    "null_pct", dq_profile[null_pct], "distinct_count", dq_profile[distinct_count], "min_value", dq_profile[min_value],
    "max_value", dq_profile[max_value], "top_values", dq_profile[top_values])`);
  return rows.map((r) => ({ column_name: str(r.column_name), data_type: str(r.data_type), row_count: num(r.row_count), null_pct: num(r.null_pct),
    distinct_count: num(r.distinct_count), min_value: str(r.min_value), max_value: str(r.max_value), top_values: str(r.top_values),
    profiled_at: str(r.profiled_at) }));
}

export type ConfigLogRow = { ts: number; source: string; item_key: string; outcome: string; message: string };
/** Latest rows of dq_config_log (what the sync did with each edit: Applied, Refused, Superseded). */
export async function loadConfigLog(top = 80): Promise<ConfigLogRow[]> {
  const rows = await dax(`EVALUATE TOPN(${Math.max(1, Math.floor(top))}, SELECTCOLUMNS(dq_config_log, "log_ts", dq_config_log[log_ts],
    "source", dq_config_log[source], "item_key", dq_config_log[item_key],
    "outcome", dq_config_log[outcome], "message", dq_config_log[message]), [log_ts], DESC)`);
  return rows.map((r) => {
    const t = str(r.log_ts); // written in UTC without a zone suffix
    return { ts: Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`), source: str(r.source), item_key: str(r.item_key),
      outcome: str(r.outcome), message: str(r.message) };
  });
}

/** Rebuilds dq_score_daily / dq_dimension_daily / dq_rule_coverage so Overview matches the newest runs. */
export const rebuildReports = (onTick: (s: string) => void) => runAndWait('nb_dq_reporting', {}, onTick, 6000);

// ---------------------------------------------------------------- edits (sqldb_dq_config, through the dqconfig connector)
async function cfg() {
  return (await getRayfinClient()).connectors.dqconfig;
}
// Saves go through Functions into the live configuration (sqldb_dq_config dbo.cfg_*): validated, applied and audited at once,
// with no notebook in the way. The DQ tables in lh_dq follow at the next check run (sync_config in nb_dq_lib).
/** Saves a rule (create or edit). Throws with the reason when the rule is not valid. Returns the rule id (new rules get one). */
export async function saveRuleEdit(r: Rule, action?: string): Promise<string> {
  const res = await (await fns()).saveRule.invoke({ ruleJson: JSON.stringify(r), action: action ?? '' });
  if (!res.ok) throw new Error(res.message);
  return res.ruleId;
}
/** Saves a dataset (onboard, edit, activate, retire). Throws with the reason when it is not valid; returns a note (e.g. columns not checked). */
export async function saveDatasetEdit(d: Dataset, action?: string): Promise<string> {
  const res = await (await fns()).saveDataset.invoke({ datasetJson: JSON.stringify(d), action: action ?? '' });
  if (!res.ok) throw new Error(res.message);
  return res.note;
}
/** Deletes a dataset and its rules at once; its history leaves the DQ tables at the next check run. */
export async function requestDatasetDelete(d: Dataset) {
  const res = await (await fns()).deleteDataset.invoke({ datasetId: d.dataset_id });
  if (!res.ok) throw new Error(res.message);
}
/** Marker older app versions wrote in dataset_edit.domain to delete a dataset (still understood by the sync). */
export const DELETE_MARK = '__dq_action__:delete';

export type LiveConfig = Awaited<ReturnType<typeof loadLiveConfig>>;
/** Datasets, rules, deletes waiting for the sync and the check job running now, from the live configuration. */
export const loadLiveConfig = async () => (await fns()).listConfig.invoke();
/** Quarantine status changes not yet copied into dq_quarantine: "dataset|rule|record key" -> newest status. */
export async function loadPendingStatuses(): Promise<Record<string, string>> {
  const rows = await (await cfg()).RemediationEdit.findMany(['editId', 'datasetId', 'ruleId', 'recordKey', 'status'], { applied: { eq: false } });
  const out: Record<string, string> = {};
  for (const r of [...rows].sort((a, b) => Number(a.editId) - Number(b.editId))) out[`${str(r.datasetId)}|${str(r.ruleId)}|${str(r.recordKey)}`] = str(r.status);
  return out;
}
/** Profiles a table on its lakehouse SQL endpoint (seconds, no Spark). ok = false when the endpoint cannot do it. */
export const profileTable = async (p: { workspaceId: string; lakehouseId: string; lakehouseName: string; schemaName: string; tableName: string; datasetId: string }) =>
  (await fns()).profileTable.invoke(p);
export async function saveRemediation(datasetId: string, ruleId: string, recordKey: string, status: string, by?: string) {
  const who = by || (await currentUser()) || undefined;
  await (await cfg()).RemediationEdit.create({ datasetId, ruleId, recordKey, status, modifiedBy: who, applied: false });
}

// ---------------------------------------------------------------- jobs + lakehouse browsing (Functions)
async function fns() {
  return (await getRayfinClient()).functions;
}export const runItem = async (target: string, parameters: Record<string, string> = {}) => (await fns()).runItem.invoke({ target, parameters });
export const getJob = async (target: string, instanceId: string) => (await fns()).getJob.invoke({ target, instanceId });
// ---------------------------------------------------------------- who am I, audit log, quarantine assignment (Functions -> sqldb_dq_config)
let me: Promise<string> | null = null;
/** The signed-in user's email as the server verified it (asked once per page load; '' when it cannot be read). */
export function currentUser(): Promise<string> {
  me ??= fns().then((f) => f.whoAmI.invoke()).then((r) => r.email).catch(() => { me = null; return ''; });
  return me;
}
export type AuditArea = 'Datasets' | 'Rules' | 'Run' | 'Schedule' | 'Quarantine' | 'Settings';
/**
 * Records a user action for the audit log. The server stamps the user and the time. Never throws: a failed audit
 * write is reported in the console and must not undo or block the action itself.
 */
export async function logAudit(area: AuditArea, action: string, target: string, details = '', outcome = 'Saved', datasetId = '') {
  // datasetId lets the server e-mail that dataset's data owner and data engineers for alerted actions
  try { await (await fns()).logAudit.invoke({ area, action, target, details, outcome, datasetId }); }
  catch (e) { console.warn('audit log write failed', e); }
}
export type AuditEntry = Awaited<ReturnType<typeof listAudit>>[number];
export const listAudit = async (days: number) => (await fns()).listAudit.invoke({ days });
export type AccessMember = { email: string; name: string; role: string };
export const listAccessMembers = async (workspaceId: string) => (await fns()).listAccessMembers.invoke({ workspaceId });
export type Assignment = Awaited<ReturnType<typeof listAssignments>>[number];
export const listAssignments = async () => (await fns()).listAssignments.invoke();
export const assignRecord = async (workspaceId: string, datasetId: string, ruleId: string, recordKey: string, assignee: string) =>
  (await fns()).assignRecord.invoke({ workspaceId, datasetId, ruleId, recordKey, assignee });

/** The pipeline whose Fabric schedule the Run & schedule page shows and switches on/off. */
export const SCHEDULED_PIPELINE = 'pl_dq_orchestrator';
export const getSchedules = async (target = SCHEDULED_PIPELINE) => (await fns()).getSchedules.invoke({ target });
export const setScheduleEnabled = async (scheduleId: string, enabled: boolean, target = SCHEDULED_PIPELINE) =>
  (await fns()).setScheduleEnabled.invoke({ target, scheduleId, enabled });
/** The audit log cleanup notebook: run now, or daily at a set time. */
export const AUDIT_CLEANUP = 'nb_dq_audit_cleanup';
export const saveDailySchedule = async (target: string, time: string, enabled: boolean) => (await fns()).saveDailySchedule.invoke({ target, time, enabled });

// ---------------------------------------------------------------- settings, dataset contacts, previous-stage suggestions
export type AppSettings = Awaited<ReturnType<typeof getAppSettings>>;
export const getAppSettings = async () => (await fns()).getAppSettings.invoke();
export const setAuditRetention = async (days: number) => (await fns()).setAuditRetention.invoke({ days });
export type DatasetSetting = Awaited<ReturnType<typeof listDatasetSettings>>[number];
export const listDatasetSettings = async () => (await fns()).listDatasetSettings.invoke();
export const saveDatasetSettings = async (s: { datasetId: string; previousStage: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string }) =>
  (await fns()).saveDatasetSettings.invoke(s);
// data governance (read with the signed-in user's Fabric permissions; the tenant view only for Fabric administrators)
export type GovSummary = Awaited<ReturnType<typeof governanceSummary>>;
export const governanceSummary = async (refresh = false) => (await fns()).governanceSummary.invoke({ refresh });
export type GovAdmin = Awaited<ReturnType<typeof governanceAdmin>>;
export const governanceAdmin = async (refresh = false) => (await fns()).governanceAdmin.invoke({ refresh });
export type GovRuns = Awaited<ReturnType<typeof governanceRuns>>;
export type GovRun = GovRuns['runs'][number];
export const governanceRuns = async (refresh = false) => (await fns()).governanceRuns.invoke({ refresh });
export type GovAccess = Awaited<ReturnType<typeof workspaceAccess>>;
export type GovPrincipal = GovAccess['principals'][number];
export const workspaceAccess = async (workspaceId: string) => (await fns()).workspaceAccess.invoke({ workspaceId });
export const itemAccess = async (workspaceId: string, itemId: string, itemType: string) => (await fns()).itemAccess.invoke({ workspaceId, itemId, itemType });
export const setWorkspaceRole = async (workspaceId: string, action: 'add' | 'update' | 'remove', principal: string, principalType: string, role: string) =>
  (await fns()).setWorkspaceRole.invoke({ workspaceId, action, principal, principalType, role });
export const setModelAccess = async (workspaceId: string, datasetId: string, email: string, right: string, isNew: boolean) =>
  (await fns()).setModelAccess.invoke({ workspaceId, datasetId, email, right, isNew });
export type ItemPolicy = Awaited<ReturnType<typeof listItemPolicies>>[number];
export const listItemPolicies = async () => (await fns()).listItemPolicies.invoke();
export const saveItemPolicy = async (workspaceId: string, allowedTypes: string[]) => (await fns()).saveItemPolicy.invoke({ workspaceId, allowedTypes });
export const itemDependents = async (workspaceId: string, itemId: string, itemType: string) => (await fns()).itemDependents.invoke({ workspaceId, itemId, itemType });
export const deleteItem = async (workspaceId: string, itemId: string, confirmName: string) => (await fns()).deleteItem.invoke({ workspaceId, itemId, confirmName });
export type TenantSettings = Awaited<ReturnType<typeof listTenantSettings>>;
export const listTenantSettings = async () => (await fns()).listTenantSettings.invoke();
export const updateTenantSetting = async (settingName: string, enabled: boolean) => (await fns()).updateTenantSetting.invoke({ settingName, enabled });
export type GovTag = Awaited<ReturnType<typeof listTags>>[number];
export const listTags = async () => (await fns()).listTags.invoke();
export const createTags = async (names: string[]) => (await fns()).createTags.invoke({ names });
export const deleteTag = async (tagId: string, tagName: string) => (await fns()).deleteTag.invoke({ tagId, tagName });
export const setItemTags = async (workspaceId: string, itemId: string, add: string[], remove: string[]) => (await fns()).setItemTags.invoke({ workspaceId, itemId, add, remove });
export type DataRoles = Awaited<ReturnType<typeof listDataAccessRoles>>;
export const listDataAccessRoles = async (workspaceId: string, lakehouseId: string) => (await fns()).listDataAccessRoles.invoke({ workspaceId, lakehouseId });
export const saveDataAccessRole = async (workspaceId: string, lakehouseId: string, originalName: string, name: string, paths: string[], memberIds: string[], remove: boolean) =>
  (await fns()).saveDataAccessRole.invoke({ workspaceId, lakehouseId, originalName, name, paths, memberIds, remove });
export type FixRow = Awaited<ReturnType<typeof listFixes>>[number];
export const listFixes = async (datasetId = '') => (await fns()).listFixes.invoke({ datasetId });
export type FixRequest = { datasetId: string; ruleId: string; recordKey: string; column: string; op: string; value?: string };
export const saveFixes = async (fixes: FixRequest[]) => (await fns()).saveFixes.invoke({ fixesJson: JSON.stringify(fixes) });
export const changeFix = async (fixId: number, action: 'cancel' | 'undo') => (await fns()).changeFix.invoke({ fixId, action });
export const APPLY_FIXES = 'nb_dq_apply_fixes';export type Suggestion = Awaited<ReturnType<typeof listSuggestions>>[number];
export const listSuggestions = async () => (await fns()).listSuggestions.invoke();
export const listWorkspaces = async () => (await fns()).listWorkspaces.invoke();
export const listLakehouses = async (workspaceId: string) => (await fns()).listLakehouses.invoke({ workspaceId });
export const listLakehouseTables = async (workspaceId: string, lakehouseId: string) => (await fns()).listLakehouseTables.invoke({ workspaceId, lakehouseId });

/** Failures caused by Spark / capacity rather than by the notebook's code: worth one more try. */
export const isTransientFailure = (msg: string | undefined) =>
  /cancelled the spark session|spark session|livy|capacity|throttl|too many requests|429|temporar|timed? ?out|service unavailable|503/i.test(msg ?? '');

const STATUS_TEXT: Record<string, string> = { NotStarted: 'waiting for Spark to start', Queued: 'queued', InProgress: 'running', Started: 'starting', Deduped: 'queued' };
/**
 * runAndWait with a readable status ("waiting for Spark to start · 0:42") and ONE automatic retry when the run failed
 * for a transient Spark / capacity reason. A failure in the notebook's own code is returned as is.
 */
export async function runWithRetry(target: string, parameters: Record<string, string>, onStatus: (s: string) => void) {
  const t0 = Date.now();
  const clock = () => { const s = Math.round((Date.now() - t0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  for (let attempt = 1; ; attempt++) {
    // poll every 3 s: the app notices a finished job sooner (a status read is a light Fabric API call)
    const j = await runAndWait(target, parameters, (s) => onStatus(`${STATUS_TEXT[s] ?? s} · ${clock()}${attempt > 1 ? ' (retry)' : ''}`), 3000);
    if (j.status === 'Completed' || attempt >= 2 || !isTransientFailure(j.failureMessage)) return j;
    onStatus(`Spark stopped the run (${j.failureMessage}); retrying once · ${clock()}`);
    await new Promise((r) => setTimeout(r, 10000));
  }
}

/**
 * Runs the checks of the given datasets in ONE job (nb_dq_run_selected: one Spark session, then one reporting rebuild).
 * loadDate (yyyy-mm-dd) limits tables with a load date column to that day and measures freshness at 09:00 of it.
 */
export const runChecks = (datasetIds: string[], loadDate: string, onStatus: (s: string) => void) =>
  runWithRetry('nb_dq_run_selected', {
    dataset_ids: datasetIds.join(','), load_date: loadDate, as_of_ts: loadDate ? `${loadDate} 09:00:00` : '', pipeline_run_id: 'dq-console',
  }, onStatus);

/** Starts a job and polls until it ends. Calls onTick with every status seen. */
export async function runAndWait(target: string, parameters: Record<string, string>, onTick: (s: string) => void, everyMs = 8000) {
  const { instanceId } = await runItem(target, parameters);
  onTick('Started');
  for (;;) {
    await new Promise((r) => setTimeout(r, everyMs));
    const j = await getJob(target, instanceId);
    onTick(j.status);
    if (!['NotStarted', 'InProgress', 'Queued', 'Deduped'].includes(j.status)) return { instanceId, ...j };
  }
}


