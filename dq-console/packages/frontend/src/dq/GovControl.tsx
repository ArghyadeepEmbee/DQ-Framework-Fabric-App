import { useEffect, useMemo, useState } from 'react';
import {
  createTags, deleteItem, deleteTag, itemDependents, listTags, listTenantSettings, saveItemPolicy, setItemTags, updateTenantSetting,
  type GovRun, type GovSummary, type GovTag, type ItemPolicy, type TenantSettings,
} from './api';
import { CLEANUP_LABEL, COMPANIONS, cleanupCandidates, effectiveAllowed, typeLabel, wsName, wsUrl, type CleanupReason } from './govInsights';
import { useDq } from './store';
import { Badge } from './ui';

type Item = GovSummary['items'][number];
const DELETE_NOTE: Record<string, string> = {
  SemanticModel: 'Reports built on this model stop working.',
  Lakehouse: 'All its tables and files are deleted, together with its SQL analytics endpoint.',
  Warehouse: 'All its tables and data are deleted.',
  DataPipeline: 'Its schedules stop.', Notebook: 'Pipelines that run this notebook will fail.',
};

/** Typed-name confirmation before an item is deleted (cannot be undone). Shows what depends on it. */
export function DeleteDialog({ data, item, onClose, onDeleted }: { data: GovSummary; item: Item; onClose: () => void; onDeleted: () => void }) {
  const d = useDq();
  const [typed, setTyped] = useState('');
  const [deps, setDeps] = useState<{ dependents: { name: string; type: string }[]; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    itemDependents(item.workspaceId, item.id, item.type).then((x) => { if (live) setDeps(x); }).catch(() => { if (live) setDeps({ dependents: [], note: '' }); });
    return () => { live = false; };
  }, [item]);
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await deleteItem(item.workspaceId, item.id, typed.trim());
      if (r.ok) { d.toast(r.message); onDeleted(); } else setErr(r.message);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="modal-scrim" onClick={() => !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="del-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="del-title">Delete {item.name}?</h2>
        <div className="facts" style={{ marginBottom: 12 }}>
          <span>Type</span><b>{typeLabel(item.type)}</b><span>Workspace</span><b>{wsName(data, item.workspaceId)}</b>
        </div>
        <div className="banner bad">This cannot be undone from the app. {DELETE_NOTE[item.type] ?? ''}</div>
        {!deps && <p className="muted">Checking what uses this item…</p>}
        {deps && deps.dependents.length > 0 && <div className="banner">Used by {deps.dependents.length}: {deps.dependents.map((x) => `${x.name} (${typeLabel(x.type)})`).join(', ')}</div>}
        {deps?.note && <p className="muted" style={{ fontSize: 12.5 }}>{deps.note}</p>}
        <div className="field"><label htmlFor="del-name">Type <b>{item.name}</b> to confirm</label>
          <input id="del-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></div>
        {err && <div className="banner bad">{err}</div>}
        <div className="modal-actions">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn pri danger-fill" disabled={typed.trim() !== item.name || busy} onClick={() => void go()}>{busy ? 'Deleting…' : 'Delete item'}</button>
        </div>
      </div>
    </div>
  );
}

