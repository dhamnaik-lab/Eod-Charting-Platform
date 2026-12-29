#requires -Version 7.0
<#
Checks a broker plugin folder as the app would use it: the folder, the start, the login, the names
of symbols, live prices, history and the end. It touches nothing of the app. The guide is
docs/ADD_A_BROKER.md.

  ./scripts/Check-TickAnvil-BrokerPlugin.ps1 -Name newbroker
  ./scripts/Check-TickAnvil-BrokerPlugin.ps1 -Name newbroker -LogIn -Symbols NSE:RELIANCE,NSE:TCS

-Folder checks a plugin that is somewhere else. The checking tool is compiled in the shared Cargo
target of the project root (BUILD-01), also when this script is run from a worktree.
#>
[CmdletBinding(DefaultParameterSetName = 'Name')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Name')][ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$Name,
    [Parameter(Mandatory, ParameterSetName = 'Folder')][string]$Folder,
    [switch]$LogIn,
    [string[]]$Symbols = @(),
    [ValidateRange(1, 3600)][int]$Seconds = 30
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$checkout = Split-Path -Parent $PSScriptRoot
if ($PSCmdlet.ParameterSetName -eq 'Name') { $Folder = Join-Path $checkout "release\broker-plugins\$Name" }
if (-not (Test-Path -LiteralPath $Folder -PathType Container)) {
    throw "No plugin folder: $Folder. Build it first with scripts/Build-TickAnvil-BrokerPlugin.ps1."
}
$gitFolder = git -C $checkout rev-parse --path-format=absolute --git-common-dir
if ($LASTEXITCODE -ne 0) { throw 'This is no Git checkout.' }
$target = Join-Path (Split-Path -Parent $gitFolder) 'target'
if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw "Shared Cargo target missing: $target" }

$arguments = @((Resolve-Path -LiteralPath $Folder).Path, '--seconds', "$Seconds")
if ($LogIn) { $arguments += '--log-in' }
# With `pwsh -File`, the list comes as one text.
$arguments += @($Symbols -split ',' | Where-Object { $_ })
$manifest = Join-Path $checkout 'crates\eod-broker-check\Cargo.toml'
cargo run --quiet --manifest-path $manifest --target-dir $target --bin check_broker -- @arguments
exit $LASTEXITCODE
