import { useEffect, useRef, useState } from 'react';
import { SCHEDULED_PIPELINE, getSchedules, runChecks, setScheduleEnabled, utcMs } from './api';
import { useDq } from './store';
import { ErrorCard, Loading, StatusBadge, ago, fmt, scoreColor } from './ui';

const nowMs = () => Date.now();
const secondsSince = (t0: number) => Math.round((nowMs() - t0) / 1000);

/**
 * Two ways to run the checks, both in ONE job (nb_dq_run_selected: one Spark session, then the score tables are rebuilt):
 * the full daily process = every active dataset; run selected = only the ticked datasets.
 */
export function RunView() {
  const d = useDq();
  const active = d.datasets.filter((x) => x.is_active);
  const [sel, setSel] = useState<string[]>([]);
  const [loadDate, setLoadDate] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const picked = active.filter((x) => sel.includes(x.dataset_id));

  const stamp = (m: string) => `${new Date().toLocaleTimeString('en-GB')}  ${m}`;
  const add = (m: string) => setLog((l) => [...l, stamp(m)]);
  /** replaces the last line: the running stage keeps ONE line whose time and elapsed clock move on every status check */
  const update = (m: string) => setLog((l) => (l.length ? [...l.slice(0, -1), stamp(m)] : [stamp(m)]));
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = 1e9; }, [log]);

  const run = async (ids: string[], title: string) => {
    if (busy || !ids.length) return;
    setBusy(true); setLog([]); setProgress(3);
    const t0 = nowMs();
    try {
      add(`${title}: ${ids.length} dataset${ids.length === 1 ? '' : 's'} (${ids.join(', ')})${loadDate ? `, load date ${loadDate}` : ''}, in one run…`);
      add('Applies saved changes to the DQ tables, checks the datasets, then refreshes the scores.');
      let last = '';
      const j = await runChecks(ids, loadDate, (s) => {
        const st = s.split(' · ')[0];
        if (st !== last) { last = st; add(`nb_dq_run_selected: ${s}`); } else update(`nb_dq_run_selected: ${s}`);
        // a typical run takes 1-3 minutes: the bar moves with the time, never past 95% before the job ends
        setProgress(Math.min(95, 3 + secondsSince(t0) * 0.8));
      });
      const took = secondsSince(t0);
      add(j.status === 'Completed' ? `Done in ${Math.floor(took / 60)}:${String(took % 60).padStart(2, '0')}: ${ids.length} dataset${ids.length === 1 ? '' : 's'} checked and the scores refreshed.` : `nb_dq_run_selected ${j.status}${j.failureMessage ? ` — ${j.failureMessage}` : ''}`);
      setProgress(100);
      add('Loading the new results…');
      await new Promise((r) => setTimeout(r, 6000)); // let the DQ Model pick up the new results
      await d.reload();
      update('The new results are shown (Last run, Status, Overview and Results).');
    } catch (e) { add(`Error: ${(e as Error).message}`); }
    setBusy(false);
  };
  const runAll = () => void run(active.map((x) => x.dataset_id), 'Full daily process');
  const runPicked = () => void run(picked.map((x) => x.dataset_id), 'Selected datasets');

  if (d.loading && !d.datasets.length) return <Loading what="datasets" />;
  if (d.error) return <ErrorCard error={d.error} onRetry={() => void d.reload()} />;

  // every check run with its exact end time (dq_run, newest first)
  const history = d.runs.slice(0, 8);
  const runWhen = (t: string) => { const ms = utcMs(t); return Number.isNaN(ms) ? t : new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const allOn = active.length > 0 && active.every((x) => sel.includes(x.dataset_id));

  return (
    <div className="grid g2">
      <div className="card"><h3>Run checks</h3>
        <div className="sub" style={{ marginBottom: 12 }}>
          Both buttons run the quality checks in one job (one Spark session) and then refresh the scores, so Overview and Results show the new runs.
        </div>
        <div className="runbtns">
          <div>
            <button className="btn pri" disabled={busy || !active.length} onClick={runAll}
              title="Checks every active dataset in one run, then refreshes the scores.">{busy ? 'Running…' : `▶ Run full daily process`}</button>
            <span className="muted">All {active.length} active dataset{active.length === 1 ? '' : 's'}</span>
          </div>
          <div>
            <button className="btn" disabled={busy || !picked.length} onClick={runPicked}
              title="Checks only the datasets ticked below, in one run, then refreshes the scores.">{busy ? 'Running…' : `▶ Run selected datasets${picked.length ? ` (${picked.length})` : ''}`}</button>
            <span className="muted">{picked.length ? `${picked.length} ticked below` : 'Tick datasets below'}</span>
          </div>
          <label className="muted" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>Load date
            <input type="date" value={loadDate} onChange={(e) => setLoadDate(e.target.value)}
              title="Optional: tables with a load date column are checked for this day only. Empty = whole tables." /></label>
        </div>
        <table style={{ marginTop: 14 }}><thead><tr>
          <th style={{ width: 34 }}><input type="checkbox" aria-label="Select all active datasets" checked={allOn} onChange={(e) => setSel(e.target.checked ? active.map((x) => x.dataset_id) : [])} /></th>
          <th>Dataset</th><th>Stage</th><th>Active rules</th><th>Last run</th><th>Status</th></tr></thead>
          <tbody>
            {active.map((x) => { const e = d.evalDs(x.dataset_id); return (
              <tr key={x.dataset_id} className={sel.includes(x.dataset_id) ? 'sel' : undefined}>
                <td><input type="checkbox" checked={sel.includes(x.dataset_id)} aria-label={`Select ${x.dataset_id}`}
                  onChange={(c) => setSel((s) => (c.target.checked ? [...s, x.dataset_id] : s.filter((v) => v !== x.dataset_id)))} /></td>
                <td><b>{x.dataset_id}</b></td><td>{x.layer || 'None'}</td><td>{d.rules.filter((r) => r.dataset_id === x.dataset_id && r.is_active).length}</td>
                <td className="muted" title={d.lastRunAt(x.dataset_id)?.toLocaleString('en-GB') ?? ''}>{ago(d.lastRunAt(x.dataset_id) ?? e.latest?.run_date)}</td><td><StatusBadge s={e.status} /></td>
              </tr>); })}
            {!active.length && <tr><td colSpan={6} className="empty">No active datasets. Onboard one on the Datasets page.</td></tr>}
          </tbody></table>
        <div className="progress"><i style={{ width: `${progress}%` }} /></div>
        <div className="log" ref={logRef}>{log.length ? log.map((l, i) => <div key={i}>{l}</div>) : <span className="dim">Job output appears here.</span>}</div>
      </div>
      <div>
        <ScheduleCard />
        <div className="card" style={{ marginTop: 16 }}><h3>Run history</h3>
          <table><thead><tr><th>When</th><th>Dataset</th><th>Score</th><th>Status</th></tr></thead>
            <tbody>{history.map((s) => <tr key={s.run_id}><td className="muted nowrap">{runWhen(s.end_ts)}<div style={{ fontSize: 12 }}>{ago(new Date(utcMs(s.end_ts)))}</div></td><td>{s.dataset_id}</td><td><b style={{ color: scoreColor(s.dq_score) }}>{fmt(s.dq_score, 2)}</b></td><td><StatusBadge s={s.status} /></td></tr>)}
              {!history.length && <tr><td colSpan={4} className="empty">No runs yet.</td></tr>}</tbody></table>
        </div>
      </div>
    </div>
  );
}

