import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  HOME_WORKSPACE_ID, byNewest, utcMs, listWorkspaces, loadDatasets, loadDimensions, loadLiveConfig, loadPendingDatasetEdits, loadPendingStatuses, loadQuarantineCounts,
  loadResults, loadRules, loadRuns, loadScores,
  type Dataset, type DimRow, type PendingDatasetEdit, type ResultRow, type Rule, type RunRow, type ScoreRow,
} from './api';
import { TABLE_TYPES, W } from './ui';

export type RuleEval = { r: Rule; res: ResultRow; passed: boolean; table: boolean; pass_pct: number; detail: string };
export type DsEval = {
  latest: ScoreRow | null; score: number | null; status: string; crit: RuleEval[]; warn: RuleEval[]; ev: RuleEval[];
  rulesTotal: number; quarantined: number;
};

type Data = {
  datasets: Dataset[]; rules: Rule[]; scores: ScoreRow[]; dims: DimRow[]; latestResults: ResultRow[];
  qcounts: { dataset_id: string; rule_id: string; n: number }[];
  workspaces: { id: string; name: string }[];
  /** dataset edits saved but not applied by the sync yet */
  pending: PendingDatasetEdit[];
  /** every check run with its exact time, newest first (dq_run) */
  runs: RunRow[];
  /** live configuration: saved changes waiting for the sync into the DQ tables, and the check job running now */
  sync: SyncState;
  /** quarantine status changes not yet in dq_quarantine: "dataset|rule|record key" -> status */
  statusPending: Record<string, string>;
};
export type SyncState = { live: boolean; datasets: number; rules: number; deletes: number; statuses: number; jobRunning: string };
type Store = Data & {
  loading: boolean; error: string; reload: () => Promise<void>;
  /** datasets whose delete is saved: hidden everywhere at once, the sync removes them in the background */
  deleting: string[];
  hideNow: (ids: string[], on?: boolean) => void;
  evalDs: (datasetId: string) => DsEval;
  history: (datasetId: string) => number[];
  /** exact end time of the latest check run of a dataset (or of any dataset); null when never run */
  lastRunAt: (datasetId?: string) => Date | null;
  workspaceName: (workspaceId: string) => string;
  toast: (m: string, ms?: number) => void;
  openDrawer: (node: ReactNode) => void; closeDrawer: () => void;
  go: (v: string) => void;
};
const Ctx = createContext<Store | null>(null);
export const useDq = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('DqProvider missing');
  return c;
};
export const StoreProvider = Ctx.Provider;

const empty: Data = { datasets: [], rules: [], scores: [], dims: [], latestResults: [], qcounts: [], workspaces: [], pending: [], runs: [],
  sync: { live: false, datasets: 0, rules: 0, deletes: 0, statuses: 0, jobRunning: '' }, statusPending: {} };

