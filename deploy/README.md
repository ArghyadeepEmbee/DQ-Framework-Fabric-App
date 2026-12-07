# DQ-Dev deploy scripts (steps 10-11 of the build guide)

Everything here talks to the Fabric REST API as whoever is signed in to `az` (needs Contributor on DQ-Dev).
All scripts are idempotent: they update an item if it exists, create it otherwise.

| File | What it does |
|---|---|
| `pl_dq_gate_demo.json` | Step 10 gate: `DQ Silver` (nb_dq_engine, fail_on_critical=false) -> If gate = PASS -> `Publish to Gold` (Wait stand-in) else `Stop pipeline` (Fail, message lists the Critical rules). Parameter `load_date`. |
| `pl_dq_master.json` | Lookup `dq_dataset` -> Filter `is_active` -> ForEach (sequential) nb_dq_engine -> `Rebuild reporting tables` (nb_dq_reporting). Optional params `load_date` (applied only to tables that have a `load_date_column`) and `as_of_ts`. |
| `nb_dq_reporting.ipynb` | `%run nb_dq_lib` + `build_reporting()`, so dq_score_daily / dq_dimension_daily / dq_rule_coverage stay current after pipeline runs. |
| `deploy_pipelines.ps1` | Creates nb_dq_reporting (once) and creates/updates both pipelines, filling in workspace, notebook and Lakehouse ids. |
| `run_pipeline.ps1` | Runs a pipeline with parameters and waits. `.\run_pipeline.ps1 -Name pl_dq_gate_demo -Parameters @{ load_date = "2026-11-14" }` |
| `build_model.py` / `deploy_model.ps1` | Step 11 Direct Lake semantic model **DQ Model**: 8 tables, relationships, 7 measures. Refreshes it and prints a DAX smoke test. |
| `nb_dq_standard_rules.py` | Writes the standard rule library per data stage (`dq_standard_rule`: 16 Bronze, 24 Silver, 20 Gold rules) and `dq_check_catalogue.data_stage`. Re-runnable; rules already on datasets are not touched. |
| `nb_dq_config_sync.py` | Applies the app's edits (sqldb_dq_config) to dq_dataset / dq_rule / dq_quarantine. Checks primary key, PII and load date columns exist; an active dataset needs a primary key; `domain = "__dq_action__:delete"` deletes a dataset with its rules and history. |
| `build_notebooks.ps1` | Builds uploadable `.ipynb` files from the `.py` sources into `fabric_notebooks\` (`-Push` also updates them in DQ-Dev, without running). |
| `nb_dq_lib.py` | The DQ engine library (`%run nb_dq_lib`), taken from the live notebook on 2026-12-07. Rules are validated without a Spark job each; the three reporting tables are written in parallel. |
| `nb_dq_run_selected.py` | The app's run buttons: checks up to 4 datasets at the same time in one Spark session, then rebuilds the reporting tables once. |
| `sqldb_dq_config.sql` / `run_sql.cjs` | Config database tables, including `audit_log` and `quarantine_assignment` (v3). Apply with `node deploy/run_sql.cjs deploy/sqldb_dq_config.sql` (uses your `az login`; re-runnable). |
| `build_report.py` / `deploy_report.ps1` | Step 11 report **DQ Dashboard** (PBIR): Executive, Dimensions, Table detail, Failed records, Rule inventory. |

Model notes
- `dq_dataset[dataset_id]` filters every other table (one-to-many, single direction).
- `dq_run[run_id] -> dq_result[run_id]` is **inactive**: with it active there would be two paths from dq_dataset to dq_result,
  which the engine rejects. Use `CALCULATE ( ..., USERELATIONSHIP ( dq_result[run_id], dq_run[run_id] ) )` when needed.
- Fact tables do not filter each other (e.g. a `dq_score_daily[run_date]` slicer does not filter `dq_result`). Slice on `dq_dataset` columns,
  or add a shared date table later if cross-table date slicing is wanted.
- The lakehouse `lh_dq` was created with schemas enabled; all tables sit in `dbo`, which is what the model points at.
