/**
 * Function schema types for RayfinClient.
 *
 * AUTO-GENERATED — do not edit manually.
 * Re-generated automatically when function source files change.
 *
 * If this file is not updating automatically, run:
 *   rayfin dev functions apply
 *
 * The schema is a closed object type: only the function names listed
 * below are accepted by RayfinClient.functions.<name>.invoke(...).
 * Adding, renaming, or changing the signature of a udf.func() call
 * regenerates this file and surfaces type errors at every consumer.
 *
 * IMPORTANT: This file must NOT import any Node.js packages — it is
 * resolved by the frontend app's TypeScript compiler.
 */

export type AppFunctionsSchema = {
  runItem: {
    input: { target: string; parameters: { [k: string]: string } };
    output: { instanceId: string; jobType: string };
  };
  getJob: {
    input: { target: string; instanceId: string };
    output: { status: string; startTimeUtc: string; endTimeUtc: string; failureMessage: string };
  };
  getSchedules: {
    input: { target: string };
    output: { id: string; enabled: boolean; type: string; times: string[]; weekdays: string[]; interval: number; timeZone: string; startDateTime: string; endDateTime: string }[];
  };
  setScheduleEnabled: {
    input: { target: string; scheduleId: string; enabled: boolean };
    output: { id: string; enabled: boolean; type: string; times: string[]; weekdays: string[]; interval: number; timeZone: string; startDateTime: string; endDateTime: string };
  };
  saveDailySchedule: {
    input: { target: string; time: string; enabled: boolean };
    output: { id: string; enabled: boolean; type: string; times: string[]; weekdays: string[]; interval: number; timeZone: string; startDateTime: string; endDateTime: string };
  };
  listWorkspaces: {
    input: Record<string, never>;
    output: { id: string; name: string }[];
  };
  listLakehouses: {
    input: { workspaceId: string };
    output: { id: string; name: string }[];
  };
  listLakehouseTables: {
    input: { workspaceId: string; lakehouseId: string };
    output: { schema: string; table: string }[];
  };
  whoAmI: {
    input: Record<string, never>;
    output: { email: string };
  };
  logAudit: {
    input: { area: string; action: string; target: string; details: string; outcome: string; datasetId: string };
    output: { ok: boolean; alert: string };
  };
  listConfig: {
    input: Record<string, never>;
    output: { seeded: boolean; datasets: { dataset_id: string; lakehouse: string; schema_name: string; table_name: string; layer: string; domain: string; primary_key: string; owner_email: string; sla_hours: number; load_date_column: string; pii_columns: string; is_active: boolean; workspace_id: string; lakehouse_id: string; onboarded_at: string; pending_sync: boolean }[]; rules: { rule_id: string; dataset_id: string; column_name: string; dimension: string; check_type: string; params_json: string; threshold_pct: number; severity: string; is_active: boolean; description: string; version: number; pending_sync: boolean }[]; deleting: string[]; jobRunning: string };
  };
  saveRule: {
    input: { ruleJson: string; action: string };
    output: { ok: boolean; ruleId: string; message: string };
  };
  saveDataset: {
    input: { datasetJson: string; action: string };
    output: { ok: boolean; message: string; note: string };
  };
  deleteDataset: {
    input: { datasetId: string };
    output: { ok: boolean; message: string };
  };
  profileTable: {
    input: { workspaceId: string; lakehouseId: string; lakehouseName: string; schemaName: string; tableName: string; datasetId: string };
    output: { ok: boolean; message: string; columns: { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string; top_values: string; profiled_at: string }[] };
  };
  latestProfile: {
    input: { datasetId: string };
    output: { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string; top_values: string; profiled_at: string }[];
  };
  getAppSettings: {
    input: Record<string, never>;
    output: { auditRetentionDays: number };
  };
  setAuditRetention: {
    input: { days: number };
    output: { auditRetentionDays: number };
  };
  listDatasetSettings: {
    input: Record<string, never>;
    output: { datasetId: string; previousStage: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string; updatedBy: string; updatedAt: string }[];
  };
  saveDatasetSettings: {
    input: { datasetId: string; previousStage: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string };
    output: { datasetId: string; previousStage: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string; updatedBy: string; updatedAt: string };
  };
  governanceSummary: {
    input: { refresh: boolean };
    output: { generatedAt: string; viewer: string; tokenUser: string; tokenIsUser: boolean; workspaces: { id: string; name: string; role: string; licensing: string; region: string; items: number; noDescription: number; error: string }[]; items: { id: string; name: string; type: string; workspaceId: string; hasDescription: boolean; tags: { id: string; name: string }[] }[]; models: { id: string; name: string; workspaceId: string; owner: string; refreshable: boolean; lastRefresh: string; lastStatus: string; lastError: string; webUrl: string }[]; truncated: boolean };
  };
  governanceRuns: {
    input: { refresh: boolean };
    output: { generatedAt: string; runs: { itemId: string; workspaceId: string; status: string; start: string; end: string; failure: string; invoke: string; recent: number; recentFailed: number }[]; checked: number; skipped: number };
  };
  workspaceAccess: {
    input: { workspaceId: string };
    output: { principals: { id: string; name: string; email: string; type: string; role: string; permissions: string[] }[]; canManage: boolean; myRole: string; error: string };
  };
  setWorkspaceRole: {
    input: { workspaceId: string; action: string; principal: string; principalType: string; role: string };
    output: { ok: boolean; message: string };
  };
  setModelAccess: {
    input: { workspaceId: string; datasetId: string; email: string; right: string; isNew: boolean };
    output: { ok: boolean; message: string };
  };
  listItemPolicies: {
    input: Record<string, never>;
    output: { workspaceId: string; workspaceName: string; allowedTypes: string[]; updatedBy: string; updatedAt: string }[];
  };
  saveItemPolicy: {
    input: { workspaceId: string; allowedTypes: string[] };
    output: { ok: boolean; message: string };
  };
  itemDependents: {
    input: { workspaceId: string; itemId: string; itemType: string };
    output: { dependents: { name: string; type: string }[]; note: string };
  };
  deleteItem: {
    input: { workspaceId: string; itemId: string; confirmName: string };
    output: { ok: boolean; message: string };
  };
  listTenantSettings: {
    input: Record<string, never>;
    output: { isAdmin: boolean; reason: string; settings: { name: string; title: string; group: string; enabled: boolean; groups: string[]; excluded: string[] }[] };
  };
  updateTenantSetting: {
    input: { settingName: string; enabled: boolean };
    output: { ok: boolean; message: string };
  };
  listTags: {
    input: Record<string, never>;
    output: { id: string; name: string; scope: string }[];
  };
  createTags: {
    input: { names: string[] };
    output: { ok: boolean; message: string };
  };
  deleteTag: {
    input: { tagId: string; tagName: string };
    output: { ok: boolean; message: string };
  };
  setItemTags: {
    input: { workspaceId: string; itemId: string; add: string[]; remove: string[] };
    output: { ok: boolean; message: string };
  };
  listDataAccessRoles: {
    input: { workspaceId: string; lakehouseId: string };
    output: { enabled: boolean; error: string; roles: { name: string; paths: string[]; actions: string[]; members: string[]; itemMembers: string[] }[]; paths: string[] };
  };
  saveDataAccessRole: {
    input: { workspaceId: string; lakehouseId: string; originalName: string; name: string; paths: string[]; memberIds: string[]; remove: boolean };
    output: { ok: boolean; message: string };
  };
  itemAccess: {
    input: { workspaceId: string; itemId: string; itemType: string };
    output: { source: string; principals: { id: string; name: string; email: string; type: string; role: string; permissions: string[] }[]; note: string };
  };
  governanceAdmin: {
    input: { refresh: boolean };
    output: { isAdmin: boolean; reason: string; generatedAt: string; workspacesScanned: number; workspacesTotal: number; items: number; labeled: number; certified: number; promoted: number; withDescription: number; byType: { type: string; items: number; labeled: number; endorsed: number }[]; unlabeledTop: { workspace: string; items: number; unlabeled: number }[]; domains: { id: string; name: string }[]; endorsed: { id: string; endorsement: string; certifiedBy: string }[] };
  };
  listSuggestions: {
    input: Record<string, never>;
    output: { datasetId: string; ruleId: string; recordKey: string; previousStage: string; verdict: string; currentValue: string; previousValue: string; suggestion: string; runId: string }[];
  };
  listAudit: {
    input: { days: number };
    output: { id: number; at: string; user: string; area: string; action: string; target: string; details: string; outcome: string }[];
  };
  listAccessMembers: {
    input: { workspaceId: string };
    output: { members: { email: string; name: string; role: string }[]; groupsNotListed: number };
  };
  listAssignments: {
    input: Record<string, never>;
    output: { datasetId: string; ruleId: string; recordKey: string; assignedTo: string; assignedToName: string; assignedBy: string; assignedAt: string }[];
  };
  assignRecord: {
    input: { workspaceId: string; datasetId: string; ruleId: string; recordKey: string; assignee: string };
    output: { datasetId: string; ruleId: string; recordKey: string; assignedTo: string; assignedToName: string; assignedBy: string; assignedAt: string };
  };
  listFixes: {
    input: { datasetId: string };
    output: { fixId: number; datasetId: string; ruleId: string; recordKey: string; column: string; op: string; newValue: string; oldValue: string; appliedValue: string; status: string; message: string; requestedBy: string; requestedAt: string; appliedAt: string }[];
  };
  saveFixes: {
    input: { fixesJson: string };
    output: { ok: boolean; queued: number; message: string };
  };
  changeFix: {
    input: { fixId: number; action: string };
    output: { ok: boolean; message: string };
  };
};
