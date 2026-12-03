# Backup: version not connected (3 Dec 2026)

A complete snapshot of the DQ app and both Fabric workspaces as they were on 3 Dec 2026, before the stage-rule / onboarding changes.
Git tag: **`version-not-connected`** (this folder plus all code in the repo at that tag).

## What is in this backup

| Folder | Contents |
|---|---|
| (repo at the tag) | All source: the dq-console app (`dq-console/`), notebooks, pipelines, model and report builders, seeds (`deploy/`) |
| `definitions/DQ-Dev/` | Exported Fabric item definitions: every notebook (ipynb), every pipeline (JSON), DQ Model (model), DQ Dashboard (report), sqldb_dq_config (SQL database), the dq-console app backend, the dq_console_connector function, the GraphQL API |
| `inventory/` | Item lists of DQ-Dev and DQ-Sales (ids, types, names), pipeline schedules, and the export summary (what could and could not be exported) |
| `data/*.zip` | Every table as CSV: lh_dq (all dq_* framework tables), lh_dq_demo2, the four DQ-Sales lakehouses (lh_sales, lh_crm, lh_retail, lh_marketing) and the config database (rule_edit, dataset_edit, remediation_edit). Row counts in `data/_row_counts.json` |

## State at backup time

- Datasets: 14 rows in dq_dataset (sales flow orders_incoming / orders_validated / sales_report with stage labels Bronze / Silver / Gold, lh_crm customers / countries / leads, lh_retail customers / products / orders, lh_marketing leads / countries, plus inactive test entries).
- Rules: 84 in dq_rule (R-INC-007 switched off). Runs: 34. Quarantine rows: 2,587.
- Sample orders cover 9 to 28 Nov 2026. Schedule: pl_dq_orchestrator daily 11:30 India Standard Time (enabled).
- App: dq-console, https://high-petal-f2dfd5f1be-southeastasia.webapp.fabricapps.net (item 9d57f57d-4f2a-4995-a1ae-a756f53c8981).
- Teams alerts: channel dq-alerts in team DQ Alerts, through a connection owned by Arghyadeep Paul.

## Not included (cannot be exported by the Fabric API)

- Lakehouses and SQL endpoints as items: their tables are in `data/` instead; the lakehouses themselves must be re-created empty.
- The Power BI dashboard "DQ Alerts" (a pinned dashboard, no export API).
- The UserDataFunction item "dq-console": its code is in `dq-console/packages/functions/` in the repo.
- Connections (Teams, Invoke pipeline): owned by a person; re-create them and update the connection ids in the pipeline JSON.

## How to restore

1. `git checkout version-not-connected`.
2. Re-create the lakehouses (lh_dq in DQ-Dev; lh_sales, lh_crm, lh_retail, lh_marketing in DQ-Sales) and load the CSVs from `data/` into Delta tables with the same names (dbo schema).
3. Import the item definitions from `definitions/` (Fabric "update definition" API or Git integration), or redeploy with the scripts in `deploy/` (deploy_pipelines.ps1, deploy_etl_notebooks.ps1, run_adhoc.ps1 -Keep, deploy_model.ps1, deploy_report.ps1).
4. Load the config database tables from `data/DQ-Dev__sqldb_dq_config.zip`.
5. Deploy the app: `cd dq-console; npm install; npx rayfin up`.

The data contains generated demo data only; personal columns in quarantine are hashed. Keep the repository private.
