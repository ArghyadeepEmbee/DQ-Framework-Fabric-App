// Stage rule templates (dq_rule_template) matched to the columns of one table.
// The SAME role logic exists in Python (deploy/dq_stage_rules.py) for dq_rule_coverage; keep the two in step
// (both are tested against the same cases: stageRules.test.ts and deploy/tests/test_dq_stage_rules.py).

export type Template = {
  template_id: string; data_stage: string; check_type: string; applies_to: string; needs: string;
  default_threshold: number; default_severity: string; description: string; params_default: string;
};
export type ProfCol = {
  column_name: string; data_type: string; row_count: number; distinct_count: number; null_pct: number;
  min_value: string; max_value: string; top_values: string; top_patterns: string;
};
export type DsInfo = { pk: string[]; pii: string[]; load_date_column: string; layer: string };
export type Instance = {
  key: string; template: Template; column: string; params: Record<string, unknown>;
  /** what the user still has to supply before the rule can be saved ('' = nothing) */
  needs: '' | 'ref' | 'source';
};

// Versioned onboarding catalogue. The deploy seed is the source for Fabric, while this
// mirrored catalogue lets the wizard render the same templates before a rule is saved.
export const ONBOARDING_TEMPLATES: Template[] = [
  ['T-BRZ-01','Bronze','row_count_min','table','','100','Critical','The load contains rows','{"min":1}'],
  ['T-BRZ-02','Bronze','schema_drift','table','expected','100','Critical','Columns and types match the profiled schema','{}'],
  ['T-BRZ-03','Bronze','freshness','timestamp','','100','Critical','Latest load is within the freshness SLA','{}'],
  ['T-BRZ-04','Bronze','volume_change','load_date','','100','Warning','Rows per load stay within the recent average','{"pct":20,"window":7}'],
  ['T-BRZ-05','Bronze','not_null','pk','','100','Critical','Key column is filled','{}'],
  ['T-BRZ-06','Bronze','duplicate_rows','table','','100','Warning','No exact duplicate rows','{}'],
  ['T-SLV-01','Silver','not_null','pk','','100','Critical','Key column is filled','{}'],
  ['T-SLV-02','Silver','unique','pk','','100','Critical','Key column is unique','{}'],
  ['T-SLV-03','Silver','not_null','key_column','','99','Warning','Reference key is filled','{}'],
  ['T-SLV-04','Silver','data_type','text_numeric','','100','Warning','Value can be read as a number','{"type":"double"}'],
  ['T-SLV-05','Silver','range','numeric','','99.5','Warning','Value is not negative','{"min":0}'],
  ['T-SLV-06','Silver','allowed_values','text_lowcard','values','100','Warning','Value is one of the known values','{}'],
  ['T-SLV-07','Silver','regex','text_pattern','pattern','99','Warning','Value has the expected format','{}'],
  ['T-SLV-08','Silver','not_null','pii','','99','Warning','Sensitive field is filled','{}'],
  ['T-SLV-09','Silver','date_pair','date_pair','','100','Warning','End date is not before start date','{}'],
  ['T-SLV-10','Silver','reference_match','code_column','ref','100','Warning','Code exists in the reference table','{}'],
  ['T-SLV-12','Silver','duplicate_rows','table','','100','Warning','No exact duplicate rows','{}'],
  ['T-GLD-01','Gold','unique','pk','','100','Critical','Key column is unique','{}'],
  ['T-GLD-02','Gold','not_null','pk','','100','Critical','Key column is filled','{}'],
  ['T-GLD-03','Gold','foreign_key','key_column','ref','100','Critical','Key exists in the parent table','{}'],
  ['T-GLD-04','Gold','recon_count','table','source','100','Warning','Row count is close to the previous stage','{"tolerance_pct":5}'],
  ['T-GLD-05','Gold','recon_sum','numeric','source','100','Warning','Total matches the previous stage','{"tolerance_pct":1}'],
  ['T-GLD-06','Gold','anomaly_zscore','numeric_daily','','100','Info','Daily average is within normal bounds','{"agg":"avg","window":7,"z":3}'],
  ['T-GLD-07','Gold','row_count_min','table','','100','Critical','The table contains rows','{"min":1}'],
  ['T-GLD-08','Gold','freshness','timestamp','','100','Critical','Latest load is within the freshness SLA','{}'],
].map(([template_id,data_stage,check_type,applies_to,needs,threshold,severity,description,params_default]) => ({
  template_id, data_stage, check_type, applies_to, needs, default_threshold: Number(threshold), default_severity: severity, description, params_default,
}));

