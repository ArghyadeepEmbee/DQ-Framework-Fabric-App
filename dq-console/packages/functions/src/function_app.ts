import {
  UserDataFunctions,
  type AudienceType,
  type RayfinContext,
} from '@microsoft/fabric-user-data-functions';
import { Connection, Request, TYPES } from 'tedious';

// Trusted server-side helpers for the DQ console. The app never runs checks itself:
// it starts existing pipelines/notebooks, polls their jobs and lists lakehouses/tables.
// Ids come from docs/fabric-ids.md. Only the targets listed here can be started.

const WORKSPACE_ID = '6d46ec7d-3f23-41a9-aca2-78efe8b12cc9';
const FABRIC = 'https://api.fabric.microsoft.com/v1';
const ONELAKE = 'https://onelake.dfs.fabric.microsoft.com';

const TARGETS: Record<string, { id: string; jobType: 'Pipeline' | 'RunNotebook'; params: string[] }> = {
  pl_dq_orchestrator: { id: '41085113-2d2f-490f-9cf4-80d2f488e3ef', jobType: 'Pipeline', params: ['load_date'] },
  pl_dq_gate_demo: { id: 'bdacd17f-7d1a-4804-a2e5-0133201f39ae', jobType: 'Pipeline', params: ['load_date'] },
  pl_dq_gate: { id: '78c1d199-87fe-4d0f-b69a-c7abcd1038b7', jobType: 'Pipeline', params: ['dataset_id', 'load_filter', 'as_of_ts'] },
  pl_dq_master: { id: '7c3b99eb-6f44-48ad-9a63-34ca458c6ece', jobType: 'Pipeline', params: ['load_date', 'as_of_ts'] },
  nb_dq_engine: {
    id: '86ed6ca4-4e4c-43f8-be0c-530c9a2e9cc4',
    jobType: 'RunNotebook',
    params: ['dataset_id', 'pipeline_run_id', 'load_filter', 'as_of_ts', 'fail_on_critical'],
  },
  nb_dq_profile: { id: '5fe519b3-3ad4-4ecd-8856-060f89909869', jobType: 'RunNotebook', params: ['dataset_id', 'workspace_id', 'lakehouse_id', 'schema_name', 'table_name'] }, // location = profile before registering
  nb_dq_config_sync: { id: '', jobType: 'RunNotebook', params: [] }, // id resolved by name below
  // checks several datasets in ONE Spark session, then rebuilds the reporting tables (the app's "Run selected")
  nb_dq_run_selected: { id: '', jobType: 'RunNotebook', params: ['dataset_ids', 'load_date', 'as_of_ts', 'pipeline_run_id'] },
  nb_dq_reporting: { id: '', jobType: 'RunNotebook', params: [] }, // rebuilds the score tables after app-started runs
  nb_dq_audit_cleanup: { id: '', jobType: 'RunNotebook', params: [] }, // deletes audit rows older than the retention setting
  nb_dq_apply_fixes: { id: '', jobType: 'RunNotebook', params: ['dry_run'] }, // writes the fixes queued on the Quarantine page into the tables
  nb_dq_owner_digest: { id: '', jobType: 'RunNotebook', params: ['force', 'dry_run'] }, // one e-mail per owner with what needs attention
};

type Ctx = RayfinContext<Record<string, never>, AudienceType.Fabric | AudienceType.Storage | AudienceType.Sql>;

// ---------------------------------------------------------------- config database (sqldb_dq_config): audit log + assignments
const SQL_SERVER = 'ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com';
const SQL_DB = 'sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8';
type SqlRow = Record<string, unknown>;
type SqlParam = [name: string, type: Parameters<Request['addParameter']>[1], value: unknown];

/** Runs one parameterised statement against the config database with the caller's SQL token. */
async function sql(ctx: Ctx, text: string, params: SqlParam[] = []): Promise<SqlRow[]> {
  return sqlOn(ctx, SQL_SERVER, SQL_DB, text, params);
}
/** Runs one parameterised statement on any Fabric SQL server (config database or a lakehouse SQL analytics endpoint). */
async function sqlOn(ctx: Ctx, server: string, database: string, text: string, params: SqlParam[] = [], requestTimeout = 30000): Promise<SqlRow[]> {
  const conn = new Connection({
    server,
    authentication: { type: 'azure-active-directory-access-token', options: { token: ctx.Tokens.Sql } },
    options: { database, encrypt: true, port: 1433, connectTimeout: 20000, requestTimeout },
  });
  // a socket / login error is also emitted as an 'error' event: without a listener Node would stop the whole worker
  let lastErr: Error | null = null;
  conn.on('error', (e: Error) => { lastErr = e; console.warn(`sql connection error (${server}): ${e.message}`); });
  await new Promise<void>((ok, fail) => {
    conn.on('connect', (e) => (e ? fail(e) : ok()));
    conn.on('end', () => fail(lastErr ?? new Error(`The connection to ${server} closed`)));
    try { conn.connect(); } catch (e) { fail(e as Error); }
  });
  try {
    return await new Promise<SqlRow[]>((ok, fail) => {
      const rows: SqlRow[] = [];
      const req = new Request(text, (e) => (e ? fail(e) : ok(rows)));
      for (const [n, t, v] of params) req.addParameter(n, t, v);
      req.on('row', (cols: { metadata: { colName: string }; value: unknown }[]) => rows.push(Object.fromEntries(cols.map((c) => [c.metadata.colName, c.value]))));
      conn.execSql(req);
    });
  } finally {
    conn.close();
  }
}
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? '' : String(v));
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);

/** The signed-in user's email, as verified by the platform (never taken from the request). */
function callerEmail(ctx: Ctx): string {
  let email = '';
  try { const c = ctx.getClaims(); email = (c.email || '').trim().toLowerCase(); } catch { /* no claims: refused below */ }
  if (!email) throw new Error('Could not identify the signed-in user (no email claim).');
  return email;
}

const AUDIT_AREAS = ['Datasets', 'Rules', 'Run', 'Schedule', 'Quarantine', 'Settings', 'Alerts', 'Governance'];
/** Writes one audit row stamped with the verified caller. Never throws: an audit failure must not undo the action. */
async function audit(ctx: Ctx, area: string, action: string, target: string, details: string, outcome: string): Promise<boolean> {
  try {
    await sql(ctx, `INSERT INTO dbo.audit_log (user_email, area, action, target, details, outcome) VALUES (@u, @a, @c, @t, @d, @o)`, [
      ['u', TYPES.NVarChar, callerEmail(ctx)], ['a', TYPES.NVarChar, clip(area, 30)], ['c', TYPES.NVarChar, clip(action, 80)],
      ['t', TYPES.NVarChar, clip(target, 400)], ['d', TYPES.NVarChar, clip(details, 2000)], ['o', TYPES.NVarChar, clip(outcome, 30)],
    ]);
    return true;
  } catch (e) {
    console.warn(`audit write failed (${area} / ${action}): ${(e as Error).message}`);
    return false;
  }
}

// ---------------------------------------------------------------- app settings (dbo.app_setting)
async function getSetting(ctx: Ctx, key: string): Promise<string> {
  const r = await sql(ctx, 'SELECT setting_value FROM dbo.app_setting WHERE setting_key = @k', [['k', TYPES.NVarChar, key]]);
  return String(r[0]?.setting_value ?? '');
}
async function setSetting(ctx: Ctx, key: string, value: string | null) {
  await sql(ctx, `MERGE dbo.app_setting AS t USING (SELECT @k AS setting_key) AS s ON t.setting_key = s.setting_key
    WHEN MATCHED THEN UPDATE SET setting_value = @v, updated_by = @u, updated_at = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN INSERT (setting_key, setting_value, updated_by) VALUES (@k, @v, @u);`,
  [['k', TYPES.NVarChar, key], ['v', TYPES.NVarChar, value], ['u', TYPES.NVarChar, callerEmail(ctx)]]);
}
const RETENTION_MIN = 30;
const RETENTION_MAX = 365;
const RETENTION_DEFAULT = 90;

// ---------------------------------------------------------------- e-mail alerts (through a mail flow webhook)
// The app sends alerts to a mail flow (a Power Automate "When an HTTP request is received" flow that sends an Outlook
// e-mail): POST { to, subject, html, datasetId, event }. The flow URL is kept in dbo.app_setting (alert_flow_url).
const APP_URL = 'https://high-petal-f2dfd5f1be-southeastasia.webapp.fabricapps.net';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function datasetContacts(ctx: Ctx, datasetId: string): Promise<string[]> {
  if (!datasetId) return [];
  const r = await sql(ctx, 'SELECT data_owner, data_engineer_1, data_engineer_2 FROM dbo.dataset_setting WHERE dataset_id = @d', [['d', TYPES.NVarChar, datasetId]]);
  const row = r[0] ?? {};
  return [...new Set([row.data_owner, row.data_engineer_1, row.data_engineer_2].map((x) => String(x ?? '').trim().toLowerCase()).filter((x) => x.includes('@')))];
}

/** Sends one alert e-mail and records the outcome in the audit log (area Alerts). Never throws. */
async function sendAlert(ctx: Ctx, to: string[], event: string, datasetId: string, subject: string, lines: [string, string][]): Promise<string> {
  const rcpt = [...new Set(to.filter(Boolean))];
  try {
    if (!rcpt.length) return 'no recipients';
    const url = await getSetting(ctx, 'alert_flow_url');
    if (!url) return 'e-mail alerts are off';           // no mail flow configured: alerts are off, nothing is logged
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#242424">
      <h2 style="font-size:18px;margin:0 0 12px">${esc(subject)}</h2>
      <table style="border-collapse:collapse">${lines.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#616161">${esc(k)}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`).join('')}</table>
      <p style="margin-top:16px"><a href="${APP_URL}">Open the DQ Console</a></p>
      <p style="color:#8a8a8a;font-size:12px">You receive this because you are a data owner or data engineer of ${esc(datasetId || 'this dataset')}.</p></div>`;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: rcpt.join(';'), subject: `[DQ] ${subject}`, html, datasetId, event }) });
    const ok = res.ok;
    await audit(ctx, 'Alerts', `Alert e-mail ${ok ? 'sent' : 'failed'}: ${event}`, datasetId, `to ${rcpt.join(', ')}${ok ? '' : ` · HTTP ${res.status}`}`, ok ? 'Completed' : 'Failed');
    return ok ? 'sent' : `failed (HTTP ${res.status})`;
  } catch (e) {
    await audit(ctx, 'Alerts', `Alert e-mail failed: ${event}`, datasetId, `to ${rcpt.join(', ')} · ${(e as Error).message}`, 'Failed');
    return 'failed';
  }
}

/** Which app actions alert the dataset's owner and engineers (rule failures are alerted by the DQ engine itself). */
const ALERTED = (area: string, action: string) =>
  (area === 'Rules' && /^Rule (created|edited|activated|retired)/.test(action))
  || (area === 'Quarantine' && /^Status set to (In review|Fixed|Accepted)/.test(action));

async function fabric(ctx: Ctx, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${FABRIC}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${ctx.Tokens.Fabric}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

async function resolveTarget(ctx: Ctx, target: string): Promise<{ id: string; jobType: 'Pipeline' | 'RunNotebook'; params: string[] }> {
  const t = TARGETS[target];
  if (!t) throw new Error(`Target '${target}' is not allowed. Allowed: ${Object.keys(TARGETS).join(', ')}`);
  if (t.id) return t;
  // look the notebook up by display name (only for allow-listed targets)
  const res = await fabric(ctx, `/workspaces/${WORKSPACE_ID}/items?type=Notebook`);
  if (!res.ok) throw new Error(`Could not look up ${target}: HTTP ${res.status}`);
  const found = ((await res.json()) as { value: { id: string; displayName: string }[] }).value.find((i) => i.displayName === target);
  if (!found) throw new Error(`Notebook ${target} not found in the workspace`);
  return { ...t, id: found.id };
}

const udf = new UserDataFunctions();

/** Starts an allow-listed pipeline or notebook. Returns the job instance id. */
udf.func(
  'runItem',
  async (target: string, parameters: Record<string, string>, ctx: Ctx): Promise<{ instanceId: string; jobType: string }> => {
    const t = await resolveTarget(ctx, target);
    const given = parameters ?? {};
    for (const k of Object.keys(given)) {
      if (!t.params.includes(k)) throw new Error(`Parameter '${k}' is not allowed for ${target}`);
    }
    const params =
      t.jobType === 'Pipeline'
        ? given
        : Object.fromEntries(Object.entries(given).map(([k, v]) => [k, { value: String(v), type: 'string' }]));
    const res = await fabric(ctx, `/workspaces/${WORKSPACE_ID}/items/${t.id}/jobs/instances?jobType=${t.jobType}`, {
      method: 'POST',
      body: JSON.stringify({ executionData: { parameters: params } }),
    });
    if (res.status !== 202) throw new Error(`Fabric refused to start ${target}: HTTP ${res.status} ${await res.text()}`);
    const loc = res.headers.get('Location') ?? '';
    const instanceId = loc.split('/').filter(Boolean).pop() ?? '';
    if (!instanceId) throw new Error('Fabric did not return a job instance id');
    // check runs are user actions worth auditing; the sync, reporting rebuild and profiling are housekeeping
    if (target === 'nb_dq_audit_cleanup') await audit(ctx, 'Settings', 'Audit log cleanup started', target, 'run now from the app', 'Started');
    if (target === 'nb_dq_apply_fixes') await audit(ctx, 'Quarantine', given.dry_run === '1' ? 'Fix preview started' : 'Apply fixes started', target, given.dry_run === '1' ? 'dry run: nothing is written' : 'queued fixes are written into the tables', 'Started');
    if (target === 'nb_dq_owner_digest') await audit(ctx, 'Alerts', given.dry_run === '1' ? 'Owner digest preview started' : 'Owner digest started', target, 'run now from the app', 'Started');
    if (target === 'nb_dq_run_selected' || target === 'nb_dq_engine' || t.jobType === 'Pipeline') {
      const what = given.dataset_ids || given.dataset_id || 'all active datasets';
      const extra = Object.entries(given).filter(([k, v]) => v && !['dataset_ids', 'dataset_id', 'pipeline_run_id'].includes(k)).map(([k, v]) => `${k}=${v}`).join(', ');
      await audit(ctx, 'Run', 'Checks started', what, `${target}${extra ? ` (${extra})` : ''}`, 'Started');
    }
    return { instanceId, jobType: t.jobType };
  },
  [],
);

/** Reads the status of a job started with runItem. */
udf.func(
  'getJob',
  async (
    target: string,
    instanceId: string,
    ctx: Ctx,
  ): Promise<{ status: string; startTimeUtc: string; endTimeUtc: string; failureMessage: string }> => {
    const t = await resolveTarget(ctx, target);
    if (!/^[0-9a-fA-F-]{36}$/.test(instanceId)) throw new Error('instanceId must be a GUID');
    const res = await fabric(ctx, `/workspaces/${WORKSPACE_ID}/items/${t.id}/jobs/instances/${instanceId}`);
    if (!res.ok) throw new Error(`Could not read job: HTTP ${res.status}`);
    const j = (await res.json()) as { status: string; startTimeUtc?: string; endTimeUtc?: string; failureReason?: { message?: string } };
    return {
      status: j.status,
      startTimeUtc: j.startTimeUtc ?? '',
      endTimeUtc: j.endTimeUtc ?? '',
      failureMessage: j.failureReason?.message ?? '',
    };
  },
  [],
);

// Items whose Fabric schedule the console may read and switch on/off. For pl_dq_orchestrator only `enabled` is ever
// changed (the repeat, times, time zone and dates are sent back exactly as Fabric returned them); the audit cleanup
// notebook's daily time can also be set from the app (saveDailySchedule).
const SCHEDULABLE = ['pl_dq_orchestrator', 'nb_dq_audit_cleanup', 'nb_dq_owner_digest'];
const TIME_SETTABLE = ['nb_dq_audit_cleanup', 'nb_dq_owner_digest'];
const SCHEDULE_LABEL: Record<string, string> = { pl_dq_orchestrator: 'Scheduled run', nb_dq_audit_cleanup: 'Scheduled audit log cleanup', nb_dq_owner_digest: 'Scheduled owner digest' };
type FabricSchedule = {
  id: string;
  enabled: boolean;
  configuration: {
    type?: string; startDateTime?: string; endDateTime?: string; localTimeZoneId?: string;
    times?: string[]; weekdays?: string[]; interval?: number;
  };
};
type ScheduleInfo = {
  id: string; enabled: boolean; type: string; times: string[]; weekdays: string[]; interval: number;
  timeZone: string; startDateTime: string; endDateTime: string;
};
const toInfo = (s: FabricSchedule): ScheduleInfo => ({
  id: s.id,
  enabled: !!s.enabled,
  type: s.configuration?.type ?? '',
  times: s.configuration?.times ?? [],
  weekdays: s.configuration?.weekdays ?? [],
  interval: s.configuration?.interval ?? 0,
  timeZone: s.configuration?.localTimeZoneId ?? '',
  startDateTime: s.configuration?.startDateTime ?? '',
  endDateTime: s.configuration?.endDateTime ?? '',
});
async function schedulable(ctx: Ctx, target: string) {
  if (!SCHEDULABLE.includes(target)) throw new Error(`The schedule of '${target}' cannot be changed from the console`);
  const t = await resolveTarget(ctx, target);
  return `/workspaces/${WORKSPACE_ID}/items/${t.id}/jobs/${t.jobType}/schedules`;
}

/** The Fabric schedules of an allow-listed pipeline (usually one). */
udf.func(
  'getSchedules',
  async (target: string, ctx: Ctx): Promise<ScheduleInfo[]> => {
    const res = await fabric(ctx, await schedulable(ctx, target));
    if (!res.ok) throw new Error(`Could not read the schedule of ${target}: HTTP ${res.status} ${await res.text()}`);
    return (((await res.json()) as { value?: FabricSchedule[] }).value ?? []).map(toInfo);
  },
  [],
);

/** Switches one schedule of an allow-listed pipeline on or off. Everything else in the schedule stays as it is. */
udf.func(
  'setScheduleEnabled',
  async (target: string, scheduleId: string, enabled: boolean, ctx: Ctx): Promise<ScheduleInfo> => {
    if (!/^[0-9a-fA-F-]{36}$/.test(scheduleId)) throw new Error('scheduleId must be a GUID');
    const path = `${await schedulable(ctx, target)}/${scheduleId}`;
    const cur = await fabric(ctx, path);
    if (!cur.ok) throw new Error(`Could not read the schedule: HTTP ${cur.status} ${await cur.text()}`);
    const s = (await cur.json()) as FabricSchedule;
    const res = await fabric(ctx, path, { method: 'PATCH', body: JSON.stringify({ enabled: !!enabled, configuration: s.configuration }) });
    if (!res.ok) throw new Error(`Fabric refused to ${enabled ? 'turn on' : 'turn off'} the schedule: HTTP ${res.status} ${await res.text()}`);
    // read it back so the app shows what Fabric really holds
    const after = await fabric(ctx, path);
    const info = toInfo(after.ok ? ((await after.json()) as FabricSchedule) : { ...s, enabled: !!enabled });
    await audit(ctx, 'Schedule', `${SCHEDULE_LABEL[target] ?? 'Schedule'} turned ${info.enabled ? 'on' : 'off'}`, target,
      `${info.type}${info.times.length ? ` ${info.times.join(', ')}` : ''}${info.timeZone ? ` (${info.timeZone})` : ''}`, 'Completed');
    return info;
  },
  [],
);

/**
 * Daily schedule at a set time (HH:mm, India Standard Time) for an item whose time may be set from the app (the audit
 * cleanup notebook). Updates the item's first schedule, or creates one when it has none.
 */
udf.func(
  'saveDailySchedule',
  async (target: string, time: string, enabled: boolean, ctx: Ctx): Promise<ScheduleInfo> => {
    if (!TIME_SETTABLE.includes(target)) throw new Error(`The time of '${target}' cannot be set from the console`);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('time must be HH:mm (24-hour)');
    const base = await schedulable(ctx, target);
    const list = await fabric(ctx, base);
    if (!list.ok) throw new Error(`Could not read the schedule: HTTP ${list.status} ${await list.text()}`);
    const existing = (((await list.json()) as { value?: FabricSchedule[] }).value ?? [])[0];
    const now = new Date();
    const configuration = {
      type: 'Daily', times: [time], localTimeZoneId: 'India Standard Time',
      startDateTime: existing?.configuration?.startDateTime || now.toISOString().slice(0, 19) + 'Z',
      endDateTime: new Date(now.getTime() + 5 * 365 * 86400000).toISOString().slice(0, 19) + 'Z',
    };
    const res = existing
      ? await fabric(ctx, `${base}/${existing.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !!enabled, configuration }) })
      : await fabric(ctx, base, { method: 'POST', body: JSON.stringify({ enabled: !!enabled, configuration }) });
    if (!res.ok) throw new Error(`Fabric refused the schedule: HTTP ${res.status} ${await res.text()}`);
    const saved = (await res.json().catch(() => null)) as FabricSchedule | null;
    const info = toInfo(saved?.id ? saved : { id: existing?.id ?? '', enabled: !!enabled, configuration });
    await audit(ctx, 'Schedule', `${SCHEDULE_LABEL[target] ?? 'Schedule'} set`, target, `daily at ${time} (India Standard Time), ${enabled ? 'on' : 'off'}`, 'Completed');
    return info;
  },
  [],
);

