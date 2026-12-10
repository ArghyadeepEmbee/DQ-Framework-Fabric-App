// Standard rules per data stage (lh_dq.dq_standard_rule, written by nb_dq_standard_rules) and how a pick
// "this standard rule on this column" becomes one dq_rule row. Pure functions, no I/O (tested in stdRules.test.ts).
import type { Rule } from './api';
import { CHECKS } from './catalog';

export type StdRule = {
  std_rule_id: string; data_stage: string; sort_order: number; rule_name: string; check_type: string; dimension: string;
  scope: 'column' | 'table'; column_types: string; params_json: string; inputs: string; threshold_pct: number; severity: string; description: string;
};
export type InputType = 'number' | 'text' | 'list' | 'dataset' | 'column';
export type Input = { key: string; type: InputType; label: string; optional: boolean };
export type ColInfo = { column_name: string; data_type: string; row_count: number; null_pct: number; distinct_count: number; min_value: string; max_value: string; top_values: string; profiled_at?: string };

/** A rule the user writes in the wizard instead of picking one from the library (any engine check type). */
export type CustomDef = { name: string; check_type: string; threshold: string };
/**
 * One pick in the wizard. column '' = whole table. rule_id is set when the pick already exists as a dq_rule row.
 * A custom pick has `custom` set and std_rule_id = "CUSTOM-<something unique>" (for a saved one: "CUSTOM-<rule_id>").
 */
export type Assignment = { std_rule_id: string; column: string; values: Record<string, string>; severity: string; rule_id?: string; custom?: CustomDef };
export const CUSTOM_PREFIX = 'CUSTOM-';
export type Ctx = { loadDate: string; cols: ColInfo[] };

export const STAGES = ['None', 'Bronze', 'Silver', 'Gold', 'Reference'] as const;
/** Stage None (stored as '') and Reference use the Bronze library. */
export const libraryStage = (layer: string): 'Bronze' | 'Silver' | 'Gold' => (layer === 'Silver' || layer === 'Gold' ? layer : 'Bronze');
export const stageLabel = (layer: string) => layer || 'None';

export function typeClass(dataType: string): 'string' | 'numeric' | 'date' | 'timestamp' | 'boolean' | 'other' {
  const t = dataType.toLowerCase();
  if (t === 'string' || t.startsWith('varchar') || t.startsWith('char')) return 'string';
  if (/^(int|integer|bigint|smallint|tinyint|long|short|double|float|decimal)/.test(t)) return 'numeric';
  if (t.startsWith('timestamp')) return 'timestamp';
  if (t === 'date') return 'date';
  if (t === 'boolean') return 'boolean';
  return 'other';
}

/** "key:type:label;..." -> inputs the user fills in; "@x" entries are filled automatically (load_date, schema, metric). */
export function parseInputs(s: string): { inputs: Input[]; auto: string[] } {
  const inputs: Input[] = []; const auto: string[] = [];
  for (const part of (s || '').split(';').map((x) => x.trim()).filter(Boolean)) {
    if (part.startsWith('@')) { auto.push(part.slice(1)); continue; }
    const [key, rawType = 'text', ...label] = part.split(':');
    const optional = rawType.endsWith('?');
    inputs.push({ key, type: rawType.replace('?', '') as InputType, label: label.join(':') || key, optional });
  }
  return { inputs, auto };
}

/** The rule can be put on this column (type fits the rule's column types). */
export function fitsColumn(rule: StdRule, col: ColInfo | undefined): boolean {
  if (rule.scope !== 'column' || !col) return false;
  const types = rule.column_types.split(',').map((x) => x.trim()).filter(Boolean);
  if (!types.length || types.includes('any')) return true;
  const cls = typeClass(col.data_type);
  return types.includes(cls) || (cls === 'timestamp' && types.includes('date') && !types.includes('timestamp'));
}

/** Why the rule cannot be used on this dataset right now ('' = it can). */
export function unavailableReason(rule: StdRule, ctx: Ctx): string {
  const { auto } = parseInputs(rule.inputs);
  if ((auto.includes('load_date') || auto.includes('metric')) && !ctx.loadDate) return 'needs a load date column (set it on the Profile step)';
  if (auto.includes('schema') && !ctx.cols.length) return 'needs a profile of the table';
  return '';
}

/** Library rules of the dataset's stage, in library order. */
export function libraryFor(lib: StdRule[], layer: string): StdRule[] {
  const st = libraryStage(layer);
  return lib.filter((r) => r.data_stage === st).sort((a, b) => a.sort_order - b.sort_order);
}

const parse = (s: string): Record<string, unknown> => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; } };
/** JSON with sorted keys, so two param objects compare equal regardless of key order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** Default input values when a rule is first picked (allowed values come from the profile's top values). */
export function defaultValues(rule: StdRule, col: ColInfo | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of parseInputs(rule.inputs).inputs) {
    if (i.key === 'values' && col) {
      try { out.values = (JSON.parse(col.top_values || '[]') as [unknown, number][]).map((x) => String(x[0])).filter((v) => v && v !== 'None' && v !== 'null').join(', '); } catch { out.values = ''; }
    } else out[i.key] = '';
  }
  return out;
}

