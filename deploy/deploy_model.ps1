# Creates or updates the Direct Lake semantic model "DQ Model" on lh_dq, refreshes it, and runs a smoke-test DAX query.
param(
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9",
    [string]$ModelName = "DQ Model"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$pbi = "https://api.powerbi.com/v1.0/myorg"
$tok = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$h = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }
$ptok = az account get-access-token --resource https://analysis.windows.net/powerbi/api --query accessToken -o tsv
$ph = @{ Authorization = "Bearer $ptok"; "Content-Type" = "application/json" }

function Wait-Operation($resp) {
    if ($resp.StatusCode -ne 202) { return }
    $loc = $resp.Headers["Location"] | Select-Object -First 1
    do { Start-Sleep -Seconds 2; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in @("Running", "NotStarted"))
    if ($op.status -ne "Succeeded") { throw "Operation failed: $($op | ConvertTo-Json -Depth 6)" }
}

$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$lhId = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
$sql = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/lakehouses/$lhId").properties.sqlEndpointProperties

$out = Join-Path $env:TEMP "dq_model_build"
python -I "$PSScriptRoot\build_model.py" $sql.connectionString $sql.id $out | Out-Host
$parts = foreach ($p in "model.bim", "definition.pbism") {
    @{ path = $p; payload = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $out $p))); payloadType = "InlineBase64" }
}
$definition = @{ parts = @($parts) }

$existing = $items | Where-Object { $_.type -eq "SemanticModel" -and $_.displayName -eq $ModelName }
if ($existing) {
    $r = Invoke-WebRequest -Method Post -Headers $h -Body (@{ definition = $definition } | ConvertTo-Json -Depth 10) `
        "$api/workspaces/$WorkspaceId/semanticModels/$($existing.id)/updateDefinition"
    Wait-Operation $r; $modelId = $existing.id; "updated $ModelName"
} else {
    $r = Invoke-WebRequest -Method Post -Headers $h -Body (@{ displayName = $ModelName; definition = $definition } | ConvertTo-Json -Depth 10) `
        "$api/workspaces/$WorkspaceId/semanticModels"
    Wait-Operation $r
    $modelId = ((Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/semanticModels").value | Where-Object displayName -eq $ModelName).id
    "created $ModelName ($modelId)"
}

# Direct Lake "refresh" = reframe to the latest Delta versions
Invoke-RestMethod -Method Post -Headers $ph -Body '{"type":"full"}' "$pbi/groups/$WorkspaceId/datasets/$modelId/refreshes" | Out-Null
do { Start-Sleep -Seconds 5; $rf = (Invoke-RestMethod -Headers $ph "$pbi/groups/$WorkspaceId/datasets/$modelId/refreshes?`$top=1").value[0] } while ($rf.status -eq "Unknown")
"refresh: $($rf.status) $($rf.serviceExceptionJson)"

$dax = @'
EVALUATE
SUMMARIZECOLUMNS (
    dq_score_daily[run_date], dq_score_daily[dataset_id],
    "score", [Overall DQ Score], "failed", [Datasets Failed], "pass_rate", [Rule Pass Rate], "open_quarantine", [Open Quarantine]
)
ORDER BY dq_score_daily[run_date], dq_score_daily[dataset_id]
'@
$q = @{ queries = @(@{ query = $dax }); serializerSettings = @{ includeNulls = $true } } | ConvertTo-Json -Depth 5
$res = Invoke-RestMethod -Method Post -Headers $ph -Body $q "$pbi/groups/$WorkspaceId/datasets/$modelId/executeQueries"
$res.results[0].tables[0].rows | ForEach-Object { [pscustomobject]@{
    date = ([string]$_.'dq_score_daily[run_date]').Substring(0, 10); dataset = $_.'dq_score_daily[dataset_id]'
    score = $_.'[score]'; failed = $_.'[failed]'; pass_rate = $_.'[pass_rate]'; open_q = $_.'[open_quarantine]' } } |
    Format-Table -AutoSize | Out-String -Width 200
