$ErrorActionPreference = 'Stop'

function Get-Sha256Hex {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Path
  )

  $resolvedPath = (Resolve-Path -LiteralPath $Path).Path
  $stream = [System.IO.File]::OpenRead($resolvedPath)

  try {
    $sha256 = [System.Security.Cryptography.SHA256]::Create()

    try {
      $hashBytes = $sha256.ComputeHash($stream)
      return ([System.BitConverter]::ToString($hashBytes)).Replace('-', '')
    }
    finally {
      $sha256.Dispose()
    }
  }
  finally {
    $stream.Dispose()
  }
}


$workspaceRoot = Split-Path -Parent $PSScriptRoot
$sourceExe = Join-Path $workspaceRoot 'target\release\eod-charting-platform-shell.exe'
$portableBase = Join-Path $workspaceRoot 'release\tauri-portable-win'
$portableName = 'TickAnvil Portable'
$portableRoot = Join-Path $portableBase $portableName
$stagingRoot = Join-Path $portableBase "_staging-$portableName"
$buildMetadataPath = Join-Path $workspaceRoot 'src-tauri-shell\gen\build-info.json'

if (!(Test-Path $sourceExe)) {
  throw "Missing built Tauri executable: $sourceExe`nRun 'npm run tauri:build' first."
}

if (!(Test-Path $buildMetadataPath)) {
  throw "Missing generated build metadata: $buildMetadataPath`nRun 'npm run tauri:build' first."
}

if (Test-Path $stagingRoot) {
  Remove-Item -LiteralPath $stagingRoot -Recurse -Force
}

$portableExe = Join-Path $stagingRoot 'TickAnvil.exe'
$readmePath = Join-Path $stagingRoot 'README.txt'

$null = New-Item -ItemType Directory -Path $stagingRoot -Force
Copy-Item -LiteralPath $sourceExe -Destination $portableExe -Force

$sourceExeHash = Get-Sha256Hex -Path $sourceExe
$portableExeHash = Get-Sha256Hex -Path $portableExe

if ($sourceExeHash -ne $portableExeHash) {
  throw "Portable executable hash mismatch. Source=$sourceExeHash Portable=$portableExeHash"
}

Write-Host "Verified portable executable SHA-256: $portableExeHash"

$buildMetadata = Get-Content -Path $buildMetadataPath -Raw | ConvertFrom-Json
$builtAt = Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz'
$readme = @"
TickAnvil for Windows

Version:
  $($buildMetadata.version)

Build Number:
  $($buildMetadata.buildNumber)

Start:
  TickAnvil.exe

To give the app to another person, TickAnvil.exe is enough. The screens are built into it.

Your files are not in this folder:
  Settings and recent databases: Documents\EOD Chart Profile
  Runtime log: Documents\EOD Chart Profile\logs\app-runtime.log
  Chart databases: the folders where you created them

Requirement:
  Microsoft WebView2 Runtime on the Windows PC.

Built:
  $builtAt
"@

Set-Content -Path $readmePath -Value $readme -Encoding UTF8

$finalRoot = $portableRoot
if (Test-Path $portableRoot) {
  try {
    Remove-Item -LiteralPath $portableRoot -Recurse -Force -ErrorAction Stop
  } catch {
    $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $finalRoot = Join-Path $portableBase "$portableName $timestamp"
    Write-Warning "Could not replace '$portableRoot' because it is in use. Writing this build to '$finalRoot' instead. Close any running portable app before rebuilding the standard folder."
  }
}

Move-Item -LiteralPath $stagingRoot -Destination $finalRoot -Force
Write-Output $finalRoot
