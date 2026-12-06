// Data layer for the DQ console: DAX reads from DQ Model, edits to sqldb_dq_config, jobs through Functions.
// No sample data anywhere: every value shown comes from these calls.
import { querySemanticModel } from '@/hooks/use-semantic-model-query';
import { getRayfinClient } from '@/lib/rayfin-client';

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
};
export type Rule = {
  rule_id: string; dataset_id: string; column_name: string; dimension: string; check_type: string; params_json: string;
  threshold_pct: number; severity: string; is_active: boolean; description: string; version: number;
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
    "pii_columns",dq_dataset[pii_columns],"is_active",dq_dataset[is_active],"workspace_id",dq_dataset[workspace_id],"lakehouse_id",dq_dataset[lakehouse_id])
    ORDER BY [dataset_id]`);
  return rows.map((r) => ({
    dataset_id: str(r.dataset_id), lakehouse: str(r.lakehouse) || LAKEHOUSE_NAME, schema_name: str(r.schema_name) || 'dbo',
    table_name: str(r.table_name), layer: str(r.layer), domain: str(r.domain), primary_key: str(r.primary_key),
    owner_email: str(r.owner_email), sla_hours: num(r.sla_hours), load_date_column: str(r.load_date_column),
    pii_columns: str(r.pii_columns), is_active: r.is_active === true || r.is_active === 'true' || r.is_active === 1,
    workspace_id: str(r.workspace_id), lakehouse_id: str(r.lakehouse_id),
  }));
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

export type ConfigLogRow = { ts: number; item_key: string; outcome: string; message: string };
/** Latest rows of dq_config_log (what the sync did with each edit: Applied, Refused, Superseded). */
export async function loadConfigLog(): Promise<ConfigLogRow[]> {
  const rows = await dax(`EVALUATE TOPN(80, SELECTCOLUMNS(dq_config_log, "log_ts", dq_config_log[log_ts], "item_key", dq_config_log[item_key],
    "outcome", dq_config_log[outcome], "message", dq_config_log[message]), [log_ts], DESC)`);
  return rows.map((r) => {
    const t = str(r.log_ts); // written in UTC without a zone suffix
    return { ts: Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`), item_key: str(r.item_key), outcome: str(r.outcome), message: str(r.message) };
  });
}

/** Rebuilds dq_score_daily / dq_dimension_daily / dq_rule_coverage so Overview matches the newest runs. */
export const rebuildReports = (onTick: (s: string) => void) => runAndWait('nb_dq_reporting', {}, onTick, 6000);

// ---------------------------------------------------------------- edits (sqldb_dq_config, through the dqconfig connector)
async function cfg() {
  return (await getRayfinClient()).connectors.dqconfig;
}
export async function saveRuleEdit(r: Rule, by?: string) {
  await (await cfg()).RuleEdit.create({
    ruleId: r.rule_id, datasetId: r.dataset_id, columnName: r.column_name || undefined, dimension: r.dimension || undefined,
    checkType: r.check_type, paramsJson: r.params_json || '{}', thresholdPct: r.threshold_pct, severity: r.severity,
    isActive: r.is_active, description: r.description || undefined, modifiedBy: by, applied: false,
  });
}
export async function saveDatasetEdit(d: Dataset, by?: string, action = 'upsert', deleteHistory = false) {
  // Older deployed dqconfig schemas do not yet expose action/deleteHistory. Keep
  // delete requests compatible by carrying the command in the existing domain field.
  const encodedAction = action === 'upsert' ? d.domain : `__dq_action__:${action}:${deleteHistory ? '1' : '0'}`;
  await (await cfg()).DatasetEdit.create({
    datasetId: d.dataset_id, lakehouse: d.lakehouse, schemaName: d.schema_name, tableName: d.table_name, layer: d.layer || undefined,
    domain: encodedAction || undefined, primaryKey: d.primary_key || undefined, ownerEmail: d.owner_email || undefined, slaHours: d.sla_hours,
    loadDateColumn: d.load_date_column || undefined, piiColumns: d.pii_columns || undefined, isActive: d.is_active,
    workspaceId: d.workspace_id || undefined, lakehouseId: d.lakehouse_id || undefined, modifiedBy: by, applied: false,
  });
}
export async function saveRemediation(datasetId: string, ruleId: string, recordKey: string, status: string, by?: string) {
  await (await cfg()).RemediationEdit.create({ datasetId, ruleId, recordKey, status, modifiedBy: by, applied: false });
}

// ---------------------------------------------------------------- jobs + lakehouse browsing (Functions)
async function fns() {
  return (await getRayfinClient()).functions;
}export const runItem = async (target: string, parameters: Record<string, string> = {}) => (await fns()).runItem.invoke({ target, parameters });
export const getJob = async (target: string, instanceId: string) => (await fns()).getJob.invoke({ target, instanceId });
export const listWorkspaces = async () => (await fns()).listWorkspaces.invoke();
export const listLakehouses = async (workspaceId: string) => (await fns()).listLakehouses.invoke({ workspaceId });
export const listLakehouseTables = async (workspaceId: string, lakehouseId: string) => (await fns()).listLakehouseTables.invoke({ workspaceId, lakehouseId });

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


