# Creates or updates the Power BI report "DQ Dashboard" (PBIR) bound to "DQ Model".
param(
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9",
    [string]$ReportName = "DQ Dashboard",
    [string]$ModelName = "DQ Model"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$tok = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$h = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

function Wait-Operation($resp) {
    if ($resp.StatusCode -ne 202) { return }
    $loc = $resp.Headers["Location"] | Select-Object -First 1
    do { Start-Sleep -Seconds 2; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in @("Running", "NotStarted"))
    if ($op.status -ne "Succeeded") { throw "Operation failed: $($op | ConvertTo-Json -Depth 6)" }
}

$wsName = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId").displayName
$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$modelId = ($items | Where-Object { $_.type -eq "SemanticModel" -and $_.displayName -eq $ModelName }).id
if (-not $modelId) { throw "$ModelName not found; run deploy_model.ps1 first" }

$out = Join-Path $env:TEMP "dq_report_build"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
python -I "$PSScriptRoot\build_report.py" $wsName $modelId $out | Out-Host
$parts = Get-ChildItem -Recurse -File $out | ForEach-Object {
    @{ path = $_.FullName.Substring($out.Length + 1).Replace("\", "/")
       payload = [Convert]::ToBase64String([IO.File]::ReadAllBytes($_.FullName)); payloadType = "InlineBase64" }
}
$definition = @{ parts = @($parts) }

$existing = $items | Where-Object { $_.type -eq "Report" -and $_.displayName -eq $ReportName }
if ($existing) {
    $r = Invoke-WebRequest -Method Post -Headers $h -Body (@{ definition = $definition } | ConvertTo-Json -Depth 10) `
        "$api/workspaces/$WorkspaceId/reports/$($existing.id)/updateDefinition"
    Wait-Operation $r; "updated $ReportName ($($existing.id))"
} else {
    $r = Invoke-WebRequest -Method Post -Headers $h -Body (@{ displayName = $ReportName; definition = $definition } | ConvertTo-Json -Depth 10) `
        "$api/workspaces/$WorkspaceId/reports"
    Wait-Operation $r; "created $ReportName"
}
