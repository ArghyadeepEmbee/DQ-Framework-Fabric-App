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
};

type Ctx = RayfinContext<Record<string, never>, AudienceType.Fabric | AudienceType.Storage | AudienceType.Sql>;

// ---------------------------------------------------------------- config database (sqldb_dq_config): audit log + assignments
const SQL_SERVER = 'ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com';
const SQL_DB = 'sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8';
type SqlRow = Record<string, unknown>;
type SqlParam = [name: string, type: Parameters<Request['addParameter']>[1], value: unknown];

/** Runs one parameterised statement against the config database with the caller's SQL token. */
async function sql(ctx: Ctx, text: string, params: SqlParam[] = []): Promise<SqlRow[]> {
  const conn = new Connection({
    server: SQL_SERVER,
    authentication: { type: 'azure-active-directory-access-token', options: { token: ctx.Tokens.Sql } },
    options: { database: SQL_DB, encrypt: true, port: 1433, connectTimeout: 20000, requestTimeout: 30000 },
  });
  await new Promise<void>((ok, fail) => { conn.on('connect', (e) => (e ? fail(e) : ok())); conn.connect(); });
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

const AUDIT_AREAS = ['Datasets', 'Rules', 'Run', 'Schedule', 'Quarantine'];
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

// Pipelines whose Fabric schedule the console may read and switch on/off. Only `enabled` is ever changed:
// the repeat, times, time zone and dates are sent back exactly as Fabric returned them.
const SCHEDULABLE = ['pl_dq_orchestrator'];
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
    await audit(ctx, 'Schedule', `Scheduled run turned ${info.enabled ? 'on' : 'off'}`, target,
      `${info.type}${info.times.length ? ` ${info.times.join(', ')}` : ''}${info.timeZone ? ` (${info.timeZone})` : ''}`, 'Completed');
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
  },
  [],
);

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
  async (area: string, action: string, target: string, details: string, outcome: string, ctx: Ctx): Promise<{ ok: boolean }> => {
    if (!AUDIT_AREAS.includes(area)) throw new Error(`area must be one of ${AUDIT_AREAS.join(', ')}`);
    if (!action.trim()) throw new Error('action is required');
    return { ok: await audit(ctx, area, action, target, details, outcome) };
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
    return { datasetId, ruleId, recordKey, assignedTo: who, assignedToName: name, assignedBy: by, assignedAt: new Date().toISOString() };
  },
  [],
);