/** Items that look unused or broken (never run, idle, always failing, stale, not allowed by policy) with a delete action. */
export function CleanupCard({ data, runs, policies, onChanged }: { data: GovSummary; runs: GovRun[] | null; policies: ItemPolicy[]; onChanged: () => void }) {
  const [f, setF] = useState<CleanupReason | 'all'>('all');
  const [del, setDel] = useState<Item | null>(null);
  const [all, setAll] = useState(false);
  const [now] = useState(() => Date.now());
  const list = useMemo(() => cleanupCandidates(data, runs ?? [], policies, now), [data, runs, policies, now]);
  const roleOf = useMemo(() => new Map(data.workspaces.map((w) => [w.id, w.role])), [data]);
  const counts = (Object.keys(CLEANUP_LABEL) as CleanupReason[]).map((k) => ({ k, n: list.filter((x) => x.reasons.includes(k)).length })).filter((x) => x.n);
  const rows = list.filter((x) => f === 'all' || x.reasons.includes(f)).sort((a, b) => b.reasons.length - a.reasons.length || a.item.name.localeCompare(b.item.name));
  const shown = all ? rows : rows.slice(0, 25);
  return (
    <div className="card" style={{ padding: 0, marginTop: 16 }} id="gov-cleanup">
      <div className="gov-cardhead"><div><h3>Cleanup</h3><span className="muted" style={{ fontSize: 12.5 }}>items that look unused or broken · check before deleting{!runs ? ' · reading run history…' : ''}</span></div>
        <div className="gov-chips">
          <button className={`chip ${f === 'all' ? 'on' : ''}`} onClick={() => setF('all')}>All {list.length}</button>
          {counts.map((c) => <button key={c.k} className={`chip ${f === c.k ? 'on' : ''}`} onClick={() => setF(c.k)}>{CLEANUP_LABEL[c.k]} {c.n}</button>)}
        </div>
      </div>
      <table><thead><tr><th>Item</th><th>Type</th><th>Workspace</th><th>Why</th><th /></tr></thead><tbody>
        {shown.map(({ item, reasons }) => {
          const canDelete = ['Admin', 'Member', 'Contributor'].includes(roleOf.get(item.workspaceId) ?? '');
          return <tr key={item.id}>
            <td><b>{item.name}</b></td><td style={{ whiteSpace: 'nowrap' }}>{typeLabel(item.type)}</td>
            <td><a className="link" href={wsUrl(item.workspaceId)} target="_blank" rel="noreferrer">{wsName(data, item.workspaceId)}</a></td>
            <td>{reasons.map((r) => <Badge key={r} cls={r === 'policy' || r === 'failing' ? 'Failed' : 'neutral'}>{CLEANUP_LABEL[r]}</Badge>)}</td>
            <td style={{ textAlign: 'right' }}>{canDelete ? <button className="btn sm danger" onClick={() => setDel(item)}>Delete</button> : <span className="muted" style={{ fontSize: 12 }}>Viewer</span>}</td>
          </tr>;
        })}
        {!shown.length && <tr><td colSpan={5} className="empty">{runs ? 'Nothing to clean up.' : 'Reading run history…'}</td></tr>}
      </tbody></table>
      {rows.length > 25 && <div style={{ padding: '10px 18px' }}><button className="btn sm" onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button></div>}
      {del && <DeleteDialog data={data} item={del} onClose={() => setDel(null)} onDeleted={() => { setDel(null); onChanged(); }} />}
    </div>
  );
}

