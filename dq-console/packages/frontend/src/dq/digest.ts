// The owner digest: per person, the datasets they own or engineer that need attention. The notebook nb_dq_owner_digest sends
// the same thing by e-mail; this is the app's preview of it. Pure.
import type { Anomaly } from './trends';

export type DigestDs = { dataset_id: string; owner_email: string };
export type DigestSetting = { datasetId: string; dataOwner: string; dataEngineer1: string; dataEngineer2: string };
export type DigestEval = { score: number | null; status: string; failing: number; critical: number };
export type DigestItem = { dataset_id: string; score: number | null; status: string; failing: number; critical: number; notes: string[] };
export type Digest = { email: string; items: DigestItem[] };

export function buildDigest(datasets: DigestDs[], settings: DigestSetting[], evalOf: (id: string) => DigestEval, anomaliesOf: (id: string) => Anomaly[]): Digest[] {
  const per = new Map<string, DigestItem[]>();
  for (const ds of datasets) {
    const e = evalOf(ds.dataset_id);
    if (e.score === null) continue;                                   // never checked: nothing to report yet
    const notes = anomaliesOf(ds.dataset_id).map((a) => a.title);
    if (!e.failing && !notes.length) continue;
    const s = settings.find((x) => x.datasetId === ds.dataset_id);
    const rcpt = [...new Set([s?.dataOwner || ds.owner_email, s?.dataEngineer1, s?.dataEngineer2].map((x) => (x ?? '').trim().toLowerCase()).filter((x) => x.includes('@')))];
    const item = { dataset_id: ds.dataset_id, score: e.score, status: e.status, failing: e.failing, critical: e.critical, notes };
    for (const r of rcpt) per.set(r, [...(per.get(r) ?? []), item]);
  }
  return [...per].map(([email, items]) => ({ email, items: items.sort((a, b) => b.critical - a.critical || (a.score ?? 0) - (b.score ?? 0)) }))
    .sort((a, b) => a.email.localeCompare(b.email));
}
