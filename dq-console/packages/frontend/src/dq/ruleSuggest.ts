// Rule suggestions from a table's profile: what the numbers say about each column, turned into ready-to-add rules.
// Pure: the wizard shows them and the user accepts or ignores each one.
import { CHECKS } from './catalog';
import { typeClass, type Assignment, type ColInfo } from './stdRules';

export type Suggested = {
  key: string;                       // column|check, unique per suggestion
  column: string;                    // '' = a rule on the whole table
  check: string;
  title: string;
  why: string;
  /** recommended = worth adding for almost every table; the rest are optional */
  recommended: boolean;
  /** the pick to add; `n` makes its temporary id unique */
  build: (n: number) => Assignment;
};
export type SuggestCtx = { pk: string[]; slaHours: number; existing: Set<string> };   // existing = "column|check_type" already picked

const FORMATS: { re: RegExp; check: string; pattern: string; label: string }[] = [
  { re: /e[-_]?mail/i, check: 'regex', pattern: '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$', label: 'an e-mail address' },
  { re: /(phone|mobile|msisdn|contact_?no)/i, check: 'regex', pattern: '^[6-9][0-9]{9}$', label: 'a 10-digit Indian mobile number' },
  { re: /(pin_?code|postal|zip)/i, check: 'regex', pattern: '^[0-9]{6}$', label: 'a 6-digit PIN code' },
  { re: /(^|_)pan(_|$)/i, check: 'regex', pattern: '^[A-Z]{5}[0-9]{4}[A-Z]$', label: 'a PAN (AAAAA9999A)' },
  { re: /aadhaar|aadhar/i, check: 'regex', pattern: '^[0-9]{12}$', label: 'a 12-digit Aadhaar number' },
  { re: /gstin/i, check: 'regex', pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$', label: 'a GSTIN' },
  { re: /ifsc/i, check: 'regex', pattern: '^[A-Z]{4}0[A-Z0-9]{6}$', label: 'an IFSC code' },
];
const FRESH_COLS = [/ingested_at/i, /(^|_)load_ts$/i, /(^|_)updated_(at|ts)$/i, /modified_(at|ts)$/i, /(^|_)created_(at|ts)$/i];
const PAIRS: { a: RegExp; b: RegExp; expr: (a: string, b: string) => string; text: (a: string, b: string) => string }[] = [
  { a: /order_date/i, b: /ship(ped)?_date/i, expr: (a, b) => `${b} >= ${a}`, text: (a, b) => `${b} on or after ${a}` },
  { a: /start_date/i, b: /end_date/i, expr: (a, b) => `${b} >= ${a}`, text: (a, b) => `${b} on or after ${a}` },
  { a: /(^|_)created_(date|at)/i, b: /(^|_)updated_(date|at)/i, expr: (a, b) => `${b} >= ${a}`, text: (a, b) => `${b} on or after ${a}` },
  { a: /net_amount/i, b: /gross_amount/i, expr: (a, b) => `${a} <= ${b}`, text: (a, b) => `${a} not above ${b}` },
];

function topValues(c: ColInfo): string[] {
  try {
    const v = JSON.parse(c.top_values || '[]') as unknown[];
    return v.map((x) => (Array.isArray(x) ? String(x[0]) : x && typeof x === 'object' ? String((x as { value?: unknown }).value ?? '') : String(x)))
      .filter((s) => s !== '' && s !== 'None' && s !== 'null');
  } catch { return []; }
}
const isNum = (t: string) => typeClass(t) === 'numeric';

export function suggestRules(cols: ColInfo[], ctx: SuggestCtx): Suggested[] {
  const out: Suggested[] = [];
  const rows = cols[0]?.row_count ?? 0;
  const mk = (column: string, check: string, name: string, why: string, recommended: boolean, values: Record<string, string>, over?: { severity?: string; threshold?: string }) => {
    if (ctx.existing.has(`${column}|${check}`) || out.some((s) => s.key === `${column}|${check}`)) return;
    const def = CHECKS[check];
    out.push({
      key: `${column}|${check}`, column, check, title: name, why, recommended,
      build: (n) => ({ std_rule_id: `CUSTOM-new-${n}`, column, values, severity: over?.severity ?? def.severity,
        custom: { name, check_type: check, threshold: over?.threshold ?? String(def.threshold) } }),
    });
  };

  for (const c of cols) {
    const col = c.column_name, isPk = ctx.pk.includes(col), cls = typeClass(c.data_type);
    if (isPk && rows) {
      mk(col, 'not_null', `${col} is never empty`, `Primary key: every row needs a value (${c.null_pct}% empty now).`, true, {}, { severity: 'Critical' });
      mk(col, 'unique', `${col} is unique`, `Primary key: ${c.distinct_count.toLocaleString()} distinct of ${rows.toLocaleString()} rows.`, true, {}, { severity: 'Critical' });
    } else if (rows >= 20 && c.null_pct === 0) {
      mk(col, 'not_null', `${col} is never empty`, `Empty in 0 of ${rows.toLocaleString()} rows, so a gap would be new.`, false, {}, { severity: 'Warning' });
    }
    if (cls === 'string') {
      const f = FORMATS.find((x) => x.re.test(col));
      if (f) mk(col, f.check, `${col} has the format of ${f.label}`, `The name looks like ${f.label}.`, true, { pattern: f.pattern }, { severity: 'Warning', threshold: '99' });
      const vals = topValues(c);
      if (!f && !isPk && rows >= 50 && c.distinct_count > 0 && c.distinct_count <= 12 && vals.length >= c.distinct_count)
        mk(col, 'allowed_values', `${col} only has the known values`, `Only ${c.distinct_count} different values: ${vals.slice(0, 6).join(', ')}${vals.length > 6 ? ', …' : ''}.`, true, { values: vals.join(', ') }, { severity: 'Warning', threshold: '99.5' });
    }
    if (isNum(c.data_type) && !isPk) {
      const lo = Number(c.min_value), hi = Number(c.max_value);
      if (c.min_value !== '' && Number.isFinite(lo) && lo >= 0) {
        const pct = /(pct|percent|discount|rate)/i.test(col) && Number.isFinite(hi) && hi <= 100;
        mk(col, 'range', pct ? `${col} between 0 and 100` : `${col} is not negative`, pct ? `Looks like a percentage (${lo} to ${hi}).` : `No negative value seen (lowest ${lo}).`, pct,
          pct ? { min: '0', max: '100' } : { min: '0' }, { severity: 'Warning', threshold: '99.5' });
      }
    }
  }
  // freshness on the most telling timestamp column
  const stamp = FRESH_COLS.map((re) => cols.find((c) => typeClass(c.data_type) === 'timestamp' && re.test(c.column_name))).find(Boolean);
  if (stamp) mk(stamp.column_name, 'freshness', `Data is fresher than ${ctx.slaHours} hours`, `${stamp.column_name} shows when rows arrive; flags a table that stopped loading.`, true, { sla_hours: String(ctx.slaHours) }, { severity: 'Critical', threshold: '100' });
  // cross-column pairs that share a naming pattern
  for (const p of PAIRS) {
    const a = cols.find((c) => p.a.test(c.column_name)), b = cols.find((c) => p.b.test(c.column_name));
    if (a && b && a !== b) mk('', 'cross_column', `${p.text(a.column_name, b.column_name)}`, `Two related columns: ${a.column_name} and ${b.column_name}.`, false, { expr: p.expr(a.column_name, b.column_name) }, { severity: 'Warning', threshold: '99.5' });
  }
  if (rows) {
    const min = Math.max(1, Math.floor((rows * 0.5) / 10) * 10 || 1);
    mk('', 'row_count_min', `At least ${min.toLocaleString()} rows`, `The table has ${rows.toLocaleString()} rows now; half of that is a safe floor that still catches an empty or partial load.`, true, { min: String(min) }, { severity: 'Critical', threshold: '100' });
  }
  if (cols.length) mk('', 'schema_drift', 'Columns and types do not change', `Remembers today's ${cols.length} columns and flags added, removed or retyped ones.`, true,
    { expected: JSON.stringify(Object.fromEntries(cols.map((c) => [c.column_name, c.data_type]))) }, { severity: 'Critical', threshold: '100' });
  return out;
}
