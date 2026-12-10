import { useCallback, useEffect, useState } from 'react';
import { APPLY_FIXES, changeFix, listFixes, runWithRetry, saveFixes, type FixRow, type QuarantineRow, type Suggestion } from './api';
import { FIX_OPS, UNDO_DAYS, applyOp, fixText, shown, undoWindow, type FixOp } from './fixOps';
import { startRun } from './runState';
import { useDq } from './store';
import { Badge } from './ui';

const parse = (json: string): Record<string, unknown> => { try { return JSON.parse(json) as Record<string, unknown>; } catch { return {}; } };

/** Fix one or several quarantined records of ONE dataset: pick the column and what to do, see the result, queue it. */
export function FixDrawer({ records, suggestions, onQueued }: { records: QuarantineRow[]; suggestions: Record<string, Suggestion> | null; onQueued: () => void }) {
  const d = useDq();
  const first = records[0];
  const ds = d.datasets.find((x) => x.dataset_id === first?.dataset_id);
  const pk = (ds?.primary_key ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const pii = (ds?.pii_columns ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const recs = records.map((q) => ({ q, rec: parse(q.record_json) }));
  const columns = Object.keys(recs[0]?.rec ?? {}).filter((c) => !pk.includes(c));
  const ruleCols = (d.rules.find((r) => r.rule_id === first?.rule_id)?.column_name ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const ruleCol = ruleCols[0] ?? '';
  const [column, setColumn] = useState(columns.includes(ruleCol) ? ruleCol : columns[0] ?? '');
  const [op, setOp] = useState<FixOp>('set');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const hashed = pii.includes(column);
  const one = records.length === 1 ? suggestions?.[`${first.dataset_id}|${first.rule_id}|${first.record_key}`] : undefined;
  const prevValue = one && one.previousValue && ['source_issue', 'changed_in_transformation', 'source_issue_and_changed'].includes(one.verdict) ? one.previousValue : '';
  const blocked = records.some((q) => q.dataset_id !== first.dataset_id) ? 'Select records of one dataset to fix them together.'
    : !pk.length ? `${first.dataset_id} has no primary key, so a record cannot be located.`
      : records.some((q) => !q.record_key) ? 'A record with an empty key cannot be fixed here.'
        : ruleCols.length > 0 && ruleCols.every((c) => pk.includes(c)) ? `This rule checks the primary key (${ruleCols.join(', ')}). A duplicated or missing key cannot be fixed record by record: remove the duplicate rows or load the missing key at the source, then re-run the checks.` : '';
  const next = (cur: unknown) => applyOp(op, cur, value);
  const valid = !blocked && !!column && !(op === 'set' && value === '') && !(hashed && !['set', 'null'].includes(op));

  const queue = async () => {
    setBusy(true); setErr('');
    try {
      const r = await saveFixes(records.map((q) => ({ datasetId: q.dataset_id, ruleId: q.rule_id, recordKey: q.record_key, column, op, value: op === 'set' ? value : undefined })));
      if (!r.ok) { setErr(r.message); setBusy(false); return; }
      d.closeDrawer(); d.toast(r.message, 6000); onQueued();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <>
      <header><h2>Fix {records.length === 1 ? (first.record_key || '(empty key)') : `${records.length} records`}</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        <div className="facts" style={{ marginBottom: 12 }}><span>Dataset</span><b>{first.dataset_id}</b><span>Rule</span><b>{first.rule_id}</b><span>Why it failed</span><b>{first.failure_reason}</b></div>
        {blocked ? <div role="alert" className="cc-msg bad">✕ {blocked}</div> : <>
          <div className="field"><label>Column to change</label>
            <select value={column} onChange={(e) => setColumn(e.target.value)}>{columns.map((c) => <option key={c}>{c}</option>)}</select>
            <div className="hint">The primary key ({pk.join(', ')}) finds the record and cannot be changed.{hashed ? ' This column holds personal data and is stored hashed here, so only “set” and “empty” make sense.' : ''}</div></div>
          <div className="field"><label>What to do</label>
            <div className="fix-ops">{FIX_OPS.map((o) => (
              <label key={o.op} className={`fix-op${op === o.op ? ' on' : ''}${hashed && !['set', 'null'].includes(o.op) ? ' off' : ''}`}>
                <input type="radio" name="fixop" checked={op === o.op} disabled={hashed && !['set', 'null'].includes(o.op)} onChange={() => setOp(o.op)} />
                <span><b>{o.label}</b><i>{o.help}</i></span></label>))}</div></div>
          {op === 'set' && <div className="field"><label>New value</label>
            <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus placeholder="the correct value" />
            {prevValue && <div className="hint">The previous stage has <b className="mono">{prevValue}</b> for this record. <button className="link" onClick={() => setValue(prevValue)}>Use it</button></div>}</div>}
          <div className="field"><label>Result {records.length > 5 ? `(first 5 of ${records.length})` : ''}</label>
            <table className="fix-prev"><thead><tr><th>Record</th><th>Now</th><th>After the fix</th></tr></thead>
              <tbody>{recs.slice(0, 5).map(({ q, rec }, i) => <tr key={`${q.record_key}#${i}`}><td className="mono">{q.record_key}</td>
                <td className="mono">{shown(rec[column] == null ? null : String(rec[column]))}</td><td className="mono"><b>{hashed && op !== 'set' && op !== 'null' ? '—' : shown(next(rec[column]))}</b></td></tr>)}</tbody></table></div>
          <div className="fix-note">This <b>queues</b> the fix. It is written into the table of <b>{first.dataset_id}</b> when you press <b>Apply fixes</b> at the top of this page, and you can undo it for {UNDO_DAYS} days after that. Re-run the checks to confirm.</div>
        </>}
        {err && <div role="alert" className="cc-msg bad">✕ {err}</div>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer}>Cancel</button><button className="btn pri" disabled={!valid || busy} onClick={() => void queue()}>{busy ? 'Queuing…' : `Queue fix for ${records.length} record${records.length === 1 ? '' : 's'}`}</button></footer>
    </>
  );
}

const STATUS_CLS: Record<string, string> = { Pending: 'In review', Applied: 'Fixed', Failed: 'Critical', Undo: 'In review', Undone: 'neutral', Cancelled: 'neutral' };

/** The fixes queued and applied: apply them, preview them, undo them. */
export function FixesCard({ fixes, onChange }: { fixes: FixRow[] | null; onChange: () => void }) {
  const d = useDq();
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState(false);
  if (!fixes) return null;
  const waiting = fixes.filter((f) => f.status === 'Pending' || f.status === 'Undo');
  const applied = fixes.filter((f) => f.status === 'Applied');
  const failed = fixes.filter((f) => f.status === 'Failed');
  if (!fixes.length) return null;
  const touched = [...new Set(fixes.filter((f) => f.status === 'Applied' || f.status === 'Undone').slice(0, 30).map((f) => f.datasetId))];

  const run = async (dry: boolean) => {
    setBusy(dry ? 'preview' : 'apply'); setConfirm(false); setMsg(dry ? 'Checking the waiting fixes against the tables…' : 'Writing the fixes into the tables…');
    try {
      const j = await runWithRetry(APPLY_FIXES, { dry_run: dry ? '1' : '0' }, (s) => setMsg(`${dry ? 'Preview' : 'Apply fixes'}: ${s}`));
      setMsg(j.status === 'Completed' ? (dry ? 'Preview done: each waiting fix now shows what would happen.' : 'Done. The results are in the list below.') : `The notebook ${j.status}${j.failureMessage ? `: ${j.failureMessage}` : ''}`);
    } catch (e) { setMsg(`Could not start: ${(e as Error).message}`); }
    setBusy(''); onChange();
  };
  const change = async (f: FixRow, action: 'cancel' | 'undo') => {
    try { const r = await changeFix(f.fixId, action); d.toast(r.message); onChange(); } catch (e) { d.toast(`Could not save: ${(e as Error).message}`); }
  };

  return (
    <div className="card fixcard">
      <div className="fixhead">
        <div><b>Fixes</b> <span className="muted">· {waiting.length} waiting · {applied.length} applied{failed.length ? ` · ${failed.length} failed` : ''}</span></div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Hide list' : 'Show list'}</button>
          <button className="btn sm" disabled={!waiting.length || !!busy} onClick={() => void run(true)}>Check first</button>
          <button className="btn sm pri" disabled={!waiting.length || !!busy} onClick={() => setConfirm(true)}>Apply {waiting.length ? `${waiting.length} ` : ''}fix{waiting.length === 1 ? '' : 'es'}</button>
        </div>
      </div>
      {msg && <div className="banner" role="status" style={{ marginTop: 8 }}>{busy && <span className="spin" aria-hidden />} {msg}</div>}
      {!busy && touched.length > 0 && applied.length > 0 && <div className="banner" style={{ marginTop: 8 }}>Fixes were written to {touched.length} dataset{touched.length === 1 ? '' : 's'}. <button className="link" onClick={() => { d.go('run'); void startRun(touched, `Re-checking ${touched.join(', ')}`, '', d.reload); }}>Re-run the checks now</button> to confirm the records pass.</div>}
      {open && <table style={{ marginTop: 8 }}><thead><tr><th>When</th><th>Record</th><th>Column</th><th>Change</th><th>Status</th><th>Detail</th><th /></tr></thead>
        <tbody>{fixes.slice(0, 40).map((f) => (
          <tr key={f.fixId}><td className="nowrap">{new Date(f.requestedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}<div className="muted" style={{ fontSize: 11 }}>{f.requestedBy.split('@')[0]}</div></td>
            <td className="mono"><b>{f.recordKey}</b><div className="muted" style={{ fontSize: 11 }}>{f.datasetId}</div></td><td className="mono">{f.column}</td>
            <td>{f.status === 'Applied' || f.status === 'Undone' ? <span className="mono">{shown(f.oldValue)} → {shown(f.appliedValue)}</span> : fixText(f.op, f.newValue)}</td>
            <td><Badge cls={STATUS_CLS[f.status] ?? 'neutral'}>{f.status === 'Undo' ? 'Undo waiting' : f.status}</Badge></td>
            <td className="muted" style={{ fontSize: 12, maxWidth: 260 }}>{f.message}</td>
            <td className="fix-acts"><FixActions f={f} onChange={(a) => void change(f, a)} /></td></tr>))}</tbody></table>}
      {confirm && (
        <div className="modal-scrim" onClick={() => setConfirm(false)}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2>Write {waiting.length} change{waiting.length === 1 ? '' : 's'} into the tables?</h2>
            <p style={{ marginTop: 0 }}>This <b>changes the data</b> in: {[...new Set(waiting.map((f) => f.datasetId))].map((x) => <b key={x} className="mono"> {x}</b>)}.</p>
            <ul className="muted" style={{ fontSize: 13, paddingLeft: 18 }}>
              <li>Each change updates one record, found by its primary key. A key that matches more than one row is skipped.</li>
              <li>The old values are kept, so every applied fix has an <b>Undo</b> for {UNDO_DAYS} days after it is applied.</li>
              <li>Press <b>Check first</b> to see what each fix would do without writing anything.</li>
            </ul>
            <div className="modal-actions"><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><button className="btn pri" onClick={() => void run(false)}>Apply fixes</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

const day = (d: Date) => d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * The buttons of one fix: Cancel while it waits, then Undo. Undo works for UNDO_DAYS after the
 * fix is applied; before that (still waiting) and after that it is shown greyed out, with the reason.
 */
function FixActions({ f, onChange }: { f: FixRow; onChange: (action: 'cancel' | 'undo') => void }) {
  if (f.status === 'Pending') {
    return <>
      <button className="btn sm" onClick={() => onChange('cancel')}>Cancel</button>
      <button className="btn sm" disabled title="Undo is available once the fix is applied">Undo</button>
    </>;
  }
  if (f.status === 'Undo') {
    return <button className="btn sm" title="Keep the fixed value and drop the undo request" onClick={() => onChange('cancel')}>Cancel undo</button>;
  }
  if (f.status !== 'Applied') return null;
  const w = undoWindow(f.appliedAt);
  return w.open
    ? <span className="fix-undo">
        <button className="btn sm" title={`Restore the old value (${shown(f.oldValue)}). Possible until ${w.until ? day(w.until) : ''}.`} onClick={() => onChange('undo')}>Undo</button>
        <span className="muted">{w.daysLeft === 1 ? 'last day' : `${w.daysLeft} days left`}</span>
      </span>
    : <span className="fix-undo">
        <button className="btn sm" disabled title={`Undo is possible only within ${UNDO_DAYS} days of applying a fix.`}>Undo</button>
        <span className="muted">{w.until ? `ended ${day(w.until)}` : 'not available'}</span>
      </span>;
}

/** The fixes list, kept fresh: read once and again after every change. */
export function useFixes() {
  const [fixes, setFixes] = useState<FixRow[] | null>(null);
  const reload = useCallback(() => { listFixes().then(setFixes).catch(() => setFixes([])); }, []);
  useEffect(() => { reload(); }, [reload]);
  return { fixes, reload };
}
