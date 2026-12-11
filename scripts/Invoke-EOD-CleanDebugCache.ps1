#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter()][ValidateSet('Preview','Run')][string]$Mode = 'Preview',
    [Parameter()][ValidateSet('LocalOnly','FullDevProfile')][string]$Scope = 'LocalOnly'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# BUILD-01 opt-in debug-cache cleanup helper: strictly scoped to shared target\debug.
# Never modifies target\release, Cargo.lock, databases, tmp, or backups.
$root = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$authorized = 'E:\TA Projects\EOD Charting Platform'
$target = Join-Path $root 'target'
$debugDir = Join-Path $target 'debug'
$depsDir = Join-Path $debugDir 'deps'
$incrementalDir = Join-Path $debugDir 'incremental'
$manifest = Join-Path $root 'src-tauri-shell\Cargo.toml'
$config = Join-Path $root '.cargo\config.toml'

if ($root -cne $authorized) { throw "Wrong workstream root: $root" }
if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw "Missing Rust manifest: $manifest" }
if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Missing Cargo configuration: $config" }
if ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Project root is a reparse point' }

$configContent = Get-Content -LiteralPath $config -Raw -ErrorAction Stop
if ($configContent -notmatch '(?m)^\s*target-dir\s*=\s*"target"\s*$') { throw 'Expected project Cargo config target-dir="target"' }

function Assert-NotReparsePoint {
    param([Parameter(Mandatory)][string]$Path)
    if (Test-Path -LiteralPath $Path) {
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Refusing reparse point: $Path"
        }
    }
}

function Get-TotalFileBytes {
    param([object[]]$Files)
    $sum = 0L
    foreach ($file in @($Files)) {
        if ($null -ne $file) {
            $sum += [int64]$file.Length
        }
    }
    return $sum
}

function Get-DirectoryBytes {
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return 0L }
    Assert-NotReparsePoint -Path $Path
    $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
    return (Get-TotalFileBytes -Files $files)
}

function Format-SizeMB {
    param([int64]$Bytes)
    return ([math]::Round(($Bytes / 1MB), 1))
}

Assert-NotReparsePoint -Path $target
Assert-NotReparsePoint -Path $debugDir
Assert-NotReparsePoint -Path $depsDir
Assert-NotReparsePoint -Path $incrementalDir

$debugTotalBefore = Get-DirectoryBytes -Path $debugDir
$localArtifacts = @()
if (Test-Path -LiteralPath $depsDir -PathType Container) {
    $localArtifacts = @(
        Get-ChildItem -LiteralPath $depsDir -File -Force -ErrorAction Stop |
            Where-Object {
                (($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) -and (
                    $_.Name -like '*eod_charting_platform_shell*' -or
                    $_.Name -like '*eod_plugin_*' -or
                    $_.Name -like '__probe*'
                )
            }
    )
}

$localDepsBytes = Get-TotalFileBytes -Files $localArtifacts
$incrementalBytes = Get-DirectoryBytes -Path $incrementalDir

Write-Host "WORKSTREAM: $root"
Write-Host "MODE: $Mode"
Write-Host "SCOPE: $Scope"
Write-Host "SHARED DEBUG TARGET: $debugDir"
Write-Host "CURRENT target\debug SIZE: $(Format-SizeMB -Bytes $debugTotalBefore) MB"

if ($Scope -eq 'LocalOnly') {
    $reclaimable = $localDepsBytes + $incrementalBytes
    Write-Host "MATCHED LOCAL DEPS ARTIFACTS: $($localArtifacts.Count) file(s), $(Format-SizeMB -Bytes $localDepsBytes) MB"
    Write-Host "MATCHED INCREMENTAL CACHE: $(Format-SizeMB -Bytes $incrementalBytes) MB"
    Write-Host "ESTIMATED RECLAIMABLE: $(Format-SizeMB -Bytes $reclaimable) MB (third-party deps and target\release preserved)"
}
else {
    Write-Host "COMMAND: cargo clean --profile dev --manifest-path $manifest --target-dir $target"
    Write-Host "ESTIMATED RECLAIMABLE: $(Format-SizeMB -Bytes $debugTotalBefore) MB (target\release preserved)"
}

if ($Mode -eq 'Preview') {
    Write-Output 'STATUS: BUILD01_DEBUG_CACHE_CLEAN_PREVIEW_PASS_NO_CHANGES'
    return
}

$active = @(Get-Process -Name @('cargo','rustc','rustdoc','cl','link','lld-link','rust-analyzer') -ErrorAction SilentlyContinue)
if ($active.Count -gt 0) {
    $names = ($active | Select-Object -ExpandProperty ProcessName -Unique) -join ', '
    throw "Another Rust/MSVC/analyzer process is active ($names). Close or wait for it before cleaning target\debug."
}

if (-not (Test-Path -LiteralPath $debugDir -PathType Container)) {
    Write-Host 'target\debug does not exist; nothing to clean.'
    Write-Output 'STATUS: BUILD01_DEBUG_CACHE_CLEAN_PASS'
    return
}

if ($Scope -eq 'LocalOnly') {
    foreach ($artifact in $localArtifacts) {
        Remove-Item -LiteralPath $artifact.FullName -Force -ErrorAction Stop
    }
    if (Test-Path -LiteralPath $incrementalDir -PathType Container) {
        Assert-NotReparsePoint -Path $incrementalDir
        Remove-Item -LiteralPath $incrementalDir -Recurse -Force -ErrorAction Stop
    }
}
else {
    $cargo = Get-Command 'cargo.exe' -CommandType Application -ErrorAction Stop
    $oldLocation = Get-Location
    try {
        Set-Location -LiteralPath $root
        & $cargo.Source 'clean' '--profile' 'dev' '--manifest-path' $manifest '--target-dir' $target
        $resultCode = $LASTEXITCODE
        if ($null -eq $resultCode) { throw 'Cargo clean exit status unavailable' }
        if ($resultCode -ne 0) { throw "Cargo clean exited $resultCode" }
    }
    finally {
        Set-Location -LiteralPath $oldLocation.Path
    }
}

$debugTotalAfter = Get-DirectoryBytes -Path $debugDir
$reclaimedBytes = [math]::Max(0L, ($debugTotalBefore - $debugTotalAfter))
Write-Host "RECLAIMED: $(Format-SizeMB -Bytes $reclaimedBytes) MB"
Write-Host "REMAINING target\debug SIZE: $(Format-SizeMB -Bytes $debugTotalAfter) MB"
Write-Output 'STATUS: BUILD01_DEBUG_CACHE_CLEAN_PASS'
