# Creates nb_dq_maintenance in DQ-Dev (once) and runs it: removes repeated quarantine rows from re-checked days.
param([string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9")
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$tok = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$h = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$lh = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
$nbId = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_maintenance" }).id
if (-not $nbId) {
    $nb = (Get-Content -Raw "$PSScriptRoot\nb_dq_maintenance.ipynb").Replace("__WS__", $WorkspaceId).Replace("__LH__", $lh)
    $body = @{ displayName = "nb_dq_maintenance"; type = "Notebook"; definition = @{ format = "ipynb"; parts = @(@{
        path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($nb)); payloadType = "InlineBase64" }) } } |
        ConvertTo-Json -Depth 10
    $r = Invoke-WebRequest -Method Post -Headers $h -Body $body "$api/workspaces/$WorkspaceId/items"
    if ($r.StatusCode -eq 202) {
        $loc = $r.Headers["Location"] | Select-Object -First 1
        do { Start-Sleep 2; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in "Running", "NotStarted")
    }
    $nbId = ((Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items?type=Notebook").value | Where-Object displayName -eq "nb_dq_maintenance").id
    "created nb_dq_maintenance"
}

$r = Invoke-WebRequest -Method Post -Headers $h -Body "{}" "$api/workspaces/$WorkspaceId/items/$nbId/jobs/instances?jobType=RunNotebook"
$loc = $r.Headers["Location"] | Select-Object -First 1
do { Start-Sleep 15; $job = Invoke-RestMethod -Headers $h $loc } while ($job.status -in "NotStarted", "InProgress")
"nb_dq_maintenance -> $($job.status) $($job.failureReason.message)"
