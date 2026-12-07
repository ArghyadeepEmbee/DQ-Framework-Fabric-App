import { describe, expect, it } from 'vitest';
import type { RunRow } from './api';
import { groupRuns, lastRuns, runAsOf } from './runGroups';

const run = (run_id: string, dataset_id: string, end_ts: string, pipeline_run_id = 'job-1', dq_score = 100): RunRow => ({
  run_id, pipeline_run_id, dataset_id, run_date: end_ts.slice(0, 10), end_ts, status: 'Passed', dq_score, rules_total: 1, rules_failed: 0, critical_failed_rules: '',
});
const RUNS = [
  run('a1', 'A', '2026-12-05T09:00:10'), run('b1', 'B', '2026-12-05T09:01:00'),          // one job checking A and B
  run('a2', 'A', '2026-12-06T11:35:58', 'dq-console'),                                    // a later app run of A alone
  run('a3', 'A', '2026-12-06T11:47:25', 'dq-console'),                                    // A again 12 minutes later: its own run
  run('b2', 'B', '2026-12-06T12:22:55', 'dq-console', 90),
];

describe('check runs', () => {
  it('groups the datasets of one job and never puts the same dataset twice in a group', () => {
    const g = groupRuns(RUNS);
    expect(g.map((x) => x.runs.map((r) => r.run_id))).toEqual([['b2'], ['a3'], ['a2'], ['a1', 'b1']]);
    expect(g[3].key).toBe('2026-12-05T09:01:00');
  });
  it('shows each dataset as of a moment, or its newest run by default', () => {
    expect(runAsOf(RUNS, 'A', '')?.run_id).toBe('a3');
    expect(runAsOf(RUNS, 'B', '')?.run_id).toBe('b2');
    expect(runAsOf(RUNS, 'A', '2026-12-06T11:40:00')?.run_id).toBe('a2');
    expect(runAsOf(RUNS, 'B', '2026-12-06T11:40:00')?.run_id).toBe('b1');
    expect(runAsOf(RUNS, 'B', '2026-12-04T00:00:00')).toBeNull();
  });
  it('gives the last n runs oldest first, up to the chosen moment', () => {
    expect(lastRuns(RUNS, 'A', '').map((r) => r.run_id)).toEqual(['a1', 'a2', 'a3']);
    expect(lastRuns(RUNS, 'A', '', 2).map((r) => r.run_id)).toEqual(['a2', 'a3']);
    expect(lastRuns(RUNS, 'A', '2026-12-06T11:40:00').map((r) => r.run_id)).toEqual(['a1', 'a2']);
  });
});
