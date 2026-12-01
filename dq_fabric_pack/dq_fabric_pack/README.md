# DQ Framework on Microsoft Fabric: starter pack (synthetic data)

Built from *DQ Framework on Fabric - Design Document* (Tapas Guhathakurta, 19 Nov 2026). It covers phases 0-4 of the document
(discovery artefacts, foundation, engine, pipeline gate, reporting) with synthetic data you can replace with customer data later.
The custom workload app (Option C, phase 5) is not included. This pack is the engine and data model it will sit on.

## 1. What is in the pack

```
dq_data/                       <- upload this whole folder to  lh_dq > Files
  source/                      synthetic tables (CSV): bronze_sales_orders (22.7k rows), silver_sales_orders (22.1k),
                               fact_sales (22k), dim_customer (3,000), ref_country (10)
  config/                      dq_dataset.csv (5 datasets) | dq_rule.csv (53 rules) | dq_check_catalogue.csv (18 check types)
                               pilot_scope.csv (Step 1 sign-off sheet) | defect_manifest.csv (what was planted, per day)
notebooks/                     import into Fabric:  nb_dq_lib, nb_dq_setup, nb_dq_engine, nb_dq_profile, nb_dq_backfill
notebooks_src/                 same code as plain .py (what I tested)
generate_data.py               regenerate data any time:  python generate_data.py --end-date <yesterday> --days 14
tests/                         local_test.py, verify.py (independent pandas check)
```

## 2. Design decisions (so you do not have to)

