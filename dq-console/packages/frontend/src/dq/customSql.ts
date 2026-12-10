// Cross-table SQL checks (check type multi_table_sql): the user picks two or more datasets, gives each a short name (alias),
// and writes ONE SELECT that returns the rows that FAIL. Everything here is pure so it can be tested.
import type { ColInfo } from './stdRules';

export type TableRef = { alias: string; dataset_id: string };
export type Problems = { errors: string[]; warnings: string[] };

export const MULTI_CHECK = 'multi_table_sql';
export const MAX_TABLES = 6;
const WRITE = /\b(insert|update|delete|drop|alter|create|merge|truncate|grant|revoke|optimize|vacuum|refresh|msck|load|export)\b/i;
const SQL_WORDS = new Set(['select', 'from', 'where', 'and', 'or', 'not', 'null', 'on', 'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'as', 'by', 'group', 'order', 'having', 'limit', 'union', 'all', 'distinct', 'case', 'when', 'then', 'else', 'end', 'is', 'in', 'like', 'between', 'exists', 'with', 'over', 'partition']);

/** The SQL with string literals blanked, so words inside text are not mistaken for keywords. */
export const stripStrings = (sql: string) => sql.replace(/'(?:[^'\\]|\\.)*'/g, "''");

/** A short table name made from a dataset id or table name: letters, digits and _, never starting with a digit. */
export function defaultAlias(name: string, taken: string[] = []): string {
  let base = name.split('.').pop()!.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1').toLowerCase() || 't';
  if (SQL_WORDS.has(base)) base = `${base}_t`;
  let a = base, n = 2;
  while (taken.includes(a)) a = `${base}_${n++}`;
  return a;
}

/** alias.column references found in the SQL (only for the given aliases). */
export function columnRefs(sql: string, aliases: string[]): { alias: string; column: string }[] {
  const out: { alias: string; column: string }[] = [];
  const bare = stripStrings(sql);
  for (const a of aliases) {
    const re = new RegExp(`\\b${a}\\s*\\.\\s*\`?([A-Za-z_][A-Za-z0-9_]*)\`?`, 'gi');
    for (const m of bare.matchAll(re)) out.push({ alias: a, column: m[1] });
  }
  return out;
}

/**
 * Checks a cross-table rule before it is saved. errors block the save; warnings do not.
 * `columns` = known columns per dataset id (from its profile); a missing entry means the profile is not loaded, so columns are not checked.
 */
export function validateMulti(tables: TableRef[], sql: string, hostId: string, columns: Record<string, string[] | undefined>): Problems {
  const errors: string[] = [], warnings: string[] = [];
  const text = sql.trim().replace(/;\s*$/, '');
  if (tables.length < 2) errors.push('Add at least two tables.');
  if (tables.length > MAX_TABLES) errors.push(`Use at most ${MAX_TABLES} tables.`);
  if (!tables.some((t) => t.dataset_id === hostId)) errors.push('The dataset the rule belongs to must be one of the tables.');
  const seen = new Set<string>();
  for (const t of tables) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t.alias)) errors.push(`Table name "${t.alias}" can only have letters, digits and _, and cannot start with a digit.`);
    else if (SQL_WORDS.has(t.alias.toLowerCase())) errors.push(`Table name "${t.alias}" is an SQL word; choose another.`);
    if (seen.has(t.alias.toLowerCase())) errors.push(`Table name "${t.alias}" is used twice.`);
    seen.add(t.alias.toLowerCase());
  }
  if (!text) { errors.push('Write the SQL that returns the failing rows.'); return { errors, warnings }; }
  const bare = stripStrings(text);
  if (bare.includes(';')) errors.push('Only one statement is allowed (remove the extra ;).');
  if (!/^\s*(select|with)\b/i.test(bare)) errors.push('The SQL must start with SELECT (or WITH).');
  const w = bare.match(WRITE);
  if (w) errors.push(`"${w[0].toUpperCase()}" is not allowed: the SQL can only read data.`);
  for (const t of tables) if (!new RegExp(`\\b${t.alias}\\b`, 'i').test(bare)) warnings.push(`Table "${t.alias}" is not used in the SQL.`);
  for (const ref of columnRefs(text, tables.map((t) => t.alias))) {
    const t = tables.find((x) => x.alias.toLowerCase() === ref.alias.toLowerCase());
    const cols = t ? columns[t.dataset_id] : undefined;
    if (cols && !cols.some((c) => c.toLowerCase() === ref.column.toLowerCase())) errors.push(`Column "${ref.column}" is not in ${ref.alias} (${t!.dataset_id}).`);
  }
  if (!/\bwhere\b|\bjoin\b|\bhaving\b/i.test(bare)) warnings.push('There is no WHERE or JOIN: every row of the table would be returned as failing.');
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}

