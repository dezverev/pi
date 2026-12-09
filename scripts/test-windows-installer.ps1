# Exercise release resolution without downloading a release or changing the user PATH.
param([string] $Installer = (Join-Path $PSScriptRoot '../install.ps1'))

$ErrorActionPreference = 'Stop'
# Invoke-Expression inherits the caller's strict mode; both response shapes must work there too.
Set-StrictMode -Version 2.0
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$TestRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("zzpi-installer-test-" + [guid]::NewGuid().ToString('N'))
$SavedEnvironment = @{}
foreach ($Name in @('ZZPI_RELEASE_BASE', 'ZZPI_RELEASE_VERSION', 'ZZPI_INSTALL_ROOT', 'ZZPI_INSTALL_BIN_DIR')) {
  $SavedEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
}

function Test-ReleaseResolution {
  param(
    [string] $Name,
    [object] $BaseResponse,
    [string] $VersionOverride = '',
    [string] $ExpectedError = 'ZZPI_TEST_DOWNLOAD_REACHED',
    [string[]] $ExpectedRequests
  )

  $env:ZZPI_RELEASE_VERSION = $VersionOverride
  $Requests = New-Object 'System.Collections.Generic.List[string]'
  function Invoke-WebRequest {
    param([switch] $UseBasicParsing, [uri] $Uri, [string] $OutFile)
    $Requests.Add($Uri.AbsoluteUri)
    if (-not $OutFile) { return [pscustomobject] @{ BaseResponse = $BaseResponse } }
    # Stop at the checksum download, before touching installation files or PATH.
    throw 'ZZPI_TEST_DOWNLOAD_REACHED'
  }

  $ActualError = $null
  try { Invoke-Expression (Get-Content -Raw -LiteralPath $Installer) } catch { $ActualError = $_.Exception.Message }
  if ($ActualError -ne $ExpectedError) { throw "${Name}: expected '$ExpectedError', got '$ActualError'" }
  if (($Requests -join "`n") -ne ($ExpectedRequests -join "`n")) {
    throw "${Name}: unexpected requests: $($Requests -join ', ')"
  }
  if (Test-Path -LiteralPath $env:ZZPI_INSTALL_ROOT) { throw "${Name}: modified the install root" }
  Write-Host "PASS: $Name"
}

try {
  $env:ZZPI_RELEASE_BASE = 'https://example.invalid/releases'
  $env:ZZPI_INSTALL_ROOT = Join-Path $TestRoot 'install'
  $env:ZZPI_INSTALL_BIN_DIR = Join-Path $env:ZZPI_INSTALL_ROOT 'bin'
  $Latest = "$env:ZZPI_RELEASE_BASE/latest"
  $Sums = "$env:ZZPI_RELEASE_BASE/download/v9.8.7/SHA256SUMS"
  $ReleaseUri = [uri] "$env:ZZPI_RELEASE_BASE/tag/v9.8.7"

  Test-ReleaseResolution -Name 'Windows PowerShell response' `
    -BaseResponse ([pscustomobject] @{ ResponseUri = $ReleaseUri }) `
    -ExpectedRequests @($Latest, $Sums)

  Test-ReleaseResolution -Name 'PowerShell 7 response' `
    -BaseResponse ([pscustomobject] @{ RequestMessage = [pscustomobject] @{ RequestUri = $ReleaseUri } }) `
    -ExpectedRequests @($Latest, $Sums)

  Test-ReleaseResolution -Name 'Explicit version skips latest lookup' `
    -VersionOverride '9.8.7' -ExpectedRequests @($Sums)

  Test-ReleaseResolution -Name 'Missing release URL reports a useful error' `
    -BaseResponse ([pscustomobject] @{}) `
    -ExpectedError 'Could not determine the latest zzpi release URL' -ExpectedRequests @($Latest)

  Test-ReleaseResolution -Name 'Invalid release tag is rejected before download' `
    -BaseResponse ([pscustomobject] @{ ResponseUri = [uri] "$env:ZZPI_RELEASE_BASE/tag/bad%20tag" }) `
    -ExpectedError 'Invalid zzpi version: bad%20tag' -ExpectedRequests @($Latest)

  Test-ReleaseResolution -Name 'Invalid explicit version is rejected before requests' `
    -VersionOverride '../bad' -ExpectedError 'Invalid zzpi version: ../bad' -ExpectedRequests @()
} finally {
  foreach ($Name in $SavedEnvironment.Keys) {
    [Environment]::SetEnvironmentVariable($Name, $SavedEnvironment[$Name], 'Process')
  }
  if (Test-Path -LiteralPath $TestRoot) { Remove-Item -LiteralPath $TestRoot -Recurse -Force }
}