/** None, Reference and empty behave exactly like Bronze. */
export const stageOf = (layer: string): 'Bronze' | 'Silver' | 'Gold' =>
  layer === 'Silver' || layer === 'Gold' ? layer : 'Bronze';

const NUMERIC = /^(int|integer|bigint|smallint|tinyint|long|short|double|float|decimal(\(.*\))?)$/i;
const KEY_NAME = /(_id|_key)$/i;
const CODE_NAME = /_code$/i;
const PATTERNS: [RegExp, string][] = [
  [/email/i, '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$'],
  [/(phone|mobile)/i, '^[6-9][0-9]{9}$'],
  [/gstin/i, '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'],
  [/(^|_)pan($|_)/i, '^[A-Z]{5}[0-9]{4}[A-Z]$'],
  [/(pin_?code|zip)/i, '^[1-9][0-9]{5}$'],
];
const START = /(start|from|hire|invoice|order|open|issue|begin)/i;
const END = /(end|until|due|ship|close|termination|expiry|resolved)/i;

const isString = (t: string) => t.toLowerCase() === 'string';
const isDate = (t: string) => /^(date|timestamp)/i.test(t);
const parseJson = <T,>(s: string, d: T): T => { try { return JSON.parse(s || '') as T; } catch { return d; } };
export const patternFor = (name: string) => PATTERNS.find(([rx]) => rx.test(name))?.[1] ?? '';

/** Every role a column plays. Table-level roles are handled separately. */
export function rolesOf(c: ProfCol, ds: DsInfo): Set<string> {
  const r = new Set<string>(); const n = c.column_name; const t = c.data_type;
  const pk = ds.pk.includes(n);
  if (pk) r.add('pk');
  if (ds.pii.includes(n)) r.add('pii');
  if (pk || n === ds.load_date_column) return r;
  const key = KEY_NAME.test(n);
  if (key) { r.add('key_column'); return r; }
  if (CODE_NAME.test(n) && isString(t)) r.add('code_column');
  if (NUMERIC.test(t)) { r.add('numeric'); if (ds.load_date_column) r.add('numeric_daily'); }
  if (isString(t)) {
    if (patternFor(n)) r.add('text_pattern');
    const pats = parseJson<[string, number][]>(c.top_patterns, []);
    if (!CODE_NAME.test(n) && pats.length && /^[9.\-]+$/.test(pats[0][0])) r.add('text_numeric');
    if (!patternFor(n) && c.distinct_count > 1 && c.distinct_count <= 12) r.add('text_lowcard');
  }
  return r;
}

/** The column freshness is measured on: load_ts if present, else the first timestamp column. */
export function freshnessColumn(cols: ProfCol[]): string {
  const ts = cols.filter((c) => /^timestamp/i.test(c.data_type));
  return (ts.find((c) => c.column_name.toLowerCase() === 'load_ts') ?? ts[0])?.column_name ?? '';
}

/** Start/end date pairs, e.g. invoice_date / due_date. Returns [start, end]. */
export function datePairs(cols: ProfCol[], ds: DsInfo): [string, string][] {
  const dates = cols.filter((c) => isDate(c.data_type) && c.column_name !== ds.load_date_column && c.column_name.toLowerCase() !== 'load_ts');
  const out: [string, string][] = [];
  for (const e of dates.filter((c) => END.test(c.column_name)))
    for (const s of dates.filter((c) => c !== e && START.test(c.column_name) && !END.test(c.column_name))) out.push([s.column_name, e.column_name]);
  return out;
}