/** The params_json of a saved cross-table rule. */
export function multiParams(tables: TableRef[], sql: string): { tables: Record<string, string>; sql: string } {
  return { tables: Object.fromEntries(tables.map((t) => [t.alias, t.dataset_id])), sql: sql.trim().replace(/;\s*$/, '') };
}
/** Tables and SQL of a saved rule (empty when the params are not a cross-table rule). */
export function readMulti(paramsJson: string): { tables: TableRef[]; sql: string } {
  try {
    const p = JSON.parse(paramsJson || '{}') as { tables?: Record<string, string>; sql?: string };
    return { tables: Object.entries(p.tables ?? {}).map(([alias, dataset_id]) => ({ alias, dataset_id: String(dataset_id) })), sql: String(p.sql ?? '') };
  } catch { return { tables: [], sql: '' }; }
}

export type Template = { id: string; label: string; help: string; build: (a: string, b: string, ka: string, kb: string) => string };
/** Starting points. a = the rule's own table, b = the second table, ka / kb = their key columns. */
export const TEMPLATES: Template[] = [
  { id: 'orphan', label: 'Rows with no match in the other table', help: 'Every row of the first table must exist in the second (like a foreign key, but with any condition you add).',
    build: (a, b, ka, kb) => `SELECT ${a}.*\nFROM ${a}\nLEFT JOIN ${b} ON ${a}.${ka} = ${b}.${kb}\nWHERE ${b}.${kb} IS NULL` },
  { id: 'mismatch', label: 'Same key, different value', help: 'Rows that exist in both tables but disagree on a column.',
    build: (a, b, ka, kb) => `SELECT ${a}.*\nFROM ${a}\nJOIN ${b} ON ${a}.${ka} = ${b}.${kb}\nWHERE ${a}.column_name <> ${b}.column_name` },
  { id: 'total', label: 'Totals differ between the tables', help: 'Returns a row when the sum of a column in one table is not the sum in the other. The first table\'s rows are all counted as failing.',
    build: (a, b) => `SELECT ${a}.*\nFROM ${a}\nWHERE (SELECT SUM(amount) FROM ${a}) <> (SELECT SUM(amount) FROM ${b})` },
  { id: 'dates', label: 'Dates in the wrong order across tables', help: 'For example an order that is dated before its customer was created.',
    build: (a, b, ka, kb) => `SELECT ${a}.*\nFROM ${a}\nJOIN ${b} ON ${a}.${ka} = ${b}.${kb}\nWHERE ${a}.order_date < ${b}.created_date` },
  { id: 'dupe', label: 'Same key appears in both tables', help: 'A key that must live in only one of the two tables (for example active and archived).',
    build: (a, b, ka, kb) => `SELECT ${a}.*\nFROM ${a}\nJOIN ${b} ON ${a}.${ka} = ${b}.${kb}` },
];

/** Best key column for joining a to b: the primary key of a if b has the same name, else a column both share, else the first column. */
export function guessKeys(aCols: ColInfo[] | undefined, bCols: ColInfo[] | undefined, aPk: string): [string, string] {
  const an = (aCols ?? []).map((c) => c.column_name), bn = (bCols ?? []).map((c) => c.column_name);
  const pk = aPk.split(',')[0]?.trim();
  if (pk && bn.includes(pk)) return [pk, pk];
  const shared = an.find((c) => bn.includes(c) && /(_id|_key|_code)$/.test(c)) ?? an.find((c) => bn.includes(c));
  if (shared) return [shared, shared];
  return [pk || an[0] || 'id', bn[0] || 'id'];
}
