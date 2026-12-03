# Creates or updates the DQ pipelines in the DQ-Dev workspace via the Fabric REST API.
# Needs: az login (an account with Contributor or higher on the workspace).
param(
    [string]$WorkspaceId = "6d46ec7d-3f23-41a9-aca2-78efe8b12cc9",
    [string[]]$Pipelines = @("pl_dq_gate_demo", "pl_dq_gate", "pl_dq_master", "pl_dq_orchestrator")
)
$ErrorActionPreference = "Stop"
$api = "https://api.fabric.microsoft.com/v1"
$tok = az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv
$h = @{ Authorization = "Bearer $tok"; "Content-Type" = "application/json" }

function Wait-Operation($resp) {
    if ($resp.StatusCode -ne 202) { return }
    $loc = $resp.Headers["Location"] | Select-Object -First 1
    do {
        Start-Sleep -Seconds 2
        $op = Invoke-RestMethod -Headers $h $loc
    } while ($op.status -in @("Running", "NotStarted"))
    if ($op.status -ne "Succeeded") { throw "Operation failed: $($op | ConvertTo-Json -Depth 6)" }
}

$items = (Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items").value
$engine = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_engine" }).id
$lh = ($items | Where-Object { $_.type -eq "Lakehouse" -and $_.displayName -eq "lh_dq" }).id
if (-not $engine -or -not $lh) { throw "nb_dq_engine or lh_dq not found in workspace" }

# nb_dq_reporting: rebuilds the Power BI reporting tables after engine runs (created once, with lh_dq as default Lakehouse)
$reporting = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_reporting" }).id
if (-not $reporting) {
    $nb = (Get-Content -Raw "$PSScriptRoot\nb_dq_reporting.ipynb").Replace("__WS__", $WorkspaceId).Replace("__LH__", $lh)
    $body = @{ displayName = "nb_dq_reporting"; type = "Notebook"; definition = @{ format = "ipynb"; parts = @(@{
        path = "notebook-content.ipynb"; payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($nb)); payloadType = "InlineBase64" }) } } |
        ConvertTo-Json -Depth 10
    Wait-Operation (Invoke-WebRequest -Method Post -Headers $h -Body $body "$api/workspaces/$WorkspaceId/items")
    $reporting = ((Invoke-RestMethod -Headers $h "$api/workspaces/$WorkspaceId/items?type=Notebook").value | Where-Object displayName -eq "nb_dq_reporting").id
    "created nb_dq_reporting"
}

# nb_dq_config_sync: applies the app's edits (config database) to lh_dq. Source: nb_dq_config_sync.py; it is deployed with run_adhoc.ps1 -Keep.
$sync = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_config_sync" }).id
if (-not $sync) { throw "nb_dq_config_sync not found in workspace - deploy it first (run_adhoc.ps1 -Name nb_dq_config_sync -Keep)" }

# sales-flow notebooks used by pl_dq_gate_demo (deploy them with deploy_etl_notebooks.ps1)
$transform = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_validate_orders" }).id
$salesReport = ($items | Where-Object { $_.type -eq "Notebook" -and $_.displayName -eq "nb_dq_build_sales_report" }).id
if (-not $transform -or -not $salesReport) { throw "nb_dq_validate_orders / nb_dq_build_sales_report not found - run deploy_etl_notebooks.ps1 first" }

# the orchestrator invokes the other two pipelines by id, so they must exist first (list order creates them first)
$plGate = ($items | Where-Object { $_.type -eq "DataPipeline" -and $_.displayName -eq "pl_dq_gate_demo" }).id
$plMaster = ($items | Where-Object { $_.type -eq "DataPipeline" -and $_.displayName -eq "pl_dq_master" }).id
if ("pl_dq_orchestrator" -in $Pipelines -and (-not $plGate -or -not $plMaster)) { throw "Deploy pl_dq_gate_demo and pl_dq_master first" }

foreach ($name in $Pipelines) {
    $json = (Get-Content -Raw "$PSScriptRoot\$name.json").
        Replace("__WS__", $WorkspaceId).Replace("__NB_ENGINE__", $engine).Replace("__LH__", $lh).Replace("__NB_REPORTING__", $reporting).Replace("__NB_SYNC__", $sync).
        Replace("__NB_TRANSFORM__", $transform).Replace("__NB_SALESREPORT__", $salesReport).
        Replace("__PL_GATE__", $plGate).Replace("__PL_MASTER__", $plMaster)
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
    $definition = @{ parts = @(@{ path = "pipeline-content.json"; payload = $b64; payloadType = "InlineBase64" }) }
    $existing = $items | Where-Object { $_.type -eq "DataPipeline" -and $_.displayName -eq $name }
    if ($existing) {
        $body = @{ definition = $definition } | ConvertTo-Json -Depth 10
        $r = Invoke-WebRequest -Method Post -Headers $h -Body $body "$api/workspaces/$WorkspaceId/items/$($existing.id)/updateDefinition"
        Wait-Operation $r
        "updated $name ($($existing.id))"
    } else {
        $body = @{ displayName = $name; type = "DataPipeline"; definition = $definition } | ConvertTo-Json -Depth 10
        $r = Invoke-WebRequest -Method Post -Headers $h -Body $body "$api/workspaces/$WorkspaceId/items"
        Wait-Operation $r
        "created $name"
    }
}
