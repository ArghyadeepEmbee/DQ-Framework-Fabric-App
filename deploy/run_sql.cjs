// Runs a .sql file (batches split on GO lines) against sqldb_dq_config with your Azure CLI sign-in.
// usage (from the repo root):  node deploy/run_sql.cjs deploy/sqldb_dq_config.sql
// Needs `az login` and dq-console's npm install (it borrows the tedious driver of the functions package).
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Connection, Request } = require(path.join(__dirname, '..', 'dq-console', 'node_modules', 'tedious'));

const SERVER = 'ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com';
const DB = 'sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8';
const file = process.argv[2];
if (!file) { console.error('usage: node deploy/run_sql.cjs <file.sql>'); process.exit(2); }
const batches = fs.readFileSync(file, 'utf8').split(/^\s*GO\s*$/m).map((b) => b.trim()).filter(Boolean);
const token = execSync('az account get-access-token --resource https://database.windows.net/ --query accessToken -o tsv').toString().trim();

const conn = new Connection({
  server: SERVER,
  authentication: { type: 'azure-active-directory-access-token', options: { token } },
  options: { database: DB, encrypt: true, port: 1433, rowCollectionOnRequestCompletion: true },
});
const run = (sql) => new Promise((ok, fail) => conn.execSql(new Request(sql, (e, n, rows) => (e ? fail(e) : ok(rows)))));
conn.on('connect', async (err) => {
  if (err) { console.error('connect failed:', err.message); process.exit(1); }
  try {
    for (const b of batches) { await run(b); console.log('ok:', b.split('\n')[0].slice(0, 90)); }
    const rows = await run("SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('dbo') ORDER BY name");
    console.log('tables:', rows.map((r) => r[0].value).join(', '));
  } catch (e) { console.error('failed:', e.message); process.exitCode = 1; }
  conn.close();
});
conn.connect();
