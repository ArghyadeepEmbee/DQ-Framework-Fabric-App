import { useEffect, useMemo, useState } from 'react';
import { getSchedules, listDatasetSettings, runWithRetry, saveDailySchedule, type DatasetSetting } from './api';
import { buildDigest } from './digest';
import { useDq } from './store';
import { datasetAnomalies, datasetSeries, nowMs } from './trends';
import { Badge, fmt } from './ui';

const OWNER_DIGEST = 'nb_dq_owner_digest';
type Sched = Awaited<ReturnType<typeof getSchedules>>[number];

/**
 * Owner digest: once a day, ONE e-mail per data owner / data engineer with only their datasets that need attention.
 * The preview below is worked out in the app from the same data; the notebook sends it.
 */
export function OwnerDigestSettings() {
  const d = useDq();
  const [settings, setSettings] = useState<DatasetSetting[] | null>(null);
  const [sched, setSched] = useState<Sched | null | undefined>(undefined);
  const [time, setTime] = useState('08:30');
  const [on, setOn] = useState(true);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [open, setOpen] = useState('');

  useEffect(() => {
    let live = true;
    listDatasetSettings().then((s) => { if (live) setSettings(s); }).catch(() => { if (live) setSettings([]); });
    getSchedules(OWNER_DIGEST).then((l) => { if (!live) return; setSched(l[0] ?? null); if (l[0]) { setOn(l[0].enabled); if (l[0].times[0]) setTime(l[0].times[0]); } })
      .catch(() => { if (live) setSched(null); });
    return () => { live = false; };
  }, []);

  const digest = useMemo(() => {
    if (!settings) return null;
    const now = nowMs();
    return buildDigest(d.datasets.filter((x) => x.is_active), settings,
      (id) => { const e = d.evalDs(id); return { score: e.score, status: e.status, failing: e.crit.length + e.warn.length, critical: e.crit.length }; },
      (id) => datasetAnomalies(id, datasetSeries(d.runs, id), now));
  }, [settings, d]);

  const act = async (label: string, f: () => Promise<string>) => {
    setBusy(label); setNote('');
    try { setNote(await f()); } catch (e) { setNote(`Could not ${label.toLowerCase()}: ${(e as Error).message}`); }
    setBusy('');
  };

  return (
    <>
      <h3 className="set-h">Owner digest</h3>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>Once a day, each data owner and data engineer gets <b>one</b> e-mail listing only their datasets that need attention: failing rules, an unusual score drop, a Critical rule that started failing, or no check for days. People with nothing to act on get nothing.</p>
      <div className="field"><label>Who would get a digest now</label>
        {!digest ? <div className="muted">Working it out…</div> : !digest.length ? <div className="muted">✓ Nobody: no owned dataset needs attention right now.</div> : (
          <div className="dg-list">{digest.map((g) => (
            <div key={g.email} className="dg-row">
              <button className="dg-head" onClick={() => setOpen(open === g.email ? '' : g.email)} aria-expanded={open === g.email}>
                <b>{g.email}</b><span className="muted">{g.items.length} dataset{g.items.length === 1 ? '' : 's'}</span>
                {g.items.some((i) => i.critical) && <Badge cls="Critical">Critical</Badge>}<span style={{ marginLeft: 'auto' }}>{open === g.email ? '▾' : '▸'}</span></button>
              {open === g.email && <ul className="dg-items">{g.items.map((i) => <li key={i.dataset_id}><b>{i.dataset_id}</b> · score {fmt(i.score, 2)} · {i.failing} rule{i.failing === 1 ? '' : 's'} failing{i.critical ? ` (${i.critical} Critical)` : ''}
                {i.notes.map((n) => <div key={n} className="muted" style={{ fontSize: 12 }}>▼ {n}</div>)}</li>)}</ul>}
            </div>))}</div>
        )}
        <div className="hint">Contacts come from each dataset's Data owner and Data engineers (Datasets → Edit).</div></div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" disabled={!!busy || !digest?.length} onClick={() => void act('Send now', async () => {
          const j = await runWithRetry(OWNER_DIGEST, { force: '1', dry_run: '0' }, (s) => setNote(`Sending the digest: ${s}`));
          return j.status === 'Completed' ? 'Digest sent. Each e-mail is in the audit log (area Alerts).' : `The digest ${j.status}${j.failureMessage ? `: ${j.failureMessage}` : ''}`;
        })}>{busy === 'Send now' ? 'Sending…' : 'Send digest now'}</button>
      </div>
      <div className="field" style={{ marginTop: 14 }}><label>Daily digest (India Standard Time)</label>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 130 }} disabled={!!busy} />
          <button className={`switch ${on ? 'on' : ''}`} role="switch" aria-checked={on} aria-label="Daily digest on" onClick={() => setOn(!on)} disabled={!!busy} />
          <span>{on ? 'On' : 'Off'}</span>
        </div>
        <div className="hint">{sched === undefined ? 'Reading the schedule…' : sched ? `Current: daily at ${sched.times.join(', ') || '—'}, ${sched.enabled ? 'on' : 'off'}.` : 'No schedule yet. Pick a time after the daily check run.'}</div></div>
      <button className="btn pri" disabled={!!busy || !/^\d\d:\d\d$/.test(time)}
        onClick={() => void act('Save digest schedule', async () => { const r = await saveDailySchedule(OWNER_DIGEST, time, on); setSched(r); return `Digest scheduled daily at ${time}, ${on ? 'on' : 'off'}.`; })}>
        {busy === 'Save digest schedule' ? 'Saving…' : 'Save digest schedule'}</button>
      {note && <div className="banner" role="status" style={{ marginTop: 10 }}>{note}</div>}
    </>
  );
}
