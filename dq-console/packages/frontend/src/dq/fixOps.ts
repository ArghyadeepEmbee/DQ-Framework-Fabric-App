// The fixes a user can queue on a quarantined record. These mirror what nb_dq_apply_fixes does in Spark, so the preview matches the result.
export type FixOp = 'set' | 'upper' | 'lower' | 'title' | 'trim' | 'null';
export const FIX_OPS: { op: FixOp; label: string; help: string }[] = [
  { op: 'set', label: 'Set to a value', help: 'Replace the value with one you type.' },
  { op: 'upper', label: 'UPPER CASE', help: 'For codes written in mixed case.' },
  { op: 'lower', label: 'lower case', help: 'For e-mail addresses and similar.' },
  { op: 'title', label: 'Title Case', help: 'For names: first letter of each word.' },
  { op: 'trim', label: 'Trim spaces', help: 'Remove spaces at the start and end.' },
  { op: 'null', label: 'Make it empty', help: 'Clear a wrong value (the column must allow empty).' },
];

/** The new value for a current value (null = empty), the way the notebook computes it. */
export function applyOp(op: FixOp, current: unknown, value = ''): string | null {
  const c = current === null || current === undefined ? null : String(current);
  switch (op) {
    case 'set': return value;
    case 'null': return null;
    case 'upper': return c === null ? null : c.toUpperCase();
    case 'lower': return c === null ? null : c.toLowerCase();
    case 'trim': return c === null ? null : c.trim();
    case 'title': return c === null ? null : c.toLowerCase().replace(/(^|\s)(\S)/g, (_m, sp: string, ch: string) => sp + ch.toUpperCase());
  }
}

/** One line describing a queued fix. */
export function fixText(op: string, value: string): string {
  return op === 'set' ? `set to "${value.length > 40 ? `${value.slice(0, 39)}…` : value}"` : FIX_OPS.find((x) => x.op === op)?.label.toLowerCase() ?? op;
}

/** How long after a fix is applied it can still be undone. Keep in step with FIX_UNDO_DAYS in the functions' changeFix. */
export const UNDO_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Whether an applied fix can still be undone, and until when. `until` is empty when the fix
 * has no apply time (never applied). The server checks the same window, so this only drives the button.
 */
export function undoWindow(appliedAt: string, now = Date.now()): { open: boolean; until: Date | null; daysLeft: number } {
  const t = appliedAt ? Date.parse(appliedAt) : NaN;
  if (Number.isNaN(t)) return { open: false, until: null, daysLeft: 0 };
  const until = new Date(t + UNDO_DAYS * DAY_MS);
  const left = until.getTime() - now;
  return { open: left > 0, until, daysLeft: left > 0 ? Math.ceil(left / DAY_MS) : 0 };
}

export const shown =(v: string | null | undefined) => (v === null || v === undefined || v === '' ? '(empty)' : v.length > 60 ? `${v.slice(0, 59)}…` : v);