export function useDqData(): Omit<Store, 'toast' | 'openDrawer' | 'closeDrawer' | 'go'> {
  const [data, setData] = useState<Data>(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hidden, setHidden] = useState<string[]>([]);   // deletes saved in this session, until the registry no longer has them

  const fetchAll = useCallback(async (): Promise<Data> => {
    // datasets and rules come from the live configuration (instant after a save); the DQ Model is the fallback
    const live = await loadLiveConfig().catch(() => null);
    const useLive = !!live?.seeded;
    const [datasets, rules, scores, dims, workspaces, legacyPending, runs, statusPending] = await Promise.all([
      useLive ? Promise.resolve([...live!.datasets].sort(byNewest)) : loadDatasets(),
      useLive ? Promise.resolve(live!.rules) : loadRules(),
      loadScores(), loadDimensions(),
      listWorkspaces().catch(() => [] as { id: string; name: string }[]),
      loadPendingDatasetEdits().catch(() => [] as PendingDatasetEdit[]),
      loadRuns(),
      loadPendingStatuses().catch(() => ({} as Record<string, string>)),
    ]);
    const now = new Date().toISOString();
    // deleted and not onboarded again: the history still waits for the sync (a dataset onboarded again is simply listed)
    const registered = new Set(datasets.map((x) => x.dataset_id));
    const deletes = useLive ? live!.deleting.filter((id) => !registered.has(id)) : [];
    const pending: PendingDatasetEdit[] = [...legacyPending,
      ...deletes.map((id, i) => ({ edit_id: -1 - i, dataset_id: id, kind: 'delete' as const, lakehouse: '', layer: '', at: now }))];
    const sync: SyncState = { live: useLive, datasets: datasets.filter((x) => x.pending_sync).length, rules: rules.filter((x) => x.pending_sync).length,
      deletes: deletes.length, statuses: Object.keys(statusPending).length, jobRunning: live?.jobRunning ?? '' };
    // latest run per dataset (scores are sorted most recent first)
    const seen = new Set<string>();
    const latestIds: string[] = [];
    for (const s of scores) if (!seen.has(s.dataset_id)) { seen.add(s.dataset_id); latestIds.push(s.run_id); }
    const [latestResults, qcounts] = await Promise.all([loadResults(latestIds), loadQuarantineCounts(latestIds).catch(() => [])]);
    return { datasets, rules, scores, dims, latestResults, qcounts, workspaces, pending, runs, sync, statusPending };
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await fetchAll());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [fetchAll]);

  // first load: state is only set from the promise callbacks, never synchronously in the effect
  useEffect(() => {
    let live = true;
    fetchAll()
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [fetchAll]);

  const ruleById = useMemo(() => new Map(data.rules.map((r) => [r.rule_id, r])), [data.rules]);

  const evalDs = useCallback((datasetId: string): DsEval => {
    const latest = data.scores.find((s) => s.dataset_id === datasetId) ?? null;
    const results = latest ? data.latestResults.filter((x) => x.run_id === latest.run_id) : [];
    const ev: RuleEval[] = results.map((res) => {
      const r = ruleById.get(res.rule_id) ?? {
        rule_id: res.rule_id, dataset_id: res.dataset_id, column_name: res.column_name, dimension: res.dimension, check_type: res.check_type,
        params_json: '{}', threshold_pct: res.threshold_pct, severity: res.severity, is_active: true, description: '', version: 0,
      };
      const table = TABLE_TYPES.includes(res.check_type);
      const passed = res.status === 'Pass';
      return {
        r: { ...r, severity: res.severity || r.severity }, res, passed, table,
        pass_pct: table ? (passed ? 100 : 0) : res.pass_pct,
        detail: res.error_message || (table ? `metric ${res.metric_value ?? '—'}` : `${res.records_failed.toLocaleString()} of ${res.records_checked.toLocaleString()} rows failed`),
      };
    });
    const crit = ev.filter((x) => !x.passed && x.r.severity === 'Critical');
    const warn = ev.filter((x) => !x.passed && x.r.severity !== 'Critical');
    const quarantined = ev.filter((x) => !x.table).reduce((a, x) => a + x.res.records_failed, 0);
    return { latest, score: latest ? latest.dq_score : null, status: latest ? latest.status : 'Not run', crit, warn, ev, rulesTotal: ev.length, quarantined };
  }, [data.scores, data.latestResults, ruleById]);

  const history = useCallback((datasetId: string) =>
    data.scores.filter((s) => s.dataset_id === datasetId).slice(0, 14).reverse().map((s) => s.dq_score), [data.scores]);

  // runs are sorted newest first; end_ts is UTC text, so the age is exact (not the start of the run's day)
  const lastRunAt = useCallback((datasetId?: string) => {
    const r = data.runs.find((x) => !datasetId || x.dataset_id === datasetId);
    const t = r ? utcMs(r.end_ts) : NaN;
    return Number.isNaN(t) ? null : new Date(t);
  }, [data.runs]);

  const workspaceName = useCallback((id: string) => {
    const wid = id || HOME_WORKSPACE_ID;
    return data.workspaces.find((w) => w.id === wid)?.name ?? (wid === HOME_WORKSPACE_ID ? 'DQ-Dev' : wid.slice(0, 8));
  }, [data.workspaces]);

  // a dataset is being deleted when its latest waiting edit is a delete, or a delete was just saved in this session
  // (kept until the registry no longer lists it, so it does not flash back while Direct Lake catches up)
  const deleting = useMemo(() => {
    const last = new Map<string, string>();
    for (const p of data.pending) last.set(p.dataset_id, p.kind);
    const registered = new Set(data.datasets.map((x) => x.dataset_id));
    return [...new Set([...[...last].filter(([, k]) => k === 'delete').map(([id]) => id), ...hidden.filter((id) => registered.has(id))])];
  }, [data.pending, data.datasets, hidden]);
  const hideNow = useCallback((ids: string[], on = true) => setHidden((h) => (on ? [...new Set([...h, ...ids])] : h.filter((x) => !ids.includes(x)))), []);
  const datasets = useMemo(() => data.datasets.filter((x) => !deleting.includes(x.dataset_id)), [data.datasets, deleting]);

  return { ...data, datasets, deleting, hideNow, loading, error, reload, evalDs, history, lastRunAt, workspaceName };
}

export const weightOf = (sev: string) => W[sev] ?? 1;
