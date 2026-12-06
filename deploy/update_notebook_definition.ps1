param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$CodeFile,
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$token = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$headers = @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" }
function Wait-Operation($response) {
    if ($response.StatusCode -ne 202) { return }
    $location = $response.Headers["Location"] | Select-Object -First 1
    do { Start-Sleep -Seconds 3; $operation = Invoke-RestMethod -Headers $headers $location } while ($operation.status -in @("Running", "NotStarted"))
    if ($operation.status -ne "Succeeded") { throw "Operation failed: $($operation | ConvertTo-Json -Depth 6)" }
}
function To-Lines($text) {
    $lines = @($text.Trim("`r", "`n") -split "`r?`n" | ForEach-Object { "$_`n" })
    $lines[-1] = $lines[-1].TrimEnd("`n")
    return $lines
}
$items = (Invoke-RestMethod -Headers $headers "$api/workspaces/$WorkspaceId/items").value
$lakehouseId = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
$template = (Get-Content -Raw "$PSScriptRoot\nb_dq_maintenance.ipynb").Replace("__WS__", $WorkspaceId).Replace("__LH__", $lakehouseId) | ConvertFrom-Json
$template.cells[0].source = @("# $Name")
$template.cells[1].source = To-Lines (Get-Content -Raw $CodeFile)
$definition = @{ format = "ipynb"; parts = @(@{ path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($template | ConvertTo-Json -Depth 20))); payloadType = "InlineBase64" }) }
$existing = $items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq $Name }
if (-not $existing) { throw "Notebook '$Name' was not found" }
Wait-Operation (Invoke-WebRequest -Method Post -Headers $headers -Body (@{ definition = $definition } | ConvertTo-Json -Depth 20) "$api/workspaces/$WorkspaceId/items/$($existing.id)/updateDefinition")
"updated $Name without running it"
