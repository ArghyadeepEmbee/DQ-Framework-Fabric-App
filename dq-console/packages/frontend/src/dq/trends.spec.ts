import { describe, expect, it } from 'vitest';
import type { RunRow } from './api';
import { allAnomalies, baseline, datasetAnomalies, datasetSeries, type Point } from './trends';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const H = 3600 * 1000;
const pts = (scores: number[], status = 'Passed'): Point[] => scores.map((s, i) => ({ t: NOW - (scores.length - i) * H * 6, score: s, status, failed: 0 }));
const run = (id: string, end: string, score: number, status = 'Passed'): RunRow => ({ run_id: end, pipeline_run_id: '', dataset_id: id, run_date: end.slice(0, 10), end_ts: end, status, dq_score: score, rules_total: 8, rules_failed: 0, critical_failed_rules: '' });

describe('score trends', () => {
  it('orders a dataset\'s runs oldest first and keeps the most recent ones', () => {
    const runs = [run('a', '2026-12-09T10:00:00', 90), run('b', '2026-12-09T09:00:00', 50), run('a', '2026-12-08T10:00:00', 80), run('a', '2026-12-07T10:00:00', 70)];
    expect(datasetSeries(runs, 'a').map((p) => p.score)).toEqual([70, 80, 90]);
    expect(datasetSeries(runs, 'a', 2).map((p) => p.score)).toEqual([80, 90]);
  });
  it('finds a sudden drop against the normal range', () => {
    const a = datasetAnomalies('d', pts([99.5, 99.4, 99.6, 99.5, 91]), NOW);
    expect(a[0]).toMatchObject({ kind: 'drop', level: 'medium' });
    expect(a[0].delta).toBeCloseTo(-8.5, 1);
  });
  it('rates a big drop high', () => {
    expect(datasetAnomalies('d', pts([99, 99, 99, 99, 80]), NOW)[0]).toMatchObject({ kind: 'drop', level: 'high' });
  });
  it('is quiet for normal ups and downs', () => {
    expect(datasetAnomalies('d', pts([99.1, 99.6, 99.2, 99.5, 99.3]), NOW)).toEqual([]);
    expect(datasetAnomalies('d', pts([99, 99]), NOW)).toEqual([]);                 // too little history
  });
  it('does not flag an improvement', () => {
    expect(datasetAnomalies('d', pts([80, 81, 80, 82, 99]), NOW)).toEqual([]);
  });
  it('spots a slow slide that is not yet a drop', () => {
    const a = datasetAnomalies('d', pts([99, 98.5, 98, 97.2]), NOW);
    expect(a.map((x) => x.kind)).toContain('streak');
  });
  it('flags a Critical rule that started failing', () => {
    const s = pts([99, 99, 99, 99]); s.push({ t: NOW - H, score: 97, status: 'Failed', failed: 1 });
    expect(datasetAnomalies('d', s, NOW).map((x) => x.kind)).toContain('critical');
  });
  it('flags a dataset that has not been checked for days', () => {
    const s = pts([99, 99, 99]).map((p) => ({ ...p, t: p.t - 4 * 24 * H }));
    expect(datasetAnomalies('d', s, NOW)[0]).toMatchObject({ kind: 'stale', title: 'No check for 4 days' });
  });
  it('has a band never narrower than one point', () => {
    expect(baseline([99, 99, 99])).toEqual({ mean: 99, band: 1 });
  });
  it('reports only the datasets given', () => {
    const runs = [...[99, 99, 99, 99].map((s, i) => run('a', `2026-12-0${i + 1}T10:00:00`, s)), run('a', '2026-12-10T08:00:00', 70), run('x', '2026-12-10T08:00:00', 10)];
    expect(allAnomalies(runs, ['a'], NOW).map((x) => x.dataset_id)).toEqual(['a']);
  });
});
