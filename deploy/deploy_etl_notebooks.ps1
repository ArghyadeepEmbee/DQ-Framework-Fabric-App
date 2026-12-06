# Creates or updates the sales-flow notebooks in DQ-Dev from their .py sources.
# Each .py has a parameter cell (first part), a line "# %%", then the code cell. lh_dq becomes the default Lakehouse.
param(
    [string[]]$Names = @("nb_dq_validate_orders", "nb_dq_build_sales_report"),
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9"
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$h = @{ Authorization = "Bearer $(az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv)"; "Content-Type" = "application/json" }
function Wait-Op($r) {
    if ($r.StatusCode -eq 202) { $loc = $r.Headers["Location"] | Select-Object -First 1
        do { Start-Sleep 3; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in "Running", "NotStarted")
        if ($op.status -ne "Succeeded") { throw "Operation failed: $($op | ConvertTo-Json -Depth 6)" } }
}
function To-Lines($text) { $l = @($text.Trim("`r", "`n") -split "`r?`n" | ForEach-Object { "$_`n" }); $l[-1] = $l[-1].TrimEnd("`n"); $l }

$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$lh = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
foreach ($name in $Names) {
    $raw = Get-Content -Raw "$PSScriptRoot\$name.py"
    $src = $raw -split "(?m)^# %%\s*$", 2
    $templatePath = if ($name -eq 'nb_dq_config_sync' -and (Test-Path "$PSScriptRoot\..\archive\version-not-connected\definitions\DQ-Dev\Notebook\nb_dq_config_sync\notebook-content.ipynb")) { "$PSScriptRoot\..\archive\version-not-connected\definitions\DQ-Dev\Notebook\nb_dq_config_sync\notebook-content.ipynb" } else { "$PSScriptRoot\nb_dq_maintenance.ipynb" }
    $nb = (Get-Content -Raw $templatePath).Replace("__WS__", $WorkspaceId).Replace("__LH__", $lh) | ConvertFrom-Json
    $param = [pscustomobject]@{ cell_type = "code"; metadata = [pscustomobject]@{ tags = @("parameters") }; source = (To-Lines $src[0]); outputs = @(); execution_count = $null }
    $code = $nb.cells[1]; $code.source = To-Lines ($(if ($src.Count -gt 1) { $src[1] } else { $raw }))
    $nb.cells = @([pscustomobject]@{ cell_type = "markdown"; metadata = [pscustomobject]@{}; source = @("# $name") }, $param, $code)
    $json = $nb | ConvertTo-Json -Depth 20
    $def = @{ format = "ipynb"; parts = @(@{ path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)); payloadType = "InlineBase64" }) }
    $existing = $items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq $name }
    if ($existing) {
        Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items/$($existing.id)/updateDefinition")
        "updated $name"
    } else {
        Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ displayName = $name; type = "Notebook"; definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items")
        "created $name"
    }
}
