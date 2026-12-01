# %% CELL PARAMETERS
dataset_id = "silver.sales_orders"        # any dataset registered in dq_dataset

# %% CELL
#@RUN nb_dq_lib

# %% CELL
# Profile the table: null %, distinct count, min/max, top values, top patterns -> dq_profile
prof = profile_dataset(dataset_id)
display(prof.select("column_name", "data_type", "row_count", "null_pct", "distinct_count", "min_value", "max_value", "top_values"))

# %% CELL
# Draft rules proposed from the profile (is_active = false). A steward reviews them, then adds good ones to dq_rule.csv / the DQ app.
sug = suggest_rules(dataset_id)
display(sug)
# Optional: keep suggestions for review
# save_table(sug, "dq_rule_suggestion", "overwrite")