function topValues(c: ProfCol): string[] {
  return parseJson<[string, number][]>(c.top_values, []).map((x) => x[0]).filter((v) => v !== 'None' && v !== 'null' && v !== '');
}

/** All template instances that apply to this table for its stage, with parameters filled from the profile. */
export function applicableRules(templates: Template[], cols: ProfCol[], ds: DsInfo): Instance[] {
  const stage = stageOf(ds.layer);
  const out: Instance[] = [];
  const add = (t: Template, column: string, extra: Record<string, unknown> = {}) => {
    const needs = t.needs === 'ref' || t.needs === 'source' ? t.needs : '';
    out.push({ key: `${t.template_id}|${column}`, template: t, column, params: { ...parseJson<Record<string, unknown>>(t.params_default, {}), ...extra }, needs });
  };
  const roles = new Map(cols.map((c) => [c.column_name, rolesOf(c, ds)]));
  const fresh = freshnessColumn(cols);
  for (const t of templates.filter((x) => x.data_stage === stage)) {
    switch (t.applies_to) {
      case 'table':
        if (t.needs === 'expected') add(t, '', { expected: Object.fromEntries(cols.map((c) => [c.column_name, c.data_type])) });
        else add(t, '');
        break;
      case 'timestamp': if (fresh) add(t, fresh); break;
      case 'load_date': if (ds.load_date_column) add(t, '', { date_col: ds.load_date_column }); break;
      case 'date_pair':
        for (const [s, e] of datePairs(cols, ds)) add(t, e, { expr: `\`${e}\` >= \`${s}\`` });
        break;
      default:
        for (const c of cols) {
          if (!roles.get(c.column_name)?.has(t.applies_to)) continue;
          if (t.applies_to === 'text_lowcard') add(t, c.column_name, { values: topValues(c) });
          else if (t.applies_to === 'text_pattern') add(t, c.column_name, { pattern: patternFor(c.column_name) });
          else if (t.applies_to === 'numeric_daily') add(t, c.column_name, { metric_col: c.column_name, date_col: ds.load_date_column });
          else if (t.check_type === 'recon_sum') add(t, c.column_name, { source_column: c.column_name });
          else add(t, c.column_name);
        }
    }
  }
  return out;
}

type RuleLike = { check_type: string; column_name: string; params_json: string; is_active: boolean };
/** True when an existing active rule already does what the template instance asks for. */
export function ruleCovers(r: RuleLike, inst: Instance): boolean {
  if (!r.is_active || r.check_type !== inst.template.check_type) return false;
  if (!inst.column) return true;
  const p = parseJson<Record<string, unknown>>(r.params_json, {});
  if (r.column_name && r.column_name.split(',').map((x) => x.trim()).includes(inst.column)) return true;
  if (p.metric_col === inst.column || p.source_column === inst.column) return true;
  return typeof p.expr === 'string' && p.expr.includes(`\`${inst.column}\``);
}

/** Coverage of one dataset: applicable vs applied template instances, and how many PK / PII columns have an active rule. */
export function coverage(templates: Template[], cols: ProfCol[], ds: DsInfo, rules: RuleLike[]) {
  const inst = applicableRules(templates, cols, ds);
  const applied = inst.filter((i) => rules.some((r) => ruleCovers(r, i))).length;
  const hasRule = (c: string) => rules.some((r) => r.is_active && r.column_name.split(',').map((x) => x.trim()).includes(c));
  return {
    applicable: inst.length, applied, pct: inst.length ? Math.round((applied / inst.length) * 1000) / 10 : 0,
    pk: ds.pk.length, pkCovered: ds.pk.filter(hasRule).length, pii: ds.pii.length, piiCovered: ds.pii.filter(hasRule).length,
  };
}
