import { useEffect, useState } from 'react';
import { loadQuarantine, loadResults, rebuildReports, runAndWait, type QuarantineRow, type ResultRow } from './api';
import { CHECKS, paramText, parseParams, suggestedFix } from './catalog';
import { useDq, weightOf } from './store';
import { Badge, ErrorCard, Loading, PassBar, Ring, StatusBadge, TABLE_TYPES, ago, fmt } from './ui';
import { act } from './DqApp';
import { ms, when } from './runGroups';

export function ResultsView({ dsId, setDsId, selRule, setSelRule, onOpenQuarantine }: {
  dsId: string; setDsId: (s: string) => void; selRule: string; setSelRule: (s: string) => void; onOpenQuarantine: () => void;
}) {
  const d = useDq();
  const active = d.datasets.filter((x) => x.is_active);
  const ds = active.find((x) => x.dataset_id === dsId) ?? active[0];
  // every check run of the dataset, newest first, with its end time (dq_run); the daily scores only when no run row exists
  const dsRuns = d.runs.filter((r) => r.dataset_id === ds?.dataset_id);
  const days = dsRuns.length
    ? dsRuns.map((r) => ({ run_id: r.run_id, run_date: r.run_date, end_ts: r.end_ts, status: r.status, dq_score: r.dq_score }))
    : d.scores.filter((s) => s.dataset_id === ds?.dataset_id)
      .map((s) => ({ run_id: s.run_id, run_date: s.run_date, end_ts: '', status: s.status, dq_score: s.dq_score }));
  const runLabel = (s: { run_date: string; end_ts: string }) => (s.end_ts ? when(s.end_ts) : s.run_date);
  // the picked run belongs to one dataset; switching dataset falls back to its newest run
  const [pick, setPick] = useState({ ds: '', runId: '' });
  const pickedRun = pick.ds === ds?.dataset_id ? pick.runId : '';
  const day = days.find((s) => s.run_id === pickedRun) ?? days[0];
  // results are keyed by run id, so a stale answer is never shown for another run
  const [loaded, setLoaded] = useState<{ runId: string; rows: ResultRow[]; err: string } | null>(null);
  const [runMsg, setRunMsg] = useState('');
  const current = day && loaded?.runId === day.run_id ? loaded : null;
  const rows: ResultRow[] | null = day ? (current ? current.rows : null) : [];
  const err = current?.err ?? '';
  const runId = day?.run_id;

  useEffect(() => {
    if (!runId) return;
    let live = true;
    loadResults([runId])
      .then((r) => { if (live) setLoaded({ runId, rows: r, err: '' }); })
      .catch((e) => { if (live) setLoaded({ runId, rows: [], err: String(e.message ?? e) }); });
    return () => { live = false; };
  }, [runId]);

  useEffect(() => {
    const h = (ev: Event) => {
      if ((ev as CustomEvent).detail.name !== 'rundsres' || !ds) return;
      setRunMsg('Starting nb_dq_engine…');
      runAndWait('nb_dq_engine', { dataset_id: ds.dataset_id, pipeline_run_id: 'dq-console', load_filter: '', as_of_ts: '', fail_on_critical: 'false' },
        (s) => setRunMsg(`nb_dq_engine: ${s}`))
        .then(async (j) => {
          if (j.status !== 'Completed') { setRunMsg(`nb_dq_engine ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`); return; }
          setRunMsg('nb_dq_engine Completed. Rebuilding the reporting tables (nb_dq_reporting)…');
          const rb = await rebuildReports((s) => setRunMsg(`nb_dq_reporting: ${s}`));
          await new Promise((r) => setTimeout(r, 6000)); // let the DQ Model pick up the new table versions
          setRunMsg(rb.status === 'Completed' ? 'Done. Results and Overview are up to date.' : `nb_dq_reporting ${rb.status}${rb.failureMessage ? ` — ${rb.failureMessage}` : ''}`);
          await d.reload();
        })
        .catch((e) => setRunMsg(`Could not run: ${e.message}`));
    };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }, [ds, d]);

  if (d.loading && !d.datasets.length) return <Loading what="results" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;
  if (!ds) return <div className="card empty">No datasets yet.</div>;

  const ruleMap = new Map(d.rules.map((r) => [r.rule_id, r]));
  const ev = (rows ?? []).map((res) => {
    const table = TABLE_TYPES.includes(res.check_type);
    const passed = res.status === 'Pass';
    return { res, r: ruleMap.get(res.rule_id), table, passed, pass_pct: table ? (passed ? 100 : 0) : res.pass_pct,
      detail: res.error_message || (table ? `metric ${res.metric_value ?? '—'}` : `${res.records_failed.toLocaleString()} of ${res.records_checked.toLocaleString()} rows failed`) };
  });
  const sorted = [...ev].sort((a, b) => Number(a.passed) - Number(b.passed) || weightOf(b.res.severity) - weightOf(a.res.severity) || a.res.rule_id.localeCompare(b.res.rule_id));
  const crit = ev.filter((x) => !x.passed && x.res.severity === 'Critical').length;
  const warn = ev.filter((x) => !x.passed && x.res.severity !== 'Critical').length;
  const failingRows = ev.filter((x) => !x.table).reduce((a, x) => a + x.res.records_failed, 0);

  const open = (x: (typeof ev)[number]) => {
    setSelRule(x.res.rule_id);
    d.openDrawer(<RuleDrawer res={x.res} detail={x.detail} passed={x.passed} table={x.table} runId={day.run_id}
      onQuarantine={() => { d.closeDrawer(); onOpenQuarantine(); }} onEdit={() => { d.closeDrawer(); d.go('rules'); }} />);
  };

  return (
    <>
      <div className="toolbar">
        <span className="muted">Dataset</span>
        <select value={ds.dataset_id} onChange={(e) => setDsId(e.target.value)} aria-label="Dataset" style={{ minWidth: 260 }}>
          {[...new Set(active.map((x) => x.lakehouse))].sort().map((lh) => <optgroup key={lh} label={lh}>
            {active.filter((x) => x.lakehouse === lh).sort((a, b) => a.dataset_id.localeCompare(b.dataset_id))
              .map((x) => <option key={x.dataset_id} value={x.dataset_id}>{x.dataset_id}{x.layer ? ` · ${x.layer}` : ''}</option>)}
          </optgroup>)}
        </select>
        <span className="muted" style={{ marginLeft: 12 }}>Run date &amp; time</span>
        <select value={day?.run_id ?? ''} onChange={(e) => setPick({ ds: ds.dataset_id, runId: e.target.value })} aria-label="Run date and time">
          {days.map((s) => <option key={s.run_id} value={s.run_id}>{runLabel(s)} · {s.status} · {fmt(s.dq_score, 2)}</option>)}
        </select>
      </div>
      {runMsg && <div className="banner" role="status">{runMsg}</div>}
      <div className="grid" style={{ gridTemplateColumns: 'auto 1fr', alignItems: 'stretch' }}>
        <div className="card" style={{ display: 'flex', gap: 18, alignItems: 'center' }}>
          <Ring score={day?.dq_score ?? null} size={92} />
          <div><div className="dsname">{ds.table_name}</div><div style={{ margin: '6px 0' }}><StatusBadge s={day?.status ?? 'Not run'} /></div>
            <div className="sub">{ds.lakehouse} · {day ? `run ${runLabel(day)} (${day.end_ts ? ago(new Date(ms(day.end_ts))) : ago(day.run_date)})` : 'not run yet'}</div></div>
        </div>
        <div className="card">
          <div className="facts" style={{ gridTemplateColumns: 'repeat(4,auto 1fr)', gap: '8px 14px' }}>
            <span>Rules run</span><b>{ev.length}</b><span>Passed</span><b style={{ color: 'var(--good)' }}>{ev.length - crit - warn}</b>
            <span>Critical failed</span><b style={{ color: 'var(--bad)' }}>{crit}</b><span>Warning / Info failed</span><b style={{ color: 'var(--warn)' }}>{warn}</b>
            <span>Failing rows</span><b>{failingRows.toLocaleString()}</b><span>Owner</span><b>{ds.owner_email || '—'}</b>
            <span>Gate decision</span><b>{!day ? 'Not run yet' : crit ? 'Stop – do not move on' : 'Safe to move on'}</b><span>Engine</span><b className="mono">nb_dq_engine</b>
          </div>
          <div className="sub" style={{ marginTop: 10 }}>Pass-% bars are zoomed to 98–100% so small failure rates are visible; the black tick is the rule&apos;s threshold.</div>
        </div>
      </div>
      {err && <div style={{ marginTop: 16 }}><ErrorCard error={err} /></div>}
      {rows === null && !err && <Loading what="rule results" />}
      {rows && (
        <div className="card" style={{ padding: 0, marginTop: 16 }}>
          <table><thead><tr><th>Status</th><th>Rule</th><th>Column</th><th>Dimension</th><th>Severity</th><th style={{ width: 170 }}>Pass %</th><th>Threshold</th><th>Result</th><th /></tr></thead>
            <tbody>
              {sorted.map((x) => (
                <tr key={x.res.rule_id} className={`click ${selRule === x.res.rule_id ? 'sel' : ''}`} onClick={() => open(x)}>
                  <td>{x.passed ? <Badge cls="pass">✓ Pass</Badge> : <Badge cls="fail">✕ Fail</Badge>}</td>
                  <td><b>{x.res.rule_id}</b> <span className="muted">{x.r?.description}</span></td>
                  <td className="mono">{x.res.column_name || '—'}</td><td>{x.res.dimension}</td><td><Badge cls={x.res.severity}>{x.res.severity}</Badge></td>
                  <td>{x.table ? <span className="muted">table check</span> : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><PassBar pct={x.pass_pct} th={x.res.threshold_pct} /><span style={{ fontSize: 12, width: 48 }}>{fmt(x.pass_pct, 2)}</span></div>)}</td>
                  <td>{x.table ? '—' : `${x.res.threshold_pct}%`}</td><td className="muted" style={{ fontSize: 12 }}>{x.detail}</td><td><span className="link">Details</span></td>
                </tr>
              ))}
              {!sorted.length && <tr><td colSpan={9} className="empty">No results for this run.</td></tr>}
            </tbody></table>
        </div>
      )}
      <span style={{ display: 'none' }}>{void act}</span>
    </>
  );
}

