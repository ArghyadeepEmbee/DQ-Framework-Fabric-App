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
  action NVARCHAR(20) NOT NULL DEFAULT 'upsert', delete_history BIT NOT NULL DEFAULT 0,
  modified_by NVARCHAR(200), modified_at DATETIME2 DEFAULT SYSUTCDATETIME(),
  applied BIT NOT NULL DEFAULT 0);
GO
IF COL_LENGTH('dbo.dataset_edit', 'action') IS NULL ALTER TABLE dbo.dataset_edit ADD action NVARCHAR(20) NOT NULL CONSTRAINT DF_dataset_edit_action DEFAULT 'upsert';
IF COL_LENGTH('dbo.dataset_edit', 'delete_history') IS NULL ALTER TABLE dbo.dataset_edit ADD delete_history BIT NOT NULL CONSTRAINT DF_dataset_edit_delete_history DEFAULT 0;
GO
IF OBJECT_ID('dbo.remediation_edit') IS NULL
CREATE TABLE dbo.remediation_edit (
  edit_id INT IDENTITY PRIMARY KEY,
  dataset_id NVARCHAR(100) NOT NULL, rule_id NVARCHAR(40) NOT NULL,
  record_key NVARCHAR(200) NOT NULL, status NVARCHAR(20) NOT NULL,
  modified_by NVARCHAR(200), modified_at DATETIME2 DEFAULT SYSUTCDATETIME(),
  applied BIT NOT NULL DEFAULT 0);
