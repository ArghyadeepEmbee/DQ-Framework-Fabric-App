import type { Dataset } from './api';

export type QFilter = { ws: string; lh: string; ds: string; severity: string };

/**
 * The one place that decides which quarantine records (and counts) a filter selection lets through.
 * The record list, the "records in quarantine" count and the "shown" figure all use this matcher, so they cannot disagree.
 * workspace -> lakehouse -> dataset narrow each other; severity is the severity of the rule that quarantined the row.
 */
export function makeMatcher(datasets: Dataset[], f: QFilter, homeWorkspaceId: string, severityOfRule: (ruleId: string) => string) {
  const wsOf = (x: { workspace_id: string }) => x.workspace_id || homeWorkspaceId;
  const inScope = datasets.filter((x) => (f.ws === 'ALL' || wsOf(x) === f.ws) && (f.lh === 'ALL' || x.lakehouse === f.lh));
  const scopeIds = new Set(inScope.map((x) => x.dataset_id));
  const matches = (datasetId: string, ruleId: string) =>
    scopeIds.has(datasetId) && (f.ds === 'ALL' || datasetId === f.ds) && (f.severity === 'ALL' || severityOfRule(ruleId) === f.severity);
  return { inScope, matches, wsOf };
}
