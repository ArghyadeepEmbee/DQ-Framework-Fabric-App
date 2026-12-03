import { describe, expect, it } from 'vitest';
import type { Dataset } from './api';
import { makeMatcher } from './quarantineFilter';

const HOME = 'ws-home';
const ds = (dataset_id: string, lakehouse: string, workspace_id: string) => ({ dataset_id, lakehouse, workspace_id }) as Dataset;
const datasets = [
  ds('lh_retail.customers', 'lh_retail', 'ws-sales'), ds('lh_retail.orders', 'lh_retail', 'ws-sales'),
  ds('lh_marketing.leads', 'lh_marketing', 'ws-sales'), ds('lh_sales.orders_incoming', 'lh_sales', 'ws-sales'),
  ds('hub.table', 'lh_hub', ''),   // empty workspace id = the hub itself
];
const rows = [
  { dataset_id: 'lh_retail.customers', rule_id: 'R-CUS-002' }, { dataset_id: 'lh_retail.orders', rule_id: 'R-ORD-003' },
  { dataset_id: 'lh_marketing.leads', rule_id: 'R-LEA-002' }, { dataset_id: 'lh_marketing.leads', rule_id: 'R-LEA-003' },
  { dataset_id: 'lh_sales.orders_incoming', rule_id: 'R-INC-007' }, { dataset_id: 'hub.table', rule_id: 'R-HUB-001' },
];
const severity = (r: string) => (['R-CUS-002', 'R-ORD-003', 'R-LEA-002', 'R-INC-007'].includes(r) ? 'Critical' : 'Warning');
const pick = (f: Partial<{ ws: string; lh: string; ds: string; severity: string }>) => {
  const { matches } = makeMatcher(datasets, { ws: 'ALL', lh: 'ALL', ds: 'ALL', severity: 'ALL', ...f }, HOME, severity);
  return rows.filter((r) => matches(r.dataset_id, r.rule_id)).map((r) => `${r.dataset_id}/${r.rule_id}`);
};

describe('quarantine filter', () => {
  it('lets everything through when nothing is selected', () => expect(pick({})).toHaveLength(6));
  it('keeps only the chosen lakehouse (rows, not only the count)', () => {
    expect(pick({ lh: 'lh_marketing' })).toEqual(['lh_marketing.leads/R-LEA-002', 'lh_marketing.leads/R-LEA-003']);
    expect(pick({ lh: 'lh_retail' })).toEqual(['lh_retail.customers/R-CUS-002', 'lh_retail.orders/R-ORD-003']);
  });
  it('treats an empty workspace id as the hub workspace', () => {
    expect(pick({ ws: HOME })).toEqual(['hub.table/R-HUB-001']);
    expect(pick({ ws: 'ws-sales' })).toHaveLength(5);
  });
  it('narrows by dataset and by severity on top of the lakehouse', () => {
    expect(pick({ lh: 'lh_marketing', ds: 'lh_marketing.leads', severity: 'Warning' })).toEqual(['lh_marketing.leads/R-LEA-003']);
    expect(pick({ severity: 'Critical' })).toHaveLength(4);
  });
  it('shows nothing for a dataset outside the chosen lakehouse', () => expect(pick({ lh: 'lh_marketing', ds: 'lh_retail.orders' })).toEqual([]));
});