/** dq_rule params for one pick, or the list of what is missing. Tags the params with std_rule so results can be grouped per standard rule. */
export function buildParams(rule: StdRule, a: Assignment, ctx: Ctx): { params: Record<string, unknown>; missing: string[] } {
  const { inputs, auto } = parseInputs(rule.inputs);
  const missing: string[] = [];
  const typed: Record<string, unknown> = {};
  for (const i of inputs) {
    const raw = (a.values[i.key] ?? '').trim();
    if (!raw) { if (!i.optional) missing.push(i.label); continue; }
    if (i.type === 'number') { const n = Number(raw); if (Number.isNaN(n)) { missing.push(`${i.label} (a number)`); continue; } typed[i.key] = n; }
    else if (i.type === 'list') { const l = raw.split(',').map((x) => x.trim()).filter(Boolean); if (!l.length) { if (!i.optional) missing.push(i.label); continue; } typed[i.key] = l; }
    else typed[i.key] = raw;
  }
  if (rule.check_type === 'range' && typed.min === undefined && typed.max === undefined && !Object.keys(parse(rule.params_json)).length) missing.push('Min or Max');
  if (rule.check_type === 'recon_sum' && typed.source_column === undefined && a.column) typed.source_column = a.column;
  const fill = (s: string) => s.replace(/\{col\}/g, a.column).replace(/\{(\w+)\}/g, (m, k: string) => (typed[k] === undefined ? m : String(typed[k])));
  const walk = (v: unknown): unknown => (typeof v === 'string' ? fill(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  const params = { ...(walk(parse(rule.params_json)) as Record<string, unknown>), ...typed };
  if (auto.includes('load_date') || auto.includes('metric')) { if (ctx.loadDate) params.date_col = ctx.loadDate; else missing.push('load date column'); }
  if (auto.includes('metric')) params.metric_col = a.column;
  if (auto.includes('schema')) params.expected = Object.fromEntries(ctx.cols.map((c) => [c.column_name, c.data_type]));
  params.std_rule = rule.std_rule_id;
  return { params, missing };
}

/** Input values of an existing rule (reverse of buildParams), so the edit screen shows what was saved. */
export function valuesFromParams(rule: StdRule, paramsJson: string): Record<string, string> {
  const p = parse(paramsJson);
  const out: Record<string, string> = {};
  for (const i of parseInputs(rule.inputs).inputs) {
    const v = p[i.key];
    out[i.key] = v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

export const stdOf = (r: Pick<Rule, 'params_json'>): string => { const v = parse(r.params_json).std_rule; return typeof v === 'string' ? v : ''; };
/** A rule written in the wizard as a custom rule (tagged custom_rule in its params). */
export const isCustomRule = (r: Pick<Rule, 'params_json'>): boolean => parse(r.params_json).custom_rule === true;
export const pickKey = (stdId: string, column: string) => `${stdId}|${column}`;

/** Engine check types a custom rule can use: on a column, or on the whole table. */
export function customChecks(scope: 'column' | 'table'): string[] {
  return Object.keys(CHECKS).filter((k) => k !== 'multi_table_sql').filter((k) => (scope === 'table' ? !!CHECKS[k].nocol : !CHECKS[k].nocol || k === 'cross_column' || k === 'custom_sql'));
}

/** dq_rule params of a custom pick (typed from the engine's parameter list), or what is missing. `{col}` = the card's column. */
export function buildCustomParams(a: Assignment): { params: Record<string, unknown>; missing: string[] } {
  const c = a.custom ?? { name: '', check_type: '', threshold: '' };
  const missing: string[] = [];
  if (!c.name.trim()) missing.push('Rule name');
  const ck = CHECKS[c.check_type];
  if (!ck) { missing.push('Check type'); return { params: { custom_rule: true }, missing }; }
  const params: Record<string, unknown> = {};
  for (const p of ck.params) {
    const raw = (a.values[p.k] ?? '').trim();
    if (!raw) { if (!p.optional) missing.push(p.l); continue; }
    if (p.num) { const n = Number(raw); if (Number.isNaN(n)) missing.push(`${p.l} (a number)`); else params[p.k] = n; }
    else if (p.list) params[p.k] = raw.split(',').map((x) => x.trim()).filter(Boolean);
    else if (p.json) { try { params[p.k] = JSON.parse(raw); } catch { missing.push(`${p.l} (valid JSON)`); } }
    else params[p.k] = raw.replace(/\{col\}/g, a.column);
  }
  if (c.check_type === 'range' && params.min === undefined && params.max === undefined) missing.push('Min or Max');
  const thr = Number(c.threshold);
  if (c.threshold.trim() === '' || Number.isNaN(thr) || thr < 0 || thr > 100) missing.push('Threshold % (0 to 100)');
  params.custom_rule = true;
  return { params, missing };
}

/** Params (or what is missing) of any pick: library or custom. */
export function pickParams(a: Assignment, lib: StdRule[], ctx: Ctx): { params: Record<string, unknown>; missing: string[] } {
  if (a.custom) return buildCustomParams(a);
  const std = lib.find((r) => r.std_rule_id === a.std_rule_id);
  return std ? buildParams(std, a, ctx) : { params: {}, missing: [] };
}

/** Input values of a saved custom rule, for the edit screen. */
function customValues(checkType: string, paramsJson: string): Record<string, string> {
  const p = parse(paramsJson);
  const out: Record<string, string> = {};
  for (const d of CHECKS[checkType]?.params ?? []) {
    const v = p[d.k];
    out[d.k] = v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return out;
}

/** Picks of a dataset as saved: its active rules that came from the standard library or were written as custom rules. */
export function assignmentsFromRules(rules: Rule[], lib: StdRule[]): Assignment[] {
  const byId = new Map(lib.map((r) => [r.std_rule_id, r]));
  const out: Assignment[] = [];
  for (const r of rules.filter((x) => x.is_active)) {
    const std = byId.get(stdOf(r));
    if (std) out.push({ std_rule_id: std.std_rule_id, column: std.scope === 'table' ? '' : r.column_name, values: valuesFromParams(std, r.params_json), severity: r.severity, rule_id: r.rule_id });
    else if (isCustomRule(r)) out.push({ std_rule_id: `${CUSTOM_PREFIX}${r.rule_id}`, column: r.column_name, values: customValues(r.check_type, r.params_json),
      severity: r.severity, rule_id: r.rule_id, custom: { name: r.description, check_type: r.check_type, threshold: String(r.threshold_pct) } });
  }
  return out;
}

/**
 * The rule edits that turn the dataset's saved rules into the picks on screen:
 * new pick -> new rule (or the old inactive rule of the same pick is switched back on), changed pick -> same rule_id updated,
 * pick removed -> its rule is switched off (never deleted, so its history stays readable). Unchanged picks produce nothing.
 * Rules that did not come from the library are left alone.
 */
export function planRuleEdits(datasetId: string, saved: Rule[], picks: Assignment[], lib: StdRule[], ctx: Ctx, newId: () => string): Rule[] {
  const byId = new Map(lib.map((r) => [r.std_rule_id, r]));
  const tagged = saved.filter((r) => stdOf(r) || isCustomRule(r));
  const keyOf = (r: Rule) => (stdOf(r) ? pickKey(stdOf(r), byId.get(stdOf(r))?.scope === 'table' ? '' : r.column_name) : pickKey(`${CUSTOM_PREFIX}${r.rule_id}`, r.column_name));
  const savedByKey = new Map<string, Rule>();
  // an active rule wins over an inactive one for the same pick
  for (const r of [...tagged.filter((x) => !x.is_active), ...tagged.filter((x) => x.is_active)]) savedByKey.set(keyOf(r), r);
  const out: Rule[] = [];
  const kept = new Set<string>();
  for (const a of picks) {
    const key = pickKey(a.std_rule_id, a.column);
    const old = savedByKey.get(key);
    let want: Rule;
    if (a.custom) {
      const ck = CHECKS[a.custom.check_type];
      if (!ck) continue;
      want = {
        rule_id: old?.rule_id ?? newId(), dataset_id: datasetId, column_name: a.column, dimension: ck.dim, check_type: a.custom.check_type,
        params_json: JSON.stringify(buildCustomParams(a).params), threshold_pct: Number(a.custom.threshold), severity: a.severity || ck.severity,
        is_active: true, description: a.custom.name.trim(), version: old?.version ?? 0,
      };
    } else {
      const std = byId.get(a.std_rule_id);
      if (!std) continue;
      want = {
        rule_id: old?.rule_id ?? newId(), dataset_id: datasetId, column_name: a.column, dimension: std.dimension, check_type: std.check_type,
        params_json: JSON.stringify(buildParams(std, a, ctx).params), threshold_pct: old && old.is_active ? old.threshold_pct : std.threshold_pct,
        severity: a.severity || std.severity, is_active: true, description: old && old.is_active ? old.description : std.rule_name, version: old?.version ?? 0,
      };
    }
    kept.add(key);
    const same = old && old.is_active && old.severity === want.severity && old.column_name === want.column_name && old.check_type === want.check_type &&
      Number(old.threshold_pct) === Number(want.threshold_pct) && old.description === want.description &&
      canonical(parse(old.params_json)) === canonical(parse(want.params_json));
    if (!same) out.push(want);
  }
  for (const [key, r] of savedByKey) if (r.is_active && !kept.has(key)) out.push({ ...r, is_active: false });
  return out;
}

/** Next free rule id R-<ABC>-NNN for a table, skipping every id already used (all datasets) or handed out before. */
export function ruleIdMaker(tableName: string, used: Iterable<string>): () => string {
  const abbr = tableName.replace(/[^a-zA-Z]/g, '').slice(0, 3).toUpperCase() || 'USR';
  const taken = new Set(used);
  let n = 0;
  return () => { let id = ''; do { id = `R-${abbr}-${String(++n).padStart(3, '0')}`; } while (taken.has(id)); taken.add(id); return id; };
}
