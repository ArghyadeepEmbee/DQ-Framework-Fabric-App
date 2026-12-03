# DQ Framework on Microsoft Fabric

A **metadata-driven data quality framework** for Microsoft Fabric, plus **DQ Console**, a Fabric App to see results, manage rules and onboard datasets without touching code.

> **Status:** `v2-dev` (hub-and-spoke). `DQ-Dev` is the central workspace. It checks business data that lives in other workspaces (here `DQ-Sales`), keeps all rules and results in its own lakehouse `lh_dq`, and never writes to the source tables. `v1.0` (tag) is the earlier single-workspace version. See [Roadmap](#roadmap).

---

## Contents

1. [What it does](#what-it-does)
2. [Architecture](#architecture)
3. [Concepts in plain words](#concepts-in-plain-words)
4. [Repository layout](#repository-layout)
5. [The quality engine](#the-quality-engine)
6. [Pipelines and the daily run](#pipelines-and-the-daily-run)
7. [DQ Console (the app)](#dq-console-the-app)
8. [Reporting: DQ Model and dashboard](#reporting-dq-model-and-dashboard)
9. [How a rule edit reaches the engine](#how-a-rule-edit-reaches-the-engine)
10. [Getting started](#getting-started)
11. [Everyday commands](#everyday-commands)
12. [Demo data and test scenarios](#demo-data-and-test-scenarios)
13. [Access and permissions](#access-and-permissions)
14. [Configuration reference](#configuration-reference)
15. [Testing](#testing)
16. [Troubleshooting](#troubleshooting)
17. [Known limitations](#known-limitations)
18. [Roadmap](#roadmap)

---

## What it does

- Checks tables against **rules stored as data**, not code. A new table needs rows in `dq_dataset` and `dq_rule`, not a new notebook.
- Supports **18 check types**: nulls, uniqueness, formats, allowed values, ranges, foreign keys, freshness, volume change, schema drift, reconciliation, anomalies and custom SQL.
- Scores each dataset (severity weighted) and makes a **gate decision**: a failed **Critical** rule means *BLOCK*, so bad data is not promoted to the next layer. Warning-only failures *PASS*.
- Keeps the **failing records** in a quarantine table (sensitive columns hashed) so a person can review and fix them.
- Runs **automatically every day at 11:30 IST**, posts blocks to a Teams channel, and refreshes a Power BI dashboard.
- Lets people **view results and edit rules in a web app**, with edits applied to the real rule table by a sync notebook.

## Architecture

```mermaid
flowchart LR
    subgraph Users
      U[Data steward / owner]
    end
    subgraph DQ-Dev["DQ-Dev workspace (central hub)"]
      APP[DQ Console<br/>Fabric App]
      CFG[(sqldb_dq_config<br/>rule and dataset edits)]
      SYNC[nb_dq_config_sync]
      LH[(lh_dq lakehouse<br/>dq_dataset, dq_rule, dq_run,<br/>dq_result, dq_quarantine, ...)]
      ENG[nb_dq_engine / nb_dq_lib]
      PIPE[pl_dq_orchestrator<br/>pl_dq_gate_demo, pl_dq_master]
      MODEL[DQ Model<br/>Direct Lake]
      DASH[DQ Dashboard<br/>Power BI]
    end
    U --> APP
    APP -- "writes edits" --> CFG
    CFG --> SYNC --> LH
    PIPE --> ENG
    ENG -- "reads by OneLake path" --> DATA[(DQ-Sales workspace<br/>lh_sales: bronze / silver / gold<br/>lh_crm: gold / ref)]
    ENG -- "results, scores, quarantine" --> LH
    LH --> MODEL --> DASH
    MODEL -- "DAX (read)" --> APP
    APP -- "starts jobs (Functions)" --> PIPE
    PIPE -- "blocked / failed" --> TEAMS[Teams channel]
```

Three ideas to keep in mind:

1. **Rules are data.** They live in the `dq_rule` table and are read at run time.
2. **The engine reads, it does not own.** It judges tables in any registered workspace and lakehouse; the data team builds them. The registry (`dq_dataset`) holds each table's `workspace_id`, `lakehouse_id`, schema and table, so a dataset can live anywhere the engine's identity can read.
3. **The app is thin.** It shows results (DAX on the model), saves edits (SQL config database) and starts existing jobs. It never runs checks itself.

## Concepts in plain words

| Term | Meaning here |
|---|---|
| **Workspace** | A team's area in Fabric. `DQ-Dev` holds the framework. |
| **Lakehouse** | Storage for tables. `lh_dq` holds the framework's own tables and, in v1, the demo business tables. |
| **Bronze / Silver / Gold** | Stages data moves through: Bronze = raw as it arrived, Silver = cleaned, Gold = business ready. A *Reference* layer holds lookup lists (for example valid country codes). These are labels for stages. The data team's pipelines do the processing. |
| **Notebook** | Python/Spark code that runs the engine, profiling, sync and so on. |
| **Pipeline** | A flow that runs steps in order and on a schedule. |
| **Gate** | A decision point after a check. Critical failure = stop. |
| **Severity** | `Critical` (weight 3), `Warning` (2), `Info` (1). |
| **SLA** | How fresh a table must be, in hours. Used by the freshness check. |
| **Quarantine** | The failing records saved for review. |
| **Direct Lake model** | The Power BI model (`DQ Model`) that reads the lakehouse tables directly. |

## Repository layout

```
dq_fabric_pack/dq_fabric_pack/   Core framework (original pack)
  notebooks_src/                 nb_dq_lib, nb_dq_engine, nb_dq_profile, nb_dq_setup, nb_dq_backfill (.py)
  notebooks/                     the same as .ipynb, for import into Fabric
  dq_data/config/                dq_dataset.csv, dq_rule.csv (53 rules), dq_check_catalogue.csv (18 types)
  dq_data/source/                synthetic demo tables (CSV)
  tests/                         local tests (independent pandas check of the engine)
deploy/                          Scripts and definitions that deploy and run things in DQ-Dev
  pl_dq_gate_demo.json           Gate pipeline: incoming -> validated -> sales report with checks and gates
  pl_dq_master.json              Sync config, check every active dataset, rebuild reporting
  pl_dq_orchestrator.json        Daily entry point: gate pipeline, then master pipeline
  nb_dq_config_sync.py           Applies app edits to the rule/dataset tables
  nb_dq_validate_orders.py      Sample data step: incoming orders -> validated orders
  nb_dq_build_sales_report.py          Sample data step: validated orders -> sales report
  nb_dq_add_day.py               Adds a synthetic load day (clean or incident)
  nb_dq_demo2_data.py            Creates a second demo lakehouse with dummy tables
  nb_dq_reporting.ipynb          Rebuilds the reporting tables
  nb_dq_maintenance.ipynb        Housekeeping on DQ tables
  sqldb_dq_config.sql            Schema of the config database the app writes to
  migration/                     v2 migration scripts and verification results (backup, copy to DQ-Sales, repoint, compare)
  build_model.py / deploy_model.ps1     Direct Lake semantic model "DQ Model"
  build_report.py / deploy_report.ps1   Report "DQ Dashboard"
  deploy_pipelines.ps1, deploy_etl_notebooks.ps1, run_pipeline.ps1, run_adhoc.ps1, ...
dq-console/                      The Fabric App (React + Vite, Rayfin SDK)
  packages/frontend/src/dq/      Screens: Overview, Results, Rules, Datasets, Quarantine, Run
  packages/functions/            Trusted server-side helpers (run jobs, browse lakehouses)
  rayfin/rayfin.yml              App services and connectors
  docs/                          Design document, UI prototype (HTML), Fabric item ids
```

## The quality engine

`nb_dq_engine` takes a `dataset_id` and runs every active rule for it through `nb_dq_lib`.

**Check types (18)**

| Dimension | Check types |
|---|---|
| Completeness | `not_null` |
| Uniqueness | `unique`, `duplicate_rows` |
| Validity | `data_type`, `regex`, `allowed_values`, `range` |
| Accuracy | `reference_match` |
| Consistency | `cross_column` |
| Referential integrity | `foreign_key` |
| Business rule | `custom_sql` |
| Timeliness | `freshness` |
| Volume | `row_count_min`, `volume_change` |
| Schema | `schema_drift` |
| Reconciliation | `recon_count`, `recon_sum` |
| Statistical | `anomaly_zscore` |

- **Row-level** checks (a pass percentage against a threshold) are counted in one pass over the table. **Table-level** checks (freshness, volume, schema, reconciliation, anomaly) are pass or fail.
- **Engine parameters:** `dataset_id`, `pipeline_run_id`, `load_filter` (for example `load_date = '2026-11-14'`), `as_of_ts` (the freshness clock), `fail_on_critical`.
- **Gate output:** the notebook returns a JSON result (`gate = PASS | BLOCK`, the failed Critical rules, the score). With `fail_on_critical = true` it raises instead, so a pipeline stops.
- **Scoring:** severity weighted average of rule pass percentages. A failed table-level check scores 0.
- **Quarantine:** failing rows for Critical and Warning rules, capped per rule per run. Columns listed in `pii_columns` are SHA-256 hashed. Info rules are not quarantined.
- **Errors:** a rule that errors is recorded as `Error` and counts as 0. It is never reported as passed.

**Framework tables in `lh_dq`:** `dq_dataset`, `dq_rule`, `dq_check_catalogue`, `dq_run`, `dq_result`, `dq_quarantine`, `dq_profile`, `dq_config_log`, and the derived `dq_score_daily`, `dq_dimension_daily`, `dq_rule_coverage`.

## Pipelines and the daily run

| Pipeline | Purpose |
|---|---|
| `pl_dq_orchestrator` | **Daily entry point, scheduled 11:30 India Standard Time.** Resolves the load date (today if empty), runs the gate pipeline, then the master pipeline (even if the gate blocked), and ends Failed if the gate blocked. |
| `pl_dq_gate_demo` | Per load date: DQ incoming, gate, Validate orders, DQ validated, gate, Build sales report, DQ sales report, gate. A block posts to Teams and fails the run. |
| `pl_dq_gate` | Universal gate for ONE dataset (any workspace, any layer): parameters `dataset_id`, `load_filter`, `as_of_ts`. Runs nb_dq_engine; PASS succeeds, BLOCK posts to Teams and fails the run. Use it from any client pipeline. |
| `pl_dq_master` | Sync config edits, look up active datasets, run the engine for each, rebuild the reporting tables. Never blocks. |

```
11:30 schedule -> orchestrator
   -> gate pipeline:  DQ Bronze -> [gate] -> Silver -> DQ Silver -> [gate] -> Gold -> DQ Gold -> [gate]
   -> master pipeline: sync edits -> check all datasets -> rebuild reporting tables
   -> dashboard + alerts
```

The Invoke pipeline steps need a *Fabric Data Pipelines* connection (created once in the portal). Its connection id is stored in `pl_dq_orchestrator.json`.

## DQ Console (the app)

A Fabric App built with the Rayfin SDK (React, Vite). It runs inside Fabric and reads/writes through connectors and Functions.

| Screen | What you can do |
|---|---|
| **Overview** | Overall score, blocked datasets, KPI cards, dataset cards with 14-day trend, top issues, score by dimension |
| **Results** | Pick a dataset and run date; see every rule result; open a rule for sample keys, failing records, a **suggested fix** (why it failed and what to do), and the generated check |
| **Rules** | Filter, switch on/off, create and edit rules (all 18 check types, with parameters), retire. Saves are applied automatically a few seconds later; "Apply edits now" runs the sync on demand |
| **Datasets** | All monitored tables with their workspace; **Onboard dataset** wizard: **workspace, lakehouse, table**, profile, suggested rules, add |
| **Quarantine** | Review failing records; mark *Fixed*, *In review*, *Accepted*; view the record |
| **Run & schedule** | Start checks for selected datasets (all datasets start `pl_dq_master`, one dataset starts `nb_dq_engine`); see run history and the schedule |

**How the app talks to Fabric**

- `dqmodel` connector: DAX queries on **DQ Model** (delegated, runs as the signed-in user; each user needs *Build* permission on the model).
- `dqconfig` connector: creates rows in the config database (`sqldb_dq_config`) as the app identity.
- Functions (`packages/functions`): `runItem`, `getJob` (start and poll an allow-listed pipeline or notebook), `listWorkspaces`, `listLakehouses`, `listLakehouseTables`. Only workspaces on the allow-list in `function_app.ts` can be browsed (DQ-Dev and DQ-Sales); add a spoke there on purpose.
- Only these targets can be started: `pl_dq_orchestrator`, `pl_dq_gate_demo`, `pl_dq_master`, `nb_dq_engine`, `nb_dq_profile`, `nb_dq_config_sync`.

## Reporting: DQ Model and dashboard

- **DQ Model**: a Direct Lake semantic model over the DQ tables (11 tables, 7 measures). `dq_dataset` filters every other table. The relationship `dq_run -> dq_result` is inactive; use `USERELATIONSHIP` when a query needs both.
- **DQ Dashboard**: a Power BI report with pages for Executive summary, Dimensions, Table detail, Failed records and Rule inventory.
- **Alerts and digest:** alerts email only their creator. Add other people to the report subscription or create their own alerts.

## How a rule edit reaches the engine

```
App form -> row in sqldb_dq_config (rule_edit / dataset_edit / remediation_edit, applied = 0)
         -> nb_dq_config_sync validates and applies (Delta merge into dq_rule / dq_dataset / dq_quarantine)
         -> logs every outcome in dq_config_log, marks the edit applied
         -> the next engine run uses the new rule
```

- The sync **replaces the whole row**, so the app always sends complete current values.
- Validation: known dataset, known check type, severity `Critical | Warning | Info`, threshold 0 to 100, parameters a JSON object, the table must exist. Refused edits are logged with the reason.
- The sync runs as the first step of `pl_dq_master`, or on demand with **Apply edits now**.
- The app can create any rule from the 18 existing check types. A brand-new kind of check needs a code change in `nb_dq_lib`.

## Getting started

### Prerequisites

- A Microsoft Fabric workspace on an active capacity (here `DQ-Dev`), with **Contributor** or higher for the person deploying.
- Azure CLI signed in: `az login`.
- PowerShell 7, Python 3.11, Node.js **22.13 or newer**.
- For the app: **Azure Functions Core Tools** (`winget install --id Microsoft.Azure.FunctionsCoreTools`).
- Fabric Apps (Rayfin) is a **preview** feature and must be enabled for the tenant.

### 1. Framework (lakehouse, notebooks, data)

Follow `dq_fabric_pack/dq_fabric_pack/README.md`:

1. Create the lakehouse `lh_dq` (the DQ-Dev instance uses **schemas enabled**, with tables in `dbo`).
2. Upload `dq_data/` to the lakehouse Files, import the notebooks, attach `lh_dq` as the default lakehouse.
3. Run `nb_dq_setup`, then `nb_dq_backfill`.

### 2. Config database and sync

1. Create the SQL database `sqldb_dq_config` in the workspace and run `deploy/sqldb_dq_config.sql`.
2. Create the sync notebook `nb_dq_config_sync` from `deploy/nb_dq_config_sync.py` (replace the `__SQL_SERVER__` and `__SQL_DB__` placeholders with the database's server and name).

### 3. Layer notebooks, pipelines, model, report

```powershell
cd deploy
.\deploy_etl_notebooks.ps1        # nb_dq_validate_orders, nb_dq_build_sales_report
.\deploy_pipelines.ps1            # gate demo, master, orchestrator
.\deploy_model.ps1                # DQ Model (refreshes and runs a DAX smoke test)
.\deploy_report.ps1               # DQ Dashboard
```

All scripts are idempotent: they update an item if it exists and create it otherwise. Pipeline definitions contain placeholders (`__WS__`, `__NB_ENGINE__`, ...) that the deploy script fills in. Edit the `deploy/*.json` files, never only the portal, or the next deploy overwrites the change.

### 4. The app

```powershell
cd dq-console
npm install
npm run dev -- --workspace-id <workspace id>   # or: npx rayfin dev --workspace-id <id>
```

Opens at `http://localhost:5173` using your own sign-in. Then to deploy:

```powershell
npm run typecheck; npm run build; npm run lint; npm test   # pre-deploy checks
npx rayfin up -n --workspace-id <id>                       # preview, changes nothing
npx rayfin up --json --workspace-id <id>                   # deploy
npx rayfin up connector apply --name dqconfig              # first time only
```

Item ids are listed in `dq-console/docs/fabric-ids.md`.

## Everyday commands

```powershell
# Run a pipeline and wait (prints each activity's result)
.\run_pipeline.ps1 -Name pl_dq_gate_demo -Parameters @{ load_date = "2026-11-14" }

# Add one synthetic load day to the demo data (clean or incident)
.\run_add_day.ps1 -LoadDate 2026-11-26 -Scenario clean

# Run a one-off notebook from a .py file (it RUNS the notebook, so use it with care)
.\run_adhoc.ps1 -Name nb_probe -CodeFile .\probe.py
```

## Demo data and test scenarios

Synthetic data only. It covers 9 to 22 Nov 2026, plus 26 Nov (clean) and 27 Nov (incident).

| Load date | What happens | Result |
|---|---|---|
| 13 Nov | Null customer ids and duplicate order keys | Silver **Failed** (R-SLV-002, R-SLV-003) |
| 14 Nov | Clean | Passes end to end (Bronze 1,607 rows, Silver 1,599, Gold 1,599) |
| 17 Nov | Partial load and orphan customers | Silver **Failed** (foreign key, reconciliation) |
| 20 Nov | Volume spike | **Warning** on volume checks |
| 26 Nov | Clean | Passes with only planted Warnings |
| 27 Nov | Null customers and duplicate order ids with different details | Blocked at Silver, Gold not published, Teams alert |

> Re-running the gate pipeline for a historical date **rebuilds that date's** Silver and Gold rows from Bronze, so the 17 Nov partial-load scenario no longer reproduces that way.
> Bronze has no data after 27 Nov. A scheduled run for today fails at Bronze until real data lands.

## Access and permissions

| Who or what | Needs | For |
|---|---|---|
| Person deploying scripts | **Contributor** or higher on the workspace, `az login` | `deploy/*.ps1`, running pipelines and notebooks |
| Every app user | **Build** permission on `DQ Model` | The app's DAX queries run as the signed-in user |
| The app identity | A role that can run items in the workspace, and access to `sqldb_dq_config` | Functions that start jobs, and saving edits |
| Pipeline connections | The connection owner shares it with each person who edits or runs the pipeline | Teams alerts, Invoke pipeline, lakehouse lookup (Manage connections and gateways, Manage users) |
| Alert and digest recipients | Added to the report subscription (digest) or an alert of their own | Email notifications |

## Configuration reference

**Engine notebook `nb_dq_engine`**

| Parameter | Meaning |
|---|---|
| `dataset_id` | Dataset to check, for example `silver.sales_orders` |
| `pipeline_run_id` | Id stored with the run (the pipeline passes its run id) |
| `load_filter` | Row filter for one batch, for example `load_date = '2026-11-14'` |
| `as_of_ts` | The clock used by freshness, for example `2026-11-14 09:00:00` |
| `fail_on_critical` | `true` raises on a Critical failure; `false` returns JSON for a pipeline gate |

**Pipelines**

| Pipeline | Parameters |
|---|---|
| `pl_dq_orchestrator` | `load_date` (empty = today in India time) |
| `pl_dq_gate_demo` | `load_date` |
| `pl_dq_master` | `load_date` (optional), `as_of_ts` (optional) |

**Rule columns (`dq_rule`):** `rule_id`, `dataset_id`, `column_name`, `dimension`, `check_type`, `params_json`, `threshold_pct`, `severity`, `is_active`, `description`, `version`.
**Dataset columns (`dq_dataset`):** `dataset_id`, `lakehouse`, `schema_name`, `table_name`, `layer`, `domain`, `primary_key`, `owner_email`, `sla_hours`, `load_date_column`, `pii_columns`, `is_active`.

Fabric item names and ids are in `dq-console/docs/fabric-ids.md`. Keep that file private: the repository should be private too.

## Testing

| What | Command |
|---|---|
| Engine, locally with a local Spark session | `python dq_fabric_pack/dq_fabric_pack/tests/local_test.py` |
| Independent recheck of row-level rules (pandas) | `python dq_fabric_pack/dq_fabric_pack/tests/verify.py` |
| App: types, build, lint, unit tests | `npm run typecheck`, `npm run build`, `npm run lint`, `npm test` (in `dq-console`) |
| Gate pass on a clean day | `.\run_pipeline.ps1 -Name pl_dq_gate_demo -Parameters @{ load_date = "2026-11-14" }` (expect Succeeded) |
| Gate block on a bad day | Same with `2026-11-27` (expect Failed at Silver and a Teams message) |

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `CapacityNotActive` on a run | The Fabric capacity is paused. Resume it, then run again. |
| Orchestrator Invoke steps fail with "external references connection cannot be found" | No Fabric Data Pipelines connection on the activity. Create or pick one and keep its id in `pl_dq_orchestrator.json`. |
| A person cannot open or run the orchestrator | The connection is owned by someone else. The owner adds them under Manage users. |
| App shows "Something went wrong. Sign in again" on the deployed URL | Sign-in or deployment issue. Open the app from the `dq-console` item in the workspace and re-check with `npx rayfin up status`. |
| `rayfin dev` fails with "Azure Functions Core Tools is not installed" | `winget install --id Microsoft.Azure.FunctionsCoreTools`, then restart the terminal. |
| App save fails with "No schema document exists for this artifact" | The `dqconfig` connector was not applied: `npx rayfin up connector apply --name dqconfig`. |
| App query fails with a permission error | The user lacks **Build** permission on `DQ Model`. |
| Overview numbers look wrong or stale | Reporting tables rebuild at the end of `pl_dq_master`; refresh the page after a run. |
| Scheduled run fails at Bronze | No data for that load date. Expected until real data lands (demo data ends 27 Nov). |
| A rule edit does not show | It applies on the next sync. Use **Apply edits now** and check `dq_config_log` for a refusal reason. |
| `git push` is refused | The remote has history that is not in your clone. Fetch and merge first. |
## Known limitations

- **Access for cross-workspace reads:** the identity that runs the notebooks (a person today) needs read access to each spoke workspace; the app's own identity needs it too for the wizard's workspace, lakehouse and table lists. The framework never writes to a spoke, except that the sample Bronze to Silver to Gold steps write the demo tables in DQ-Sales.
- **Edits apply on sync**, not instantly. Use **Apply edits now** or wait for the next pipeline run.
- **Fabric Apps is a preview feature.** Behaviour and limits may change.
- **Identity:** the pipelines' Teams and Invoke-pipeline connections are owned by a person. A service account is the longer-term fix.
- **Alerts** email only the person who created them.
- The sample Bronze to Silver and Silver to Gold steps are **demo scaffolding**. In a real setup the data team owns those pipelines.

## Roadmap

**v2 (`v2-dev`): hub and spoke**

Done:
- `DQ-Dev` is the central hub. Business data moved to the `DQ-Sales` workspace (`lh_sales` with schemas `bronze`, `silver`, `gold`; `lh_crm` with `gold` and `ref`).
- The registry (`dq_dataset`) holds `workspace_id` and `lakehouse_id`; the engine reads by OneLake path. All 53 rules were verified to give identical results on the DQ-Sales copies.
- The sample pipeline reads and writes the DQ-Sales tables through the registry, and the gate was re-tested (14 Nov passes, 27 Nov blocks at Silver).
- The wizard has a Workspace step; saves are applied automatically; failed rules show a suggested fix.

Next:
- Rename the dataset ids to match the new table names (history in about ten tables would be rewritten after a backup).
- Remove the old copies in `lh_dq` once everything has run cleanly (a `backup_v1` schema holds a copy of every table).
- Replace the personal pipeline connections with a service account, and add Uday to alerts.
- Move the hard-coded workspace ids into one configuration file.
## Contributing

Work on `v2-dev` (or a feature branch from it). Keep secrets out of Git: `.env`, `local.settings.json` and `rayfin/.env*` are ignored. Pipeline changes belong in `deploy/*.json`.




