# Exercise release resolution and installation using local fixtures, without changing the user PATH.
param([string] $Installer = (Join-Path $PSScriptRoot '../install.ps1'))

$ErrorActionPreference = 'Stop'
# Invoke-Expression inherits the caller's strict mode; both response shapes must work there too.
Set-StrictMode -Version 2.0
$Installer = (Resolve-Path -LiteralPath $Installer).Path
$TestRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("zzpi-installer-test-" + [guid]::NewGuid().ToString('N'))
$SavedEnvironment = @{}
foreach ($Name in @(
  'ZZPI_RELEASE_BASE', 'ZZPI_RELEASE_VERSION', 'ZZPI_INSTALL_ROOT', 'ZZPI_INSTALL_BIN_DIR',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432'
)) {
  $SavedEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
}

function Test-Installer {
  param(
    [string] $Name,
    [object] $BaseResponse,
    [string] $VersionOverride = '',
    [string] $ProcessorArchitecture = 'AMD64',
    [string] $NativeArchitecture = '',
    [string] $ExpectedAsset = '',
    [switch] $BadChecksum,
    [switch] $MissingChecksum,
    [string] $ExpectedError = 'ZZPI_TEST_DOWNLOAD_REACHED',
    [string[]] $ExpectedRequests
  )

  $env:ZZPI_RELEASE_VERSION = $VersionOverride
  $env:PROCESSOR_ARCHITECTURE = $ProcessorArchitecture
  $env:PROCESSOR_ARCHITEW6432 = $NativeArchitecture
  $env:ZZPI_INSTALL_ROOT = Join-Path $TestRoot ([guid]::NewGuid().ToString('N'))
  $env:ZZPI_INSTALL_BIN_DIR = Join-Path $env:ZZPI_INSTALL_ROOT 'bin'
  $Requests = New-Object 'System.Collections.Generic.List[string]'
  function Invoke-WebRequest {
    param([switch] $UseBasicParsing, [uri] $Uri, [string] $OutFile)
    $Requests.Add($Uri.AbsoluteUri)
    if (-not $OutFile) { return [pscustomobject] @{ BaseResponse = $BaseResponse } }
    if (-not $ExpectedAsset) { throw 'ZZPI_TEST_DOWNLOAD_REACHED' }
    if ($Uri.AbsoluteUri.EndsWith('/SHA256SUMS')) {
      $Hash = if ($BadChecksum) { '0' * 64 } else { $FixtureHash }
      $ChecksumAsset = if ($MissingChecksum) { 'other.zip' } else { $ExpectedAsset }
      [System.IO.File]::WriteAllText($OutFile, "$Hash  unrelated.zip`n$Hash  $ChecksumAsset`n")
    } else {
      Copy-Item -LiteralPath $FixtureArchive -Destination $OutFile
    }
  }

  function Set-Content {
    param(
      [switch] $NoNewline,
      [string] $Encoding,
      [string] $LiteralPath,
      [Parameter(ValueFromPipeline = $true)] [string] $Value
    )
    process {
      Microsoft.PowerShell.Management\Set-Content @PSBoundParameters
      if ($LiteralPath -eq (Join-Path $env:ZZPI_INSTALL_BIN_DIR 'zzpi.cmd')) {
        # Version files and the launcher are written; stop before the installer changes the user PATH.
        throw 'ZZPI_TEST_INSTALLATION_STAGED'
      }
    }
  }

  $ActualError = $null
  try { Get-Content -Raw -LiteralPath $Installer | Invoke-Expression } catch { $ActualError = $_.Exception.Message }
  if ($ActualError -ne $ExpectedError) { throw "${Name}: expected '$ExpectedError', got '$ActualError'" }
  if (($Requests -join "`n") -ne ($ExpectedRequests -join "`n")) {
    throw "${Name}: unexpected requests: $($Requests -join ', ')"
  }
  if ($ExpectedError -eq 'ZZPI_TEST_INSTALLATION_STAGED') {
    $InstalledVersion = Get-Content -Raw -LiteralPath (Join-Path $env:ZZPI_INSTALL_ROOT 'current-version')
    if ($InstalledVersion -ne '9.8.7') { throw "${Name}: wrong installed version: $InstalledVersion" }
    $InstalledAsset = Join-Path $env:ZZPI_INSTALL_ROOT 'versions/9.8.7/asset.txt'
    if ((Get-Content -Raw -LiteralPath $InstalledAsset) -ne 'release asset') { throw "${Name}: missing release asset" }
    $InstalledBinary = Join-Path $env:ZZPI_INSTALL_ROOT 'versions/9.8.7/zzpi.exe'
    if ((Get-Content -Raw -LiteralPath $InstalledBinary) -ne 'fixture executable') { throw "${Name}: missing executable" }
    $LauncherText = Get-Content -Raw -LiteralPath (Join-Path $env:ZZPI_INSTALL_BIN_DIR 'zzpi.cmd')
    if (-not $LauncherText.Contains($env:ZZPI_INSTALL_ROOT)) { throw "${Name}: wrong launcher root" }
    if (-not $LauncherText.Contains('zzpi.exe" %*')) { throw "${Name}: missing launcher command" }
  } elseif (Test-Path -LiteralPath $env:ZZPI_INSTALL_ROOT) {
    throw "${Name}: modified the install root after failure"
  }
  Write-Host "PASS: $Name"
}

