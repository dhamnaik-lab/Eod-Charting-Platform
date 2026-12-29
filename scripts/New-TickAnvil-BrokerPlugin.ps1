#requires -Version 7.0
<#
Makes a new broker plugin from broker-plugins/starter, in broker-plugins/<id>. It builds nothing
and never overwrites a folder. The guide is docs/ADD_A_BROKER.md.

  ./scripts/New-TickAnvil-BrokerPlugin.ps1 -Id newbroker -Name 'New Broker' -Publisher 'Your name'
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateScript({ $_ -cmatch '^[a-z][a-z0-9-]{1,31}$' })][string]$Id,
    [Parameter(Mandatory)][ValidateLength(1, 60)][string]$Name,
    [Parameter(Mandatory)][ValidateLength(1, 60)][string]$Publisher
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$plugins = Join-Path (Split-Path -Parent $PSScriptRoot) 'broker-plugins'
$starter = Join-Path $plugins 'starter'
$new = Join-Path $plugins $Id
if (Test-Path -LiteralPath $new) { throw "This folder exists already: $new" }

$files = 'Cargo.toml', 'Cargo.lock', 'broker.json', 'src/main.rs', 'tests/rules.rs'
foreach ($file in $files) {
    $text = Get-Content -LiteralPath (Join-Path $starter $file) -Raw
    $text = $text.Replace('eod-broker-starter', "eod-broker-$Id")
    $text = $text.Replace('The empty broker plugin to start from, for', 'A broker plugin for')
    if ($file -eq 'broker.json') {
        $manifest = $text | ConvertFrom-Json
        $manifest.id = $Id
        $manifest.name = $Name
        $manifest.publisher = $Publisher
        $text = ($manifest | ConvertTo-Json -Depth 5) + "`n"
    }
    $path = Join-Path $new $file
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    Set-Content -LiteralPath $path -Value $text -NoNewline
}
# The new name can have another place in the sorted list of Cargo.lock.
cargo update --quiet --workspace --offline --manifest-path (Join-Path $new 'Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw "The files are in $new, but Cargo could not write its Cargo.lock." }
"BROKER_PLUGIN_NEW: $new"
"Next: fill in the TODO places in $(Join-Path $new 'src/main.rs')"
