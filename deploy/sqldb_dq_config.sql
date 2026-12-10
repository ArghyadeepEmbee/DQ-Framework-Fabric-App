-- Config database for the DQ app (Fabric App guide, step 1.1). The app writes edits here; nb_dq_config_sync applies them to lh_dq.
IF OBJECT_ID('dbo.rule_edit') IS NULL
CREATE TABLE dbo.rule_edit (
  edit_id INT IDENTITY PRIMARY KEY,
  rule_id NVARCHAR(40) NOT NULL, dataset_id NVARCHAR(100) NOT NULL,
  column_name NVARCHAR(200) NULL, dimension NVARCHAR(40) NULL,
  check_type NVARCHAR(60) NOT NULL, params_json NVARCHAR(MAX) NULL,
  threshold_pct DECIMAL(5,2) NOT NULL, severity NVARCHAR(20) NOT NULL,
  weight INT NULL, is_active BIT NOT NULL DEFAULT 1,
  description NVARCHAR(400) NULL,
  modified_by NVARCHAR(200) NULL, modified_at DATETIME2 DEFAULT SYSUTCDATETIME(),
  applied BIT NOT NULL DEFAULT 0);
GO
IF OBJECT_ID('dbo.dataset_edit') IS NULL
CREATE TABLE dbo.dataset_edit (
  edit_id INT IDENTITY PRIMARY KEY,
  dataset_id NVARCHAR(100) NOT NULL, lakehouse NVARCHAR(100), schema_name NVARCHAR(100),
  table_name NVARCHAR(200) NOT NULL, layer NVARCHAR(20), domain NVARCHAR(100),
  primary_key NVARCHAR(200), owner_email NVARCHAR(200), sla_hours INT,
  load_date_column NVARCHAR(100), pii_columns NVARCHAR(400), is_active BIT NOT NULL DEFAULT 1,
  workspace_id NVARCHAR(100), lakehouse_id NVARCHAR(100),
  modified_by NVARCHAR(200), modified_at DATETIME2 DEFAULT SYSUTCDATETIME(),
  applied BIT NOT NULL DEFAULT 0);
GO
IF OBJECT_ID('dbo.remediation_edit') IS NULL
CREATE TABLE dbo.remediation_edit (
  edit_id INT IDENTITY PRIMARY KEY,
  dataset_id NVARCHAR(100) NOT NULL, rule_id NVARCHAR(40) NOT NULL,
  record_key NVARCHAR(200) NOT NULL, status NVARCHAR(20) NOT NULL,
  modified_by NVARCHAR(200), modified_at DATETIME2 DEFAULT SYSUTCDATETIME(),
  applied BIT NOT NULL DEFAULT 0);