// Workspaces the console may browse. DQ-Dev is the hub; spokes are added here on purpose, never taken from user input.
const BROWSABLE: { id: string; name: string }[] = [
  { id: WORKSPACE_ID, name: 'DQ-Dev' },
  { id: '303a5057-f9d2-4294-bcf0-68195f2204a9', name: 'DQ-Sales' },
];
function assertBrowsable(workspaceId: string): void {
  if (!BROWSABLE.some((w) => w.id === workspaceId)) throw new Error('This workspace is not on the console allow-list');
}

/** Workspaces the console can read data from (names are confirmed through the Fabric API when possible). */
udf.func(
  'listWorkspaces',
  async (ctx: Ctx): Promise<{ id: string; name: string }[]> => {
    const out: { id: string; name: string }[] = [];
    for (const w of BROWSABLE) {
      const res = await fabric(ctx, `/workspaces/${w.id}`);
      if (res.ok) out.push({ id: w.id, name: ((await res.json()) as { displayName?: string }).displayName ?? w.name });
    }
    return out;
  },
  [],
);

/** Lakehouses in one allow-listed workspace (for the onboarding wizard). */
udf.func(
  'listLakehouses',
  async (workspaceId: string, ctx: Ctx): Promise<{ id: string; name: string }[]> => {
    assertBrowsable(workspaceId);
    const res = await fabric(ctx, `/workspaces/${workspaceId}/lakehouses`);
    if (!res.ok) throw new Error(`Could not list lakehouses: HTTP ${res.status}`);
    const v = ((await res.json()) as { value: { id: string; displayName: string }[] }).value;
    return v.map((l) => ({ id: l.id, name: l.displayName })).sort((a, b) => a.name.localeCompare(b.name));
  },
  [],
);

/** Tables of one lakehouse as {schema, table}. Tries the tables API, then lists OneLake Tables/<schema>/. */
udf.func(
  'listLakehouseTables',
  async (workspaceId: string, lakehouseId: string, ctx: Ctx): Promise<{ schema: string; table: string }[]> => {
    assertBrowsable(workspaceId);
    return lakehouseTables(ctx, workspaceId, lakehouseId);
  },
  [],
);

async function lakehouseTables(ctx: Ctx, workspaceId: string, lakehouseId: string): Promise<{ schema: string; table: string }[]> {
    if (!/^[0-9a-fA-F-]{36}$/.test(lakehouseId)) throw new Error('lakehouseId must be a GUID');
    const api = await fabric(ctx, `/workspaces/${workspaceId}/lakehouses/${lakehouseId}/tables`);
    if (api.ok) {
      const v = ((await api.json()) as { data?: { name: string; schema?: string }[] }).data ?? [];
      return v.map((t) => ({ schema: t.schema || 'dbo', table: t.name }));
    }
    // fallback: OneLake directory listing (schema-enabled lakehouses)
    const list = async (directory: string): Promise<string[]> => {
      const url = `${ONELAKE}/${workspaceId}?resource=filesystem&recursive=false&directory=${encodeURIComponent(directory)}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${ctx.Tokens.Storage}` } });
      if (!r.ok) throw new Error(`OneLake listing failed for ${directory}: HTTP ${r.status}`);
      const body = (await r.json()) as { paths?: { name: string; isDirectory?: string }[] };
      return (body.paths ?? []).filter((p) => p.isDirectory === 'true').map((p) => p.name.split('/').pop() ?? '');
    };
    const out: { schema: string; table: string }[] = [];
    for (const schema of await list(`${lakehouseId}/Tables`)) {
      for (const table of await list(`${lakehouseId}/Tables/${schema}`)) out.push({ schema, table });
    }
    return out;
}

// ---------------------------------------------------------------- who am I, audit log
/** The signed-in user (platform-verified email). */
udf.func(
  'whoAmI',
  async (ctx: Ctx): Promise<{ email: string }> => ({ email: callerEmail(ctx) }),
  [],
);

/** Records a user action that happens in the browser (rule/dataset edits, quarantine status). The user is stamped here. */
udf.func(
  'logAudit',
  async (area: string, action: string, target: string, details: string, outcome: string, datasetId: string, ctx: Ctx): Promise<{ ok: boolean; alert: string }> => {
    if (!AUDIT_AREAS.includes(area) || area === 'Alerts' || area === 'Governance') throw new Error(`area must be one of ${AUDIT_AREAS.filter((a) => a !== 'Alerts' && a !== 'Governance').join(', ')}`);
    if (!action.trim()) throw new Error('action is required');
    return auditAndAlert(ctx, area, action, target, details, outcome, datasetId);
  },
  [],
);

/** Audit row + (for rule changes and quarantine reviews) the e-mail alert to the dataset's owner and engineers. */
async function auditAndAlert(ctx: Ctx, area: string, action: string, target: string, details: string, outcome: string, datasetId: string): Promise<{ ok: boolean; alert: string }> {
  const ok = await audit(ctx, area, action, target, details, outcome);
  let alert = '';
  if (ALERTED(area, action) && datasetId) {
    const who = callerEmail(ctx);
    alert = await sendAlert(ctx, await datasetContacts(ctx, datasetId), action, datasetId, `${action} · ${datasetId}`,
      [['Dataset', datasetId], ['What', action], ['Item', target], ...(details ? [['Details', details] as [string, string]] : []), ['By', who], ['When (UTC)', new Date().toISOString().slice(0, 16).replace('T', ' ')]]);
  }
  return { ok, alert };
}

// ---------------------------------------------------------------- live configuration (no notebook in the edit path)
// Datasets, rules and profiles are validated and written here, into dbo.cfg_* of the config database, and show in the app at
// once. The DQ tables in lh_dq are brought up to date by sync_config() (nb_dq_lib) at the start and end of every check job.
type LiveDataset = {
  dataset_id: string; lakehouse: string; schema_name: string; table_name: string; layer: string; domain: string; primary_key: string;
  owner_email: string; sla_hours: number; load_date_column: string; pii_columns: string; is_active: boolean; workspace_id: string; lakehouse_id: string;
  onboarded_at: string; pending_sync: boolean;
};
type LiveRule = {
  rule_id: string; dataset_id: string; column_name: string; dimension: string; check_type: string; params_json: string; threshold_pct: number;
  severity: string; is_active: boolean; description: string; version: number; pending_sync: boolean;
};
const RULE_WEIGHT: Record<string, number> = { Critical: 3, Warning: 2, Info: 1 };
const LAYERS = ['', 'Bronze', 'Silver', 'Gold', 'Reference'];
const s = (v: unknown) => (v == null ? '' : String(v));
const splitCols = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const bool = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const isoUtc = (v: unknown) => (v instanceof Date ? v.toISOString().replace('Z', '').slice(0, 19).replace('T', ' ') : s(v));

const JOB_WATCH = ['pl_dq_master', 'pl_dq_orchestrator', 'nb_dq_run_selected'];
let jobCache: { at: number; running: string } = { at: 0, running: '' };
/** Name of a check job that is running now ('' when none). Cached 5 seconds. */
async function runningJob(ctx: Ctx): Promise<string> {
  if (Date.now() - jobCache.at < 5000) return jobCache.running;
  let running = '';
  await Promise.all(JOB_WATCH.map(async (name) => {
    try {
      const t = await resolveTarget(ctx, name);
      const r = await fabric(ctx, `/workspaces/${WORKSPACE_ID}/items/${t.id}/jobs/instances`);
      if (!r.ok) return;
      const list = ((await r.json()) as { value?: { status?: string }[] }).value ?? [];
      if (list.some((j) => j.status === 'InProgress' || j.status === 'NotStarted')) running ||= name;
    } catch { /* not readable: treated as not running */ }
  }));
  jobCache = { at: Date.now(), running };
  return running;
}

/**
 * The live configuration: datasets and rules (with whether each change still waits for the sync into the DQ tables),
 * datasets whose delete waits for the sync, and the check job running now. seeded = false until the first sync filled it.
 */
udf.func(
  'listConfig',
  async (ctx: Ctx): Promise<{ seeded: boolean; datasets: LiveDataset[]; rules: LiveRule[]; deleting: string[]; jobRunning: string }> => {
    const [ds, rules, purges, job] = await Promise.all([
      sql(ctx, 'SELECT * FROM dbo.cfg_dataset'),
      sql(ctx, 'SELECT rule_id, dataset_id, column_name, dimension, check_type, params_json, threshold_pct, severity, is_active, description, version, updated_at, synced_at FROM dbo.cfg_rule'),
      sql(ctx, 'SELECT DISTINCT dataset_id FROM dbo.cfg_dataset_purge WHERE purged_at IS NULL'),
      runningJob(ctx),
    ]);
    const pend = (r: SqlRow) => !r.synced_at || (r.updated_at instanceof Date && r.synced_at instanceof Date && r.synced_at < r.updated_at);
    return {
      seeded: ds.length > 0,
      datasets: ds.map((r) => ({
        dataset_id: s(r.dataset_id), lakehouse: s(r.lakehouse) || 'lh_dq', schema_name: s(r.schema_name) || 'dbo', table_name: s(r.table_name), layer: s(r.layer),
        domain: s(r.domain), primary_key: s(r.primary_key), owner_email: s(r.owner_email), sla_hours: Number(r.sla_hours ?? 0), load_date_column: s(r.load_date_column),
        pii_columns: s(r.pii_columns), is_active: bool(r.is_active), workspace_id: s(r.workspace_id), lakehouse_id: s(r.lakehouse_id), onboarded_at: isoUtc(r.onboarded_at),
        pending_sync: pend(r),
      })),
      rules: rules.map((r) => ({
        rule_id: s(r.rule_id), dataset_id: s(r.dataset_id), column_name: s(r.column_name), dimension: s(r.dimension), check_type: s(r.check_type),
        params_json: s(r.params_json) || '{}', threshold_pct: Number(r.threshold_pct ?? 0), severity: s(r.severity), is_active: bool(r.is_active),
        description: s(r.description), version: Number(r.version ?? 0), pending_sync: pend(r),
      })).sort((a, b) => a.rule_id.localeCompare(b.rule_id)),
      deleting: purges.map((r) => s(r.dataset_id)),
      jobRunning: job,
    };
  },
  [],
);

