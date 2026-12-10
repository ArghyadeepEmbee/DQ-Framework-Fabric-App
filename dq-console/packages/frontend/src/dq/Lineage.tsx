import { useEffect, useMemo, useState } from 'react';
import { listDatasetSettings, listSuggestions, type DatasetSetting, type Suggestion } from './api';
import { NODE_H, NODE_W, buildEdges, chainOf, edgePath, layout, parentsOf, childrenOf, problemOrigin, type LEdge } from './lineageGraph';
import { startRun } from './runState';
import { useDq } from './store';
import { AnomalyCard, ScoreTrend } from './ScoreTrend';
import { datasetAnomalies, datasetSeries, nowMs } from './trends';
import { verdictOf } from './suggestions';
import { Badge, ErrorCard, Loading, Spark, StatusBadge, fmt, scoreColor } from './ui';

/** Lineage: datasets linked by their "previous stage", each with its score, trend and where its problems start. */
export function LineageView({ onOpenResults }: { onOpenResults: (id: string) => void }) {
  const d = useDq();
  const [settings, setSettings] = useState<DatasetSetting[] | null>(null);
  const [sugg, setSugg] = useState<Suggestion[]>([]);
  const [err, setErr] = useState('');
  const [lake, setLake] = useState('');
  const [unlinked, setUnlinked] = useState(false);
  const [pick, setPick] = useState('');

  useEffect(() => {
    let live = true;
    listDatasetSettings().then((s) => { if (live) setSettings(s); }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    listSuggestions().then((s) => { if (live) setSugg(s); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  const active = useMemo(() => d.datasets.filter((x) => x.is_active), [d.datasets]);
  const lakes = useMemo(() => [...new Set(active.map((x) => x.lakehouse))].sort(), [active]);
  const edgesAll = useMemo(() => buildEdges(active.map((x) => x.dataset_id), settings ?? []), [active, settings]);
  const linked = useMemo(() => new Set(edgesAll.flatMap((e) => [e.from, e.to])), [edgesAll]);
  const shown = useMemo(() => active.filter((x) => (!lake || x.lakehouse === lake) && (unlinked || linked.has(x.dataset_id))), [active, lake, unlinked, linked]);
  const ids = useMemo(() => shown.map((x) => x.dataset_id), [shown]);
  const edges = useMemo(() => edgesAll.filter((e) => ids.includes(e.from) && ids.includes(e.to)), [edgesAll, ids]);
  const dsOf = (id: string) => active.find((x) => x.dataset_id === id);
  const lay = useMemo(() => layout(ids, edges, (id) => active.find((x) => x.dataset_id === id)?.layer ?? ''), [ids, edges, active]);
  const nodeOf = (id: string) => lay.nodes.find((n) => n.id === id)!;

  const ev = useMemo(() => new Map(ids.map((id) => [id, d.evalDs(id)])), [ids, d]);
  const failing = useMemo(() => new Set(ids.filter((id) => { const e = ev.get(id); return !!e && (e.crit.length > 0 || e.warn.length > 0); })), [ids, ev]);
  const anomalies = useMemo(() => new Map(ids.map((id) => [id, datasetAnomalies(id, datasetSeries(d.runs, id), nowMs())])), [ids, d.runs]);
  const origins = ids.filter((id) => problemOrigin(id, edges, failing).kind === 'origin' && linked.has(id));
  const related = pick ? chainOf(pick, edges) : null;

  const open = (id: string) => { setPick(id); d.openDrawer(<LineageDrawer id={id} edges={edgesAll} sugg={sugg} onOpenResults={(x) => { d.closeDrawer(); onOpenResults(x); }} />); };

  if (d.loading && !d.datasets.length) return <Loading what="lineage" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;
  if (err) return <ErrorCard error={err} />;
  if (!settings) return <Loading what="lineage" />;

  return (
    <>
      <div className="toolbar">
        <span className="muted">Lakehouse</span>
        <select value={lake} onChange={(e) => setLake(e.target.value)} aria-label="Lakehouse"><option value="">All lakehouses</option>{lakes.map((l) => <option key={l}>{l}</option>)}</select>
        <label className="chk"><input type="checkbox" checked={unlinked} onChange={(e) => setUnlinked(e.target.checked)} /> Show datasets without links</label>
        <span style={{ flex: 1 }} />
        <span className="muted">{edges.length} link{edges.length === 1 ? '' : 's'} · {failing.size} dataset{failing.size === 1 ? '' : 's'} with failing rules</span>
      </div>

      {!shown.length ? (
        <div className="card empty">No datasets are linked yet. A link is made by choosing a <b>Previous stage</b> when you onboard or edit a dataset (Datasets → Edit). Tick “Show datasets without links” to see every dataset.</div>
      ) : (
        <div className="card lin-wrap">
          <div className="lin-legend">
            <span><i className="dot good" /> passing</span><span><i className="dot warn" /> warnings</span><span><i className="dot bad" /> critical failure</span>
            <span><i className="dot gray" /> not run</span><span className="muted">·</span><span className="lin-tag origin">starts here</span> the problem begins at this dataset
            <span className="lin-tag inherit">from upstream</span> it also fails in the dataset it is built from
          </div>
          <div className="lin-scroll">
            <div className="lin-canvas" style={{ width: lay.width, height: lay.height }}>
              {lay.columns.map((c) => <div key={c.col} className="lin-col" style={{ left: c.x, width: NODE_W }}>{c.label}</div>)}
              <svg className="lin-edges" width={lay.width} height={lay.height} aria-hidden>
                <defs><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="context-stroke" /></marker></defs>
                {edges.map((e: LEdge) => {
                  const bad = failing.has(e.from) && failing.has(e.to);
                  const dim = related && !(related.has(e.from) && related.has(e.to));
                  return <path key={`${e.from}>${e.to}`} d={edgePath(nodeOf(e.from), nodeOf(e.to))} className={`lin-edge${bad ? ' bad' : ''}${dim ? ' dim' : ''}`} markerEnd="url(#arr)" />;
                })}
              </svg>
              {lay.nodes.map((n) => {
                const x = ev.get(n.id)!, ds = dsOf(n.id)!;
                const org = problemOrigin(n.id, edges, failing);
                const an = anomalies.get(n.id) ?? [];
                const tone = x.status === 'Not run' ? 'gray' : x.crit.length || x.status === 'Failed' || x.status === 'Error' ? 'bad' : x.warn.length ? 'warn' : 'good';
                const dim = related && !related.has(n.id);
                return (
                  <button key={n.id} className={`lin-node ${tone}${pick === n.id ? ' sel' : ''}${dim ? ' dim' : ''}`} style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
                    onClick={() => open(n.id)} title={`${n.id}: click for the trend, the failing rules and where problems come from`}>
                    <span className="lin-name">{ds.table_name}</span>
                    <span className="lin-sub">{ds.lakehouse}{ds.schema_name && ds.schema_name !== 'dbo' ? ` · ${ds.schema_name}` : ''}{ds.layer ? ` · ${ds.layer}` : ''}</span>
                    <span className="lin-row">
                      <b style={{ color: scoreColor(x.score) }}>{x.score === null ? '—' : fmt(x.score, 2)}</b>
                      <Spark values={d.history(n.id)} w={70} h={22} />
                      <span className="lin-chips">
                        {org.kind === 'origin' && linked.has(n.id) && <span className="lin-tag origin">starts here</span>}
                        {org.kind === 'inherited' && <span className="lin-tag inherit">from upstream</span>}
                        {an.some((a) => a.kind === 'drop' || a.kind === 'critical') && <span className="lin-tag drop" title={an[0].title}>▼</span>}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          {origins.length > 0 && <div className="lin-origin"><b>Fix first:</b> {origins.map((id) => <button key={id} className="link" onClick={() => open(id)}>{id}</button>).reduce<React.ReactNode[]>((a, x, i) => (i ? [...a, ', ', x] : [x]), [])}
            <span className="muted"> — these fail with nothing failing upstream, so the cause is here, and the datasets built from them may be fixed as a result.</span></div>}
        </div>
      )}
      <div style={{ marginTop: 16 }}><AnomalyCard onOpen={open} ids={ids.length ? ids : undefined} /></div>
    </>
  );
}

function LineageDrawer({ id, edges, sugg, onOpenResults }: { id: string; edges: LEdge[]; sugg: Suggestion[]; onOpenResults: (id: string) => void }) {
  const d = useDq();
  const ds = d.datasets.find((x) => x.dataset_id === id);
  const e = d.evalDs(id);
  const series = datasetSeries(d.runs, id);
  const an = datasetAnomalies(id, series, nowMs());
  const up = parentsOf(id, edges), down = childrenOf(id, edges);
  const mine = sugg.filter((s) => s.datasetId === id);
  const verdicts = Object.entries(mine.reduce<Record<string, number>>((a, s) => ({ ...a, [s.verdict]: (a[s.verdict] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
  const link = (x: string) => { const o = d.evalDs(x); return <button key={x} className="lin-link" onClick={() => d.openDrawer(<LineageDrawer id={x} edges={edges} sugg={sugg} onOpenResults={onOpenResults} />)}>
    <b>{x}</b><span style={{ color: scoreColor(o.score) }}>{o.score === null ? '—' : fmt(o.score, 2)}</span><StatusBadge s={o.status} /></button>; };
  return (
    <>
      <div className="drawer-wide" hidden />
      <header><h2>{id}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="facts" style={{ marginBottom: 12 }}>
          <span>Stage</span><b>{ds?.layer || '—'}</b><span>Lakehouse</span><b>{ds?.lakehouse}</b>
          <span>Latest</span><b>{e.score === null ? 'not run' : `${fmt(e.score, 2)} · ${e.status}`}</b>
          <span>Rules</span><b>{e.rulesTotal} checked · {e.crit.length + e.warn.length} failing</b>
        </div>
        {an.length > 0 && <div className="anom-list" style={{ marginBottom: 12 }}>{an.map((a) => <div key={a.kind} className={`anom ${a.level}`}><span className="anom-ic" aria-hidden>{a.kind === 'stale' ? '⏱' : a.kind === 'critical' ? '⛔' : '▼'}</span><span className="anom-t"><b>{a.title}</b><span className="muted">{a.detail}</span></span></div>)}</div>}
        <h3 className="cc-h" style={{ marginTop: 0 }}>Score over the last {series.length} runs</h3>
        <ScoreTrend points={series} />
        <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>The shaded band is the usual range of the earlier runs. A point outside it is flagged as unusual.</div>

        <h3 className="cc-h">Built from</h3>
        <div className="lin-links">{up.length ? up.map(link) : <span className="muted">Nothing: this is a first stage or a source system.</span>}</div>
        <h3 className="cc-h">Feeds</h3>
        <div className="lin-links">{down.length ? down.map(link) : <span className="muted">No other dataset is built from this one.</span>}</div>

        {verdicts.length > 0 && <>
          <h3 className="cc-h">Where its failing records come from</h3>
          <div className="lin-verdicts">{verdicts.map(([v, n]) => <span key={v} className={`sg ${verdictOf(v).cls}`}>{verdictOf(v).label}: <b>{n}</b></span>)}</div>
          <div className="muted" style={{ fontSize: 12 }}>From comparing each quarantined record with the previous stage ({mine[0]?.previousStage}).</div>
        </>}

        <h3 className="cc-h">Failing rules</h3>
        {!e.crit.length && !e.warn.length ? <div className="muted">✓ No rule is failing in the latest run.</div> : (
          <table><thead><tr><th>Rule</th><th>Severity</th><th>Result</th></tr></thead>
            <tbody>{[...e.crit, ...e.warn].map((x) => <tr key={x.r.rule_id}><td><b>{x.r.rule_id}</b><div className="muted" style={{ fontSize: 12 }}>{x.r.description}</div></td>
              <td><Badge cls={x.r.severity}>{x.r.severity}</Badge></td><td>{x.detail}</td></tr>)}</tbody></table>
        )}
      </div>
      <footer>
        <button className="btn" onClick={() => onOpenResults(id)}>Open results</button>
        <button className="btn pri" onClick={() => { d.closeDrawer(); d.go('run'); void startRun([id], `Checking ${id}`, '', d.reload); }}>Run checks now</button>
      </footer>
    </>
  );
}