type Schedule = Awaited<ReturnType<typeof getSchedules>>[number];
const repeatText = (s: Schedule) =>
  s.type === 'Daily' ? 'Daily'
    : s.type === 'Weekly' ? `Weekly${s.weekdays.length ? ` (${s.weekdays.map((w) => w.slice(0, 3)).join(', ')})` : ''}`
      : s.type === 'Cron' ? `Every ${s.interval >= 60 && s.interval % 60 === 0 ? `${s.interval / 60} h` : `${s.interval} min`}`
        : s.type || '—';
/** The end date is judged when the schedule is read, not on every render. */
const withEnded = (s: Schedule) => ({ ...s, ended: !!s.endDateTime && Date.parse(s.endDateTime) < Date.now() });
const dateText = (t: string) => (t ? new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/**
 * The Fabric schedule of the daily pipeline, read live. The switch turns the schedule on or off in Fabric;
 * the repeat, times and dates are kept as they are (change those in Fabric: pipeline → Schedule).
 */
function ScheduleCard() {
  const d = useDq();
  const [list, setList] = useState<(Schedule & { ended: boolean })[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    getSchedules()
      .then((l) => { if (live) { setErr(''); setList(l.map(withEnded)); } })
      .catch((e) => { if (live) { setList([]); setErr((e as Error).message); } });
    return () => { live = false; };
  }, [attempt]);

  const toggle = async (s: Schedule) => {
    setBusy(s.id);
    try {
      const after = withEnded(await setScheduleEnabled(s.id, !s.enabled));
      setList((l) => (l ?? []).map((x) => (x.id === s.id ? after : x)));
      d.toast(`Scheduled run turned ${after.enabled ? 'on' : 'off'} in Fabric`);
    } catch (e) { d.toast(`Could not change the schedule: ${(e as Error).message}`, 8000); }
    setBusy('');
  };

  return (
    <div className="card"><h3>Schedule</h3>
      {list === null && <p className="muted">Reading the schedule from Fabric…</p>}
      {err && <div className="hint" style={{ color: 'var(--bad)', marginBottom: 10 }}>Could not read the schedule: {err}
        <div><button className="btn sm" style={{ marginTop: 8 }} onClick={() => { setList(null); setAttempt((a) => a + 1); }}>Try again</button></div></div>}
      {list && !list.length && !err && <p className="muted">{SCHEDULED_PIPELINE} has no schedule yet. Add one in Fabric (pipeline → Schedule).</p>}
      {list?.map((s, i) => {
        const { ended } = s;
        return (
          <div key={s.id} style={i ? { borderTop: '1px solid var(--line)', marginTop: 14, paddingTop: 14 } : undefined}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <button className={`switch ${s.enabled ? 'on' : ''}`} role="switch" aria-checked={s.enabled} disabled={busy === s.id}
                aria-label="Scheduled run" title={s.enabled ? 'Turn the scheduled run off' : 'Turn the scheduled run on'} onClick={() => void toggle(s)} />
              <span>{busy === s.id ? 'Saving…' : `Scheduled run is ${s.enabled ? 'on' : 'off'}`}</span>
            </div>
            <div className="facts">
              <span>Pipeline</span><b className="mono">{SCHEDULED_PIPELINE}</b>
              <span>Repeat</span><b>{repeatText(s)}</b>
              {s.times.length > 0 && <><span>Time</span><b>{s.times.join(', ')}{s.timeZone ? ` (${s.timeZone})` : ''}</b></>}
              {!s.times.length && s.timeZone && <><span>Time zone</span><b>{s.timeZone}</b></>}
              {s.endDateTime && <><span>Ends</span><b style={ended ? { color: 'var(--bad)' } : undefined}>{dateText(s.endDateTime)}{ended ? ' (ended)' : ''}</b></>}
            </div>
            {ended && s.enabled && <div className="hint" style={{ marginTop: 8, color: 'var(--bad)' }}>The end date has passed, so this schedule will not run. Extend it in Fabric.</div>}
          </div>
        );
      })}
      <div className="hint" style={{ marginTop: 10 }}>The switch turns the schedule on or off in Fabric. Repeat and time are changed in Fabric (pipeline → Schedule).</div>
    </div>
  );
}
