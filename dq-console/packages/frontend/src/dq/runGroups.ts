// Check runs grouped the way a person thinks of them: one "run" = the datasets checked together by one job
// (same pipeline_run_id, finishing within GAP of each other). Pure functions, tested in runGroups.spec.ts.
import type { RunRow } from './api';

export const GAP_MS = 15 * 60 * 1000;
/** UTC text without a zone suffix (as Spark writes it) -> epoch ms. */
export const ms = (t: string) => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`);

export type RunGroup = { key: string; end: number; runs: RunRow[] };

/** Groups runs into check runs, newest first. key = end time (UTC text) of the group's last run. */
export function groupRuns(runs: RunRow[]): RunGroup[] {
  const asc = [...runs].sort((a, b) => ms(a.end_ts) - ms(b.end_ts));
  const groups: RunGroup[] = [];
  for (const r of asc) {
    const g = groups[groups.length - 1];
    const t = ms(r.end_ts);
    if (g && g.runs[0].pipeline_run_id === r.pipeline_run_id && t - g.end <= GAP_MS && !g.runs.some((x) => x.dataset_id === r.dataset_id)) {
      g.runs.push(r); g.end = t; g.key = r.end_ts;
    } else groups.push({ key: r.end_ts, end: t, runs: [r] });
  }
  return groups.reverse();
}

/** The run of a dataset shown "as of" a moment: its newest run that ended at or before it (asOf '' = its newest run). */
export function runAsOf(runs: RunRow[], datasetId: string, asOf: string): RunRow | null {
  const limit = asOf ? ms(asOf) : Infinity;
  let best: RunRow | null = null;
  for (const r of runs) if (r.dataset_id === datasetId && ms(r.end_ts) <= limit && (!best || ms(r.end_ts) > ms(best.end_ts))) best = r;
  return best;
}

/** The last n runs of a dataset up to asOf, oldest first (for a trend line). */
export function lastRuns(runs: RunRow[], datasetId: string, asOf: string, n = 20): RunRow[] {
  const limit = asOf ? ms(asOf) : Infinity;
  return runs.filter((r) => r.dataset_id === datasetId && ms(r.end_ts) <= limit).sort((a, b) => ms(a.end_ts) - ms(b.end_ts)).slice(-n);
}

/** "06 Dec 2026, 16:58" (or "06 Dec, 16:58" short) in the viewer's time zone. */
export const when = (t: string, short = false) => new Date(ms(t)).toLocaleString('en-GB', short
  ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }
  : { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const dayOf = (t: string) => new Date(ms(t)).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