try {
  $FixtureDirectory = Join-Path $TestRoot 'fixture'
  New-Item -ItemType Directory -Path $FixtureDirectory -Force | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $FixtureDirectory 'zzpi.exe'), 'fixture executable')
  [System.IO.File]::WriteAllText((Join-Path $FixtureDirectory 'asset.txt'), 'release asset')
  $FixtureArchive = Join-Path $TestRoot 'fixture.zip'
  Compress-Archive -Path (Join-Path $FixtureDirectory '*') -DestinationPath $FixtureArchive
  $FixtureHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $FixtureArchive).Hash.ToLowerInvariant()

  $env:ZZPI_RELEASE_BASE = 'https://example.invalid/releases'
  $Latest = "$env:ZZPI_RELEASE_BASE/latest"
  $DownloadBase = "$env:ZZPI_RELEASE_BASE/download/v9.8.7"
  $Sums = "$DownloadBase/SHA256SUMS"
  $ReleaseUri = [uri] "$env:ZZPI_RELEASE_BASE/tag/v9.8.7"

  Test-Installer -Name 'Windows PowerShell response' `
    -BaseResponse ([pscustomobject] @{ ResponseUri = $ReleaseUri }) `
    -ExpectedRequests @($Latest, $Sums)

  Test-Installer -Name 'PowerShell 7 response' `
    -BaseResponse ([pscustomobject] @{ RequestMessage = [pscustomobject] @{ RequestUri = $ReleaseUri } }) `
    -ExpectedRequests @($Latest, $Sums)

  Test-Installer -Name 'Explicit version skips latest lookup' `
    -VersionOverride '9.8.7' -ExpectedRequests @($Sums)

  Test-Installer -Name 'Missing release URL reports a useful error' `
    -BaseResponse ([pscustomobject] @{}) `
    -ExpectedError 'Could not determine the latest zzpi release URL' -ExpectedRequests @($Latest)

  Test-Installer -Name 'Invalid release tag is rejected before download' `
    -BaseResponse ([pscustomobject] @{ ResponseUri = [uri] "$env:ZZPI_RELEASE_BASE/tag/bad%20tag" }) `
    -ExpectedError 'Invalid zzpi version: bad%20tag' -ExpectedRequests @($Latest)

  Test-Installer -Name 'Invalid explicit version is rejected before requests' `
    -VersionOverride '../bad' -ExpectedError 'Invalid zzpi version: ../bad' -ExpectedRequests @()

  foreach ($Case in @(
    @{ Name = 'Native x64'; Process = 'AMD64'; Native = ''; Platform = 'x64' },
    @{ Name = 'Native ARM64'; Process = 'ARM64'; Native = ''; Platform = 'arm64' },
    @{ Name = '32-bit PowerShell on x64'; Process = 'x86'; Native = 'AMD64'; Platform = 'x64' },
    @{ Name = '32-bit PowerShell on ARM64'; Process = 'x86'; Native = 'ARM64'; Platform = 'arm64' },
    @{ Name = 'Native architecture takes precedence'; Process = 'AMD64'; Native = 'ARM64'; Platform = 'arm64' }
  )) {
    $AssetName = "pi-windows-$($Case.Platform).zip"
    Test-Installer -Name $Case.Name -VersionOverride '9.8.7' `
      -ProcessorArchitecture $Case.Process -NativeArchitecture $Case.Native -ExpectedAsset $AssetName `
      -ExpectedError 'ZZPI_TEST_INSTALLATION_STAGED' -ExpectedRequests @($Sums, "$DownloadBase/$AssetName")
  }

  Test-Installer -Name 'Unsupported 32-bit Windows is rejected before download' `
    -VersionOverride '9.8.7' -ProcessorArchitecture 'x86' `
    -ExpectedError 'Unsupported Windows architecture: x86' -ExpectedRequests @()

  Test-Installer -Name 'Missing architecture is rejected before download' `
    -VersionOverride '9.8.7' -ProcessorArchitecture '' `
    -ExpectedError 'Unsupported Windows architecture: ' -ExpectedRequests @()

  Test-Installer -Name 'Unknown native architecture is not replaced with the process architecture' `
    -VersionOverride '9.8.7' -NativeArchitecture 'IA64' `
    -ExpectedError 'Unsupported Windows architecture: IA64' -ExpectedRequests @()

  Test-Installer -Name 'Checksum mismatch leaves installation untouched' `
    -VersionOverride '9.8.7' -ExpectedAsset 'pi-windows-x64.zip' -BadChecksum `
    -ExpectedError 'Checksum mismatch for pi-windows-x64.zip' `
    -ExpectedRequests @($Sums, "$DownloadBase/pi-windows-x64.zip")

  Test-Installer -Name 'Missing checksum leaves installation untouched' `
    -VersionOverride '9.8.7' -ExpectedAsset 'pi-windows-x64.zip' -MissingChecksum `
    -ExpectedError 'Release v9.8.7 is missing a checksum for pi-windows-x64.zip' -ExpectedRequests @($Sums)
} finally {
  foreach ($Name in $SavedEnvironment.Keys) {
    if ($null -eq $SavedEnvironment[$Name]) {
      [Environment]::SetEnvironmentVariable($Name, [NullString]::Value, 'Process')
    } else {
      [Environment]::SetEnvironmentVariable($Name, $SavedEnvironment[$Name], 'Process')
    }
  }
  if (Test-Path -LiteralPath $TestRoot) { Remove-Item -LiteralPath $TestRoot -Recurse -Force }
}
