# DQ-Dev deploy scripts (steps 10-11 of the build guide)

Everything here talks to the Fabric REST API as whoever is signed in to `az` (needs Contributor on DQ-Dev).
All scripts are idempotent: they update an item if it exists, create it otherwise.

| File | What it does |
|---|---|
| `pl_dq_gate.json` | Universal gate for one dataset: `DQ check` (nb_dq_engine, fail_on_critical=false) -> if gate = PASS the run succeeds, else `Teams - gate blocked` then `Stop - gate blocked` (Fail, message lists the Critical rules). Parameters `dataset_id`, `load_filter`, `as_of_ts`. |
| `pl_dq_master.json` | Lookup `dq_dataset` -> Filter `is_active` -> ForEach (sequential) nb_dq_engine -> `Rebuild reporting tables` (nb_dq_reporting). Optional params `load_date` (applied only to tables that have a `load_date_column`) and `as_of_ts`. |
| `nb_dq_reporting.ipynb` | `%run nb_dq_lib` + `build_reporting()`, so dq_score_daily / dq_dimension_daily / dq_rule_coverage stay current after pipeline runs. |
| `deploy_pipelines.ps1` | Creates nb_dq_reporting (once) and creates/updates both pipelines, filling in workspace, notebook and Lakehouse ids. |
| `run_pipeline.ps1` | Runs a pipeline with parameters and waits. `.\run_pipeline.ps1 -Name pl_dq_gate -Parameters @{ dataset_id = "lh_retail.orders" }` |
| `build_model.py` / `deploy_model.ps1` | Step 11 Direct Lake semantic model **DQ Model**: 8 tables, relationships, 7 measures. Refreshes it and prints a DAX smoke test. |
| `build_report.py` / `deploy_report.ps1` | Step 11 report **DQ Dashboard** (PBIR): Executive, Dimensions, Table detail, Failed records, Rule inventory. |

Model notes
- `dq_dataset[dataset_id]` filters every other table (one-to-many, single direction).
- `dq_run[run_id] -> dq_result[run_id]` is **inactive**: with it active there would be two paths from dq_dataset to dq_result,
  which the engine rejects. Use `CALCULATE ( ..., USERELATIONSHIP ( dq_result[run_id], dq_run[run_id] ) )` when needed.
- Fact tables do not filter each other (e.g. a `dq_score_daily[run_date]` slicer does not filter `dq_result`). Slice on `dq_dataset` columns,
  or add a shared date table later if cross-table date slicing is wanted.
- The lakehouse `lh_dq` was created with schemas enabled; all tables sit in `dbo`, which is what the model points at.
