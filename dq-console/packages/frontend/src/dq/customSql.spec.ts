import { describe, expect, it } from 'vitest';
import { columnRefs, defaultAlias, guessKeys, multiParams, readMulti, stripStrings, TEMPLATES, validateMulti } from './customSql';

const T = [{ alias: 'orders', dataset_id: 'lh.orders' }, { alias: 'cust', dataset_id: 'lh.customers' }];
const COLS = { 'lh.orders': ['order_id', 'customer_id', 'amount'], 'lh.customers': ['customer_id', 'name'] };
const OK = 'SELECT orders.* FROM orders LEFT JOIN cust ON orders.customer_id = cust.customer_id WHERE cust.customer_id IS NULL';

describe('cross-table SQL checks', () => {
  it('accepts a read-only SELECT over two tables', () => {
    expect(validateMulti(T, OK, 'lh.orders', COLS)).toEqual({ errors: [], warnings: [] });
  });
  it('needs two tables and the rule\'s own dataset among them', () => {
    expect(validateMulti([T[0]], OK, 'lh.orders', COLS).errors).toContain('Add at least two tables.');
    expect(validateMulti(T, OK, 'lh.other', COLS).errors).toContain('The dataset the rule belongs to must be one of the tables.');
  });
  it('refuses anything that writes, and several statements', () => {
    expect(validateMulti(T, 'DELETE FROM orders', 'lh.orders', COLS).errors.join(' ')).toMatch(/SELECT|DELETE/);
    expect(validateMulti(T, `${OK}; DROP TABLE orders`, 'lh.orders', COLS).errors.join(' ')).toMatch(/one statement|DROP/);
  });
  it('does not mistake words inside text for keywords', () => {
    const sql = "SELECT orders.* FROM orders JOIN cust ON orders.customer_id = cust.customer_id WHERE orders.amount = 'please delete; update'";
    expect(validateMulti(T, sql, 'lh.orders', COLS).errors).toEqual([]);
    expect(stripStrings("a = 'x;y' AND b")).toBe("a = '' AND b");
  });
  it('finds columns that are not in the table', () => {
    const e = validateMulti(T, OK.replace('cust.customer_id IS NULL', 'cust.nickname IS NULL'), 'lh.orders', COLS).errors;
    expect(e).toContain('Column "nickname" is not in cust (lh.customers).');
    expect(validateMulti(T, OK, 'lh.orders', { 'lh.orders': undefined, 'lh.customers': undefined }).errors).toEqual([]);   // profile not loaded: no column check
  });
  it('warns about unused tables and a query that returns everything', () => {
    const w = validateMulti(T, 'SELECT * FROM orders', 'lh.orders', COLS).warnings;
    expect(w).toContain('Table "cust" is not used in the SQL.');
    expect(w.join(' ')).toMatch(/every row/);
  });
  it('rejects bad or repeated table names', () => {
    const e = validateMulti([{ alias: '1x', dataset_id: 'lh.orders' }, { alias: 'select', dataset_id: 'lh.customers' }], OK, 'lh.orders', COLS).errors.join(' ');
    expect(e).toMatch(/1x/); expect(e).toMatch(/SQL word/);
    expect(validateMulti([T[0], { alias: 'ORDERS', dataset_id: 'lh.customers' }], OK, 'lh.orders', COLS).errors.join(' ')).toMatch(/used twice/);
  });
  it('names tables from dataset ids without clashes', () => {
    expect(defaultAlias('lh_sales.silver.customer_master')).toBe('customer_master');
    expect(defaultAlias('gold.dim-geo', ['dim_geo'])).toBe('dim_geo_2');
    expect(defaultAlias('select')).toBe('select_t');
  });
  it('lists the alias.column references', () => {
    expect(columnRefs(OK, ['orders', 'cust']).map((r) => `${r.alias}.${r.column}`)).toEqual(['orders.customer_id', 'cust.customer_id', 'cust.customer_id']);
  });
  it('saves and reads the rule parameters back unchanged', () => {
    const p = multiParams(T, `${OK};`);
    expect(p).toEqual({ tables: { orders: 'lh.orders', cust: 'lh.customers' }, sql: OK });
    expect(readMulti(JSON.stringify(p))).toEqual({ tables: T, sql: OK });
    expect(readMulti('not json')).toEqual({ tables: [], sql: '' });
  });
  it('picks join keys and fills the templates', () => {
    const col = (n: string) => ({ column_name: n, data_type: 'string', row_count: 1, null_pct: 0, distinct_count: 1, min_value: '', max_value: '', top_values: '' });
    expect(guessKeys(COLS['lh.orders'].map(col), COLS['lh.customers'].map(col), 'order_id')).toEqual(['customer_id', 'customer_id']);
    expect(TEMPLATES[0].build('orders', 'cust', 'customer_id', 'customer_id')).toContain('LEFT JOIN cust ON orders.customer_id = cust.customer_id');
  });
});
