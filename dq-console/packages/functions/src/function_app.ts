import {
  UserDataFunctions,
  type AudienceType,
  type RayfinContext,
} from '@microsoft/fabric-user-data-functions';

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

type Ctx = RayfinContext<Record<string, never>, AudienceType.Fabric | AudienceType.Storage>;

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
    return toInfo(after.ok ? ((await after.json()) as FabricSchedule) : { ...s, enabled: !!enabled });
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
