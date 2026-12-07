# Versions and backups

This repo is the only place backups are kept. Nothing is backed up inside the Fabric lakehouse that the app works on.

There are three versions. Each has **code** (a Git tag) and, where it matters, **data** (a zip in `archive/`).

| Version | Git tag / branch | What it was | Data backup (`archive/`) |
|---|---|---|---|
| **v1** | tag `v1.0` (commit 3bda031) | First working framework. Everything inside DQ-Dev, in one lakehouse `lh_dq`. 7 datasets: five sales tables named bronze / silver / gold / reference, plus two small demo tables. Rules, engine, gate, dashboard, `dq-console` app. | `v1_run_history.zip`, `v1_source_data.zip` |
| **v2** | tag `v2-pre-revamp` (commit c2e97e9) | Hub-and-spoke. DQ-Dev is the hub, business data sits in other workspaces (DQ-Sales). Registry points at other workspaces, onboarding wizard, rule editing from the app, run buttons, quarantine filters. | `v3_run_history.zip` (the state just before the revamp) |
| **v3** | branch `v2-dev`, tag `v3.0-demo-data` | Data revamp. Five plain datasets in `lh_retail` and `lh_marketing`, no bronze/silver/gold names, 24 rules, defects planted on purpose. Registry reset. | none needed (rebuilt by `deploy/nb_dq_demo_reset.py`) |

### version not connected (tag `version-not-connected`, 3 Dec 2026)

Complete backup of the app and both workspaces before the stage-rule / onboarding changes: the sales flow with plain names (orders_incoming -> orders_validated -> sales_report, stage labels Bronze / Silver / Gold), 84 rules, dashboard measures aligned with the app. Everything is in `archive/version-not-connected/` (item definitions, inventory, schedules, every table as CSV). Read its README for what is included and how to restore.

## What each backup file contains

| File in `archive/` | Contents | Rows |
|---|---|---|
| `v1_run_history.zip` | The `dq_*` tables as they were at the end of v1: 7 datasets, 56 rules, 122 runs, 1,418 results, 4,333 quarantine rows, scores | 11 CSV files |
| `v1_source_data.zip` | The original generated sales data v1 was tested on: `bronze_sales_orders`, `silver_sales_orders`, `fact_sales`, `dim_customer`, `ref_country` | 5 CSV files |
| `v3_run_history.zip` | The `dq_*` tables at the end of v2, just before the revamp: 10 datasets, 62 rules, 172 runs, 1,881 results, 23,518 quarantine rows, scores, config log | 11 CSV files |

The old rules and datasets are also readable without unzipping in `deploy/seed/pre_revamp_v2/`.

The zip name `v3_run_history` is a leftover from when the backup was taken. It holds the **end of v2** data, taken just before the v3 revamp.

## How to go back to a version

- **Code:** `git checkout v1.0` or `git checkout v2-pre-revamp`.
- **Data:** unzip the matching file and load the CSVs into the `dq_*` tables.
- **Demo data of v3:** run `deploy/nb_dq_demo_data.py` then `deploy/nb_dq_demo_reset.py`.

## Branches

- `main`: the latest released state. Merged from `v2-dev` on 2026-12-02 and again on 2026-12-07 (commit c234c11, the app as published in DQ-Dev on 2026-12-06: theme picker, schedule switch, run date and time). Older versions are the tags above.
- `v2-dev`: working branch for v2 and v3, closed on 2026-12-07; same content as `main` at c234c11.
- `v3-dev`: working branch from 2026-12-07 on. A full copy of `v2-dev` at c234c11 (tag `v3-dev-start-2026-12-07` marks the starting point). New work goes here.

## Privacy

Quarantine rows carry personal columns, hashed by the engine. The repo is private. Keep it private while `archive/` is here.
