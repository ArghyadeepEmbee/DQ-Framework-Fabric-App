# Fabric item IDs

Workspace: **DQ-Dev**  
Workspace ID: `6d46ec7d-3f23-41a9-aca2-78efe8b12cc9`

| Item | Type | ID |
| --- | --- | --- |
| `pl_dq_gate_demo` | Data pipeline | `bdacd17f-7d1a-4804-a2e5-0133201f39ae` |
| `pl_dq_gate` | Data pipeline | `78c1d199-87fe-4d0f-b69a-c7abcd1038b7` |
| `pl_dq_master` | Data pipeline | `7c3b99eb-6f44-48ad-9a63-34ca458c6ece` |
| `pl_dq_orchestrator` | Data pipeline | `41085113-2d2f-490f-9cf4-80d2f488e3ef` |
| `nb_dq_engine` | Notebook | `86ed6ca4-4e4c-43f8-be0c-530c9a2e9cc4` |
| `nb_dq_profile` | Notebook | `5fe519b3-3ad4-4ecd-8856-060f89909869` |
| `DQ Model` | Semantic model | `bfe7fda6-e93b-451e-a3d1-e7b17de73d08` |
| `DQ Dashboard` | Report | `9362fbc5-d6fe-4d76-9f3f-ab94082a2083` |
| `sqldb_dq_config` | SQL database | `bac33bd4-4efc-4f56-9a72-af81e15fe4c8` |

## Parameters

| Item | Parameters |
| --- | --- |
| `pl_dq_gate_demo` | `load_date` |
| `pl_dq_master` | `load_date` (optional string), `as_of_ts` (optional string) |
| `nb_dq_engine` | `dataset_id`, `pipeline_run_id`, `load_filter`, `as_of_ts`, `fail_on_critical` |
| `nb_dq_profile` | `dataset_id` |
