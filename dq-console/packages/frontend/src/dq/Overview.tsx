import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { loadQuarantineCounts, loadResults, loadRuleResults, type Dataset, type ResultRow, type Rule, type RunRow } from './api';
import { ErrorCard, Loading, Badge, StatusBadge, TABLE_TYPES, fmt, scoreColor, ago } from './ui';
import { useDq, weightOf } from './store';
import { dayOf, groupRuns, lastRuns, ms, runAsOf, when } from './runGroups';
import { AnomalyCard } from './ScoreTrend';

const DIMS = ['Completeness', 'Uniqueness', 'Validity', 'Referential integrity', 'Consistency', 'Timeliness', 'Volume', 'Schema', 'Business rule', 'Reconciliation'];
const STAGE_ORDER = ['Bronze', 'Silver', 'Gold', 'Reference', 'None'];
const stageOf = (ds: Dataset) => ds.layer || 'None';
const LAST_N = 20;

type Ev = { r: Rule; res: ResultRow; passed: boolean; table: boolean; pass_pct: number; sev: string; detail: string };
type DsView = { ds: Dataset; run: RunRow | null; ev: Ev[]; crit: Ev[]; warn: Ev[]; info: Ev[] };

/** Rule results of one run, the same reading as the store's evalDs (table checks pass or fail as a whole). */
function toEv(res: ResultRow, ruleById: Map<string, Rule>): Ev {
  const r = ruleById.get(res.rule_id) ?? {
    rule_id: res.rule_id, dataset_id: res.dataset_id, column_name: res.column_name, dimension: res.dimension, check_type: res.check_type,
    params_json: '{}', threshold_pct: res.threshold_pct, severity: res.severity, is_active: true, description: '', version: 0,
  };
  const table = TABLE_TYPES.includes(res.check_type);
  const passed = res.status === 'Pass';
  return {
    r, res, passed, table, sev: res.severity || r.severity, pass_pct: table ? (passed ? 100 : 0) : res.pass_pct,
    detail: res.error_message || (table ? `metric ${res.metric_value ?? '—'}` : `${res.records_failed.toLocaleString()} of ${res.records_checked.toLocaleString()} rows failed`),
  };
}
function evaluate(ds: Dataset, run: RunRow | null, results: ResultRow[], ruleById: Map<string, Rule>, rule: string): DsView {
  const ev = (run ? results.filter((x) => x.run_id === run.run_id && (!rule || x.rule_id === rule)) : []).map((x) => toEv(x, ruleById));
  const failing = ev.filter((x) => !x.passed);
  return { ds, run, ev, crit: failing.filter((x) => x.sev === 'Critical'), warn: failing.filter((x) => x.sev === 'Warning'), info: failing.filter((x) => x.sev === 'Info') };
}