| Decision | Choice | Why |
|---|---|---|
| Where rules live | `dq_rule` table, loaded from CSV now, from the DQ app later | Document principle: configuration over code |
| Engine | One PySpark library (`nb_dq_lib`) + one thin notebook (`nb_dq_engine`) | A new table needs rows in `dq_dataset` and `dq_rule`, not new code |
| Check types | All 18 in Section 3 of the document | `check_type` maps to a function. New type = 1 function + 1 registry line |
| Performance | All row-level rules counted in a single pass over the table | Section 5.2 step 4 |
| Incremental | `load_filter` param (e.g. `load_date = '2026-11-22'`); history checks (volume, z-score) still read the full table | Section 5.1 |
| Gate | `fail_on_critical=true` raises, so the pipeline stops. `false` returns JSON for an If Condition (**this is your "block Gold" decision, switchable in one parameter**) | Open question 2 in the document |
| Quarantine | Failing rows to `dq_quarantine` for Critical and Warning, capped at 5,000 rows per rule per run. Info rules are not quarantined. PII columns listed in `dq_dataset.pii_columns` are SHA-256 hashed | Sections 3 and 9.1 |
| Engine errors | A rule that errors is recorded as `Error`, counts as 0, and never as Passed | Section 9.4 reliability |
| Lakehouse | One `lh_dq` Lakehouse for the trial. Source tables sit inside it now. In production use OneLake shortcuts into `lh_dq` (the document's design) and change only `dq_dataset` | Keeps trial setup simple |
| Reporting | Engine tables plus 3 derived tables (`dq_score_daily`, `dq_dimension_daily`, `dq_rule_coverage`) for Power BI Direct Lake | Section 6.3 |

## 3. Build it in your Fabric trial (about 1-2 hours)

1. **Workspace and Lakehouse.** Create workspace `DQ-Dev`. Create a Lakehouse `lh_dq`. Create it **without** the "schemas" option.
2. **Upload data.** In `lh_dq` open Files, then Upload > Upload folder, and choose `dq_data`. You should see `Files/dq_data/source` and `Files/dq_data/config`.
3. **Import notebooks.** Workspace > Import > Notebook, and select all 5 `.ipynb` files. Open each notebook and attach `lh_dq` as the **default Lakehouse**.
4. **Run `nb_dq_setup`.** This creates the 7 DQ tables and 5 source tables and loads the config (expect 53 rules).
5. **Run `nb_dq_backfill`** (about 5-10 minutes). It replays 14 load dates, builds the trend data, and builds the reporting tables.
6. **Run `nb_dq_profile`** with `dataset_id = bronze.sales_orders` (or any table). It shows the profile and draft rules.
7. **Test the gate.** Run `nb_dq_engine` with `dataset_id = silver.sales_orders`, `load_filter = load_date = '2026-11-13'`, `as_of_ts = 2026-11-13 09:00:00`, `fail_on_critical = true`. It must fail with `R-SLV-002, R-SLV-003`.
8. **Pipeline** (see section 4) then **Power BI** (see section 5).

### Expected results (default data, end date 2026-11-22)

| Load date | What happens | Engine result |
|---|---|---|
| 11-13 | 4% null customer ids and 1.2% duplicate order keys | Silver **Failed** (R-SLV-002, R-SLV-003). Gold **Failed** on recon (R-GLD-007, -008) |
| 11-17 | Partial Silver load (-38%) and 30 orphan customers | Silver **Failed** (R-SLV-004 FK, R-SLV-016 recon). Gold **Failed** on FK |
| 11-20 | Volume spike (+73-84%) and order value up 15% | Bronze, Silver, Gold **Warning** (volume), z-score 8.7-8.9 (Info) |
| every day | Country "XX", discount over 30%, bad status, ship before order | Silver **Warning** (R-SLV-009, R-SLV-011) |
| dim_customer | 45 bad emails, 30 bad phones, 24 PAN, 12 GSTIN, 15 PIN, 8 country, 10 names, 5 future dates | **Warning**, score 99.67 |

Verified: the 22 row-level rules were recomputed independently in pandas and matched the engine counts exactly.

Note on scoring: a failed table-level check scores 0 (document, Section 8). So one Warning volume failure can pull a small table's score below 90%
(Bronze 86.5 on 11-20). Tune weights and thresholds with the data owners.

## 4. Pipeline (Section 6.1 pattern)

**`pl_dq_gate_demo`** (parameters: `load_date`)
1. Notebook activity **DQ Silver** runs `nb_dq_engine`. Base parameters:
   `dataset_id = silver.sales_orders`, `pipeline_run_id = @pipeline().RunId`,
   `load_filter = @concat('load_date = ''', pipeline().parameters.load_date, '''')`, `fail_on_critical = false`.
2. **If Condition** on `@equals(json(activity('DQ Silver').output.result.exitValue).gate, 'PASS')`.
   - **True:** your Gold refresh (Notebook, Dataflow or Copy activity).
   - **False:** a **Teams** activity (message with dataset and failed rules from the exit value), then a **Fail** activity so the run shows Failed.
3. Add the same pattern for **DQ Bronze** before the transform (`dataset_id = bronze.sales_orders`).

**`pl_dq_master`** (all active tables on a schedule)
Lookup activity (Lakehouse table `dq_dataset`, filter `is_active = true`), then ForEach over `@activity('Lookup1').output.value`, then a Notebook activity with `dataset_id = @item().dataset_id`.

To let Gold publish with a warning instead of blocking, change the If Condition (or `fail_on_critical`). No code change.

## 5. Power BI (Section 6.3)

1. In `lh_dq`, **New semantic model** (Direct Lake). Select: `dq_score_daily`, `dq_dimension_daily`, `dq_rule_coverage`, `dq_run`, `dq_result`, `dq_quarantine`, `dq_rule`, `dq_dataset`.
2. Relationships: `dq_dataset[dataset_id]` one-to-many to every other table on `dataset_id`; `dq_run[run_id]` to `dq_result[run_id]`.
3. Measures:
```DAX
Overall DQ Score   = AVERAGE ( dq_score_daily[dq_score] )
Datasets Failed    = CALCULATE ( DISTINCTCOUNT ( dq_score_daily[dataset_id] ), dq_score_daily[status] = "Failed" )
Failing Critical   = CALCULATE ( COUNTROWS ( dq_result ), dq_result[severity] = "Critical", dq_result[status] IN { "Fail", "Error" } )
Rule Pass Rate     = DIVIDE ( COUNTROWS ( FILTER ( dq_result, dq_result[status] = "Pass" ) ), COUNTROWS ( dq_result ) )
Quarantined Rows   = COUNTROWS ( dq_quarantine )
Open Quarantine    = CALCULATE ( COUNTROWS ( dq_quarantine ), dq_quarantine[remediation_status] = "New" )
```
4. Pages: Executive (overall score card, score by layer, 14-day line chart from `dq_score_daily`), Dimension (`dq_dimension_daily` matrix), Table drill-down (`dq_result` by rule), Failed records (`dq_quarantine`), Rule inventory (`dq_rule_coverage`).
5. Alerts: Power BI or Data Activator on `dq_score_daily[dq_score] < 90` (Teams to the owner) and a daily email subscription for Warnings.

## 6. Moving to customer data later (no code changes)

1. Land or shortcut the customer tables into `lh_dq`.
2. Add them to `config/dq_dataset.csv` (owner, SLA, primary key, load date column, PII columns).
3. Run `nb_dq_profile` for each table. Review the draft rules, then add the good ones to `config/dq_rule.csv` (copy a row, change `check_type` and `params_json`).
4. Re-upload the config folder and run `load_config()` (setup cell 3). Run the engine. The dashboard picks the new tables up automatically.
5. Rule workshop output = `dq_rule.csv`. `pilot_scope.csv` is the Step 1 sign-off sheet (owners are synthetic placeholders).

## 7. Limits and assumptions

- Tested end to end on **local Spark 3.5 with Parquet tables**, not inside a live Fabric workspace. Delta-specific options (`overwriteSchema`), `%run`, `notebookutils.notebook.exit`, the pipeline expressions above and Lakehouse Files paths are untested. Expect small fixes on first run.
- Data is synthetic: Indian formats (PAN, GSTIN, PIN) are included because the document lists them; owner emails are fake (example.com).
- Freshness is measured against `as_of_ts` (default is now). The default data ends 2026-11-22, so a run days later will fail freshness. Regenerate with a newer `--end-date`, or pass `as_of_ts`.
- `unique` on incremental runs checks duplicates within the loaded batch only.
- Quarantine uses one query per failing rule (fine for the pilot). For very large tables, raise the cap deliberately or sample.
- The document's open questions (pilot owners, Gold blocking, alert channel, tenant admin, Azure subscription) still need real answers. Nothing here replaces them.
