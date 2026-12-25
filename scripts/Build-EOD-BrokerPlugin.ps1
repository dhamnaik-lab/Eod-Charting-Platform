#requires -Version 7.0
<#
Builds one broker plugin and puts its folder together, ready for "Add broker plugin...".

The plugin is no part of the app's portable build. It is built in the shared Cargo target of
the project root (BUILD-01), also when this script is run from a worktree. The finished folder
is release/broker-plugins/<name> of the checkout that the script belongs to.

Preview shows what would happen. Run needs the owner's approval, as every build does.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$Name,
    [ValidateSet('Preview', 'Run')][string]$Mode = 'Preview'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$checkout = Split-Path -Parent $PSScriptRoot
$source = Join-Path $checkout "broker-plugins\$Name"
$cargoManifest = Join-Path $source 'Cargo.toml'
$brokerManifest = Join-Path $source 'broker.json'
foreach ($file in $cargoManifest, $brokerManifest) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing: $file" }
}

$gitFolder = git -C $checkout rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -ne 0) { throw 'This is no Git checkout.' }
$target = Join-Path (Split-Path -Parent $gitFolder) 'target'
if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw "Shared Cargo target missing: $target" }

$program = (Get-Content -LiteralPath $brokerManifest -Raw | ConvertFrom-Json).program.windows
if ($program -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$') { throw "broker.json names no Windows program: $program" }
$built = Join-Path $target "release\$program"
$output = Join-Path $checkout "release\broker-plugins\$Name"

"Plugin:  $source"
"Target:  $target"
"Folder:  $output"
if ($Mode -eq 'Preview') { 'BROKER_PLUGIN_PREVIEW: nothing was built.'; return }

cargo build --release --offline --locked --manifest-path $cargoManifest --target-dir $target
if ($LASTEXITCODE -ne 0) { throw "BROKER_PLUGIN_BUILD_FAIL: cargo ended with $LASTEXITCODE." }

if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output -Recurse -Force -Confirm:$false }
New-Item -ItemType Directory -Path $output | Out-Null
Copy-Item -LiteralPath $built, $brokerManifest -Destination $output
Get-ChildItem -LiteralPath $output -File | Get-FileHash -Algorithm SHA256 |
    ForEach-Object { '{0}  {1}' -f $_.Hash, (Split-Path -Leaf $_.Path) }
"BROKER_PLUGIN_BUILD_PASS: $output"
