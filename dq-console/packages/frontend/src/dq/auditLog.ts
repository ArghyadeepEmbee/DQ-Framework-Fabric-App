// Audit log: user actions (dbo.audit_log, stamped by the server with the verified user) merged with what the background
// sync did with each saved edit (dq_config_log: Applied / Refused / Superseded), newest first.
import type { AuditEntry, ConfigLogRow } from './api';

export type AuditItem = {
  key: string; at: number; user: string; area: string; action: string; target: string; details: string; outcome: string; system: boolean;
};

export const SYNC_USER = 'System (config sync)';
const AREA_OF_SOURCE: Record<string, string> = { dataset_edit: 'Datasets', rule_edit: 'Rules', remediation_edit: 'Quarantine' };

export function fromAudit(r: AuditEntry): AuditItem {
  return { key: `a${r.id}`, at: Date.parse(r.at), user: r.user, area: r.area, action: r.action, target: r.target,
    details: r.details, outcome: r.outcome, system: false };
}

export function fromConfigLog(r: ConfigLogRow, i: number): AuditItem {
  const action = r.outcome === 'Applied' ? 'Change applied' : r.outcome === 'Refused' ? 'Change refused' : `Change ${r.outcome.toLowerCase()}`;
  return { key: `s${r.ts}-${i}`, at: r.ts, user: SYNC_USER, area: AREA_OF_SOURCE[r.source] ?? 'Other', action,
    target: r.item_key, details: r.message, outcome: r.outcome, system: true };
}

/** Both sources together, newest first, limited to entries since `sinceMs`. */
export function mergeAudit(audit: AuditEntry[], sync: ConfigLogRow[], sinceMs: number): AuditItem[] {
  return [...audit.map(fromAudit), ...sync.map(fromConfigLog)]
    .filter((x) => !Number.isNaN(x.at) && x.at >= sinceMs)
    .sort((a, b) => b.at - a.at);
}

export type AuditFilter = { area: string; user: string; text: string; system: boolean };
export function filterAudit(items: AuditItem[], f: AuditFilter): AuditItem[] {
  const q = f.text.trim().toLowerCase();
  return items.filter((x) => (f.system || !x.system)
    && (f.area === 'ALL' || x.area === f.area)
    && (f.user === 'ALL' || x.user === f.user)
    && (!q || `${x.action} ${x.target} ${x.details} ${x.user}`.toLowerCase().includes(q)));
}

/** CSV of the shown rows (UTC timestamps), for auditors. */
export function auditCsv(items: AuditItem[]): string {
  const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const head = ['time_utc', 'user', 'area', 'action', 'target', 'details', 'outcome'];
  return [head.join(','), ...items.map((x) => [new Date(x.at).toISOString(), x.user, x.area, x.action, x.target, x.details, x.outcome].map(cell).join(','))].join('\n');
}
