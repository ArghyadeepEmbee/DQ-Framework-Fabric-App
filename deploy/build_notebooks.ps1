# Builds uploadable Fabric notebooks (.ipynb) from the plain .py sources in this folder -> deploy\fabric_notebooks\<name>.ipynb
# (one markdown title cell + one code cell, lh_dq of DQ-Dev as the default lakehouse; __SQL_SERVER__ / __SQL_DB__ filled in).
# -Push also writes them into the DQ-Dev workspace (updates the existing notebook, or creates it). Nothing is run.
# Example: .\build_notebooks.ps1 -Names nb_dq_config_sync, nb_dq_standard_rules [-Push]
param(
    [Parameter(Mandatory)][string[]]$Names,
    [switch]$Push,
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9",
    [string]$LakehouseId = "34f9e3f7-888c-4c9f-8034-f38cfeac0250",
    [string]$LakehouseName = "lh_dq",
    [string]$SqlServer = "ckmyu4mnjwou3l42vpr5zjbmwi-pxwem3jdh6uudlfcpdx6rmjmze.database.fabric.microsoft.com",
    [string]$SqlDb = "sqldb_dq_config-bac33bd4-4efc-4f56-9a72-af81e15fe4c8"
)
$ErrorActionPreference = "Stop"
$outDir = Join-Path $PSScriptRoot "fabric_notebooks"
New-Item -ItemType Directory -Force $outDir | Out-Null
function To-Lines($text) { $l = @($text.Trim("`r", "`n") -split "`r?`n" | ForEach-Object { "$_`n" }); $l[-1] = $l[-1].TrimEnd("`n"); return , $l }

if ($Push) {
    $api = "https://api.fabric.microsoft.com/v1"
    $h = @{ Authorization = "Bearer $(az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv)"; "Content-Type" = "application/json" }
    $items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items?type=Notebook").value
    function Wait-Op($r) {
        if ($r.StatusCode -ne 202) { return }
        $loc = $r.Headers["Location"] | Select-Object -First 1
        do { Start-Sleep 3; $op = Invoke-RestMethod -Headers $h $loc } while ($op.status -in "Running", "NotStarted")
        if ($op.status -ne "Succeeded") { throw "Operation failed: $($op | ConvertTo-Json -Depth 6)" }
    }
}

foreach ($name in $Names) {
    $code = (Get-Content -Raw (Join-Path $PSScriptRoot "$name.py")).Replace("__SQL_SERVER__", $SqlServer).Replace("__SQL_DB__", $SqlDb)
    $nb = (Get-Content -Raw (Join-Path $PSScriptRoot "nb_dq_maintenance.ipynb")).Replace("__WS__", $WorkspaceId).Replace("__LH__", $LakehouseId).Replace('"default_lakehouse_name": "lh_dq"', "`"default_lakehouse_name`": `"$LakehouseName`"") | ConvertFrom-Json
    $nb.cells[0].source = @("# $name")
    # lines "# %%" split the file into cells: the first part becomes the parameters cell (values the app / pipeline can
    # override), every further part its own code cell (a %run magic must be alone in its cell)
    $partsSrc = $code -split "(?m)^# %%\s*$"
    if ($partsSrc.Count -gt 1) {
        $param = [pscustomobject]@{ cell_type = "code"; metadata = [pscustomobject]@{ tags = @("parameters") }; source = (To-Lines $partsSrc[0]); outputs = @(); execution_count = $null }
        $codeCells = @($partsSrc[1..($partsSrc.Count - 1)] | ForEach-Object { [pscustomobject]@{ cell_type = "code"; metadata = [pscustomobject]@{}; source = (To-Lines $_); outputs = @(); execution_count = $null } })
        $nb.cells = @($nb.cells[0], $param) + $codeCells
    } else { $nb.cells[1].source = To-Lines $code }
    $json = ($nb | ConvertTo-Json -Depth 20) -replace "`r", ""
    $file = Join-Path $outDir "$name.ipynb"
    [IO.File]::WriteAllText($file, $json, [Text.UTF8Encoding]::new($false))
    "built $file"
    if ($Push) {
        $def = @{ format = "ipynb"; parts = @(@{ path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)); payloadType = "InlineBase64" }) }
        $id = ($items | Where-Object displayName -eq $name).id
        if ($id) { Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items/$id/updateDefinition"); "  updated $name in the workspace" }
        else { Wait-Op (Invoke-WebRequest -Method Post -Headers $h -Body (@{ displayName = $name; type = "Notebook"; definition = $def } | ConvertTo-Json -Depth 10) "$api/workspaces/$WorkspaceId/items"); "  created $name in the workspace" }
    }
}