function RuleDrawer({ res, detail, passed, table, runId, onQuarantine, onEdit }: {
  res: ResultRow; detail: string; passed: boolean; table: boolean; runId: string; onQuarantine: () => void; onEdit: () => void;
}) {
  const d = useDq();
  const rule = d.rules.find((r) => r.rule_id === res.rule_id);
  const skip = table || passed; // table checks and passing rules have no failing rows
  const [fetched, setFetched] = useState<QuarantineRow[] | null>(null);
  const q: QuarantineRow[] | null = skip ? [] : fetched;
  useEffect(() => {
    if (skip) return;
    let live = true;
    loadQuarantine([runId])
      .then((x) => { if (live) setFetched(x.filter((y) => y.rule_id === res.rule_id)); })
      .catch(() => { if (live) setFetched([]); });
    return () => { live = false; };
  }, [runId, res.rule_id, skip]);
  const params = parseParams(rule?.params_json ?? '{}');
  const ck = CHECKS[res.check_type];
  let samples: string[] = [];
  try { samples = JSON.parse(res.sample_failed_keys || '[]') as string[]; } catch { samples = []; }
  return (
    <>
      <header><h2>{res.rule_id} · {rule?.description}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          {passed ? <Badge cls="pass">✓ Pass</Badge> : <Badge cls="fail">✕ Fail</Badge>} <Badge cls={res.severity}>{res.severity}</Badge> <span className="badge b-neutral">{res.dimension}</span>
        </div>
        <div className="facts" style={{ marginBottom: 16 }}>
          <span>Dataset</span><b>{res.dataset_id}</b><span>Column</span><b className="mono">{res.column_name || '—'}</b>
          <span>Check</span><b>{ck?.label ?? res.check_type}</b><span>Parameters</span><b className="mono">{paramText(rule?.params_json ?? '{}')}</b>
          <span>Threshold</span><b>{table ? 'pass / fail' : `${res.threshold_pct}%`}</b><span>Result</span><b>{detail}</b>
          {!table && <><span>Pass rate</span><b>{fmt(res.pass_pct, 3)}%</b></>}
        </div>
        {samples.length > 0 && <><h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Sample failing keys</h3>
          <div className="mono" style={{ fontSize: 12, lineHeight: 1.7, marginBottom: 14 }}>{samples.slice(0, 12).join(' · ')}{samples.length > 12 ? ' …' : ''}</div></>}
        {q === null ? <p className="muted">Loading failing records…</p> : q.length ? (
          <><h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Failing records (first {q.length})</h3>
            <table><thead><tr><th>Key</th><th>Value</th><th>Status</th></tr></thead><tbody>
              {q.slice(0, 15).map((r) => {
                let v = '(row)';
                try { const rec = JSON.parse(r.record_json) as Record<string, unknown>; v = res.column_name ? String(rec[res.column_name] ?? 'null') : '(row)'; } catch { /* hashed */ }
                return <tr key={r.record_key}><td className="mono">{r.record_key}</td><td className="mono">{v}</td><td><Badge cls={r.remediation_status}>{r.remediation_status}</Badge></td></tr>;
              })}</tbody></table></>
        ) : <p className="muted">{table ? 'Table-level check: no row-level records are quarantined.' : 'No failing records.'}</p>}
        {!passed && (() => {
          const fix = suggestedFix(res.check_type, res.column_name, params, { failed: res.records_failed, checked: res.records_checked, metric: res.metric_value });
          return (
            <div className="card" style={{ marginTop: 16, background: 'var(--brandSoft)', borderColor: 'var(--brand)' }}>
              <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Suggested fix</h3>
              <div style={{ marginBottom: 6 }}><b>Why it failed:</b> {fix.cause}</div>
              <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>{fix.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
            </div>
          );
        })()}
        <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>Generated check</h3>
        <pre className="json">{`${ck ? ck.code(res.column_name, params) : res.check_type}\n\n# row fails when the expression is True\n# rule ${res.rule_id}, severity ${res.severity}, threshold ${res.threshold_pct}%`}</pre>
      </div>
      <footer><button className="btn" onClick={onEdit}>Edit rule</button><button className="btn pri" onClick={onQuarantine}>Open in quarantine</button></footer>
    </>
  );
}