// lakehouse SQL analytics endpoints: column checks and profiles without starting Spark
const endpointCache = new Map<string, { server: string; database: string }>();
async function lakehouseEndpoint(ctx: Ctx, workspaceId: string, lakehouseId: string, lakehouseName: string): Promise<{ server: string; database: string }> {
  const key = `${workspaceId}/${lakehouseId || lakehouseName}`;
  const hit = endpointCache.get(key);
  if (hit) return hit;
  type LH = { id: string; displayName: string; properties?: { sqlEndpointProperties?: { connectionString?: string; provisioningStatus?: string } } };
  let lh: LH | undefined;
  if (lakehouseId) {
    const r = await fabric(ctx, `/workspaces/${workspaceId}/lakehouses/${lakehouseId}`);
    if (!r.ok) throw new Error(`The lakehouse could not be read (${await failText(r)})`);
    lh = (await r.json()) as LH;
  } else {
    lh = (await fabricAll<LH>(ctx, `/workspaces/${workspaceId}/lakehouses`)).find((x) => x.displayName.toLowerCase() === lakehouseName.toLowerCase());
    if (!lh) throw new Error(`Lakehouse ${lakehouseName} not found`);
  }
  const server = lh.properties?.sqlEndpointProperties?.connectionString;
  if (!server) throw new Error(`Lakehouse ${lh.displayName} has no SQL analytics endpoint yet`);
  const out = { server, database: lh.displayName };
  endpointCache.set(key, out);
  return out;
}
type ColMeta = { name: string; type: string; precision: number | null; scale: number | null };
/** Columns of a lakehouse table as the SQL analytics endpoint sees them; null when the endpoint does not list the table (yet). */
async function tableColumns(ctx: Ctx, ep: { server: string; database: string }, schema: string, table: string): Promise<ColMeta[] | null> {
  const rows = await sqlOn(ctx, ep.server, ep.database, `SELECT COLUMN_NAME, DATA_TYPE, NUMERIC_PRECISION, NUMERIC_SCALE FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = @s AND TABLE_NAME = @t ORDER BY ORDINAL_POSITION`, [['s', TYPES.NVarChar, schema || 'dbo'], ['t', TYPES.NVarChar, table]], 60000);
  return rows.length ? rows.map((r) => ({ name: s(r.COLUMN_NAME), type: s(r.DATA_TYPE).toLowerCase(), precision: r.NUMERIC_PRECISION == null ? null : Number(r.NUMERIC_PRECISION), scale: r.NUMERIC_SCALE == null ? null : Number(r.NUMERIC_SCALE) })) : null;
}
/** SQL endpoint type -> the Spark type name the app and the DQ engine use (string, int, decimal(12,2), timestamp, ...). */
function sparkType(c: ColMeta): string {
  const t = c.type;
  if (['varchar', 'nvarchar', 'char', 'nchar', 'text', 'ntext', 'uniqueidentifier'].includes(t)) return 'string';
  if (t === 'bit') return 'boolean';
  if (t === 'float') return 'double';
  if (t === 'real') return 'float';
  if (t === 'decimal' || t === 'numeric') return `decimal(${c.precision ?? 38},${c.scale ?? 0})`;
  if (t === 'datetime2' || t === 'datetime' || t === 'datetimeoffset' || t === 'smalldatetime') return 'timestamp';
  if (['int', 'bigint', 'smallint', 'tinyint', 'date'].includes(t)) return t;
  if (t === 'varbinary' || t === 'binary') return 'binary';
  return t;
}

/**
 * A cross-table SQL rule ({"tables": {"alias": "dataset_id"}, "sql": "SELECT ..."}): one read-only SELECT over the listed datasets,
 * each used under its alias. Returns what is wrong (empty = fine). The engine checks the same things again when it runs.
 */
async function multiSqlProblems(ctx: Ctx, paramsJson: string, datasetId: string): Promise<string[]> {
  const errs: string[] = [];
  const p = JSON.parse(paramsJson) as { tables?: Record<string, unknown>; sql?: unknown };
  const sqlText = s(p.sql).trim().replace(/;\s*$/, '');
  const tables = p.tables && typeof p.tables === 'object' && !Array.isArray(p.tables) ? p.tables : {};
  const aliases = Object.keys(tables);
  if (!sqlText) errs.push('write the SQL that returns the failing rows');
  if (aliases.length < 2) errs.push('a cross-table rule needs two or more tables');
  if (aliases.length > 6) errs.push('at most 6 tables');
  const bare = sqlText.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  if (sqlText && (bare.includes(';') || !/^\s*(select|with)\b/i.test(bare) || /\b(insert|update|delete|drop|alter|create|merge|truncate|grant|revoke|optimize|vacuum|refresh|msck|load|export)\b/i.test(bare)))
    errs.push('only one read-only SELECT statement is allowed');
  const ids = new Set<string>();
  for (const a of aliases) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(a)) errs.push(`table name '${a}' must be letters, digits and _`);
    ids.add(s(tables[a]));
    if (sqlText && !new RegExp(`\\b${a}\\b`, 'i').test(bare)) errs.push(`the SQL does not use table '${a}'`);
  }
  if (!ids.has(datasetId)) errs.push('the rule\'s own dataset must be one of the tables');
  if (ids.size > 0) {
    const known = (await sql(ctx, 'SELECT dataset_id FROM dbo.cfg_dataset')).map((x) => s(x.dataset_id));
    for (const id of ids) if (!known.includes(id)) errs.push(`unknown dataset '${id}'`);
  }
  return errs;
}

/** Validates and saves one rule (create or edit). New rules (rule_id NEW-...) get the next id of their dataset. */
udf.func(
  'saveRule',
  async (ruleJson: string, action: string, ctx: Ctx): Promise<{ ok: boolean; ruleId: string; message: string }> => {
    const r = JSON.parse(ruleJson) as Partial<LiveRule>;
    const errs: string[] = [];
    const datasetId = s(r.dataset_id).trim();
    let ruleId = s(r.rule_id).trim();
    if (!ruleId) errs.push('rule_id is required');
    const ds = datasetId ? await sql(ctx, 'SELECT dataset_id FROM dbo.cfg_dataset WHERE dataset_id = @d', [['d', TYPES.NVarChar, datasetId]]) : [];
    if (!ds.length) errs.push(`unknown dataset '${datasetId}'`);
    const cat = await sql(ctx, 'SELECT check_type, dimension FROM dbo.cfg_check_catalogue');
    const dimOf = new Map(cat.map((c) => [s(c.check_type), s(c.dimension)]));
    if (cat.length && !dimOf.has(s(r.check_type))) errs.push(`unknown check type '${s(r.check_type)}'`);
    if (!(s(r.severity) in RULE_WEIGHT)) errs.push(`severity '${s(r.severity)}' must be Critical, Warning or Info`);
    const thr = Number(r.threshold_pct);
    if (!Number.isFinite(thr) || thr < 0 || thr > 100) errs.push(`threshold ${s(r.threshold_pct)} must be between 0 and 100`);
    let params = s(r.params_json).trim() || '{}';
    try { const p = JSON.parse(params) as unknown; if (!p || typeof p !== 'object' || Array.isArray(p)) errs.push('parameters must be a JSON object'); else params = JSON.stringify(p); }
    catch { errs.push('parameters are not valid JSON'); }
    if (s(r.check_type) === 'multi_table_sql' && !errs.length) errs.push(...(await multiSqlProblems(ctx, params, datasetId)));
    if (errs.length) {
      await audit(ctx, 'Rules', `Rule not saved: ${action || 'edit'}`, ruleId || datasetId, errs.join('; '), 'Refused');
      return { ok: false, ruleId, message: errs.join('; ') };
    }
    const isNew = ruleId.toUpperCase().startsWith('NEW-');
    if (isNew) {
      const all = (await sql(ctx, 'SELECT rule_id, dataset_id FROM dbo.cfg_rule')).map((x) => ({ id: s(x.rule_id), ds: s(x.dataset_id) }));
      const own = all.filter((x) => x.ds === datasetId).map((x) => x.id).sort();
      const prefix = own.length ? own[0].replace(/-\d+$/, '') : 'R-USR';
      const nums = all.map((x) => x.id).filter((x) => x.startsWith(`${prefix}-`) && /^\d+$/.test(x.slice(prefix.length + 1))).map((x) => Number(x.slice(prefix.length + 1)));
      ruleId = `${prefix}-${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`;
    }
    const by = callerEmail(ctx);
    await sql(ctx, `MERGE dbo.cfg_rule AS t USING (SELECT @id AS rule_id) AS x ON t.rule_id = x.rule_id
      WHEN MATCHED THEN UPDATE SET dataset_id = @ds, column_name = @col, dimension = @dim, check_type = @ct, params_json = @p, threshold_pct = @thr,
        severity = @sev, weight = @w, is_active = @act, description = @desc, version = t.version + 1, modified_by = @by, updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (rule_id, dataset_id, column_name, dimension, check_type, params_json, threshold_pct, severity, weight, is_active, description, version, modified_by)
        VALUES (@id, @ds, @col, @dim, @ct, @p, @thr, @sev, @w, @act, @desc, 1, @by);`, [
      ['id', TYPES.NVarChar, ruleId], ['ds', TYPES.NVarChar, datasetId], ['col', TYPES.NVarChar, s(r.column_name) || null],
      ['dim', TYPES.NVarChar, s(r.dimension) || dimOf.get(s(r.check_type)) || null], ['ct', TYPES.NVarChar, s(r.check_type)], ['p', TYPES.NVarChar, params],
      ['thr', TYPES.Float, thr], ['sev', TYPES.NVarChar, s(r.severity)], ['w', TYPES.Int, RULE_WEIGHT[s(r.severity)]], ['act', TYPES.Bit, bool(r.is_active)],
      ['desc', TYPES.NVarChar, s(r.description) || null], ['by', TYPES.NVarChar, by]]);
    const verb = action || (isNew ? 'Rule created' : 'Rule edited');
    await auditAndAlert(ctx, 'Rules', verb, isNew ? `${ruleId} (new, ${datasetId})` : ruleId,
      `${datasetId} · ${s(r.check_type)}${r.column_name ? ` on ${s(r.column_name)}` : ''} · ${s(r.severity)} · threshold ${thr}% · ${bool(r.is_active) ? 'active' : 'inactive'}`, 'Saved', datasetId);
    return { ok: true, ruleId, message: `${ruleId} saved.` };
  },
  [],
);

/**
 * Validates and saves a dataset (onboarding, edit, activate, retire). Columns are checked on the lakehouse's SQL analytics
 * endpoint; when the endpoint does not list the table yet the dataset is saved and the note says so.
 */
udf.func(
  'saveDataset',
  async (datasetJson: string, action: string, ctx: Ctx): Promise<{ ok: boolean; message: string; note: string }> => {
    const d = JSON.parse(datasetJson) as Partial<LiveDataset>;
    const id = s(d.dataset_id).trim(); const table = s(d.table_name).trim(); const schema = s(d.schema_name).trim() || 'dbo';
    const lakehouse = s(d.lakehouse).trim() || 'lh_dq'; const layer = s(d.layer);
    const errs: string[] = [];
    if (!id) errs.push('dataset_id is required');
    if (!table) errs.push('table_name is required');
    if (!LAYERS.includes(layer)) errs.push(`stage '${layer}' must be Bronze, Silver, Gold or Reference`);
    const sla = d.sla_hours == null ? null : Number(d.sla_hours);
    if (sla != null && !(sla > 0)) errs.push('SLA hours must be greater than 0');
    const old = id ? (await sql(ctx, 'SELECT * FROM dbo.cfg_dataset WHERE dataset_id = @d', [['d', TYPES.NVarChar, id]]))[0] : undefined;
    const wsId = s(d.workspace_id).trim() || s(old?.workspace_id) || (lakehouse.toLowerCase() === 'lh_dq' ? WORKSPACE_ID : '');
    const lhId = s(d.lakehouse_id).trim() || s(old?.lakehouse_id);
    if (bool(d.is_active) && !splitCols(s(d.primary_key)).length) errs.push('an active dataset needs a primary key column');
    // columns are checked on the lakehouse SQL endpoint when it accepts the app's sign-in; otherwise the next check run
    // checks them (the app only offers columns from the table's profile, so this is a safety net)
    const note = '';
    if (table && wsId && !errs.length) {
      try {
        const ep = await lakehouseEndpoint(ctx, wsId, lhId, lakehouse);
        const cols = await tableColumns(ctx, ep, schema, table);
        if (cols) {
          const names = new Set(cols.map((c) => c.name));
          for (const [label, v] of [['primary key', d.primary_key], ['PII', d.pii_columns], ['load date', d.load_date_column]] as const) {
            const missing = splitCols(s(v)).filter((c) => !names.has(c));
            if (missing.length) errs.push(`${label} column(s) not in the table: ${missing.join(', ')}`);
          }
        }
      } catch (e) { console.warn(`saveDataset ${id}: columns not checked (${(e as Error).message})`); }
    }
    const verb = action || (old ? 'Dataset edited' : 'Dataset onboarded');
    if (errs.length) {
      await audit(ctx, 'Datasets', `Dataset not saved: ${verb}`, id || table, errs.join('; '), 'Refused');
      return { ok: false, message: errs.join('; '), note: '' };
    }
    let wsName = s(old?.workspace_name);
    if (wsId && (!wsName || s(old?.workspace_id) !== wsId)) {
      const w = await fabric(ctx, `/workspaces/${wsId}`);
      if (w.ok) wsName = s(((await w.json()) as { displayName?: string }).displayName);
    }
    const p = (v: unknown) => (s(v).trim() || null);
    await sql(ctx, `MERGE dbo.cfg_dataset AS t USING (SELECT @id AS dataset_id) AS x ON t.dataset_id = x.dataset_id
      WHEN MATCHED THEN UPDATE SET lakehouse = @lh, schema_name = @sc, table_name = @tb, layer = @ly, domain = @dm, primary_key = @pk, owner_email = @ow,
        sla_hours = @sla, load_date_column = @ld, pii_columns = @pii, is_active = @act, workspace_id = @ws, lakehouse_id = @lhid, workspace_name = @wsn,
        updated_by = @by, updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (dataset_id, lakehouse, schema_name, table_name, layer, domain, primary_key, owner_email, sla_hours, load_date_column,
        pii_columns, is_active, workspace_id, lakehouse_id, workspace_name, onboarded_at, updated_by)
        VALUES (@id, @lh, @sc, @tb, @ly, @dm, @pk, @ow, @sla, @ld, @pii, @act, @ws, @lhid, @wsn, SYSUTCDATETIME(), @by);`, [
      ['id', TYPES.NVarChar, id], ['lh', TYPES.NVarChar, lakehouse], ['sc', TYPES.NVarChar, schema], ['tb', TYPES.NVarChar, table], ['ly', TYPES.NVarChar, layer || null],
      ['dm', TYPES.NVarChar, p(d.domain)], ['pk', TYPES.NVarChar, p(d.primary_key)], ['ow', TYPES.NVarChar, p(d.owner_email)], ['sla', TYPES.Int, sla ?? 24],
      ['ld', TYPES.NVarChar, p(d.load_date_column)], ['pii', TYPES.NVarChar, p(d.pii_columns)], ['act', TYPES.Bit, bool(d.is_active)],
      ['ws', TYPES.NVarChar, wsId || null], ['lhid', TYPES.NVarChar, lhId || null], ['wsn', TYPES.NVarChar, wsName || null], ['by', TYPES.NVarChar, callerEmail(ctx)]]);
    await audit(ctx, 'Datasets', verb, id, `${lakehouse}.${schema}.${table} · ${layer || 'no stage'} · ${bool(d.is_active) ? 'active' : 'inactive'}`, 'Saved');
    return { ok: true, message: `${id} saved.`, note };
  },
  [],
);

