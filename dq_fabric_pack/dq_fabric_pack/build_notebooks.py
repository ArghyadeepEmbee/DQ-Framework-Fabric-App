"""Converts notebooks_src/*.py (cells split by '# %% CELL') into Fabric-importable .ipynb files in notebooks/."""
import json, os, re
HERE = os.path.dirname(os.path.abspath(__file__)); SRC, OUT = os.path.join(HERE, "notebooks_src"), os.path.join(HERE, "notebooks")
os.makedirs(OUT, exist_ok=True)
TITLES = {
 "nb_dq_lib": "Reusable DQ engine library. Do not run on its own; other notebooks call it with `%run nb_dq_lib`.",
 "nb_dq_setup": "Step 1 - one-time setup: creates the DQ tables, loads the synthetic source tables and the rule configuration from the uploaded CSV folder.",
 "nb_dq_engine": "The generic DQ engine notebook. The pipeline calls this after each load (parameters: dataset_id, load_filter, fail_on_critical, ...).",
 "nb_dq_profile": "Profiles a table and proposes draft rules. Run before onboarding any new table.",
 "nb_dq_backfill": "Replays the engine over the last N load dates so the dashboard has trend data, then builds the reporting tables.",
}
def md(text): return {"cell_type": "markdown", "metadata": {}, "source": text.splitlines(True)}
def code(text, params=False):
    return {"cell_type": "code", "execution_count": None, "metadata": {"tags": ["parameters"]} if params else {}, "outputs": [], "source": text.rstrip().splitlines(True)}
for fn in sorted(os.listdir(SRC)):
    if not fn.endswith(".py"): continue
    name = fn[:-3]; raw = open(os.path.join(SRC, fn)).read()
    parts = re.split(r"^# %% CELL( PARAMETERS)?\n", raw, flags=re.M)
    cells = [md(f"# {name}\n{TITLES[name]}")]
    i = 1                                           # parts = [pre, flag1, body1, flag2, body2, ...]
    while i < len(parts):
        flag, body = parts[i], parts[i + 1]; i += 2
        body = body.strip("\n")
        if not body: continue
        body = body.replace("#@RUN nb_dq_lib", "%run nb_dq_lib")
        cells.append(code(body, params=bool(flag)))
    nb = {"nbformat": 4, "nbformat_minor": 5, "cells": cells,
          "metadata": {"language_info": {"name": "python"}, "kernel_info": {"name": "synapse_pyspark"},
                       "kernelspec": {"name": "synapse_pyspark", "display_name": "Synapse PySpark", "language": "Python"},
                       "microsoft": {"language": "python", "language_group": "synapse_pyspark"}}}
    json.dump(nb, open(os.path.join(OUT, f"{name}.ipynb"), "w"), indent=1)
    print("built", f"{name}.ipynb", len(cells), "cells")