// ---------------------------------------------------------------- trend chart: line + area over the last runs, crosshair tooltip
function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** One point per run: value 0-100, tick = short x label, title/note for the tooltip. */
type Pt = { key: string; value: number; tick: string; title: string; note?: string };
function TrendChart({ points, height = 120, label, empty = 'No runs yet' }: { points: Pt[]; height?: number; label: string; empty?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 30, padR = 12, padT = 10, padB = 22;
  const iw = Math.max(0, width - padL - padR), ih = height - padT - padB;
  const x = (i: number) => padL + (points.length > 1 ? (i * iw) / (points.length - 1) : iw / 2);
  const y = (v: number) => padT + ih - (Math.max(0, Math.min(100, v)) / 100) * ih;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const area = points.length > 1 ? `${line}L${x(points.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` : '';
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    points.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setHover(best);
  };
  const h = hover !== null ? points[hover] : null;
  const ticks = points.length > 2 ? [0, Math.floor((points.length - 1) / 2), points.length - 1] : points.map((_, i) => i);
  return (
    <div ref={ref} className="trend" style={{ height }}>
      {width > 0 && <svg width={width} height={height} role="img" aria-label={`${label}: ${points.map((p) => `${p.title} ${fmt(p.value)}%`).join(', ') || empty}`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {[0, 50, 100].map((g) => <g key={g}>
          <line x1={padL} x2={width - padR} y1={y(g)} y2={y(g)} className="grid" />
          <text x={padL - 6} y={y(g) + 3.5} textAnchor="end" className="axis">{g}</text>
        </g>)}
        {ticks.map((t, k) => <text key={k} x={x(t)} y={height - 6} className="axis"
          textAnchor={points.length === 1 ? 'middle' : k === 0 ? 'start' : t === points.length - 1 ? 'end' : 'middle'}>{points[t].tick}</text>)}
        {area && <path d={area} className="area" />}
        {points.length > 1 && <path d={line} className="line" />}
        {points.map((p, i) => <circle key={p.key} cx={x(i)} cy={y(p.value)} r={points.length === 1 ? 4 : 2.5} className="pt" />)}
        {h && hover !== null && <g>
          <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + ih} className="cross" />
          <circle cx={x(hover)} cy={y(h.value)} r={5} className="hot" />
        </g>}
        {!points.length && <text x={padL + iw / 2} y={padT + ih / 2} textAnchor="middle" className="axis">{empty}</text>}
      </svg>}
      {h && hover !== null && <div className="tip" style={{ left: Math.min(Math.max(x(hover) - 80, 0), Math.max(0, width - 170)), top: 0 }}>
        <b>{fmt(h.value, 2)}%</b><span>{h.title}</span>{h.note && <span>{h.note}</span>}
      </div>}
    </div>
  );
}

