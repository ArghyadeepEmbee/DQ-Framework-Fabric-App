import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  HOME_WORKSPACE_ID, listWorkspaces, loadDatasets, loadDimensions, loadQuarantineCounts, loadResults, loadRules, loadScores,
  type Dataset, type DimRow, type ResultRow, type Rule, type ScoreRow,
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
};
type Store = Data & {
  loading: boolean; error: string; reload: () => Promise<void>;
  evalDs: (datasetId: string) => DsEval;
  history: (datasetId: string) => number[];
  workspaceName: (workspaceId: string) => string;
  toast: (m: string, ms?: number) => void;
  openDrawer: (node: ReactNode) => void; closeDrawer: () => void;
  go: (v: string) => void;
  hideDataset: (datasetId: string) => void;
};
const Ctx = createContext<Store | null>(null);
export const useDq = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('DqProvider missing');
  return c;
};
export const StoreProvider = Ctx.Provider;

const empty: Data = { datasets: [], rules: [], scores: [], dims: [], latestResults: [], qcounts: [], workspaces: [] };

export function useDqData(): Omit<Store, 'toast' | 'openDrawer' | 'closeDrawer' | 'go'> {
  const [data, setData] = useState<Data>(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hiddenDatasetIds, setHiddenDatasetIds] = useState<Set<string>>(new Set());

  const fetchAll = useCallback(async (): Promise<Data> => {
    const [datasets, rules, scores, dims, workspaces] = await Promise.all([
      loadDatasets(), loadRules(), loadScores(), loadDimensions(),
      listWorkspaces().catch(() => [] as { id: string; name: string }[]),
    ]);
    // latest run per dataset (scores are sorted most recent first)
    const seen = new Set<string>();
    const latestIds: string[] = [];
    for (const s of scores) if (!seen.has(s.dataset_id)) { seen.add(s.dataset_id); latestIds.push(s.run_id); }
    const [latestResults, qcounts] = await Promise.all([loadResults(latestIds), loadQuarantineCounts(latestIds).catch(() => [])]);
    return { datasets, rules, scores, dims, latestResults, qcounts, workspaces };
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

  const workspaceName = useCallback((id: string) => {
    const wid = id || HOME_WORKSPACE_ID;
    return data.workspaces.find((w) => w.id === wid)?.name ?? (wid === HOME_WORKSPACE_ID ? 'DQ-Dev' : wid.slice(0, 8));
  }, [data.workspaces]);

  const hideDataset = useCallback((datasetId: string) => setHiddenDatasetIds((current) => new Set(current).add(datasetId)), []);
  return { ...data, datasets: data.datasets.filter((x) => !hiddenDatasetIds.has(x.dataset_id)), loading, error, reload, evalDs, history, workspaceName, hideDataset };
}

export const weightOf = (sev: string) => W[sev] ?? 1;
