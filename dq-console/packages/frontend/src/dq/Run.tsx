import { useEffect, useRef, useState } from 'react';
import { rebuildReports, runAndWait } from './api';
import { useDq } from './store';
import { ErrorCard, Loading, StatusBadge, ago, fmt, scoreColor } from './ui';

export function RunView() {
  const d = useDq();
  const active = d.datasets.filter((x) => x.is_active);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [loadDate, setLoadDate] = useState('');
  const [failOnCrit, setFailOnCrit] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const picked = active.filter((x) => sel[x.dataset_id] ?? true);

  const add = (m: string) => setLog((l) => [...l, `${new Date().toLocaleTimeString('en-GB')}  ${m}`]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = 1e9; }, [log]);

  const start = async () => {
    if (busy) return;
    setBusy(true); setLog([]); setProgress(5);
    try {
      if (picked.length === active.length) {
        add(`Starting pl_dq_master (all ${active.length} datasets${loadDate ? `, load date ${loadDate}` : ''})…`);
        const j = await runAndWait('pl_dq_master', loadDate ? { load_date: loadDate } : {}, (s) => add(`pl_dq_master: ${s}`), 15000);
        add(`pl_dq_master ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`);
      } else {
        let i = 0;
        for (const ds of picked) {
          add(`Starting nb_dq_engine for ${ds.dataset_id}…`);
          const filter = loadDate && ds.load_date_column ? `${ds.load_date_column} = '${loadDate}'` : '';
          const j = await runAndWait('nb_dq_engine', {
            dataset_id: ds.dataset_id, pipeline_run_id: 'dq-console', load_filter: filter, as_of_ts: loadDate ? `${loadDate} 09:00:00` : '',
            fail_on_critical: failOnCrit ? 'true' : 'false',
          }, (s) => add(`${ds.dataset_id}: ${s}`), 8000);
          add(`${ds.dataset_id} ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`);
          setProgress(Math.round((++i / picked.length) * 100));
        }
        add('Rebuilding the reporting tables (nb_dq_reporting) so the Overview shows these runs…');
        const rb = await rebuildReports((s) => add(`nb_dq_reporting: ${s}`));
        add(`nb_dq_reporting ${rb.status}${rb.failureMessage ? ` — ${rb.failureMessage}` : ''}`);
      }
      setProgress(100);
      await new Promise((r) => setTimeout(r, 6000)); // let the DQ Model pick up the new table versions
      await d.reload();
    } catch (e) { add(`Error: ${(e as Error).message}`); }
    setBusy(false);
  };

  const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const runPipeline = async (target: string, title: string, withDate: boolean, warn?: string) => {
    if (busy) return;
    if (warn && !window.confirm(warn)) return;
    setBusy(true); setLog([]); setProgress(5);
    try {
      const date = loadDate || todayIst();
      add(`Starting ${title} (${target})${withDate ? ` for load date ${date}` : ''}…`);
      const j = await runAndWait(target, withDate ? { load_date: date } : loadDate ? { load_date: loadDate } : {}, (s) => add(`${target}: ${s}`), 15000);
      await new Promise((r) => setTimeout(r, 6000)); // let the DQ Model pick up the rebuilt tables
      add(`${target} ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`);
      setProgress(100);
      await d.reload();
    } catch (e) { add(`Error: ${(e as Error).message}`); }
    setBusy(false);
  };

  // the gate decision (PASS / BLOCK) for ONE ticked dataset, the same pipeline a client calls from their own pipeline
  const runGate = async () => {
    if (busy || picked.length !== 1) return;
    const ds = picked[0];
    if (!window.confirm(`Run the quality gate for ${ds.dataset_id}? If a Critical rule fails the gate BLOCKS and posts a message to Teams.`)) return;
    setBusy(true); setLog([]); setProgress(5);
    try {
      const filter = loadDate && ds.load_date_column ? `${ds.load_date_column} = '${loadDate}'` : '';
      add(`Starting the gate (pl_dq_gate) for ${ds.dataset_id}${filter ? ` where ${filter}` : ''}…`);
      const j = await runAndWait('pl_dq_gate', { dataset_id: ds.dataset_id, load_filter: filter, as_of_ts: loadDate ? `${loadDate} 09:00:00` : '' }, (s) => add(`pl_dq_gate: ${s}`), 15000);
      add(j.status === 'Completed' ? `Gate PASSED for ${ds.dataset_id}: no Critical rule failed.` : `Gate BLOCKED (${j.status}) — ${j.failureMessage}`);
      add('Rebuilding the reporting tables (nb_dq_reporting)…');
      const rb = await rebuildReports((s) => add(`nb_dq_reporting: ${s}`));
      add(`nb_dq_reporting ${rb.status}`);
      setProgress(100);
      await new Promise((r) => setTimeout(r, 6000));
      await d.reload();
    } catch (e) { add(`Error: ${(e as Error).message}`); }
    setBusy(false);
  };

  useEffect(() => {
    const h = (ev: Event) => { if ((ev as CustomEvent).detail.name === 'runsel') void start(); };
    window.addEventListener('dq-act', h);
    return () => window.removeEventListener('dq-act', h);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.loading && !d.datasets.length) return <Loading what="datasets" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  const history = d.scores.slice(0, 8);
  const PIPES = [
    { target: 'pl_dq_orchestrator', label: 'Run full daily process', sub: 'Gate + checks + reports (what the 11:30 schedule runs)', pri: true, date: true,
      tip: 'Runs pl_dq_orchestrator, the same thing the 11:30 schedule runs: first the sales gate pipeline (incoming orders → validated orders → sales report, a DQ check at each step and a Teams alert if one blocks), then the master pipeline (checks on every active dataset and the report rebuild). Uses the load date below (today, India time, if empty) and needs incoming orders for that date.',
      warn: 'This runs the full daily process: it builds the validated orders and the sales report for the load date and posts a Teams alert if a gate blocks. It can take a while. Continue?' },
    { target: 'pl_dq_gate_demo', label: 'Run sales gate only', sub: 'Incoming → validated → sales report, a quality check at each step', pri: false, date: true,
      tip: 'Runs pl_dq_gate_demo only: checks the incoming orders, builds the validated orders, checks them, builds the sales report, checks it. A Critical failure stops the flow before the next layer is built and posts to Teams. It does not check the other datasets and does not rebuild the reports.',
      warn: 'This builds the validated orders and the sales report for the load date and posts a Teams alert if a gate blocks. Continue?' },
    { target: 'pl_dq_master', label: 'Check all datasets + refresh reports', sub: 'Same, but over the whole table (no load-date filter unless you pick one)', pri: false, date: false,
      tip: 'Runs pl_dq_master only: applies pending rule/dataset edits, checks every active dataset over all its rows (or only the load date below, if you pick one), then rebuilds the score tables so Overview updates. It does not build the validated orders or the sales report.', warn: '' },
  ];

  return (
    <>
    <div className="card" style={{ marginBottom: 16 }}><h3>Run pipelines</h3>
      <div className="sub" style={{ marginBottom: 10 }}>Start a whole pipeline from here. Hover a button for what it does. Uses the load date below (today, India time, if empty).</div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'stretch' }}>
        {PIPES.map((p) => (
          <div key={p.target} style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 280 }}>
            <button className={`btn ${p.pri ? 'pri' : ''}`} disabled={busy} title={p.tip} onClick={() => void runPipeline(p.target, p.label, p.date, p.warn)}>{busy ? 'Running…' : p.label}</button>
            <span className="muted" style={{ fontSize: 12 }}>{p.sub}</span>
          </div>
        ))}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 280 }}>
          <button className="btn" disabled={busy || picked.length !== 1} onClick={() => void runGate()}
            title="Runs pl_dq_gate for the ONE dataset ticked below: PASS if no Critical rule fails, BLOCK (and a Teams message) if one does. This is the same pipeline a client calls from their own pipeline before a step that must not run on bad data.">{busy ? 'Running…' : 'Run gate for one dataset'}</button>
          <span className="muted" style={{ fontSize: 12 }}>PASS or BLOCK for the one dataset ticked below</span>
        </div>
      </div>
      <div className="hint" style={{ marginTop: 10 }}>Sample incoming orders cover 9 to 28 Nov 2026, so the full process and the sales gate fail for dates outside that range. Progress appears in the output box below.</div>
    </div>
    <div className="grid g2">
      <div className="card"><h3>Run checks on selected datasets</h3>
        <div className="sub" style={{ marginBottom: 10 }}>Selecting every dataset starts <span className="mono">pl_dq_master</span> (config sync, checks, reporting rebuild). A single dataset starts <span className="mono">nb_dq_engine</span> for it.</div>
        <table><thead><tr><th /><th>Dataset</th><th>Active rules</th><th>Last run</th><th>Status</th></tr></thead>
          <tbody>
            {active.map((x) => { const e = d.evalDs(x.dataset_id); return (
              <tr key={x.dataset_id}>
                <td><input type="checkbox" checked={sel[x.dataset_id] ?? true} onChange={(c) => setSel({ ...sel, [x.dataset_id]: c.target.checked })} aria-label={`Select ${x.dataset_id}`} /></td>
                <td><b>{x.table_name}</b></td><td>{d.rules.filter((r) => r.dataset_id === x.dataset_id && r.is_active).length}</td>
                <td className="muted">{ago(e.latest?.run_date)}</td><td><StatusBadge s={e.status} /></td>
              </tr>); })}
          </tbody></table>
        <div style={{ display: 'flex', gap: 16, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>Load date <input type="date" value={loadDate} onChange={(e) => setLoadDate(e.target.value)} /></label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={failOnCrit} onChange={(e) => setFailOnCrit(e.target.checked)} /> Fail the job on Critical failures</label>
          <button className="btn pri" disabled={busy || !picked.length} onClick={() => void start()}
            title="Runs only the quality checks on the ticked datasets. All ticked = pl_dq_master; fewer = one engine run per dataset.">{busy ? 'Running…' : 'Run selected'}</button>
        </div>
        <div className="progress"><i style={{ width: `${progress}%` }} /></div>
        <div className="log" ref={logRef}>{log.length ? log.map((l, i) => <div key={i}>{l}</div>) : <span className="dim">Job output appears here. Select datasets and click “Run selected”.</span>}</div>
      </div>
      <div>
        <div className="card"><h3>Schedule</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}><span className="switch on" aria-hidden /><span>Scheduled run is on</span></div>
          <div className="facts"><span>Pipeline</span><b className="mono">pl_dq_orchestrator</b><span>Repeat</span><b>Daily</b><span>Time</span><b>11:30 (India Standard Time)</b>
            <span>Does</span><b>Gate pipeline for the day, then master checks and reporting</b></div>
          <div className="hint" style={{ marginTop: 10 }}>The schedule is managed in Fabric (pipeline → Schedule). Editing it from here comes after Run is proven.</div>
        </div>
        <div className="card" style={{ marginTop: 16 }}><h3>Run history</h3>
          <table><thead><tr><th>When</th><th>Dataset</th><th>Score</th><th>Status</th></tr></thead>
            <tbody>{history.map((s) => <tr key={s.run_id}><td className="muted">{s.run_date}</td><td>{s.dataset_id}</td><td><b style={{ color: scoreColor(s.dq_score) }}>{fmt(s.dq_score, 2)}</b></td><td><StatusBadge s={s.status} /></td></tr>)}
              {!history.length && <tr><td colSpan={4} className="empty">No runs yet.</td></tr>}</tbody></table>
        </div>
      </div>
    </div>
    </>
  );
}