/** Workspace drawer tab: which item types may exist in the workspace; items of other types are flagged. */
export function PolicyTab({ data, wsId, myRole, policy, onSaved }: { data: GovSummary; wsId: string; myRole: string; policy: ItemPolicy | undefined; onSaved: (types: string[]) => void }) {
  const d = useDq();
  const items = data.items.filter((i) => i.workspaceId === wsId);
  const known = useMemo(() => [...new Set(data.items.map((i) => i.type))].sort((a, b) => typeLabel(a).localeCompare(typeLabel(b))), [data]);
  const [sel, setSel] = useState<string[]>(() => policy?.allowedTypes ?? [...new Set(items.map((i) => i.type))]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const can = myRole === 'Admin' || myRole === 'Member';
  const allowed = effectiveAllowed(sel);
  const breaking = items.filter((i) => !allowed.has(i.type));
  const save = async (types: string[]) => {
    setBusy(true); setErr('');
    try { const r = await saveItemPolicy(wsId, types); if (r.ok) { d.toast(r.message); onSaved(types); } else setErr(r.message); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return <>
    <p className="muted" style={{ marginTop: 0 }}>
      {policy ? <>Policy set by {policy.updatedBy} · {policy.allowedTypes.length} types allowed. </> : <>No policy yet: every item type is allowed. </>}
      Items of other types are flagged under Governance → Cleanup. Fabric itself does not block their creation; to block creation for the whole organisation, a Fabric administrator uses the tenant settings below the page.</p>
    {err && <div className="banner bad">{err}</div>}
    {!can && <div className="banner">Only Admins and Members of the workspace can change its item policy (you are {myRole || 'not listed'}).</div>}
    <div className="gov-typegrid">
      {known.map((t) => {
        const n = items.filter((i) => i.type === t).length;
        const auto = !sel.includes(t) && allowed.has(t);
        return <label key={t} className={auto ? 'auto' : ''} title={auto ? `Allowed because it is created with ${Object.keys(COMPANIONS).filter((k) => sel.includes(k) && COMPANIONS[k].includes(t)).map(typeLabel).join(', ')}` : ''}>
          <input type="checkbox" disabled={!can || busy} checked={sel.includes(t) || auto} onChange={() => setSel(sel.includes(t) ? sel.filter((x) => x !== t) : [...sel, t])} />
          <span>{typeLabel(t)}</span>{n > 0 && <span className="muted">{n}</span>}</label>;
      })}
    </div>
    <p style={{ fontSize: 13 }}>{breaking.length ? <span style={{ color: 'var(--bad)' }}>{breaking.length} item{breaking.length === 1 ? '' : 's'} here would break this policy: {breaking.slice(0, 6).map((i) => i.name).join(', ')}{breaking.length > 6 ? '…' : ''}</span>
      : <span className="muted">All {items.length} items in this workspace fit this policy.</span>}</p>
    {can && <div style={{ display: 'flex', gap: 8 }}>
      <button className="btn pri sm" disabled={busy || !sel.length} onClick={() => void save(sel)}>{busy ? 'Saving…' : 'Save policy'}</button>
      {policy && <button className="btn sm" disabled={busy} onClick={() => { if (window.confirm('Remove the item policy? Every item type will be allowed again.')) void save([]); }}>Remove policy</button>}
    </div>}
  </>;
}

// ---------------------------------------------------------------- tags and endorsement
export type Endorsement = { id: string; endorsement: string; certifiedBy: string };
/** Where Fabric lets you set an item's endorsement (there is no API for it). */
function endorseUrl(item: { id: string; type: string; workspaceId: string }) {
  if (item.type === 'SemanticModel') return `https://app.powerbi.com/groups/${item.workspaceId}/settings/datasets/${item.id}`;
  if (item.type === 'Report') return `https://app.powerbi.com/groups/${item.workspaceId}/settings/reports/${item.id}`;
  return wsUrl(item.workspaceId);
}

export function TagChips({ tags }: { tags: { id: string; name: string }[] }) {
  if (!tags.length) return null;
  return <span className="gov-tags">{tags.map((t) => <span key={t.id} className="gov-tag">{t.name}</span>)}</span>;
}

/** Item panel: its tags (apply / remove) and its endorsement (read from the admin scan; set in Fabric). */
export function ItemTagsAndEndorsement({ item, canEdit, endorsed, isAdminView, onChanged }: {
  item: Item; canEdit: boolean; endorsed: Endorsement | undefined; isAdminView: boolean; onChanged: (tags: { id: string; name: string }[]) => void;
}) {
  const d = useDq();
  const [catalogue, setCatalogue] = useState<GovTag[] | null>(null);
  const [cur, setCur] = useState(item.tags);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    listTags().then((x) => { if (live) setCatalogue(x); }).catch(() => { if (live) setCatalogue([]); });
    return () => { live = false; };
  }, []);
  const change = async (add: string[], remove: string[]) => {
    setBusy(true); setErr('');
    try {
      const r = await setItemTags(item.workspaceId, item.id, add, remove);
      if (r.ok) {
        const next = [...cur.filter((t) => !remove.includes(t.id)), ...add.map((id) => ({ id, name: catalogue?.find((c) => c.id === id)?.name ?? id }))];
        setCur(next); setPick(''); onChanged(next); d.toast(r.message);
      } else setErr(r.message);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const free = (catalogue ?? []).filter((c) => !cur.some((t) => t.id === c.id));
  return (
    <div style={{ marginTop: 18 }}>
      <h4 style={{ margin: '0 0 6px' }}>Tags</h4>
      {err && <div className="banner bad">{err}</div>}
      <div className="gov-tags" style={{ marginBottom: 8 }}>
        {cur.map((t) => <span key={t.id} className="gov-tag">{t.name}{canEdit && <button aria-label={`Remove tag ${t.name}`} disabled={busy} onClick={() => void change([], [t.id])}>×</button>}</span>)}
        {!cur.length && <span className="muted" style={{ fontSize: 12.5 }}>No tags.</span>}
      </div>
      {canEdit && (catalogue === null ? <p className="muted">Reading tags…</p> : catalogue.length === 0
        ? <p className="muted" style={{ fontSize: 12.5 }}>No tags exist yet. A Fabric administrator creates them under Governance → Tags.</p>
        : <div className="gov-addrow">
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Tag to apply" disabled={cur.length >= 10}><option value="">{cur.length >= 10 ? 'At most 10 tags per item' : 'Choose a tag…'}</option>{free.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <button className="btn pri sm" disabled={!pick || busy} onClick={() => void change([pick], [])}>{busy ? 'Saving…' : 'Apply tag'}</button></div>)}
      {!canEdit && <p className="muted" style={{ fontSize: 12.5 }}>Viewers cannot change tags.</p>}

      <h4 style={{ margin: '16px 0 6px' }}>Endorsement</h4>
      <p style={{ margin: '0 0 8px' }}>
        {endorsed ? <><Badge cls={endorsed.endorsement === 'Certified' ? 'Passed' : endorsed.endorsement === 'MasterData' ? 'Info' : 'neutral'}>{endorsed.endorsement === 'MasterData' ? 'Master data' : endorsed.endorsement}</Badge>
          {endorsed.certifiedBy && <span className="muted" style={{ fontSize: 12.5 }}> by {endorsed.certifiedBy}</span>}</>
          : isAdminView ? <span className="muted">Not endorsed.</span> : <span className="muted" style={{ fontSize: 12.5 }}>Endorsement is visible here to Fabric administrators (tenant scan).</span>}</p>
      <a className="btn sm" href={endorseUrl(item)} target="_blank" rel="noreferrer">Set endorsement in Fabric ↗</a>
      <div className="hint" style={{ marginTop: 6 }}>Fabric has no API to promote or certify, so this opens the item's settings → Endorsement. Promote needs edit rights; Certify and Master data need approval from your Fabric administrator.</div>
    </div>
  );
}

/** Applies or removes one tag on several selected items. */
export function BulkTagBar({ items, onDone, onClear }: { items: Item[]; onDone: (changed: Map<string, { id: string; name: string }[]>) => void; onClear: () => void }) {
  const d = useDq();
  const [catalogue, setCatalogue] = useState<GovTag[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    listTags().then((x) => { if (live) setCatalogue(x); }).catch(() => { if (live) setCatalogue([]); });
    return () => { live = false; };
  }, []);
  const run = async (apply: boolean) => {
    const tag = catalogue?.find((t) => t.id === pick);
    if (!tag) return;
    setBusy(true);
    const changed = new Map<string, { id: string; name: string }[]>();
    const failed: string[] = [];
    for (const i of items) {
      const has = i.tags.some((t) => t.id === tag.id);
      if (apply === has) continue;
      try {
        const r = await setItemTags(i.workspaceId, i.id, apply ? [tag.id] : [], apply ? [] : [tag.id]);
        if (r.ok) changed.set(i.id, apply ? [...i.tags, { id: tag.id, name: tag.name }] : i.tags.filter((t) => t.id !== tag.id));
        else failed.push(`${i.name}: ${r.message}`);
      } catch (e) { failed.push(`${i.name}: ${(e as Error).message}`); }
    }
    setBusy(false);
    d.toast(`${apply ? 'Applied' : 'Removed'} "${tag.name}" on ${changed.size} item${changed.size === 1 ? '' : 's'}${failed.length ? ` · ${failed.length} failed: ${failed[0]}` : ''}`, failed.length ? 8000 : undefined);
    onDone(changed);
  };
  return (
    <div className="gov-bulk">
      <b>{items.length} selected</b>
      {catalogue === null ? <span className="muted">Reading tags…</span> : !catalogue.length ? <span className="muted">No tags exist yet (a Fabric administrator creates them).</span> : <>
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Tag"><option value="">Choose a tag…</option>{catalogue.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <button className="btn pri sm" disabled={!pick || busy} onClick={() => void run(true)}>{busy ? 'Working…' : 'Apply tag'}</button>
        <button className="btn sm" disabled={!pick || busy} onClick={() => void run(false)}>Remove tag</button></>}
      <span style={{ flex: 1 }} />
      <button className="btn sm" onClick={onClear} disabled={busy}>Clear selection</button>
    </div>
  );
}

/** Tag catalogue: how often each tag is used; Fabric administrators create and delete tags here. */
export function TagsCard({ data, endorsed, isAdminView }: { data: GovSummary; endorsed: Endorsement[]; isAdminView: boolean }) {
  const d = useDq();
  const [tags, setTags] = useState<GovTag[] | null>(null);
  const [key, setKey] = useState(0);
  const [names, setNames] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    listTags().then((x) => { if (live) setTags(x); }).catch((e) => { if (live) { setTags([]); setErr((e as Error).message); } });
    return () => { live = false; };
  }, [key]);
  const used = useMemo(() => { const m = new Map<string, number>(); for (const i of data.items) for (const t of i.tags) m.set(t.id, (m.get(t.id) ?? 0) + 1); return m; }, [data]);
  const tagged = data.items.filter((i) => i.tags.length).length;
  const mineIds = new Set(data.items.map((i) => i.id));
  const endorsedHere = endorsed.filter((e) => mineIds.has(e.id));
  const create = async () => {
    setBusy('create'); setErr('');
    try { const r = await createTags(names.split(',').map((x) => x.trim()).filter(Boolean)); if (r.ok) { d.toast(r.message); setNames(''); setKey((k) => k + 1); } else setErr(r.message); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  const remove = async (t: GovTag) => {
    if (!window.confirm(`Delete the tag "${t.name}"? It is removed from all ${used.get(t.id) ?? 0} item(s) you can see, and from any other items in the organisation.`)) return;
    setBusy(t.id); setErr('');
    try { const r = await deleteTag(t.id, t.name); if (r.ok) { d.toast(r.message); setKey((k) => k + 1); } else setErr(r.message); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(''); }
  };
  return (
    <div className="card" style={{ padding: 0, marginTop: 16 }} id="gov-tags">
      <div className="gov-cardhead"><div><h3>Tags and endorsement</h3>
        <span className="muted" style={{ fontSize: 12.5 }}>{tagged} of {data.items.length} items tagged ({data.items.length ? Math.round((tagged / data.items.length) * 100) : 0}%)
          {isAdminView ? ` · ${endorsedHere.length} of your items endorsed` : ''} · apply tags to an item from its workspace panel</span></div></div>
      <div style={{ padding: '0 18px 12px' }}>
        {err && <div className="banner bad">{err}</div>}
        <div className="gov-addrow">
          <input placeholder="New tags, comma separated (e.g. Finance, Certified source, PII)" value={names} onChange={(e) => setNames(e.target.value)} aria-label="New tag names" />
          <button className="btn pri sm" disabled={!names.trim() || !!busy} onClick={() => void create()}>{busy === 'create' ? 'Creating…' : 'Create tags'}</button>
          <span className="hint">Creating and deleting tags needs a Fabric administrator; anyone who can edit an item can apply them.</span>
        </div>
      </div>
      <table><thead><tr><th>Tag</th><th>Scope</th><th className="num">Items you can see</th><th /></tr></thead><tbody>
        {(tags ?? []).map((t) => <tr key={t.id}><td><span className="gov-tag">{t.name}</span></td><td>{t.scope}</td><td className="num">{used.get(t.id) ?? 0}</td>
          <td style={{ textAlign: 'right' }}><button className="btn sm danger" disabled={!!busy} onClick={() => void remove(t)}>{busy === t.id ? 'Deleting…' : 'Delete'}</button></td></tr>)}
        {tags && !tags.length && <tr><td colSpan={4} className="empty">No tags defined in your organisation yet.</td></tr>}
        {!tags && <tr><td colSpan={4} className="empty">Reading tags…</td></tr>}
      </tbody></table>
    </div>
  );
}

/** Fabric tenant settings that control who may create which items (Fabric administrators only). */
export function TenantSettingsCard() {
  const d = useDq();
  const [st, setSt] = useState<{ data: TenantSettings | null; err: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    if (st) return;
    let live = true;
    listTenantSettings().then((x) => { if (live) setSt({ data: x, err: '' }); }).catch((e) => { if (live) setSt({ data: null, err: (e as Error).message }); });
    return () => { live = false; };
  }, [st]);
  const flip = async (name: string, title: string, on: boolean) => {
    if (!window.confirm(`Turn ${on ? 'ON' : 'OFF'} "${title}" for the whole organisation?\n\nThis changes the Fabric tenant setting for everyone (security groups already set on it are kept).`)) return;
    setBusy(name);
    try { const r = await updateTenantSetting(name, on); d.toast(r.message); if (r.ok) setSt(null); }
    catch (e) { d.toast((e as Error).message); } finally { setBusy(''); }
  };
  const a = st?.data;
  const rows = (a?.settings ?? []).filter((s) => !q || `${s.title} ${s.group}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="card" style={{ padding: 0, marginTop: 16 }}>
      <div className="gov-cardhead"><div><h3>Who can create items <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}>· Fabric tenant settings · administrators</span></h3></div>
        {a?.isAdmin && <input type="search" placeholder="Filter settings" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter tenant settings" />}</div>
      <div style={{ padding: '0 18px 16px' }}>
        {!st && <p className="muted">Checking for Fabric administrator access…</p>}
        {st?.err && <p className="muted">{st.err}</p>}
        {a && !a.isAdmin && <p className="muted" style={{ margin: 0 }}>{a.reason} When a Fabric administrator opens this page, the creation settings (for example "Users can create Fabric items") appear here with on/off switches. Workspace item policies above work for everyone.</p>}
      </div>
      {a?.isAdmin && <table><thead><tr><th>Setting</th><th>Group</th><th>Applies to</th><th>On</th></tr></thead><tbody>
        {rows.map((s) => <tr key={s.name}>
          <td><b>{s.title}</b></td><td className="muted" style={{ fontSize: 12.5 }}>{s.group}</td>
          <td style={{ fontSize: 12.5 }}>{s.enabled ? (s.groups.length ? `Only ${s.groups.join(', ')}` : 'Everyone') : '—'}{s.excluded.length ? ` except ${s.excluded.join(', ')}` : ''}</td>
          <td><button className={`switch ${s.enabled ? 'on' : ''}`} role="switch" aria-checked={s.enabled} aria-label={s.title} disabled={!!busy} onClick={() => void flip(s.name, s.title, !s.enabled)} /></td>
        </tr>)}
        {!rows.length && <tr><td colSpan={4} className="empty">No matching settings.</td></tr>}
      </tbody></table>}
    </div>
  );
}