/**
 * Deletes a dataset with its rules at once (the app no longer lists it). Its history in the DQ tables (runs, results,
 * quarantine, profile) is removed by the next sync. Quarantine assignments and suggestions go now.
 */
udf.func(
  'deleteDataset',
  async (datasetId: string, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    const id = s(datasetId).trim();
    const row = (await sql(ctx, 'SELECT dataset_id FROM dbo.cfg_dataset WHERE dataset_id = @d', [['d', TYPES.NVarChar, id]]))[0];
    if (!row) return { ok: false, message: `${id} is not registered.` };
    await sql(ctx, `SET XACT_ABORT ON; BEGIN TRAN;
      DELETE FROM dbo.cfg_rule WHERE dataset_id = @d;
      DELETE FROM dbo.cfg_dataset WHERE dataset_id = @d;
      DELETE FROM dbo.cfg_profile WHERE dataset_id = @d;
      DELETE FROM dbo.quarantine_assignment WHERE dataset_id = @d;
      DELETE FROM dbo.quarantine_suggestion WHERE dataset_id = @d;
      INSERT INTO dbo.cfg_dataset_purge (dataset_id, requested_by) VALUES (@d, @by);
      COMMIT;`, [['d', TYPES.NVarChar, id], ['by', TYPES.NVarChar, callerEmail(ctx)]]);
    await audit(ctx, 'Datasets', 'Dataset deleted', id, 'with its rules and history (runs, results, quarantine, profile)', 'Saved');
    return { ok: true, message: `${id} deleted. Its history is removed from the DQ tables at the next check run.` };
  },
  [],
);

type ProfileCol = { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string; top_values: string; profiled_at: string };
const qi = (n: string) => `[${n.replace(/]/g, ']]')}]`;
/** Text of a value the way Spark casts it to string (dates yyyy-mm-dd, timestamps yyyy-mm-dd hh:mm:ss, booleans true/false). */
function asText(c: ColMeta): string {
  const col = qi(c.name);
  if (c.type === 'bit') return `CASE WHEN ${col} = 1 THEN 'true' WHEN ${col} = 0 THEN 'false' END`;
  if (c.type === 'date') return `CONVERT(NVARCHAR(400), ${col}, 23)`;
  if (['datetime2', 'datetime', 'smalldatetime', 'datetimeoffset'].includes(c.type)) return `CONVERT(NVARCHAR(400), ${col}, 120)`;
  return `CAST(${col} AS NVARCHAR(400))`;
}
const COMPARABLE = (c: ColMeta) => !['varbinary', 'binary', 'image', 'xml', 'geography', 'geometry'].includes(c.type);

/**
 * Profiles a lakehouse table on its SQL analytics endpoint (no Spark): rows, null %, distinct count, min, max and the top 5
 * values of columns with at most 50 distinct values. Saved to dbo.cfg_profile (copied to dq_profile by the sync).
 * ok = false with a message when the endpoint cannot profile it (the app then falls back to the profile notebook).
 */
udf.func(
  'profileTable',
  async (workspaceId: string, lakehouseId: string, lakehouseName: string, schemaName: string, tableName: string, datasetId: string, ctx: Ctx)
    : Promise<{ ok: boolean; message: string; columns: ProfileCol[] }> => {
    try { return await profileOnEndpoint(ctx, workspaceId, lakehouseId, lakehouseName, schemaName, tableName, datasetId); }
    catch (e) { return { ok: false, message: (e as Error).message, columns: [] }; }
  },
  [],
);
async function profileOnEndpoint(ctx: Ctx, workspaceId: string, lakehouseId: string, lakehouseName: string, schemaName: string, tableName: string, datasetId: string)
  : Promise<{ ok: boolean; message: string; columns: ProfileCol[] }> {
    const ws = s(workspaceId) || WORKSPACE_ID; const schema = s(schemaName) || 'dbo'; const table = s(tableName);
    if (!table || !s(datasetId)) throw new Error('table and dataset id are required');
    let ep: { server: string; database: string };
    let cols: ColMeta[] | null;
    try {
      ep = await lakehouseEndpoint(ctx, ws, s(lakehouseId), s(lakehouseName) || 'lh_dq');
      cols = await tableColumns(ctx, ep, schema, table);
    } catch (e) { return { ok: false, message: (e as Error).message, columns: [] }; }
    if (!cols) return { ok: false, message: `The SQL endpoint does not list ${schema}.${table} yet`, columns: [] };
    const from = `${qi(schema)}.${qi(table)}`;
    const parts = ['COUNT_BIG(*) AS [__rows]', ...cols.flatMap((c, i) => [`SUM(CASE WHEN ${qi(c.name)} IS NULL THEN 1 ELSE 0 END) AS [n${i}]`,
      ...(COMPARABLE(c) ? [`APPROX_COUNT_DISTINCT(${asText(c)}) AS [d${i}]`, `MIN(${asText(c)}) AS [lo${i}]`, `MAX(${asText(c)}) AS [hi${i}]`] : [])])];
    let agg: SqlRow;
    try { agg = (await sqlOn(ctx, ep.server, ep.database, `SELECT ${parts.join(', ')} FROM ${from}`, [], 180000))[0] ?? {}; }
    catch (e) { return { ok: false, message: `Profile query failed: ${(e as Error).message}`, columns: [] }; }
    const n = Number(agg.__rows ?? 0);
    const distinct = new Map<number, number>(cols.map((_c, i) => [i, Number(agg[`d${i}`] ?? 0)]));
    // key-like columns (>= 90% distinct) are counted exactly, so a unique column shows distinct = rows
    const keyish = cols.map((_c, i) => i).filter((i) => n && COMPARABLE(cols![i]) && (distinct.get(i) ?? 0) >= 0.9 * n);
    if (keyish.length) {
      const ex = (await sqlOn(ctx, ep.server, ep.database, `SELECT ${keyish.map((i) => `COUNT(DISTINCT ${asText(cols![i])}) AS [x${i}]`).join(', ')} FROM ${from}`, [], 180000))[0] ?? {};
      for (const i of keyish) distinct.set(i, Number(ex[`x${i}`] ?? distinct.get(i)));
    }
    const tops = new Map<number, [string, number][]>();
    const small = cols.map((_c, i) => i).filter((i) => n && COMPARABLE(cols![i]) && (distinct.get(i) ?? 0) > 0 && (distinct.get(i) ?? 0) <= 50);
    for (let k = 0; k < small.length; k += 20) {
      const chunk = small.slice(k, k + 20);
      const q = chunk.map((i) => `SELECT * FROM (SELECT TOP 5 ${i} AS k, ${asText(cols![i])} AS v, COUNT_BIG(*) AS c FROM ${from} GROUP BY ${asText(cols![i])} ORDER BY COUNT_BIG(*) DESC) x${i}`).join(' UNION ALL ');
      for (const r of await sqlOn(ctx, ep.server, ep.database, q, [], 180000)) {
        const i = Number(r.k); tops.set(i, [...(tops.get(i) ?? []), [r.v == null ? 'None' : s(r.v), Number(r.c)]]);
      }
    }
    for (const [i, list] of tops) tops.set(i, list.sort((a, b) => b[1] - a[1]));
    const now = new Date();
    const out: ProfileCol[] = cols.map((c, i) => {
      const nulls = Number(agg[`n${i}`] ?? 0);
      return { column_name: c.name, data_type: sparkType(c), row_count: n, null_pct: n ? Math.round((nulls / n) * 10000) / 100 : 0, distinct_count: distinct.get(i) ?? 0,
        min_value: s(agg[`lo${i}`]), max_value: s(agg[`hi${i}`]), top_values: JSON.stringify(tops.get(i) ?? []), profiled_at: isoUtc(now) };
    });
    // one INSERT for all columns (values as parameters)
    const params: SqlParam[] = [['d', TYPES.NVarChar, s(datasetId)], ['at', TYPES.DateTime2, now]];
    const values = out.map((c, i) => {
      params.push([`c${i}`, TYPES.NVarChar, c.column_name], [`t${i}`, TYPES.NVarChar, c.data_type], [`r${i}`, TYPES.BigInt, n],
        [`nc${i}`, TYPES.BigInt, Number(agg[`n${i}`] ?? 0)], [`np${i}`, TYPES.Float, c.null_pct], [`dc${i}`, TYPES.BigInt, c.distinct_count],
        [`lo${i}`, TYPES.NVarChar, c.min_value || null], [`hi${i}`, TYPES.NVarChar, c.max_value || null], [`tv${i}`, TYPES.NVarChar, c.top_values]);
      return `(@d, @c${i}, @t${i}, @r${i}, @nc${i}, @np${i}, @dc${i}, @lo${i}, @hi${i}, @tv${i}, @at)`;
    });
    for (let k = 0; k < values.length; k += 150) {
      const idx = values.slice(k, k + 150);
      const used = new Set(idx.join(' ').match(/@\w+/g) ?? []);
      await sql(ctx, `INSERT INTO dbo.cfg_profile (dataset_id, column_name, data_type, row_count, null_count, null_pct, distinct_count, min_value, max_value, top_values, profiled_at)
        VALUES ${idx.join(', ')}`, params.filter(([name]) => used.has(`@${name}`)));
    }
    return { ok: true, message: `${cols.length} columns, ${n.toLocaleString()} rows`, columns: out };
}

/** The latest profile of a dataset saved by profileTable ([] when there is none). */
udf.func(
  'latestProfile',
  async (datasetId: string, ctx: Ctx): Promise<ProfileCol[]> => {
    const rows = await sql(ctx, `SELECT column_name, data_type, row_count, null_pct, distinct_count, min_value, max_value, top_values, profiled_at, profile_id
      FROM dbo.cfg_profile WHERE dataset_id = @d AND profiled_at = (SELECT MAX(profiled_at) FROM dbo.cfg_profile WHERE dataset_id = @d) ORDER BY profile_id`,
    [['d', TYPES.NVarChar, s(datasetId)]]);
    return rows.map((r) => ({ column_name: s(r.column_name), data_type: s(r.data_type), row_count: Number(r.row_count ?? 0), null_pct: Number(r.null_pct ?? 0),
      distinct_count: Number(r.distinct_count ?? 0), min_value: s(r.min_value), max_value: s(r.max_value), top_values: s(r.top_values) || '[]', profiled_at: isoUtc(r.profiled_at) }));
  },
  [],
);

// ---------------------------------------------------------------- settings: audit retention, mail flow
type AppSettings = { auditRetentionDays: number };
udf.func(
  'getAppSettings',
  async (ctx: Ctx): Promise<AppSettings> => {
    const days = Number(await getSetting(ctx, 'audit_retention_days')) || RETENTION_DEFAULT;
    return { auditRetentionDays: Math.min(RETENTION_MAX, Math.max(RETENTION_MIN, days)) };
  },
  [],
);

/** How long audit rows are kept (30 to 365 days); nb_dq_audit_cleanup deletes older rows. */
udf.func(
  'setAuditRetention',
  async (days: number, ctx: Ctx): Promise<{ auditRetentionDays: number }> => {
    const d = Math.floor(Number(days));
    if (!(d >= RETENTION_MIN && d <= RETENTION_MAX)) throw new Error(`Retention must be between ${RETENTION_MIN} and ${RETENTION_MAX} days`);
    const before = Number(await getSetting(ctx, 'audit_retention_days')) || RETENTION_DEFAULT;
    await setSetting(ctx, 'audit_retention_days', String(d));
    await audit(ctx, 'Settings', 'Audit retention changed', 'audit_retention_days', `${before} → ${d} days`, 'Saved');
    return { auditRetentionDays: d };
  },
  [],
);

// ---------------------------------------------------------------- dataset contacts and previous stage (dbo.dataset_setting)
type DatasetSetting = { datasetId: string; previousStage: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string; updatedBy: string; updatedAt: string };
udf.func(
  'listDatasetSettings',
  async (ctx: Ctx): Promise<DatasetSetting[]> => {
    const rows = await sql(ctx, 'SELECT dataset_id, previous_stage, data_owner, data_engineer_1, data_engineer_2, updated_by, updated_at FROM dbo.dataset_setting');
    return rows.map((r) => ({ datasetId: String(r.dataset_id), previousStage: String(r.previous_stage ?? ''), dataOwner: String(r.data_owner ?? ''),
      dataEngineer1: String(r.data_engineer_1 ?? ''), dataEngineer2: String(r.data_engineer_2 ?? ''), updatedBy: String(r.updated_by ?? ''), updatedAt: iso(r.updated_at) }));
  },
  [],
);

/** Saves who is alerted for a dataset and which dataset is its previous stage. Contacts must be e-mail addresses. */
udf.func(
  'saveDatasetSettings',
  async (datasetId: string, previousStage: string, dataOwner: string, dataEngineer1: string, dataEngineer2: string, ctx: Ctx): Promise<DatasetSetting> => {
    if (!datasetId.trim()) throw new Error('datasetId is required');
    if (previousStage && previousStage === datasetId) throw new Error('A dataset cannot be its own previous stage');
    const mail = (s: string, label: string) => {
      const v = s.trim().toLowerCase();
      if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error(`${label} must be an e-mail address`);
      return v || null;
    };
    const o = mail(dataOwner, 'Data owner'), e1 = mail(dataEngineer1, 'Data engineer 1'), e2 = mail(dataEngineer2, 'Data engineer 2');
    const by = callerEmail(ctx);
    await sql(ctx, `MERGE dbo.dataset_setting AS t USING (SELECT @d AS dataset_id) AS s ON t.dataset_id = s.dataset_id
      WHEN MATCHED THEN UPDATE SET previous_stage = @p, data_owner = @o, data_engineer_1 = @e1, data_engineer_2 = @e2, updated_by = @u, updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (dataset_id, previous_stage, data_owner, data_engineer_1, data_engineer_2, updated_by) VALUES (@d, @p, @o, @e1, @e2, @u);`, [
      ['d', TYPES.NVarChar, clip(datasetId, 100)], ['p', TYPES.NVarChar, previousStage ? clip(previousStage, 100) : null],
      ['o', TYPES.NVarChar, o], ['e1', TYPES.NVarChar, e1], ['e2', TYPES.NVarChar, e2], ['u', TYPES.NVarChar, by],
    ]);
    await audit(ctx, 'Datasets', 'Dataset contacts saved', datasetId,
      `previous stage ${previousStage || 'none'} · owner ${o ?? '—'} · engineers ${[e1, e2].filter(Boolean).join(', ') || '—'}`, 'Saved');
    return { datasetId, previousStage, dataOwner: o ?? '', dataEngineer1: e1 ?? '', dataEngineer2: e2 ?? '', updatedBy: by, updatedAt: new Date().toISOString() };
  },
  [],
);