// ---------------------------------------------------------------- the page
export function Overview({ onOpenResults, onOpenRule }: { onOpenResults: (id: string) => void; onOpenRule: (dsId: string, ruleId: string) => void }) {
  const d = useDq();
  const [ws, setWs] = useState('');
  const [lh, setLh] = useState('');
  const [stage, setStage] = useState('');
  const [dsSel, setDsSel] = useState('');
  const [ruleSel, setRuleSel] = useState('');
  const [runAt, setRunAt] = useState('');                 // '' = latest run of each dataset; else a check run's end time
  const [cur, setCur] = useState<{ key: string; results: ResultRow[]; q: { dataset_id: string; rule_id: string; n: number }[] } | null>(null);
  const [curErr, setCurErr] = useState('');
  const [ruleHist, setRuleHist] = useState<{ rule: string; results: ResultRow[] } | null>(null);

  // cascading filters: each list only offers what fits the choices to its left
  const all = d.datasets;
  const wsOpts = [...new Map(all.map((x) => [x.workspace_id, d.workspaceName(x.workspace_id)])).entries()];
  const inWs = all.filter((x) => !ws || x.workspace_id === ws);
  const lhOpts = [...new Set(inWs.map((x) => x.lakehouse))].sort();
  const lhOk = lh && lhOpts.includes(lh) ? lh : '';
  const inLh = inWs.filter((x) => !lhOk || x.lakehouse === lhOk);
  const stageOpts = STAGE_ORDER.filter((s) => inLh.some((x) => stageOf(x) === s));
  const stageOk = stage && stageOpts.includes(stage) ? stage : '';
  const inStage = inLh.filter((x) => !stageOk || stageOf(x) === stageOk);
  const dsOk = dsSel && inStage.some((x) => x.dataset_id === dsSel) ? dsSel : '';
  const inDs = inStage.filter((x) => !dsOk || x.dataset_id === dsOk);
  const ruleOpts = d.rules.filter((r) => r.is_active && inDs.some((x) => x.is_active && x.dataset_id === r.dataset_id))
    .sort((a, b) => a.dataset_id.localeCompare(b.dataset_id) || a.rule_id.localeCompare(b.rule_id));
  const ruleOk = ruleSel && ruleOpts.some((r) => r.rule_id === ruleSel) ? ruleSel : '';
  const theRule = ruleOk ? ruleOpts.find((r) => r.rule_id === ruleOk)! : null;
  const picked = inDs.filter((x) => !theRule || x.dataset_id === theRule.dataset_id);
  const active = picked.filter((x) => x.is_active);
  const ids = new Set(active.map((x) => x.dataset_id));

  // check runs of the selection (datasets checked together by one job = one run), newest first
  const selRuns = d.runs.filter((r) => ids.has(r.dataset_id));
  const groups = groupRuns(selRuns);
  const runAtOk = runAt && groups.some((g) => g.key === runAt) ? runAt : '';
  const runOf = new Map(active.map((ds) => [ds.dataset_id, runAsOf(selRuns, ds.dataset_id, runAtOk)] as const));
  const runIds = [...runOf.values()].filter((r): r is RunRow => !!r).map((r) => r.run_id).sort();
  const curKey = runIds.join(',');

  useEffect(() => {
    if (!curKey) return;
    let live = true;
    const list = curKey.split(',');
    Promise.all([loadResults(list), loadQuarantineCounts(list).catch(() => [])])
      .then(([results, q]) => { if (live) { setCur({ key: curKey, results, q }); setCurErr(''); } })
      .catch((e) => { if (live) setCurErr(String((e as Error).message ?? e)); });
    return () => { live = false; };
  }, [curKey]);
  useEffect(() => {
    if (!ruleOk) return;
    let live = true;
    loadRuleResults(ruleOk).then((results) => { if (live) setRuleHist({ rule: ruleOk, results }); }).catch(() => { if (live) setRuleHist({ rule: ruleOk, results: [] }); });
    return () => { live = false; };
  }, [ruleOk]);

  const ruleById = useMemo(() => new Map(d.rules.map((r) => [r.rule_id, r])), [d.rules]);
  const ready = !curKey || cur?.key === curKey;
  const results = cur?.key === curKey ? cur.results : [];
  const qrows = cur?.key === curKey ? cur.q : [];
  const views = active.map((ds) => evaluate(ds, runOf.get(ds.dataset_id) ?? null, results, ruleById, ruleOk));

  if (d.loading && !d.datasets.length) return <Loading what="datasets and scores" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  // ---- headline numbers for the selection
  let tw = 0, ts = 0;
  views.forEach((v) => v.ev.forEach((x) => { tw += weightOf(x.sev); ts += weightOf(x.sev) * x.pass_pct; }));
  const overall = tw ? ts / tw : null;
  const crit = views.reduce((a, v) => a + v.crit.length, 0);
  const warn = views.reduce((a, v) => a + v.warn.length, 0);
  const info = views.reduce((a, v) => a + v.info.length, 0);
  const failing = crit + warn + info;
  const rulesN = theRule ? 1 : d.rules.filter((r) => r.is_active && ids.has(r.dataset_id)).length;
  const qOpen = qrows.filter((q) => ids.has(q.dataset_id) && (!ruleOk || q.rule_id === ruleOk)).reduce((a, b) => a + b.n, 0);
  const blocked = views.filter((v) => v.crit.length).map((v) => v.ds.dataset_id);
  const notRun = views.filter((v) => !v.run).length;
  const retired = picked.length - active.length;
  const shownAt = runAtOk ? `as of ${when(runAtOk)}` : 'latest run of each dataset';

  // ---- trends over the last 20 runs (score, or the selected rule's pass %)
  const rulePass = new Map<string, number>();
  if (ruleOk && ruleHist?.rule === ruleOk) for (const x of ruleHist.results) rulePass.set(x.run_id, toEv(x, ruleById).pass_pct);
  const valueOf = (r: RunRow) => (ruleOk ? rulePass.get(r.run_id) : r.dq_score);
  const metric = ruleOk ? `${ruleOk} pass %` : 'DQ score';
  const limit = runAtOk ? ms(runAtOk) : Infinity;
  const overallPts: Pt[] = groups.filter((g) => g.end <= limit).slice(0, LAST_N).reverse().flatMap((g) => {
    const vals = g.runs.map(valueOf).filter((v): v is number => v !== undefined);
    if (!vals.length) return [];
    const names = g.runs.map((r) => r.dataset_id);
    return [{ key: g.key, value: vals.reduce((a, b) => a + b, 0) / vals.length, tick: when(g.key, true), title: when(g.key),
      note: names.length === 1 ? names[0] : `average of ${names.length} datasets` }];
  });
  const dsPts = (dsId: string): Pt[] => lastRuns(selRuns, dsId, runAtOk, LAST_N).flatMap((r) => {
    const v = valueOf(r);
    return v === undefined ? [] : [{ key: r.run_id, value: v, tick: when(r.end_ts, true), title: when(r.end_ts), note: r.status }];
  });

  // ---- top issues and dimensions for the selection
  const top = views.flatMap((v) => [...v.crit, ...v.warn, ...v.info].map((f) => ({ f, ds: v.ds.dataset_id })))
    .sort((a, b) => weightOf(b.f.sev) - weightOf(a.f.sev) || a.f.pass_pct - b.f.pass_pct).slice(0, 8);
  const dm = new Map<string, { tw: number; ts: number; n: number; fail: number }>();
  views.forEach((v) => v.ev.forEach((x) => {
    const k = x.r.dimension || 'Other';
    const m = dm.get(k) ?? { tw: 0, ts: 0, n: 0, fail: 0 };
    m.tw += weightOf(x.sev); m.ts += weightOf(x.sev) * x.pass_pct; m.n++; if (!x.passed) m.fail++;
    dm.set(k, m);
  }));
  const dims = [...DIMS, ...[...dm.keys()].filter((k) => !DIMS.includes(k))].filter((k) => dm.has(k)).map((k) => {
    const m = dm.get(k)!; return { dim: k, score: m.ts / m.tw, n: m.n, fail: m.fail };
  });

  const clear = () => { setWs(''); setLh(''); setStage(''); setDsSel(''); setRuleSel(''); setRunAt(''); };
  const filtered = !!(ws || lhOk || stageOk || dsOk || ruleOk || runAtOk);
  // run picker: newest first, grouped by day
  const byDay = new Map<string, typeof groups>();
  for (const g of groups) { const k = dayOf(g.key); byDay.set(k, [...(byDay.get(k) ?? []), g]); }
  const groupLabel = (g: (typeof groups)[number]) => `${new Date(ms(g.key)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${g.runs.length === 1 ? g.runs[0].dataset_id : `${g.runs.length} datasets`}`;

  const card = (v: DsView) => {
    const status = v.run ? v.run.status : 'Not run';
    const pts = dsPts(v.ds.dataset_id);
    const score = ruleOk ? (v.ev[0] ? v.ev[0].pass_pct : null) : v.run?.dq_score ?? null;
    return (
      <div key={v.ds.dataset_id} className="card dscard" role="button" tabIndex={0} onClick={() => onOpenResults(v.ds.dataset_id)}
        onKeyDown={(k) => k.key === 'Enter' && onOpenResults(v.ds.dataset_id)} title="Open the results of this dataset">
        <div className="dshead">
          <div><div className="dsname">{v.ds.table_name}</div><div className="sub">{v.ds.lakehouse} · {stageOf(v.ds)}</div></div>
          <StatusBadge s={status} />
        </div>
        <div className="dsstats">
          <div><div className="big" style={{ color: scoreColor(score) }}>{score !== null ? fmt(score, 1) : '—'}</div><div className="sub">{ruleOk ? 'Rule pass %' : 'DQ score'}</div></div>
          <div className="facts">
            <span>{ruleOk ? 'Rule' : 'Rules'}</span><b>{ruleOk ? `${ruleOk} · ${v.ev[0] ? (v.ev[0].passed ? 'passed' : 'failed') : 'no result'}` : `${v.ev.length || d.rules.filter((r) => r.dataset_id === v.ds.dataset_id && r.is_active).length} · ${v.crit.length + v.warn.length + v.info.length} failing`}</b>
            <span>Failed</span><b><span style={{ color: v.crit.length ? 'var(--bad)' : 'inherit' }}>{v.crit.length} critical</span> · {v.warn.length} warning · {v.info.length} info</b>
            <span>Run</span><b>{v.run ? `${when(v.run.end_ts)} (${ago(v.run.end_ts ? new Date(ms(v.run.end_ts)) : v.run.run_date)})` : 'not run yet'}</b>
          </div>
        </div>
        <div className="sub" style={{ margin: '10px 0 2px' }}>{metric} · last {LAST_N} runs{pts.length < LAST_N && pts.length ? ` (${pts.length} so far)` : ''}</div>
        <TrendChart points={pts} height={100} label={`${v.ds.dataset_id} ${metric}, last ${LAST_N} runs`} />
      </div>
    );
  };
  const byStage = STAGE_ORDER.map((s) => ({ s, list: views.filter((v) => stageOf(v.ds) === s) })).filter((g) => g.list.length);

  return (
    <>
      <div className="card filters">
        <div className="fld"><label>Workspace</label>
          <select value={ws} onChange={(e) => setWs(e.target.value)}><option value="">All workspaces</option>{wsOpts.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
        <div className="fld"><label>Lakehouse</label>
          <select value={lhOk} onChange={(e) => setLh(e.target.value)}><option value="">All lakehouses</option>{lhOpts.map((l) => <option key={l}>{l}</option>)}</select></div>
        <div className="fld"><label>Stage</label>
          <select value={stageOk} onChange={(e) => setStage(e.target.value)}><option value="">All stages</option>{stageOpts.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div className="fld"><label>Dataset</label>
          <select value={dsOk} onChange={(e) => setDsSel(e.target.value)}><option value="">All datasets</option>{inStage.map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}</option>)}</select></div>
        <div className="fld wide"><label>Rule</label>
          <select value={ruleOk} onChange={(e) => setRuleSel(e.target.value)}>
            <option value="">All rules ({ruleOpts.length})</option>
            {[...new Set(ruleOpts.map((r) => r.dataset_id))].map((dsId) => <optgroup key={dsId} label={dsId}>
              {ruleOpts.filter((r) => r.dataset_id === dsId).map((r) => <option key={r.rule_id} value={r.rule_id}>{r.rule_id} · {r.description || r.check_type}{r.column_name ? ` · ${r.column_name}` : ''}</option>)}
            </optgroup>)}
          </select></div>
        <div className="fld wide"><label>Run date</label>
          <select value={runAtOk} onChange={(e) => setRunAt(e.target.value)}>
            <option value="">Latest run{groups[0] ? ` · ${when(groups[0].key)}` : ''}</option>
            {[...byDay.entries()].map(([day, gs]) => <optgroup key={day} label={day}>
              {gs.map((g) => <option key={g.key} value={g.key}>{groupLabel(g)}</option>)}
            </optgroup>)}
          </select></div>
        {filtered && <button className="link" onClick={clear}>Clear filters</button>}
      </div>

      {curErr && <div className="banner bad">Could not load the results ({shownAt}): {curErr}</div>}
      {!ready && <div className="banner">Loading the results ({shownAt})…</div>}
      {ready && (blocked.length ? (
        <div className="banner bad"><b>Next step blocked:</b> {blocked.length} of {views.length} datasets have Critical rule failures ({blocked.join(', ')}). Pipelines will not load these into Gold until fixed.</div>
      ) : views.length ? (
        <div className="banner">{views.length === 1 ? 'The selected dataset is' : `All ${views.length} selected datasets are`} clear of Critical failures ({shownAt}{ruleOk ? `, rule ${ruleOk}` : ''}). Pipelines can move on to the next step.</div>
      ) : null)}

      <div className="grid kpis">
        <div className="card kpi"><div className="lbl">{ruleOk ? 'Rule pass %' : 'Overall DQ score'}</div><div className="val" style={{ color: scoreColor(overall) }}>{fmt(overall)}%</div><div className="note">{ruleOk ? ruleOk : 'Weighted by rule severity'}</div></div>
        <div className="card kpi"><div className="lbl">Datasets monitored</div><div className="val">{views.length}</div><div className="note">{[notRun ? `${notRun} not run` : '', retired ? `${retired} retired` : ''].filter(Boolean).join(' · ') || 'all active'}</div></div>
        <div className="card kpi"><div className="lbl">Active rules</div><div className="val">{rulesN}</div><div className="note">{failing} failing</div></div>
        <div className="card kpi crit"><div className="lbl">Critical failures</div><div className="val" style={{ color: crit ? 'var(--bad)' : 'var(--good)' }}>{crit}</div><div className="note">Block the next step</div></div>
        <div className="card kpi warn"><div className="lbl">Warning failures</div><div className="val" style={{ color: warn ? 'var(--warn)' : 'var(--good)' }}>{warn}</div><div className="note">Lower the score</div></div>
        <div className="card kpi info"><div className="lbl">Info failures</div><div className="val" style={{ color: info ? 'var(--info)' : 'var(--good)' }}>{info}</div><div className="note">Tracked only</div></div>
        <div className="card kpi"><div className="lbl">Records in quarantine</div><div className="val">{qOpen.toLocaleString()}</div><div className="note">Awaiting remediation</div></div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0 }}>{ruleOk ? `${ruleOk} pass %` : 'Average DQ score'} · last {LAST_N} runs</h3>
          <span className="sub">{overallPts.length ? `${overallPts.length} run${overallPts.length === 1 ? '' : 's'} · ${overallPts[0].title} – ${overallPts[overallPts.length - 1].title}` : 'no runs yet'} · hover a run for its value</span>
        </div>
        <TrendChart points={overallPts} height={170} label={`${ruleOk ? `${ruleOk} pass %` : 'Average DQ score'} of the selection, last ${LAST_N} runs`} />
      </div>

      <div style={{ marginTop: 16 }}><AnomalyCard onOpen={onOpenResults} ids={views.map((v) => v.ds.dataset_id)} /></div>

      <h3 style={{ margin: '22px 0 10px', fontSize: 15 }}>Datasets <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>· {shownAt} · click a dataset for its results</span></h3>
      {!views.length ? <div className="card empty">No active datasets match these filters.</div>
        : stageOk ? <div className="grid g3">{views.map(card)}</div>
        : <div className="stagecols" style={{ gridTemplateColumns: `repeat(${byStage.length}, minmax(300px, 1fr))` }}>
          {byStage.map((g) => <div key={g.s} className="stagecol">
            <div className="stagehead"><b>{g.s}</b><span className="muted">{g.list.length} dataset{g.list.length === 1 ? '' : 's'}</span></div>
            {g.list.map(card)}
          </div>)}
        </div>}

      <div className="grid g2" style={{ marginTop: 16 }}>
        <div className="card"><h3>Top issues</h3>
          <table><thead><tr><th>Rule</th><th>Dataset</th><th>Dimension</th><th>Severity</th><th>Pass %</th><th>Failed</th></tr></thead>
            <tbody>
              {top.map(({ f, ds }) => (
                <tr key={`${ds}-${f.r.rule_id}`} className="click" onClick={() => onOpenRule(ds, f.r.rule_id)}>
                  <td><b>{f.r.rule_id}</b> <span className="muted">{f.r.description}</span></td><td>{ds}</td><td>{f.r.dimension}</td>
                  <td><Badge cls={f.sev}>{f.sev}</Badge></td><td>{fmt(f.pass_pct, 2)}%</td>
                  <td>{f.table ? f.detail : `${f.res.records_failed.toLocaleString()} rows`}</td>
                </tr>
              ))}
              {!top.length && <tr><td colSpan={6} className="empty">No failing rules 🎉</td></tr>}
            </tbody></table>
        </div>
        <div className="card"><h3>Score by DQ dimension</h3>
          {dims.map((x) => (
            <div key={x.dim} style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                <span>{x.dim} <span className="muted">· {x.n} rule{x.n > 1 ? 's' : ''}{x.fail ? `, ${x.fail} failing` : ''}</span></span>
                <b style={{ color: scoreColor(x.score) }}>{fmt(x.score)}%</b>
              </div>
              <div className="bar"><i style={{ width: `${x.score}%`, background: scoreColor(x.score) }} /></div>
            </div>
          ))}
          {!dims.length && <div className="empty">No results for this selection.</div>}
          <div className="legend" style={{ marginTop: 8 }}>
            <span><i className="dot" style={{ background: 'var(--good)' }} />≥ 98% good</span>
            <span><i className="dot" style={{ background: 'var(--warn)' }} />90–98% attention</span>
            <span><i className="dot" style={{ background: 'var(--bad)' }} />&lt; 90% poor</span>
          </div>
        </div>
      </div>
    </>
  );
}