GO
-- Audit log (v3): one row per user action in the app. Written only by the app's server functions, which stamp the
-- signed-in user's verified email; never edited or swept (deleting a dataset keeps its audit rows).
IF OBJECT_ID('dbo.audit_log') IS NULL
CREATE TABLE dbo.audit_log (
  audit_id BIGINT IDENTITY PRIMARY KEY,
  at_utc DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  user_email NVARCHAR(256) NOT NULL,
  area NVARCHAR(30) NOT NULL,            -- Datasets, Rules, Run, Schedule, Quarantine
  action NVARCHAR(80) NOT NULL,          -- e.g. 'Rule edited', 'Dataset deleted', 'Record assigned'
  target NVARCHAR(400) NULL,             -- dataset id, rule id or dataset/rule/record key
  details NVARCHAR(2000) NULL,
  outcome NVARCHAR(30) NULL);            -- Saved, Started, Completed, Failed
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_audit_log_at')
CREATE INDEX ix_audit_log_at ON dbo.audit_log (at_utc DESC);
GO
-- Quarantine assignments (v3): append-only; the newest row of a dataset/rule/record is its current assignee
-- (assigned_to NULL = unassigned). Older rows are the assignment history. Written only by the server functions.
IF OBJECT_ID('dbo.quarantine_assignment') IS NULL
CREATE TABLE dbo.quarantine_assignment (
  assignment_id BIGINT IDENTITY PRIMARY KEY,
  dataset_id NVARCHAR(100) NOT NULL, rule_id NVARCHAR(40) NOT NULL, record_key NVARCHAR(200) NOT NULL,
  assigned_to NVARCHAR(256) NULL, assigned_to_name NVARCHAR(256) NULL,
  assigned_by NVARCHAR(256) NOT NULL,
  assigned_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_quarantine_assignment_key')
CREATE INDEX ix_quarantine_assignment_key ON dbo.quarantine_assignment (dataset_id, rule_id, record_key, assignment_id DESC);
GO
-- Dataset contacts and lineage (v3): who is alerted for a dataset, and which dataset is its previous stage (source).
-- Written by the app's server functions; read by them and by the DQ engine (alerts, previous-stage suggestions).
IF OBJECT_ID('dbo.dataset_setting') IS NULL
CREATE TABLE dbo.dataset_setting (
  dataset_id NVARCHAR(100) NOT NULL PRIMARY KEY,
  previous_stage NVARCHAR(100) NULL,       -- dataset_id of the previous stage (e.g. the Bronze table a Silver table is built from)
  data_owner NVARCHAR(256) NULL, data_engineer_1 NVARCHAR(256) NULL, data_engineer_2 NVARCHAR(256) NULL,
  updated_by NVARCHAR(256) NULL, updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
-- App-wide settings (v3): audit_retention_days (30-365), alert_flow_url (mail flow webhook), ...
IF OBJECT_ID('dbo.app_setting') IS NULL
CREATE TABLE dbo.app_setting (
  setting_key NVARCHAR(60) NOT NULL PRIMARY KEY, setting_value NVARCHAR(2000) NULL,
  updated_by NVARCHAR(256) NULL, updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
-- Governance item policy (v3): which item types may exist in a workspace. Items of other types are flagged in the app.
IF OBJECT_ID('dbo.gov_item_policy') IS NULL
CREATE TABLE dbo.gov_item_policy (
  workspace_id NVARCHAR(36) NOT NULL PRIMARY KEY,
  workspace_name NVARCHAR(256) NULL,
  allowed_types NVARCHAR(2000) NOT NULL,   -- comma-separated Fabric item types, e.g. Lakehouse,Notebook,DataPipeline
  updated_by NVARCHAR(256) NULL, updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
-- Live configuration (v3): the app's functions write datasets, rules and profiles here and they show at once. The DQ tables
-- in lh_dq (dq_dataset, dq_rule, dq_profile, history) are brought up to date by sync_config() in nb_dq_lib at the start and
-- end of every check job. A row is waiting for that sync while synced_at is NULL or older than updated_at.
IF OBJECT_ID('dbo.cfg_dataset') IS NULL
CREATE TABLE dbo.cfg_dataset (
  dataset_id NVARCHAR(200) NOT NULL PRIMARY KEY,
  lakehouse NVARCHAR(256) NULL, schema_name NVARCHAR(128) NULL, table_name NVARCHAR(256) NOT NULL, layer NVARCHAR(20) NULL,
  domain NVARCHAR(200) NULL, primary_key NVARCHAR(1000) NULL, owner_email NVARCHAR(256) NULL, sla_hours INT NULL,
  load_date_column NVARCHAR(256) NULL, pii_columns NVARCHAR(2000) NULL, is_active BIT NOT NULL DEFAULT 0,
  workspace_id NVARCHAR(36) NULL, lakehouse_id NVARCHAR(36) NULL, workspace_name NVARCHAR(256) NULL, onboarded_at DATETIME2 NULL,
  updated_by NVARCHAR(256) NULL, updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), synced_at DATETIME2 NULL);
GO
IF OBJECT_ID('dbo.cfg_rule') IS NULL
CREATE TABLE dbo.cfg_rule (
  rule_id NVARCHAR(60) NOT NULL PRIMARY KEY,
  dataset_id NVARCHAR(200) NOT NULL, column_name NVARCHAR(1000) NULL, dimension NVARCHAR(60) NULL, check_type NVARCHAR(80) NOT NULL,
  params_json NVARCHAR(MAX) NULL, threshold_pct DECIMAL(5,2) NOT NULL, severity NVARCHAR(20) NOT NULL, weight INT NULL,
  is_active BIT NOT NULL DEFAULT 1, description NVARCHAR(2000) NULL, version INT NOT NULL DEFAULT 1,
  modified_by NVARCHAR(256) NULL, updated_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), synced_at DATETIME2 NULL);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_cfg_rule_dataset')
CREATE INDEX ix_cfg_rule_dataset ON dbo.cfg_rule (dataset_id);
GO
-- check types the rules may use (copied from lh_dq.dq_check_catalogue by the sync)
IF OBJECT_ID('dbo.cfg_check_catalogue') IS NULL
CREATE TABLE dbo.cfg_check_catalogue (check_type NVARCHAR(80) NOT NULL PRIMARY KEY, dimension NVARCHAR(60) NULL);
GO
-- datasets deleted in the app: their history (runs, results, quarantine, profile, reporting rows) is removed by the next sync
IF OBJECT_ID('dbo.cfg_dataset_purge') IS NULL
CREATE TABLE dbo.cfg_dataset_purge (
  purge_id INT IDENTITY PRIMARY KEY, dataset_id NVARCHAR(200) NOT NULL,
  requested_by NVARCHAR(256) NULL, requested_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), purged_at DATETIME2 NULL);
GO
-- column profiles made by the app's profileTable function (SQL analytics endpoint); copied to lh_dq.dq_profile by the sync
IF OBJECT_ID('dbo.cfg_profile') IS NULL
CREATE TABLE dbo.cfg_profile (
  profile_id BIGINT IDENTITY PRIMARY KEY, dataset_id NVARCHAR(200) NOT NULL, column_name NVARCHAR(256) NOT NULL, data_type NVARCHAR(100) NULL,
  row_count BIGINT NULL, null_count BIGINT NULL, null_pct FLOAT NULL, distinct_count BIGINT NULL, min_value NVARCHAR(400) NULL,
  max_value NVARCHAR(400) NULL, top_values NVARCHAR(MAX) NULL, profiled_at DATETIME2 NOT NULL, synced_at DATETIME2 NULL);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_cfg_profile_dataset')
CREATE INDEX ix_cfg_profile_dataset ON dbo.cfg_profile (dataset_id, profiled_at);
GO
-- Previous-stage suggestions (v3), written by the DQ engine for the quarantined records of each run. Only the latest run
-- of a dataset is kept (the quarantine page shows the latest run).
IF OBJECT_ID('dbo.quarantine_suggestion') IS NULL
CREATE TABLE dbo.quarantine_suggestion (
  suggestion_id BIGINT IDENTITY PRIMARY KEY,
  run_id NVARCHAR(64) NOT NULL, dataset_id NVARCHAR(100) NOT NULL, rule_id NVARCHAR(40) NOT NULL, record_key NVARCHAR(200) NOT NULL,
  previous_stage NVARCHAR(100) NULL,
  verdict NVARCHAR(40) NOT NULL,           -- source_issue, changed_in_transformation, source_issue_and_changed, created_at_this_stage, combined_at_this_stage, not_comparable
  current_value NVARCHAR(400) NULL, previous_value NVARCHAR(400) NULL,
  suggestion NVARCHAR(1000) NOT NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME());
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_quarantine_suggestion_key')
CREATE INDEX ix_quarantine_suggestion_key ON dbo.quarantine_suggestion (dataset_id, rule_id, record_key);
GO
-- Fixes queued from the Quarantine page (v4): "set this column of this record to ...". nb_dq_apply_fixes writes them into the
-- dataset's table (one record by its primary key), keeps the old value so a fix can be undone, and marks the row Applied / Failed.
-- status: Pending -> Applied | Failed | Cancelled;  Applied -> Undo (requested) -> Undone | Failed
IF OBJECT_ID('dbo.cfg_fix') IS NULL
CREATE TABLE dbo.cfg_fix (
  fix_id BIGINT IDENTITY PRIMARY KEY,
  dataset_id NVARCHAR(200) NOT NULL, rule_id NVARCHAR(100) NULL, record_key NVARCHAR(400) NOT NULL, column_name NVARCHAR(256) NOT NULL,
  op NVARCHAR(20) NOT NULL,                 -- set, upper, lower, title, trim, null
  new_value NVARCHAR(MAX) NULL,             -- the value for op = set
  old_value NVARCHAR(MAX) NULL, applied_value NVARCHAR(MAX) NULL,   -- filled by the notebook
  status NVARCHAR(20) NOT NULL DEFAULT 'Pending', message NVARCHAR(1000) NULL,
  requested_by NVARCHAR(256) NULL, requested_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(), applied_at DATETIME2 NULL);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_cfg_fix_status')
CREATE INDEX ix_cfg_fix_status ON dbo.cfg_fix (status, dataset_id);
GO
