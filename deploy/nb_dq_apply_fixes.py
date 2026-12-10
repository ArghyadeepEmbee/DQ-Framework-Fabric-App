dry_run = "0"                    # parameter: "1" = work out what would change and report it, write nothing
# %%
%run nb_dq_lib
# %%
# nb_dq_apply_fixes - writes the fixes queued on the app's Quarantine page (dbo.cfg_fix) into the datasets' tables.
# One fix = "set one column of one record (found by its primary key) to a value". Safety rules:
#  - the record must match exactly ONE row (a duplicated key is refused: remove the duplicate at the source instead)
#  - the primary key column is never changed; the new value must fit the column's type
#  - the old value is stored in cfg_fix.old_value, so "Undo" can put it back
#  - every outcome is written to the audit log; a failed fix never stops the others
import json
from delta.tables import DeltaTable

DRY = str(dry_run).strip() == "1"
try: sync_config(verbose=False)           # datasets saved in the app reach dq_dataset first
except Exception as ex: print(f"config sync skipped: {str(ex)[:300]}")

conn = cfg_sql()
def rows(q, *a):
    cur = conn.cursor(); cur.execute(q, *a); cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]

todo = rows("SELECT * FROM dbo.cfg_fix WHERE status IN ('Pending', 'Undo') ORDER BY dataset_id, fix_id")
print(f"{len(todo)} fix(es) waiting" + (" (dry run: nothing is written)" if DRY else ""))
done = {"Applied": 0, "Undone": 0, "Failed": 0, "Would apply": 0}

def finish(fix, status, message, old=None, applied=None):
    if DRY:                                   # a preview only leaves its verdict as the fix's message; the status stays
        print(f"  fix {fix['fix_id']} {fix['record_key']} / {fix['column_name']}: {status} - {message}")
        conn.cursor().execute("UPDATE dbo.cfg_fix SET message = ? WHERE fix_id = ?", f"Preview: {status.lower()} - {message}"[:900], fix["fix_id"]); conn.commit()
        return
    conn.cursor().execute("UPDATE dbo.cfg_fix SET status = ?, message = ?, old_value = COALESCE(?, old_value), applied_value = COALESCE(?, applied_value), applied_at = SYSUTCDATETIME() WHERE fix_id = ?",
                          status, message[:900], old, applied, fix["fix_id"])
    conn.commit()
    _audit(conn, "Quarantine", f"Fix {status.lower()}", fix["dataset_id"], f"{fix['record_key']} · {fix['column_name']} · {message}"[:1900], "Completed" if status in ("Applied", "Undone") else "Failed")
    conn.commit()

for did in sorted({f["dataset_id"] for f in todo}):
    mine = [f for f in todo if f["dataset_id"] == did]
    try:
        ds = get_dataset(did); pk = _cols(ds.get("primary_key"))
        if not pk: raise ValueError("the dataset has no primary key")
        ws, lh = (ds.get("workspace_id") or "").strip(), (ds.get("lakehouse_id") or "").strip()
        dt_tbl = DeltaTable.forPath(spark, f"abfss://{ws}@onelake.dfs.fabric.microsoft.com/{lh}/Tables/{ds.get('schema_name') or 'dbo'}/{ds['table_name']}") if ws and lh else DeltaTable.forName(spark, table_ref(ds))
        schema = {f.name: f.dataType for f in dt_tbl.toDF().schema.fields}
        key = F.concat_ws("|", *[F.col(c).cast("string") for c in pk])
    except Exception as ex:
        for f in mine: done["Failed"] += 1; finish(f, "Failed", f"could not open the table: {str(ex)[:300]}")
        continue
    for f in mine:
        col, undo = f["column_name"], f["status"] == "Undo"
        try:
            if col not in schema: raise ValueError(f"column {col} is not in the table")
            if col in pk: raise ValueError("the primary key cannot be changed")
            cur_df = dt_tbl.toDF().filter(key == f["record_key"])
            n = cur_df.count()
            if n == 0: raise ValueError("no row has this key (it may have been changed or removed since the check)")
            if n > 1: raise ValueError(f"{n} rows share this key; remove the duplicates at the source first")
            old = cur_df.select(F.col(col).cast("string")).first()[0]
            c = F.col(col).cast("string")
            if undo:
                if f["old_value"] is None: new_expr, new_txt = F.lit(None).cast(schema[col]), None
                else: new_expr, new_txt = F.lit(f["old_value"]).cast(schema[col]), f["old_value"]
            else:
                op = f["op"]
                expr = {"set": F.lit(f["new_value"]), "upper": F.upper(c), "lower": F.lower(c), "title": F.initcap(c), "trim": F.trim(c), "null": F.lit(None).cast("string")}.get(op)
                if expr is None: raise ValueError(f"unknown fix '{op}'")
                new_txt = cur_df.select(expr.alias("v")).first()[0]
                new_expr = F.lit(None).cast(schema[col]) if new_txt is None else F.lit(new_txt).cast(schema[col])
            if new_txt is not None:                       # the value must fit the column's type
                ok = spark.range(1).select(F.expr(f"try_cast('{str(new_txt).replace(chr(39), chr(39) * 2)}' as {schema[col].simpleString()})").alias("v")).first()[0]
                if ok is None: raise ValueError(f"'{_SHORT(new_txt, 40)}' does not fit the column type {schema[col].simpleString()}")
            if old == new_txt and not undo: raise ValueError("the value is already like that, nothing to change")
            if DRY:
                done["Would apply"] += 1; finish(f, "Would apply", f"{_SHORT(old, 40)} -> {_SHORT(new_txt, 40)}"); continue
            dt_tbl.update(condition=key == f["record_key"], set={col: new_expr})
            if undo: done["Undone"] += 1; finish(f, "Undone", f"restored {_SHORT(new_txt, 60) if new_txt is not None else 'empty'}", applied=new_txt)
            else: done["Applied"] += 1; finish(f, "Applied", f"{_SHORT(old, 60)} -> {_SHORT(new_txt, 60)}", old=old, applied=new_txt)
        except Exception as ex:
            done["Failed"] += 1; finish(f, "Failed", str(ex)[:600])
conn.close()
print(done)
notebookutils.notebook.exit(json.dumps({"dry_run": DRY, **done}))
