# Runs a pipeline in DQ-Dev, waits for it, and prints status plus each activity's result.
# Example: .\run_pipeline.ps1 -Name pl_dq_gate_demo -Parameters @{ load_date = "2026-11-14" }
param(
    [Parameter(Mandatory)][string]$Name,
    [hashtable]$Parameters = @{},
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$tok = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$h = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

$item = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items?type=DataPipeline").value |
    Where-Object displayName -eq $Name
if (-not $item) { throw "Pipeline $Name not found" }

$body = @{ executionData = @{ parameters = $Parameters } } | ConvertTo-Json -Depth 5
$r = Invoke-WebRequest -Method Post -Headers $h -Body $body "$api/workspaces/$WorkspaceId/items/$($item.id)/jobs/instances?jobType=Pipeline"
$loc = $r.Headers["Location"] | Select-Object -First 1
do {
    Start-Sleep -Seconds 15
    # refresh the token on every poll: long runs outlive a single access token
    $h["Authorization"] = "Bearer $(az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv)"
    $job = Invoke-RestMethod -Headers $h $loc
} while ($job.status -in @("NotStarted", "InProgress", "Deduped"))

"$Name $($Parameters | ConvertTo-Json -Compress) -> $($job.status)"
if ($job.failureReason) { "failureReason: $($job.failureReason.message)" }

# Activity-level detail
$q = @{ lastUpdatedAfter = (Get-Date).ToUniversalTime().AddHours(-3).ToString("o")
        lastUpdatedBefore = (Get-Date).ToUniversalTime().AddHours(1).ToString("o") } | ConvertTo-Json -Depth 5
try {
    $acts = Invoke-RestMethod -Method Post -Headers $h -Body $q "$api/workspaces/$WorkspaceId/datapipelines/pipelineruns/$($job.id)/queryactivityruns"
    foreach ($a in ($acts.value | Sort-Object activityRunStart)) {
        $detail = if ($a.output.result.exitValue) { $a.output.result.exitValue } elseif ($a.error.message) { $a.error.message } else { "" }
        "  {0,-18} {1,-10} {2}" -f $a.activityName, $a.status, $detail
    }
} catch { "  (activity details unavailable: $($_.ErrorDetails.Message))" }
