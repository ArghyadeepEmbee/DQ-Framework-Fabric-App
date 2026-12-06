# Creates/updates a notebook in DQ-Dev from a plain .py file (one code cell, lh_dq as default Lakehouse), runs it, prints status + failure message.
# Example: .\run_adhoc.ps1 -Name nb_dq_probe -CodeFile .\probe.py [-Keep]   (deletes the notebook afterwards unless -Keep)
param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$CodeFile,
    [switch]$Keep,
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$h = @{ Authorization = "Bearer $(az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv)"; "Content-Type" = "application/json" }
function Wait-Op($r) {
    if ($r.StatusCode -eq 202) { $loc = $r.Headers["Location"] | Select-Object -First 1
        do { Start-Sleep 3; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in "Running", "NotStarted") }
}
$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$lh = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
$nbId = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq $Name }).id
$templatePath = if ($Name -eq 'nb_dq_config_sync' -and (Test-Path "$PSScriptRoot\..\archive\version-not-connected\definitions\DQ-Dev\Notebook\nb_dq_config_sync\notebook-content.ipynb")) { "$PSScriptRoot\..\archive\version-not-connected\definitions\DQ-Dev\Notebook\nb_dq_config_sync\notebook-content.ipynb" } else { "$PSScriptRoot\nb_dq_maintenance.ipynb" }
$nb = (Get-Content -Raw $templatePath).Replace("__WS__", $WorkspaceId).Replace("__LH__", $lh) | ConvertFrom-Json
$code = Get-Content -Raw $CodeFile
$lines = @($code -split "`r?`n" | ForEach-Object { "$_`n" }); $lines[-1] = $lines[-1].TrimEnd("`n")
$nb.cells[0].source = @("# $Name")
$nb.cells[1].source = $lines
$json = $nb | ConvertTo-Json -Depth 20
$def = @{ format = "ipynb"; parts = @(@{ path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)); payloadType = "InlineBase64" }) }
if (-not $nbId) {
    Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ displayName = $Name; type = "Notebook"; definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items")
    $nbId = ((Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items?type=Notebook").value | Where-Object displayName -eq $Name).id
} else {
    Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items/$nbId/updateDefinition")
}
$r = Invoke-WebRequest -Method Post -Headers $h -Body "{}" "$api/workspaces/$WorkspaceId/items/$nbId/jobs/instances?jobType=RunNotebook"
$loc = $r.Headers["Location"] | Select-Object -First 1
do { Start-Sleep 15; $job = Invoke-RestMethod -Headers $h $loc } while ($job.status -in "NotStarted", "InProgress")
"$Name -> $($job.status)"
if ($job.failureReason.message) { $job.failureReason.message }
if (-not $Keep) { Invoke-RestMethod -Method Delete -Headers $h "$api/workspaces/$WorkspaceId/items/$nbId" | Out-Null; "(temporary notebook removed)" }
