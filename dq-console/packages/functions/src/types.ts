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
};
