// Score history of a dataset and the unusual changes in it. Pure functions: the caller passes the runs and "now".
import type { RunRow } from './api';

/** UTC text from the DQ tables ("2026-12-10T09:01:02") -> milliseconds; NaN when empty. */
const utcMs = (t: string | undefined) => (t ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t}Z`) : NaN);

/** The current time in ms; a helper so components do not call Date.now() while rendering. */
export const nowMs = () => Date.now();

export type Point ={ t: number; score: number; status: string; failed: number };
export type Anomaly = {
  dataset_id: string;
  kind: 'drop' | 'streak' | 'stale' | 'critical';
  level: 'high' | 'medium';
  latest: number; baseline: number; delta: number;
  title: string; detail: string;
};

/** Runs of one dataset, oldest first (at most `max`, the most recent ones). */
export function datasetSeries(runs: RunRow[], datasetId: string, max = 30): Point[] {
  return runs.filter((r) => r.dataset_id === datasetId).map((r) => ({ t: utcMs(r.end_ts), score: r.dq_score, status: r.status, failed: r.rules_failed }))
    .filter((p) => !Number.isNaN(p.t)).sort((a, b) => a.t - b.t).slice(-max);
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / (v.length || 1);
const sd = (v: number[]) => { const m = mean(v); return Math.sqrt(mean(v.map((x) => (x - m) ** 2))); };
/** Normal range of the earlier scores: mean and a band of two standard deviations (never narrower than 1 point). */
export function baseline(scores: number[]): { mean: number; band: number } {
  return { mean: mean(scores), band: Math.max(1, 2 * sd(scores)) };
}

const DAY = 24 * 3600 * 1000;
/**
 * Unusual changes of one dataset, worst first:
 *  - drop: the latest score is below the earlier normal range (and at least 2 points below the average)
 *  - streak: three runs in a row got worse
 *  - critical: the latest run failed a Critical rule that passed in the previous run
 *  - stale: no check for more than `staleDays` days
 */
export function datasetAnomalies(datasetId: string, series: Point[], now: number, staleDays = 2): Anomaly[] {
  const out: Anomaly[] = [];
  const last = series[series.length - 1];
  if (!last) return out;
  const base = (id: string) => ({ dataset_id: id, latest: last.score });
  if (now - last.t > staleDays * DAY) {
    const days = Math.floor((now - last.t) / DAY);
    out.push({ ...base(datasetId), kind: 'stale', level: 'medium', baseline: last.score, delta: 0, title: `No check for ${days} days`, detail: `The last run was ${days} days ago. Is the schedule on?` });
  }
  const before = series.slice(0, -1).slice(-14).map((p) => p.score);
  if (before.length >= 3) {
    const b = baseline(before);
    const delta = Math.round((last.score - b.mean) * 100) / 100;
    if (last.score < b.mean - b.band && delta <= -2) {
      out.push({ ...base(datasetId), kind: 'drop', level: delta <= -10 ? 'high' : 'medium', baseline: Math.round(b.mean * 100) / 100, delta,
        title: `Score dropped ${Math.abs(delta)} points`, detail: `${last.score.toFixed(2)} now, normally ${b.mean.toFixed(2)} (usual range ±${b.band.toFixed(1)}).` });
    }
  }
  const tail = series.slice(-4).map((p) => p.score);
  if (tail.length === 4 && tail[0] > tail[1] && tail[1] > tail[2] && tail[2] > tail[3] && tail[0] - tail[3] >= 1.5 && !out.some((a) => a.kind === 'drop')) {
    out.push({ ...base(datasetId), kind: 'streak', level: 'medium', baseline: tail[0], delta: Math.round((tail[3] - tail[0]) * 100) / 100,
      title: 'Getting worse run after run', detail: `${tail.map((x) => x.toFixed(1)).join(' → ')} over the last 4 runs.` });
  }
  const prev = series[series.length - 2];
  if (prev && last.status === 'Failed' && prev.status !== 'Failed') {
    out.push({ ...base(datasetId), kind: 'critical', level: 'high', baseline: prev.score, delta: Math.round((last.score - prev.score) * 100) / 100,
      title: 'A Critical rule started failing', detail: `The previous run was ${prev.status}, the latest is Failed.` });
  }
  return out.sort((a, b) => (a.level === b.level ? a.delta - b.delta : a.level === 'high' ? -1 : 1));
}

/** Unusual changes of every dataset id given (only those with something to report). */
export function allAnomalies(runs: RunRow[], datasetIds: string[], now: number): Anomaly[] {
  const seen = new Set(datasetIds);
  const byDs = new Map<string, RunRow[]>();
  for (const r of runs) if (seen.has(r.dataset_id)) { const l = byDs.get(r.dataset_id); if (l) l.push(r); else byDs.set(r.dataset_id, [r]); }
  const out: Anomaly[] = [];
  for (const [id, list] of byDs) out.push(...datasetAnomalies(id, datasetSeries(list, id), now));
  return out.sort((a, b) => (a.level === b.level ? a.delta - b.delta : a.level === 'high' ? -1 : 1));
}
