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