// ---------------------------------------------------------------- data governance (like OneLake catalog → Govern)
// Everything here is read with the caller's Fabric token, so each user sees the workspaces and items they can access.
// The tenant-wide part (sensitivity labels, endorsement, all workspaces) needs a Fabric administrator: it is only
// returned when the admin APIs accept the caller.
const PBI = 'https://api.powerbi.com/v1.0/myorg';
async function pbi(ctx: Ctx, path: string, init?: RequestInit): Promise<Response> {
  // the Power BI REST API accepts the Fabric token (same service)
  return fetch(`${PBI}${path}`, { ...init, headers: { Authorization: `Bearer ${ctx.Tokens.Fabric}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
}
/** Runs async jobs with at most `n` in flight (keeps Fabric API rate limits happy). */
async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await f(items[k]); } }));
  return out;
}
/** Who the Fabric token belongs to (decoded only to show it; Fabric itself enforces access). */
function tokenIdentity(token: string): { upn: string; isUser: boolean; tid: string; oid: string } {
  try {
    const p = JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<string, string>;
    const upn = p.upn || p.unique_name || p.preferred_username || '';
    return { upn: upn.toLowerCase(), isUser: !!upn, tid: p.tid ?? '', oid: p.oid ?? '' };
  } catch { return { upn: '', isUser: false, tid: '', oid: '' }; }
}
async function fabricAll<T>(ctx: Ctx, path: string, key = 'value'): Promise<T[]> {
  const out: T[] = [];
  let url = path;
  for (let page = 0; url && page < 50; page++) {
    const res = await fabric(ctx, url);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const body = (await res.json()) as Record<string, unknown> & { continuationUri?: string; continuationToken?: string };
    out.push(...((body[key] as T[]) ?? []));
    url = body.continuationUri ? body.continuationUri.replace(FABRIC, '') : body.continuationToken ? `${path}${path.includes('?') ? '&' : '?'}continuationToken=${encodeURIComponent(body.continuationToken)}` : '';
  }
  return out;
}

type GovWorkspace = { id: string; name: string; role: string; licensing: string; region: string; items: number; noDescription: number; error: string };
type GovItem = { id: string; name: string; type: string; workspaceId: string; hasDescription: boolean; tags: { id: string; name: string }[] };
type GovModel = { id: string; name: string; workspaceId: string; owner: string; refreshable: boolean; lastRefresh: string; lastStatus: string; lastError: string; webUrl: string };
type GovSummary = { generatedAt: string; viewer: string; tokenUser: string; tokenIsUser: boolean; workspaces: GovWorkspace[]; items: GovItem[]; models: GovModel[]; truncated: boolean };
const govCache = new Map<string, { at: number; data: GovSummary }>();
const GOV_MAX_WORKSPACES = 300;

/** The caller's data estate: workspaces (with their role), items, semantic models with owner and last refresh. Cached 5 minutes. */
udf.func(
  'governanceSummary',
  async (refresh: boolean, ctx: Ctx): Promise<GovSummary> => loadSummary(ctx, refresh),
  [],
);

async function loadSummary(ctx: Ctx, refresh: boolean): Promise<GovSummary> {
    const viewer = callerEmail(ctx);
    const hit = govCache.get(viewer);
    if (!refresh && hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
    const who = tokenIdentity(ctx.Tokens.Fabric);
    type WS = { id: string; displayName: string; type?: string; capacityRegion?: string; licensingInfo?: { licensingMode?: string } };
    const roleOf = new Map<string, string>();
    const all = new Map<string, WS>();
    for (const role of ['Admin', 'Member', 'Contributor', 'Viewer']) {
      for (const w of await fabricAll<WS>(ctx, `/workspaces?roles=${role}`)) { if (!roleOf.has(w.id)) roleOf.set(w.id, role); all.set(w.id, w); }
    }
    const list = [...all.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
    const truncated = list.length > GOV_MAX_WORKSPACES;
    const scope = list.slice(0, GOV_MAX_WORKSPACES);
    const items: GovItem[] = [];
    const models: GovModel[] = [];
    const workspaces = await pool(scope, 6, async (w): Promise<GovWorkspace> => {
      const base: GovWorkspace = { id: w.id, name: w.displayName, role: roleOf.get(w.id) ?? '', licensing: w.licensingInfo?.licensingMode ?? '', region: w.capacityRegion ?? '', items: 0, noDescription: 0, error: '' };
      try {
        const its = await fabricAll<{ id: string; displayName: string; type: string; description?: string; tags?: { id: string; displayName?: string }[] }>(ctx, `/workspaces/${w.id}/items`);
        for (const it of its) items.push({ id: it.id, name: it.displayName, type: it.type, workspaceId: w.id, hasDescription: !!(it.description ?? '').trim(),
          tags: (it.tags ?? []).map((t) => ({ id: t.id, name: t.displayName ?? '' })) });
        base.items = its.length; base.noDescription = its.filter((x) => !(x.description ?? '').trim()).length;
        if (its.some((x) => x.type === 'SemanticModel')) {
          const r = await pbi(ctx, `/groups/${w.id}/datasets`);
          if (r.ok) {
            type DS = { id: string; name: string; configuredBy?: string; isRefreshable?: boolean; webUrl?: string };
            for (const ds of ((await r.json()) as { value: DS[] }).value) {
              models.push({ id: ds.id, name: ds.name, workspaceId: w.id, owner: (ds.configuredBy ?? '').toLowerCase(), refreshable: !!ds.isRefreshable, lastRefresh: '', lastStatus: '', lastError: '', webUrl: ds.webUrl ?? '' });
            }
          }
        }
      } catch (e) { base.error = (e as Error).message; }
      return base;
    });
    // last refresh of each refreshable semantic model
    await pool(models.filter((m) => m.refreshable).slice(0, 150), 6, async (m) => {
      try {
        const r = await pbi(ctx, `/groups/${m.workspaceId}/datasets/${m.id}/refreshes?$top=1`);
        if (!r.ok) return;
        const last = ((await r.json()) as { value: { status?: string; endTime?: string; startTime?: string; serviceExceptionJson?: string }[] }).value[0];
        if (last) {
          m.lastStatus = last.status ?? ''; m.lastRefresh = last.endTime || last.startTime || '';
          try { m.lastError = last.serviceExceptionJson ? String((JSON.parse(last.serviceExceptionJson) as { errorDescription?: string; errorCode?: string }).errorDescription ?? (JSON.parse(last.serviceExceptionJson) as { errorCode?: string }).errorCode ?? '') : ''; } catch { m.lastError = ''; }
        }
      } catch { /* refresh history not readable: left empty */ }
    });
    const data: GovSummary = { generatedAt: new Date().toISOString(), viewer, tokenUser: who.upn, tokenIsUser: who.isUser, workspaces, items, models, truncated };
    govCache.set(viewer, { at: Date.now(), data });
    return data;
}

// ---------------------------------------------------------------- run status of pipelines, notebooks and Spark jobs
const RUNNABLE = ['DataPipeline', 'Notebook', 'SparkJobDefinition', 'Dataflow'];
const RUNS_MAX_ITEMS = 400;
type GovRun = { itemId: string; workspaceId: string; status: string; start: string; end: string; failure: string; invoke: string; recent: number; recentFailed: number };
type GovRuns = { generatedAt: string; runs: GovRun[]; checked: number; skipped: number };
const runsCache = new Map<string, { at: number; data: GovRuns }>();

/**
 * Latest run of every pipeline, notebook, Spark job definition and dataflow the caller can see (Fabric job instances),
 * with how many of the recent runs failed. Checks at most 400 items. Cached 5 minutes per user.
 */
udf.func(
  'governanceRuns',
  async (refresh: boolean, ctx: Ctx): Promise<GovRuns> => {
    const viewer = callerEmail(ctx);
    const hit = runsCache.get(viewer);
    if (!refresh && hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
    const g = await loadSummary(ctx, false);
    const all = g.items.filter((i) => RUNNABLE.includes(i.type));
    const scope = all.slice(0, RUNS_MAX_ITEMS);
    type JI = { status?: string; startTimeUtc?: string; endTimeUtc?: string; invokeType?: string; failureReason?: { message?: string } | null };
    const runs = await pool(scope, 8, async (it): Promise<GovRun> => {
      const base: GovRun = { itemId: it.id, workspaceId: it.workspaceId, status: '', start: '', end: '', failure: '', invoke: '', recent: 0, recentFailed: 0 };
      try {
        const r = await fabric(ctx, `/workspaces/${it.workspaceId}/items/${it.id}/jobs/instances`);
        if (!r.ok) return { ...base, status: r.status === 403 ? 'NoAccess' : '' };
        const list = (((await r.json()) as { value?: JI[] }).value ?? []).sort((a, b) => String(b.startTimeUtc ?? '').localeCompare(String(a.startTimeUtc ?? '')));
        const recent = list.slice(0, 10);
        const last = list[0];
        if (!last) return base;
        return { ...base, status: last.status ?? '', start: last.startTimeUtc ?? '', end: last.endTimeUtc ?? '', invoke: last.invokeType ?? '',
          failure: last.failureReason?.message ?? '', recent: recent.length, recentFailed: recent.filter((x) => x.status === 'Failed').length };
      } catch { return base; }
    });
    const data: GovRuns = { generatedAt: new Date().toISOString(), runs, checked: scope.length, skipped: all.length - scope.length };
    runsCache.set(viewer, { at: Date.now(), data });
    return data;
  },
  [],
);

// ---------------------------------------------------------------- who has access (workspace roles and item permissions)
type GovPrincipal = { id: string; name: string; email: string; type: string; role: string; permissions: string[] };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function assertGuid(...ids: string[]): void {
  for (const id of ids) if (!GUID.test(String(id))) throw new Error('Invalid workspace or item id');
}

/** Everyone with a role in a workspace (users, groups, service principals). Fabric decides whether the caller may see it. */
udf.func(
  'workspaceAccess',
  async (workspaceId: string, ctx: Ctx): Promise<{ principals: GovPrincipal[]; canManage: boolean; myRole: string; error: string }> => {
    assertGuid(workspaceId);
    try {
      const principals = await roleAssignments(ctx, workspaceId);
      const me = callerEmail(ctx);
      const myRole = principals.find((p) => p.email === me)?.role ?? '';
      return { principals, canManage: myRole === 'Admin' || myRole === 'Member', myRole, error: '' };
    } catch (e) {
      return { principals: [], canManage: false, myRole: '', error: (e as Error).message.includes('403') ? 'Your workspace role does not allow reading who has access.' : (e as Error).message };
    }
  },
  [],
);

const ROLES = ['Admin', 'Member', 'Contributor', 'Viewer'];
async function roleAssignments(ctx: Ctx, workspaceId: string): Promise<GovPrincipal[]> {
  type RA = { id: string; role: string; principal: { id: string; displayName?: string; type: string; userDetails?: { userPrincipalName?: string }; groupDetails?: { email?: string } } };
  const all = await fabricAll<RA>(ctx, `/workspaces/${workspaceId}/roleAssignments`);
  return all.map((a) => ({ id: a.id || a.principal.id, name: a.principal.displayName || a.principal.userDetails?.userPrincipalName || a.principal.id,
    email: (a.principal.userDetails?.userPrincipalName || a.principal.groupDetails?.email || '').toLowerCase(), type: a.principal.type, role: a.role, permissions: [] }))
    .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.name.localeCompare(b.name));
}
async function failText(r: Response): Promise<string> {
  const t = await r.text();
  try { const j = JSON.parse(t) as { message?: string; error?: { message?: string; code?: string }; errorCode?: string }; return `HTTP ${r.status}: ${j.message || j.error?.message || j.error?.code || j.errorCode || t.slice(0, 200)}`; } catch { return `HTTP ${r.status}: ${t.slice(0, 200)}`; }
}

/**
 * Adds, changes or removes a workspace role. People are added by e-mail (Power BI groups API); groups and apps by their
 * Entra object id. Fabric enforces who may do this (Admins for any role, Members for Member and below).
 * Refuses to remove or demote the last Admin. Every attempt is written to the audit log.
 */
udf.func(
  'setWorkspaceRole',
  async (workspaceId: string, action: string, principal: string, principalType: string, role: string, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId);
    if (!['add', 'update', 'remove'].includes(action)) throw new Error('action must be add, update or remove');
    if (action !== 'remove' && !ROLES.includes(role)) throw new Error(`role must be one of ${ROLES.join(', ')}`);
    const who = String(principal ?? '').trim();
    const isEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who);
    if (!isEmail && !GUID.test(who)) throw new Error('Enter an e-mail address, or the object id of a group or app');
    const ws = (await (await fabric(ctx, `/workspaces/${workspaceId}`)).json().catch(() => ({}))) as { displayName?: string };
    const target = `${ws.displayName ?? workspaceId} · ${who}`;
    const current = await roleAssignments(ctx, workspaceId);
    const existing = current.find((p) => p.id.toLowerCase() === who.toLowerCase() || (!!p.email && p.email === who.toLowerCase()));
    const admins = current.filter((p) => p.role === 'Admin').length;
    if (existing?.role === 'Admin' && admins <= 1 && (action === 'remove' || role !== 'Admin')) {
      return { ok: false, message: 'This is the only Admin of the workspace. Add another Admin first.' };
    }
    let res: Response;
    if (action === 'add' && existing) return { ok: false, message: `${who} already has the ${existing.role} role. Change the role instead.` };
    if (action !== 'add' && !existing) return { ok: false, message: `${who} has no role in this workspace.` };
    if (action === 'add') {
      res = isEmail
        ? await pbi(ctx, `/groups/${workspaceId}/users`, { method: 'POST', body: JSON.stringify({ emailAddress: who, groupUserAccessRight: role }) })
        : await fabric(ctx, `/workspaces/${workspaceId}/roleAssignments`, { method: 'POST', body: JSON.stringify({ principal: { id: who, type: ['User', 'Group', 'ServicePrincipal'].includes(principalType) ? principalType : 'Group' }, role }) });
    } else if (action === 'update') {
      res = await fabric(ctx, `/workspaces/${workspaceId}/roleAssignments/${existing!.id}`, { method: 'PATCH', body: JSON.stringify({ role }) });
    } else {
      res = await fabric(ctx, `/workspaces/${workspaceId}/roleAssignments/${existing!.id}`, { method: 'DELETE' });
    }
    const ok = res.ok;
    const msg = ok ? '' : await failText(res);
    const verb = action === 'add' ? `Workspace role added: ${role}` : action === 'update' ? `Workspace role changed: ${existing!.role} → ${role}` : `Workspace role removed: ${existing!.role}`;
    await audit(ctx, 'Governance', verb, target, ok ? '' : msg, ok ? 'Completed' : 'Failed');
    memberCache.delete(workspaceId);
    return { ok, message: ok ? `${verb} for ${existing?.name ?? who}.` : `Fabric refused the change (${msg}).` };
  },
  [],
);

const MODEL_RIGHTS = ['Read', 'ReadReshare', 'ReadExplore', 'ReadReshareExplore', 'None'];
/** Grants, changes or removes (right = None) a person's direct access to a semantic model. Audited. */
udf.func(
  'setModelAccess',
  async (workspaceId: string, datasetId: string, email: string, right: string, isNew: boolean, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId, datasetId);
    const who = String(email ?? '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who)) throw new Error('Enter the person\'s e-mail address');
    if (!MODEL_RIGHTS.includes(right) || (isNew && right === 'None')) throw new Error(`right must be one of ${MODEL_RIGHTS.join(', ')}`);
    const res = await pbi(ctx, `/groups/${workspaceId}/datasets/${datasetId}/users`, {
      method: isNew ? 'POST' : 'PUT', body: JSON.stringify({ identifier: who, principalType: 'User', datasetUserAccessRight: right }) });
    const ds = await pbi(ctx, `/groups/${workspaceId}/datasets/${datasetId}`);
    const name = ds.ok ? ((await ds.json()) as { name?: string }).name ?? datasetId : datasetId;
    const ok = res.ok;
    const msg = ok ? '' : await failText(res);
    const verb = right === 'None' ? 'Model access removed' : isNew ? `Model access granted: ${right}` : `Model access changed: ${right}`;
    await audit(ctx, 'Governance', verb, `${name} · ${who}`, msg, ok ? 'Completed' : 'Failed');
    return { ok, message: ok ? `${verb} for ${who}.` : `Power BI refused the change (${msg}).` };
  },
  [],
);

// ---------------------------------------------------------------- item policy (allowed item types per workspace)
type ItemPolicy = { workspaceId: string; workspaceName: string; allowedTypes: string[]; updatedBy: string; updatedAt: string };
/** Every workspace item policy (the app flags items whose type is not allowed). */
udf.func(
  'listItemPolicies',
  async (ctx: Ctx): Promise<ItemPolicy[]> => {
    const rows = await sql(ctx, 'SELECT workspace_id, workspace_name, allowed_types, updated_by, updated_at FROM dbo.gov_item_policy');
    return rows.map((r) => ({ workspaceId: String(r.workspace_id), workspaceName: String(r.workspace_name ?? ''), allowedTypes: String(r.allowed_types ?? '').split(',').filter(Boolean),
      updatedBy: String(r.updated_by ?? ''), updatedAt: iso(r.updated_at) }));
  },
  [],
);

/** Sets (or with an empty list, removes) a workspace's allowed item types. Only the workspace's Admins and Members may. Audited. */
udf.func(
  'saveItemPolicy',
  async (workspaceId: string, allowedTypes: string[], ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId);
    const types = [...new Set((allowedTypes ?? []).map((t) => String(t).trim()).filter((t) => /^[A-Za-z0-9]{2,60}$/.test(t)))].sort();
    let role = '';
    try { role = (await roleAssignments(ctx, workspaceId)).find((p) => p.email === callerEmail(ctx))?.role ?? ''; } catch { role = ''; }
    if (role !== 'Admin' && role !== 'Member') return { ok: false, message: 'Only Admins and Members of the workspace can set its item policy.' };
    const ws = await fabric(ctx, `/workspaces/${workspaceId}`);
    const name = ws.ok ? ((await ws.json()) as { displayName?: string }).displayName ?? workspaceId : workspaceId;
    if (!types.length) {
      await sql(ctx, 'DELETE FROM dbo.gov_item_policy WHERE workspace_id = @w', [['w', TYPES.NVarChar, workspaceId]]);
      await audit(ctx, 'Governance', 'Item policy removed', name, '', 'Completed');
      return { ok: true, message: `${name}: item policy removed (all item types allowed).` };
    }
    await sql(ctx, `MERGE dbo.gov_item_policy AS t USING (SELECT @w AS workspace_id) AS s ON t.workspace_id = s.workspace_id
      WHEN MATCHED THEN UPDATE SET workspace_name = @n, allowed_types = @a, updated_by = @u, updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (workspace_id, workspace_name, allowed_types, updated_by) VALUES (@w, @n, @a, @u);`, [
      ['w', TYPES.NVarChar, workspaceId], ['n', TYPES.NVarChar, clip(name, 256)], ['a', TYPES.NVarChar, clip(types.join(','), 2000)], ['u', TYPES.NVarChar, callerEmail(ctx)]]);
    await audit(ctx, 'Governance', 'Item policy set', name, `allowed: ${types.join(', ')}`, 'Completed');
    return { ok: true, message: `${name}: ${types.length} item types allowed.` };
  },
  [],
);

// ---------------------------------------------------------------- deleting items
/** What breaks if an item is deleted: reports on a semantic model, and the SQL endpoint / default model of a lakehouse or warehouse. */
udf.func(
  'itemDependents',
  async (workspaceId: string, itemId: string, itemType: string, ctx: Ctx): Promise<{ dependents: { name: string; type: string }[]; note: string }> => {
    assertGuid(workspaceId, itemId);
    if (itemType === 'SemanticModel') {
      const r = await pbi(ctx, `/groups/${workspaceId}/reports`);
      if (!r.ok) return { dependents: [], note: 'Could not check which reports use this model.' };
      const reps = ((await r.json()) as { value?: { name: string; datasetId?: string }[] }).value ?? [];
      return { dependents: reps.filter((x) => x.datasetId === itemId).map((x) => ({ name: x.name, type: 'Report' })), note: 'Reports in other workspaces that use this model are not listed.' };
    }
    if (itemType === 'Lakehouse' || itemType === 'Warehouse') return { dependents: [], note: 'Its tables, files and SQL analytics endpoint are deleted with it.' };
    return { dependents: [], note: '' };
  },
  [],
);

/** Deletes an item after the caller typed its exact name. Fabric enforces the permission (Contributor and up). Audited. */
udf.func(
  'deleteItem',
  async (workspaceId: string, itemId: string, confirmName: string, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId, itemId);
    const it = await fabric(ctx, `/workspaces/${workspaceId}/items/${itemId}`);
    if (!it.ok) return { ok: false, message: `The item could not be read (${await failText(it)}).` };
    const item = (await it.json()) as { displayName: string; type: string };
    if (String(confirmName ?? '').trim() !== item.displayName) return { ok: false, message: 'The typed name does not match the item name; nothing was deleted.' };
    const ws = await fabric(ctx, `/workspaces/${workspaceId}`);
    const wsName = ws.ok ? ((await ws.json()) as { displayName?: string }).displayName ?? workspaceId : workspaceId;
    const res = await fabric(ctx, `/workspaces/${workspaceId}/items/${itemId}`, { method: 'DELETE' });
    const ok = res.ok;
    const msg = ok ? '' : await failText(res);
    await audit(ctx, 'Governance', `Item deleted: ${item.type}`, `${wsName} · ${item.displayName}`, msg, ok ? 'Completed' : 'Failed');
    if (ok) { govCache.delete(callerEmail(ctx)); runsCache.delete(callerEmail(ctx)); }
    return { ok, message: ok ? `${item.displayName} was deleted.` : `Fabric refused the delete (${msg}).` };
  },
  [],
);

// ---------------------------------------------------------------- tenant settings (Fabric administrators)
type TenantSetting = { name: string; title: string; group: string; enabled: boolean; groups: string[]; excluded: string[] };
const CREATION_SETTING = /creat/i;
/** Fabric tenant settings about creating items (admin API). Non-admins get isAdmin = false. */
udf.func(
  'listTenantSettings',
  async (ctx: Ctx): Promise<{ isAdmin: boolean; reason: string; settings: TenantSetting[] }> => {
    const r = await fabric(ctx, '/admin/tenantsettings');
    if (r.status === 401 || r.status === 403) return { isAdmin: false, reason: 'Only Fabric administrators can see and change tenant settings.', settings: [] };
    if (!r.ok) return { isAdmin: false, reason: await failText(r), settings: [] };
    type TS = { settingName: string; title?: string; tenantSettingGroup?: string; enabled?: boolean; enabledSecurityGroups?: { name?: string }[]; excludedSecurityGroups?: { name?: string }[] };
    const all = ((await r.json()) as { tenantSettings?: TS[] }).tenantSettings ?? [];
    return { isAdmin: true, reason: '', settings: all.filter((s) => CREATION_SETTING.test(`${s.title ?? ''} ${s.settingName}`)).map((s) => ({
      name: s.settingName, title: s.title ?? s.settingName, group: s.tenantSettingGroup ?? '', enabled: !!s.enabled,
      groups: (s.enabledSecurityGroups ?? []).map((g) => g.name ?? ''), excluded: (s.excludedSecurityGroups ?? []).map((g) => g.name ?? '') }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.title.localeCompare(b.title)) };
  },
  [],
);

/** Turns one tenant setting on or off for the whole organisation, keeping its security groups. Fabric administrators only. Audited. */
udf.func(
  'updateTenantSetting',
  async (settingName: string, enabled: boolean, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    if (!/^[A-Za-z0-9]{2,100}$/.test(String(settingName))) throw new Error('Invalid setting name');
    const cur = await fabric(ctx, '/admin/tenantsettings');
    if (!cur.ok) return { ok: false, message: cur.status === 403 ? 'Only Fabric administrators can change tenant settings.' : await failText(cur) };
    type TS = { settingName: string; title?: string; enabled?: boolean; canSpecifySecurityGroups?: boolean; enabledSecurityGroups?: unknown[]; excludedSecurityGroups?: unknown[];
      delegateToCapacity?: boolean; delegateToDomain?: boolean; delegateToWorkspace?: boolean; properties?: unknown[] };
    const s = (((await cur.json()) as { tenantSettings?: TS[] }).tenantSettings ?? []).find((x) => x.settingName === settingName);
    if (!s) return { ok: false, message: `Setting ${settingName} not found.` };
    if (!CREATION_SETTING.test(`${s.title ?? ''} ${s.settingName}`)) return { ok: false, message: 'Only item-creation settings can be changed from this app.' };
    const body: Record<string, unknown> = { enabled: !!enabled };
    for (const k of ['enabledSecurityGroups', 'excludedSecurityGroups', 'delegateToCapacity', 'delegateToDomain', 'delegateToWorkspace', 'properties'] as const) {
      const v = s[k];
      if (v !== undefined && !(Array.isArray(v) && !v.length)) body[k] = v;
    }
    const res = await fabric(ctx, `/admin/tenantsettings/${settingName}/update`, { method: 'POST', body: JSON.stringify(body) });
    const ok = res.ok;
    const msg = ok ? '' : await failText(res);
    await audit(ctx, 'Governance', `Tenant setting ${enabled ? 'turned on' : 'turned off'}`, s.title ?? settingName, msg, ok ? 'Completed' : 'Failed');
    return { ok, message: ok ? `${s.title ?? settingName} is now ${enabled ? 'on' : 'off'} for the organisation.` : `Fabric refused the change (${msg}).` };
  },
  [],
);

// ---------------------------------------------------------------- tags (created by Fabric administrators, applied by item editors)
type GovTag = { id: string; name: string; scope: string };
/** The tags defined in the tenant (and domains) that the caller can apply. */
udf.func(
  'listTags',
  async (ctx: Ctx): Promise<GovTag[]> => {
    type T = { id: string; displayName: string; scope?: { type?: string; domainId?: string } };
    const all = await fabricAll<T>(ctx, '/tags');
    return all.map((t) => ({ id: t.id, name: t.displayName, scope: t.scope?.type === 'Domain' ? 'Domain' : 'Tenant' })).sort((a, b) => a.name.localeCompare(b.name));
  },
  [],
);

/** Creates tenant tags (Fabric administrators). Up to 20 names at a time. Audited. */
udf.func(
  'createTags',
  async (names: string[], ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    const clean = [...new Set((names ?? []).map((n) => String(n).trim()).filter(Boolean))];
    if (!clean.length || clean.length > 20) throw new Error('Give 1 to 20 tag names');
    if (clean.some((n) => n.length > 40)) throw new Error('Tag names can have at most 40 characters');
    const res = await fabric(ctx, '/admin/tags/bulkCreateTags', { method: 'POST', body: JSON.stringify({ createTagsRequest: clean.map((displayName) => ({ displayName })) }) });
    const ok = res.ok;
    const msg = ok ? '' : res.status === 401 || res.status === 403 ? 'Only Fabric administrators can create tags.' : await failText(res);
    await audit(ctx, 'Governance', `Create tags (${clean.length})`, clean.join(', '), msg, ok ? 'Completed' : 'Failed');
    return { ok, message: ok ? `Created ${clean.length} tag${clean.length === 1 ? '' : 's'}: ${clean.join(', ')}.` : msg };
  },
  [],
);

/** Deletes a tenant tag everywhere it is applied (Fabric administrators). Audited. */
udf.func(
  'deleteTag',
  async (tagId: string, tagName: string, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(tagId);
    const res = await fabric(ctx, `/admin/tags/${tagId}`, { method: 'DELETE' });
    const ok = res.ok;
    const msg = ok ? '' : res.status === 401 || res.status === 403 ? 'Only Fabric administrators can delete tags.' : await failText(res);
    await audit(ctx, 'Governance', 'Tag deleted', clip(tagName || tagId, 100), msg, ok ? 'Completed' : 'Failed');
    return { ok, message: ok ? `Tag ${tagName} deleted (removed from every item).` : msg };
  },
  [],
);

/** Applies and removes tags on one item (needs write permission on the item; at most 10 tags per item). Audited. */
udf.func(
  'setItemTags',
  async (workspaceId: string, itemId: string, add: string[], remove: string[], ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId, itemId);
    const a = [...new Set((add ?? []).map(String))]; const r = [...new Set((remove ?? []).map(String))];
    assertGuid(...a, ...r);
    if (!a.length && !r.length) return { ok: true, message: 'No change.' };
    const it = await fabric(ctx, `/workspaces/${workspaceId}/items/${itemId}`);
    const item = it.ok ? ((await it.json()) as { displayName?: string; tags?: { id: string }[] }) : {};
    if (((item.tags ?? []).length - r.length + a.length) > 10) return { ok: false, message: 'An item can have at most 10 tags.' };
    const names = new Map((await fabricAll<{ id: string; displayName: string }>(ctx, '/tags')).map((t) => [t.id, t.displayName]));
    const errs: string[] = [];
    if (r.length) { const res = await fabric(ctx, `/workspaces/${workspaceId}/items/${itemId}/unapplyTags`, { method: 'POST', body: JSON.stringify({ tags: r }) }); if (!res.ok) errs.push(`remove: ${await failText(res)}`); }
    if (a.length) { const res = await fabric(ctx, `/workspaces/${workspaceId}/items/${itemId}/applyTags`, { method: 'POST', body: JSON.stringify({ tags: a }) }); if (!res.ok) errs.push(`apply: ${await failText(res)}`); }
    const ok = !errs.length;
    const detail = [a.length ? `added ${a.map((x) => names.get(x) ?? x).join(', ')}` : '', r.length ? `removed ${r.map((x) => names.get(x) ?? x).join(', ')}` : ''].filter(Boolean).join(' · ');
    await audit(ctx, 'Governance', 'Item tags changed', clip(item.displayName ?? itemId, 200), ok ? detail : `${detail} · ${errs.join(' · ')}`, ok ? 'Completed' : 'Failed');
    if (ok) govCache.delete(callerEmail(ctx));
    return { ok, message: ok ? `Tags updated on ${item.displayName ?? 'the item'}: ${detail}.` : `Fabric refused (${errs.join('; ')}).` };
  },
  [],
);

// ---------------------------------------------------------------- OneLake data access roles (lakehouse "Manage OneLake security")
type RawRole = { name: string; decisionRules?: { effect?: string; permission?: { attributeName: string; attributeValueIncludedIn: string[] }[] }[];
  members?: { microsoftEntraMembers?: { tenantId: string; objectId: string; objectType?: string }[]; fabricItemMembers?: { itemAccess: string[]; sourcePath: string }[] } } & Record<string, unknown>;
type DataRole = { name: string; paths: string[]; actions: string[]; members: string[]; itemMembers: string[] };
const rolePaths = (r: RawRole) => (r.decisionRules ?? []).flatMap((d) => (d.permission ?? []).filter((p) => p.attributeName === 'Path').flatMap((p) => p.attributeValueIncludedIn));
const roleActions = (r: RawRole) => (r.decisionRules ?? []).flatMap((d) => (d.permission ?? []).filter((p) => p.attributeName === 'Action').flatMap((p) => p.attributeValueIncludedIn));

async function readRoles(ctx: Ctx, workspaceId: string, lakehouseId: string): Promise<{ ok: boolean; roles: RawRole[]; etag: string; error: string }> {
  const r = await fabric(ctx, `/workspaces/${workspaceId}/items/${lakehouseId}/dataAccessRoles`);
  if (!r.ok) {
    const msg = await failText(r);
    return { ok: false, roles: [], etag: '', error: /not enabled|NotEnabled|FeatureNotAvailable|OneLakeSecurity/i.test(msg)
      ? 'OneLake security is not turned on for this lakehouse. Turn it on in Fabric (lakehouse → Manage OneLake security) first.' : msg };
  }
  return { ok: true, roles: ((await r.json()) as { value?: RawRole[] }).value ?? [], etag: r.headers.get('etag') ?? '', error: '' };
}

/** The lakehouse's OneLake data access roles, its table paths, and whether the caller may change them. */
udf.func(
  'listDataAccessRoles',
  async (workspaceId: string, lakehouseId: string, ctx: Ctx): Promise<{ enabled: boolean; error: string; roles: DataRole[]; paths: string[] }> => {
    assertGuid(workspaceId, lakehouseId);
    const cur = await readRoles(ctx, workspaceId, lakehouseId);
    let paths: string[] = [];
    try {
      const api = await fabric(ctx, `/workspaces/${workspaceId}/lakehouses/${lakehouseId}/tables`);
      if (api.ok) paths = (((await api.json()) as { data?: { name: string }[] }).data ?? []).map((t) => `/Tables/${t.name}`);
      else paths = (await lakehouseTables(ctx, workspaceId, lakehouseId)).map((t) => `/Tables/${t.schema}/${t.table}`);
    } catch { paths = []; }
    return { enabled: cur.ok, error: cur.error, paths: paths.sort(),
      roles: cur.roles.map((r) => ({ name: r.name, paths: rolePaths(r), actions: roleActions(r),
        members: (r.members?.microsoftEntraMembers ?? []).map((m) => m.objectId), itemMembers: (r.members?.fabricItemMembers ?? []).map((m) => `${m.sourcePath} (${m.itemAccess.join(', ')})`) })) };
  },
  [],
);

/**
 * Creates, changes or deletes one OneLake data access role. Reads all roles, changes only the named one (other roles and
 * any settings the app does not manage are kept), and writes them back with the version it read (If-Match). Audited.
 */
udf.func(
  'saveDataAccessRole',
  async (workspaceId: string, lakehouseId: string, originalName: string, name: string, paths: string[], memberIds: string[], remove: boolean, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    assertGuid(workspaceId, lakehouseId);
    const roleName = String(name ?? '').trim();
    if (!remove && !/^[A-Za-z][A-Za-z0-9]{0,127}$/.test(roleName)) throw new Error('Role name: letters and digits only, starting with a letter (no spaces)');
    const cleanPaths = [...new Set((paths ?? []).map((p) => String(p).trim()).filter(Boolean))];
    if (!remove && !cleanPaths.length) throw new Error('Pick at least one table or folder (or * for the whole lakehouse)');
    if (cleanPaths.some((p) => p !== '*' && !/^\/(Tables|Files)(\/[^/]+)*$/.test(p))) throw new Error('Paths must be *, /Tables/... or /Files/...');
    const ids = [...new Set((memberIds ?? []).map(String))];
    assertGuid(...ids);
    const tid = tokenIdentity(ctx.Tokens.Fabric).tid;
    if (!tid) throw new Error('Could not read the tenant id from the sign-in');
    const cur = await readRoles(ctx, workspaceId, lakehouseId);
    if (!cur.ok) return { ok: false, message: cur.error };
    const roles = [...cur.roles];
    const idx = roles.findIndex((r) => r.name.toLowerCase() === String(originalName || roleName).toLowerCase());
    if (!originalName && idx >= 0 && !remove) return { ok: false, message: `A role named ${roleName} already exists.` };
    if (remove) {
      if (idx < 0) return { ok: false, message: 'The role no longer exists.' };
      roles.splice(idx, 1);
    } else {
      const base: RawRole = idx >= 0 ? roles[idx] : { name: roleName };
      const keepItemMembers = base.members?.fabricItemMembers ?? [];
      const next: RawRole = { ...base, name: roleName,
        decisionRules: [{ effect: 'Permit', permission: [{ attributeName: 'Path', attributeValueIncludedIn: cleanPaths }, { attributeName: 'Action', attributeValueIncludedIn: ['Read'] }] }],
        members: { ...(base.members ?? {}), microsoftEntraMembers: ids.map((objectId) => ({ tenantId: tid, objectId })), ...(keepItemMembers.length ? { fabricItemMembers: keepItemMembers } : {}) } };
      if (idx >= 0) roles[idx] = next; else roles.push(next);
    }
    const res = await fabric(ctx, `/workspaces/${workspaceId}/items/${lakehouseId}/dataAccessRoles`, {
      method: 'PUT', body: JSON.stringify({ value: roles }), headers: cur.etag ? { 'If-Match': cur.etag } : {} });
    const ok = res.ok;
    const msg = ok ? '' : res.status === 412 ? 'Someone else changed the roles meanwhile; reload and try again.' : await failText(res);
    const verb = remove ? 'OneLake role deleted' : idx >= 0 ? 'OneLake role changed' : 'OneLake role created';
    const lh = await fabric(ctx, `/workspaces/${workspaceId}/items/${lakehouseId}`);
    const lhName = lh.ok ? ((await lh.json()) as { displayName?: string }).displayName ?? lakehouseId : lakehouseId;
    await audit(ctx, 'Governance', verb, `${lhName} · ${remove ? originalName : roleName}`, ok ? (remove ? '' : `${cleanPaths.join(', ')} · ${ids.length} member(s)`) : msg, ok ? 'Completed' : 'Failed');
    return { ok, message: ok ? `${verb}: ${remove ? originalName : roleName}.` : `Fabric refused the change (${msg}).` };
  },
  [],
);

/**
 * Who has access to one item. Fabric administrators get every principal with its item permissions (admin API).
 * Others get the direct users of a semantic model where Power BI allows it; for other items access comes from the workspace roles.
 */
udf.func(
  'itemAccess',
  async (workspaceId: string, itemId: string, itemType: string, ctx: Ctx): Promise<{ source: string; principals: GovPrincipal[]; note: string }> => {
    assertGuid(workspaceId, itemId);
    type AD = { principal?: { id?: string; displayName?: string; type?: string; userDetails?: { userPrincipalName?: string } }; itemAccessDetails?: { permissions?: string[]; additionalPermissions?: string[] } };
    const a = await fabric(ctx, `/admin/workspaces/${workspaceId}/items/${itemId}/users`);
    if (a.ok) {
      const list = ((await a.json()) as { accessDetails?: AD[] }).accessDetails ?? [];
      return { source: 'admin', note: '', principals: list.map((x) => ({ id: x.principal?.id ?? '', name: x.principal?.displayName || x.principal?.userDetails?.userPrincipalName || x.principal?.id || '',
        email: (x.principal?.userDetails?.userPrincipalName ?? '').toLowerCase(), type: x.principal?.type ?? '', role: '',
        permissions: [...(x.itemAccessDetails?.permissions ?? []), ...(x.itemAccessDetails?.additionalPermissions ?? [])] })) };
    }
    if (itemType === 'SemanticModel') {
      const r = await pbi(ctx, `/groups/${workspaceId}/datasets/${itemId}/users`);
      if (r.ok) {
        type DU = { identifier?: string; displayName?: string; emailAddress?: string; principalType?: string; datasetUserAccessRight?: string };
        const list = ((await r.json()) as { value?: DU[] }).value ?? [];
        return { source: 'dataset', note: '', principals: list.map((x) => ({ id: x.identifier ?? '', name: x.displayName || x.emailAddress || x.identifier || '',
          email: (x.emailAddress ?? (x.identifier?.includes('@') ? x.identifier : '') ?? '').toLowerCase(), type: x.principalType ?? '', role: '',
          permissions: (x.datasetUserAccessRight ?? '').split(/(?=[A-Z])/).filter(Boolean) })) };
      }
    }
    return { source: 'workspace', principals: [], note: a.status === 429
      ? 'Fabric limits this admin lookup to 200 per hour; try again later.'
      : 'Access to this item comes from the workspace roles. Direct shares of single items are visible only to Fabric administrators.' };
  },
  [],
);

type GovAdmin = {
  isAdmin: boolean; reason: string; generatedAt: string; workspacesScanned: number; workspacesTotal: number;
  items: number; labeled: number; certified: number; promoted: number; withDescription: number;
  byType: { type: string; items: number; labeled: number; endorsed: number }[];
  unlabeledTop: { workspace: string; items: number; unlabeled: number }[];
  domains: { id: string; name: string }[];
  endorsed: { id: string; endorsement: string; certifiedBy: string }[];
};
const adminCache = new Map<string, { at: number; data: GovAdmin }>();
const ADMIN_SCAN_LIMIT = 500;

/**
 * Tenant-wide governance for Fabric administrators: scans up to 500 workspaces with the admin scanner API
 * (sensitivity labels, endorsement, descriptions per item) and lists domains. Non-admins get isAdmin = false.
 * Cached 30 minutes per user.
 */
udf.func(
  'governanceAdmin',
  async (refresh: boolean, ctx: Ctx): Promise<GovAdmin> => {
    const viewer = callerEmail(ctx);
    const hit = adminCache.get(viewer);
    if (!refresh && hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.data;
    const empty: GovAdmin = { isAdmin: false, reason: '', generatedAt: new Date().toISOString(), workspacesScanned: 0, workspacesTotal: 0, items: 0, labeled: 0,
      certified: 0, promoted: 0, withDescription: 0, byType: [], unlabeledTop: [], domains: [], endorsed: [] };
    const mod = await pbi(ctx, '/admin/workspaces/modified?excludePersonalWorkspaces=true&excludeInActiveWorkspaces=true');
    if (mod.status === 401 || mod.status === 403) return { ...empty, reason: 'You are not a Fabric administrator, so the tenant-wide view is not available.' };
    if (!mod.ok) return { ...empty, reason: `The admin API refused the request: HTTP ${mod.status}` };
    const ids = ((await mod.json()) as { id: string }[]).map((x) => x.id);
    const scanIds = ids.slice(0, ADMIN_SCAN_LIMIT);
    type Art = { id?: string; name?: string; description?: string; sensitivityLabel?: { labelId?: string }; endorsementDetails?: { endorsement?: string; certifiedBy?: string } };
    type ScanWs = { id: string; name?: string } & Record<string, unknown>;
    const scanned: ScanWs[] = [];
    for (let i = 0; i < scanIds.length; i += 100) {
      const start = await pbi(ctx, '/admin/workspaces/getInfo?lineage=false&datasourceDetails=false&datasetSchema=false&datasetExpressions=false&getArtifactUsers=false',
        { method: 'POST', body: JSON.stringify({ workspaces: scanIds.slice(i, i + 100) }) });
      if (!start.ok) return { ...empty, isAdmin: true, reason: `The workspace scan could not start: HTTP ${start.status} ${await start.text()}` };
      const scanId = ((await start.json()) as { id: string }).id;
      for (let t = 0; t < 40; t++) {
        await new Promise((r) => setTimeout(r, 3000));
        const st = await pbi(ctx, `/admin/workspaces/scanStatus/${scanId}`);
        const s = st.ok ? ((await st.json()) as { status: string }).status : 'Failed';
        if (s === 'Succeeded') break;
        if (s === 'Failed') return { ...empty, isAdmin: true, reason: 'The workspace scan failed.' };
      }
      const res = await pbi(ctx, `/admin/workspaces/scanResult/${scanId}`);
      if (res.ok) scanned.push(...(((await res.json()) as { workspaces?: ScanWs[] }).workspaces ?? []));
    }
    const byType = new Map<string, { type: string; items: number; labeled: number; endorsed: number }>();
    let items = 0, labeled = 0, certified = 0, promoted = 0, withDescription = 0;
    const endorsed: GovAdmin['endorsed'] = [];
    const perWs: { workspace: string; items: number; unlabeled: number }[] = [];
    for (const w of scanned) {
      let wi = 0, wu = 0;
      for (const [k, v] of Object.entries(w)) {
        if (!Array.isArray(v) || ['users', 'tags'].includes(k)) continue;
        for (const a of v as Art[]) {
          if (!a || typeof a !== 'object' || !a.id) continue;
          const type = k.replace(/s$/, '').replace(/^./, (c) => c.toUpperCase());
          const t = byType.get(type) ?? { type, items: 0, labeled: 0, endorsed: 0 };
          const lab = !!a.sensitivityLabel?.labelId; const end = a.endorsementDetails?.endorsement ?? '';
          t.items++; if (lab) t.labeled++; if (end && end !== 'None') t.endorsed++;
          byType.set(type, t);
          items++; wi++; if (lab) labeled++; else wu++;
          if (end === 'Certified') certified++; else if (end === 'Promoted') promoted++;
          if (end && end !== 'None') endorsed.push({ id: a.id, endorsement: end, certifiedBy: a.endorsementDetails?.certifiedBy ?? '' });
          if ((a.description ?? '').trim()) withDescription++;
        }
      }
      perWs.push({ workspace: String(w.name ?? w.id), items: wi, unlabeled: wu });
    }
    let domains: { id: string; name: string }[] = [];
    try {
      const d = await fabric(ctx, '/admin/domains');
      if (d.ok) domains = (((await d.json()) as { domains?: { id: string; displayName: string }[] }).domains ?? []).map((x) => ({ id: x.id, name: x.displayName }));
    } catch { domains = []; }
    const data: GovAdmin = { isAdmin: true, reason: ids.length > ADMIN_SCAN_LIMIT ? `Scanned the first ${ADMIN_SCAN_LIMIT} of ${ids.length} workspaces.` : '',
      generatedAt: new Date().toISOString(), workspacesScanned: scanned.length, workspacesTotal: ids.length, items, labeled, certified, promoted, withDescription,
      byType: [...byType.values()].sort((a, b) => b.items - a.items), unlabeledTop: perWs.filter((x) => x.unlabeled).sort((a, b) => b.unlabeled - a.unlabeled).slice(0, 10), domains, endorsed };
    adminCache.set(viewer, { at: Date.now(), data });
    await audit(ctx, 'Settings', 'Tenant governance scan', 'admin scanner', `${scanned.length} workspaces, ${items} items`, 'Completed');
    return data;
  },
  [],
);

// ---------------------------------------------------------------- previous-stage suggestions (written by the DQ engine)
type Suggestion = { datasetId: string; ruleId: string; recordKey: string; previousStage: string; verdict: string; currentValue: string; previousValue: string; suggestion: string; runId: string };
udf.func(
  'listSuggestions',
  async (ctx: Ctx): Promise<Suggestion[]> => {
    const rows = await sql(ctx, `SELECT TOP 20000 run_id, dataset_id, rule_id, record_key, previous_stage, verdict, current_value, previous_value, suggestion
      FROM dbo.quarantine_suggestion`);
    return rows.map((r) => ({ runId: String(r.run_id), datasetId: String(r.dataset_id), ruleId: String(r.rule_id), recordKey: String(r.record_key),
      previousStage: String(r.previous_stage ?? ''), verdict: String(r.verdict), currentValue: String(r.current_value ?? ''),
      previousValue: String(r.previous_value ?? ''), suggestion: String(r.suggestion) }));
  },
  [],
);

type AuditRow = { id: number; at: string; user: string; area: string; action: string; target: string; details: string; outcome: string };
/** Audit rows of the last `days` days (1-365), newest first, at most 2,000. */
udf.func(
  'listAudit',
  async (days: number, ctx: Ctx): Promise<AuditRow[]> => {
    const d = Math.min(365, Math.max(1, Math.floor(Number(days) || 30)));
    const rows = await sql(ctx, `SELECT TOP 2000 audit_id, at_utc, user_email, area, action, target, details, outcome FROM dbo.audit_log
      WHERE at_utc >= DATEADD(day, -@d, SYSUTCDATETIME()) ORDER BY audit_id DESC`, [['d', TYPES.Int, d]]);
    return rows.map((r) => ({ id: Number(r.audit_id), at: iso(r.at_utc), user: String(r.user_email ?? ''), area: String(r.area ?? ''),
      action: String(r.action ?? ''), target: String(r.target ?? ''), details: String(r.details ?? ''), outcome: String(r.outcome ?? '') }));
  },
  [],
);

// ---------------------------------------------------------------- quarantine assignment
type Member = { email: string; name: string; role: string };
const memberCache = new Map<string, { at: number; members: Member[]; groups: number }>();
/** Users with a role in the workspace (Admin, Member, Contributor, Viewer). Groups are counted, not expanded. Cached 5 minutes. */
async function workspaceMembers(ctx: Ctx, workspaceId: string): Promise<{ members: Member[]; groups: number }> {
  assertBrowsable(workspaceId);
  const hit = memberCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit;
  type RA = { role: string; principal: { displayName?: string; type: string; userDetails?: { userPrincipalName?: string } } };
  const all: RA[] = [];
  let url = `/workspaces/${workspaceId}/roleAssignments`;
  for (let page = 0; url && page < 20; page++) {
    const res = await fabric(ctx, url);
    if (!res.ok) throw new Error(`Could not read who has access to the workspace: HTTP ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { value: RA[]; continuationUri?: string };
    all.push(...body.value);
    url = body.continuationUri ? body.continuationUri.replace(FABRIC, '') : '';
  }
  const members = all
    .filter((a) => a.principal.type === 'User' && a.principal.userDetails?.userPrincipalName)
    .map((a) => ({ email: a.principal.userDetails!.userPrincipalName!.toLowerCase(), name: a.principal.displayName || a.principal.userDetails!.userPrincipalName!, role: a.role }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const out = { at: Date.now(), members, groups: all.filter((a) => a.principal.type === 'Group').length };
  memberCache.set(workspaceId, out);
  return out;
}

/** People who can be assigned records of a dataset: users with a role in the workspace that holds the dataset. */
udf.func(
  'listAccessMembers',
  async (workspaceId: string, ctx: Ctx): Promise<{ members: Member[]; groupsNotListed: number }> => {
    const m = await workspaceMembers(ctx, workspaceId);
    return { members: m.members, groupsNotListed: m.groups };
  },
  [],
);

type Assignment = { datasetId: string; ruleId: string; recordKey: string; assignedTo: string; assignedToName: string; assignedBy: string; assignedAt: string };
/** Current assignee of every assigned quarantine record (the newest assignment row per record). */
udf.func(
  'listAssignments',
  async (ctx: Ctx): Promise<Assignment[]> => {
    const rows = await sql(ctx, `SELECT dataset_id, rule_id, record_key, assigned_to, assigned_to_name, assigned_by, assigned_at FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY dataset_id, rule_id, record_key ORDER BY assignment_id DESC) AS rn
        FROM dbo.quarantine_assignment) x WHERE rn = 1 AND assigned_to IS NOT NULL`);
    return rows.map((r) => ({ datasetId: String(r.dataset_id), ruleId: String(r.rule_id), recordKey: String(r.record_key),
      assignedTo: String(r.assigned_to ?? ''), assignedToName: String(r.assigned_to_name ?? ''), assignedBy: String(r.assigned_by ?? ''), assignedAt: iso(r.assigned_at) }));
  },
  [],
);

/**
 * Assigns one quarantine record to a person who has access to the dataset's workspace (assignee '' = unassign).
 * The assignee is checked here against the workspace's role assignments, so only people with access can be picked.
 */
udf.func(
  'assignRecord',
  async (workspaceId: string, datasetId: string, ruleId: string, recordKey: string, assignee: string, ctx: Ctx): Promise<Assignment> => {
    const by = callerEmail(ctx);
    // recordKey may be '': rows whose key column is empty (that is often why they failed) share one assignment, as their status does
    if (!datasetId || !ruleId || typeof recordKey !== 'string') throw new Error('datasetId and ruleId are required');
    const who = assignee.trim().toLowerCase();
    let name = '';
    if (who) {
      const m = (await workspaceMembers(ctx, workspaceId)).members.find((x) => x.email === who);
      if (!m) throw new Error(`${assignee} has no access to this dataset's workspace, so the record cannot be assigned to them.`);
      name = m.name;
    } else {
      assertBrowsable(workspaceId);
    }
    await sql(ctx, `INSERT INTO dbo.quarantine_assignment (dataset_id, rule_id, record_key, assigned_to, assigned_to_name, assigned_by)
      VALUES (@ds, @r, @k, @to, @n, @by)`, [
      ['ds', TYPES.NVarChar, clip(datasetId, 100)], ['r', TYPES.NVarChar, clip(ruleId, 40)], ['k', TYPES.NVarChar, clip(recordKey, 200)],
      ['to', TYPES.NVarChar, who || null], ['n', TYPES.NVarChar, name || null], ['by', TYPES.NVarChar, by],
    ]);
    await audit(ctx, 'Quarantine', who ? 'Record assigned' : 'Record unassigned', `${datasetId} / ${ruleId} / ${recordKey}`,
      who ? `to ${name} (${who})` : '', 'Saved');
    if (who) {
      await sendAlert(ctx, [who], 'Record assigned to you', datasetId, `A quarantined record was assigned to you · ${datasetId}`,
        [['Dataset', datasetId], ['Rule', ruleId], ['Record key', recordKey || '(empty key)'], ['Assigned by', by],
          ['Next step', 'Open the Quarantine tab, filter "Assigned to me", then review, mark fixed or accept it.']]);
    }
    return { datasetId, ruleId, recordKey, assignedTo: who, assignedToName: name, assignedBy: by, assignedAt: new Date().toISOString() };
  },
  [],
);

// ---------------------------------------------------------------- fixes queued from the Quarantine page (dbo.cfg_fix)
// The app only queues a fix and shows its state; nb_dq_apply_fixes writes it into the dataset's table (by primary key) and keeps the
// old value, so the fix can be undone. Nothing here touches the lakehouse.
type FixRow = { fixId: number; datasetId: string; ruleId: string; recordKey: string; column: string; op: string; newValue: string; oldValue: string;
  appliedValue: string; status: string; message: string; requestedBy: string; requestedAt: string; appliedAt: string };
const FIX_OPS = ['set', 'upper', 'lower', 'title', 'trim', 'null'];

/** Fixes of one dataset (or all), newest first, at most 500. */
udf.func(
  'listFixes',
  async (datasetId: string, ctx: Ctx): Promise<FixRow[]> => {
    const rows = await sql(ctx, `SELECT TOP 500 fix_id, dataset_id, rule_id, record_key, column_name, op, new_value, old_value, applied_value, status, message, requested_by, requested_at, applied_at
      FROM dbo.cfg_fix ${datasetId ? 'WHERE dataset_id = @d' : ''} ORDER BY fix_id DESC`, datasetId ? [['d', TYPES.NVarChar, datasetId]] : []);
    return rows.map((r) => ({ fixId: Number(r.fix_id), datasetId: s(r.dataset_id), ruleId: s(r.rule_id), recordKey: s(r.record_key), column: s(r.column_name), op: s(r.op),
      newValue: s(r.new_value), oldValue: s(r.old_value), appliedValue: s(r.applied_value), status: s(r.status), message: s(r.message), requestedBy: s(r.requested_by),
      requestedAt: iso(r.requested_at), appliedAt: iso(r.applied_at) }));
  },
  [],
);

/**
 * Queues fixes: [{datasetId, ruleId, recordKey, column, op, value}]. A second fix for the same record and column replaces the one
 * still waiting. The primary key column cannot be changed (it identifies the record). Returns how many were queued.
 */
udf.func(
  'saveFixes',
  async (fixesJson: string, ctx: Ctx): Promise<{ ok: boolean; queued: number; message: string }> => {
    const list = JSON.parse(fixesJson) as { datasetId: string; ruleId: string; recordKey: string; column: string; op: string; value?: string }[];
    if (!Array.isArray(list) || !list.length) return { ok: false, queued: 0, message: 'nothing to queue' };
    if (list.length > 200) return { ok: false, queued: 0, message: 'at most 200 fixes at a time' };
    const dsRows = await sql(ctx, 'SELECT dataset_id, primary_key FROM dbo.cfg_dataset');
    const pkOf = new Map(dsRows.map((r) => [s(r.dataset_id), splitCols(s(r.primary_key))]));
    const errs: string[] = [];
    for (const f of list) {
      if (!pkOf.has(f.datasetId)) errs.push(`unknown dataset '${f.datasetId}'`);
      else if (!pkOf.get(f.datasetId)!.length) errs.push(`${f.datasetId} has no primary key, so a record cannot be located`);
      if (!s(f.recordKey).trim()) errs.push('a record with an empty key cannot be fixed here');
      if (!s(f.column).trim()) errs.push('choose the column to fix');
      else if (pkOf.get(f.datasetId)?.includes(f.column)) errs.push(`${f.column} is the primary key and cannot be changed`);
      if (!FIX_OPS.includes(f.op)) errs.push(`unknown fix '${f.op}'`);
      if (f.op === 'set' && (f.value == null || s(f.value).length > 2000)) errs.push('enter the new value (up to 2,000 characters)');
    }
    if (errs.length) { await audit(ctx, 'Quarantine', 'Fix not queued', list[0]?.datasetId ?? '', [...new Set(errs)].join('; '), 'Refused'); return { ok: false, queued: 0, message: [...new Set(errs)].join('; ') }; }
    const by = callerEmail(ctx);
    for (const f of list) {
      await sql(ctx, `UPDATE dbo.cfg_fix SET status = 'Cancelled', message = 'Replaced by a newer fix' WHERE dataset_id = @d AND record_key = @k AND column_name = @c AND status = 'Pending'`,
        [['d', TYPES.NVarChar, f.datasetId], ['k', TYPES.NVarChar, f.recordKey], ['c', TYPES.NVarChar, f.column]]);
      await sql(ctx, `INSERT INTO dbo.cfg_fix (dataset_id, rule_id, record_key, column_name, op, new_value, requested_by) VALUES (@d, @r, @k, @c, @o, @v, @by)`,
        [['d', TYPES.NVarChar, f.datasetId], ['r', TYPES.NVarChar, f.ruleId || null], ['k', TYPES.NVarChar, f.recordKey], ['c', TYPES.NVarChar, f.column],
          ['o', TYPES.NVarChar, f.op], ['v', TYPES.NVarChar, f.op === 'set' ? s(f.value) : null], ['by', TYPES.NVarChar, by]]);
    }
    const ds = [...new Set(list.map((f) => f.datasetId))];
    await audit(ctx, 'Quarantine', `Fix queued (${list.length})`, ds.join(', '),
      list.slice(0, 5).map((f) => `${f.recordKey}: ${f.column} ${f.op === 'set' ? `→ "${s(f.value).slice(0, 40)}"` : f.op}`).join(' · ') + (list.length > 5 ? ` · +${list.length - 5} more` : ''), 'Queued');
    return { ok: true, queued: list.length, message: `${list.length} fix${list.length === 1 ? '' : 'es'} queued; they are written to the table when you press Apply fixes.` };
  },
  [],
);

/** How long after a fix is applied it can still be undone. Keep in step with UNDO_DAYS in the frontend's fixOps.ts. */
const FIX_UNDO_DAYS = 7;

/**
 * Cancels a fix that is still waiting, withdraws an undo that is still waiting, or asks for an
 * applied fix to be undone (the notebook restores the old value). Undo is allowed only within
 * FIX_UNDO_DAYS of the fix being applied.
 */
udf.func(
  'changeFix',
  async (fixId: number, action: string, ctx: Ctx): Promise<{ ok: boolean; message: string }> => {
    const row = (await sql(ctx, `SELECT dataset_id, record_key, column_name, status,
        CASE WHEN applied_at IS NOT NULL AND applied_at > DATEADD(day, -${FIX_UNDO_DAYS}, SYSUTCDATETIME()) THEN 1 ELSE 0 END AS can_undo
      FROM dbo.cfg_fix WHERE fix_id = @i`, [['i', TYPES.Int, fixId]]))[0];
    if (!row) return { ok: false, message: 'fix not found' };
    const st = s(row.status);
    if (action === 'undo' && st === 'Applied' && !Number(row.can_undo)) {
      return { ok: false, message: `The undo window has ended: a fix can be undone only within ${FIX_UNDO_DAYS} days of being applied.` };
    }
    const to = action === 'cancel' && st === 'Pending' ? 'Cancelled'
      : action === 'cancel' && st === 'Undo' ? 'Applied'
      : action === 'undo' && st === 'Applied' ? 'Undo' : '';
    if (!to) return { ok: false, message: `a fix that is ${st} cannot be ${action === 'cancel' ? 'cancelled' : 'undone'}` };
    await sql(ctx, 'UPDATE dbo.cfg_fix SET status = @t WHERE fix_id = @i', [['t', TYPES.NVarChar, to], ['i', TYPES.Int, fixId]]);
    const what = to === 'Cancelled' ? 'Fix cancelled' : to === 'Applied' ? 'Fix undo withdrawn' : 'Fix undo requested';
    await audit(ctx, 'Quarantine', what, s(row.dataset_id), `${s(row.record_key)} · ${s(row.column_name)}`, 'Saved');
    return {
      ok: true,
      message: to === 'Cancelled' ? 'Fix cancelled.'
        : to === 'Applied' ? 'Undo withdrawn; the fixed value stays.'
        : 'Undo queued; press Apply fixes to restore the old value.',
    };
  },
  [],
);
