import { useEffect, useState } from 'react';
import { getAppSettings, sendTestAlert, setAlertFlow, type AppSettings } from './api';
import { useDq } from './store';
import { ErrorCard, Loading } from './ui';

/** App settings (gear at the top right): the mail flow that sends the alert e-mails. */
export function AppSettingsPanel() {
  const d = useDq();
  const [s, setS] = useState<AppSettings | null>(null);
  const [err, setErr] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    let live = true;
    getAppSettings().then((x) => { if (live) setS(x); }).catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, []);

  const act = async (label: string, f: () => Promise<string>) => {
    setBusy(label); setNote('');
    try { setNote(await f()); } catch (e) { setNote(`Could not ${label.toLowerCase()}: ${(e as Error).message}`); }
    setBusy('');
  };

  return (
    <>
      <header><h2>Settings</h2><button className="x" onClick={d.closeDrawer}>×</button></header>
      <div className="body">
        {err && <ErrorCard error={`Could not read the settings: ${err}`} />}
        {!s && !err && <Loading what="settings" />}
        {s && <>
          <h3 className="set-h">Alert e-mails</h3>
          <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
            The data owner and data engineers of a dataset get an e-mail when its rules fail, a rule is edited, or a quarantined record is put in review,
            marked fixed or accepted; a person gets an e-mail when a record is assigned to them. The e-mails go out through a mail flow:{' '}
            {s.alertFlowSet ? <b>set ({s.alertFlowHost})</b> : <b style={{ color: 'var(--bad)' }}>not set, so no e-mails are sent yet</b>}.</p>
          <div className="field"><label>Mail flow URL (Power Automate "When an HTTP request is received")</label>
            <input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={s.alertFlowSet ? 'Paste a new URL to replace the saved one' : 'https://…'} disabled={!!busy} /></div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn pri" disabled={!url.trim() || !!busy}
              onClick={() => void act('Save mail flow', async () => { const r = await setAlertFlow(url.trim()); setS({ ...s, ...r }); setUrl(''); return 'Mail flow saved.'; })}>Save mail flow</button>
            <button className="btn" disabled={!s.alertFlowSet || !!busy}
              onClick={() => void act('Send test', async () => { const r = await sendTestAlert(); return r.result === 'sent' ? 'Test e-mail sent to you. Check your inbox.' : `Test e-mail ${r.result}.`; })}>Send test e-mail to me</button>
            {s.alertFlowSet && <button className="btn" disabled={!!busy}
              onClick={() => void act('Remove mail flow', async () => { const r = await setAlertFlow(''); setS({ ...s, ...r }); return 'Mail flow removed: alerts are no longer e-mailed.'; })}>Remove</button>}
          </div>
          <details className="howto"><summary>How to create the mail flow (5 minutes)</summary>
            <ol>
              <li>In Power Automate, create an <b>Instant cloud flow</b> with the trigger <b>When an HTTP request is received</b>. Set who can trigger it to <b>Anyone</b>.</li>
              <li>Request body JSON schema: <code className="mono">{'{"type":"object","properties":{"to":{"type":"string"},"subject":{"type":"string"},"html":{"type":"string"}}}'}</code></li>
              <li>Add <b>Office 365 Outlook → Send an email (V2)</b>: To = <code>to</code>, Subject = <code>subject</code>, Body = <code>html</code>. A shared mailbox account is best.</li>
              <li>Save, copy the trigger&apos;s HTTP URL, paste it above, then press <b>Send test e-mail to me</b>.</li>
            </ol></details>
          <p className="hint" style={{ marginTop: 14 }}>Every alert that is sent, fails or is skipped is recorded in the Audit log (area Alerts).</p>
        </>}
        {note && <div className="banner" role="status" style={{ marginTop: 14 }}>{note}</div>}
      </div>
      <footer><button className="btn" onClick={d.closeDrawer} disabled={!!busy}>Close</button></footer>
    </>
  );
}
