# Install or update zzpi from a dezverev/pi GitHub Release.
$ErrorActionPreference = 'Stop'

$Repo = if ($env:ZZPI_RELEASE_REPO) { $env:ZZPI_RELEASE_REPO } else { 'dezverev/pi' }
$Version = $env:ZZPI_RELEASE_VERSION
$ReleaseBase = if ($env:ZZPI_RELEASE_BASE) { $env:ZZPI_RELEASE_BASE } else { "https://github.com/$Repo/releases" }
$Root = if ($env:ZZPI_INSTALL_ROOT) { $env:ZZPI_INSTALL_ROOT } else { Join-Path $env:LOCALAPPDATA 'Programs\zzpi' }
$Bin = if ($env:ZZPI_INSTALL_BIN_DIR) { $env:ZZPI_INSTALL_BIN_DIR } else { Join-Path $Root 'bin' }

if (-not $Version) {
  $Response = Invoke-WebRequest -UseBasicParsing -Uri "$ReleaseBase/latest"
  # Windows PowerShell uses HttpWebResponse; PowerShell 7 uses HttpResponseMessage.
  $ReleaseUri = $null
  if ($Response.BaseResponse.PSObject.Properties['ResponseUri']) {
    $ReleaseUri = $Response.BaseResponse.ResponseUri
  } elseif ($Response.BaseResponse.PSObject.Properties['RequestMessage']) {
    $ReleaseUri = $Response.BaseResponse.RequestMessage.RequestUri
  }
  if (-not $ReleaseUri) { throw 'Could not determine the latest zzpi release URL' }
  $Version = $ReleaseUri.Segments[-1].TrimEnd('/')
  $Version = $Version -replace '^v', ''
}
if ($Version -notmatch '^[0-9A-Za-z.+_-]+$') { throw "Invalid zzpi version: $Version" }

# WOW64 reports the native architecture separately from the PowerShell process architecture.
$Architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$Platform = switch ($Architecture) {
  'ARM64' { 'windows-arm64' }
  'AMD64' { 'windows-x64' }
  default { throw "Unsupported Windows architecture: $Architecture" }
}
$Asset = "pi-$Platform.zip"
$Download = "$ReleaseBase/download/v$Version"
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ("zzpi-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  $Sums = Join-Path $Temp 'SHA256SUMS'
  $Archive = Join-Path $Temp $Asset
  Invoke-WebRequest -UseBasicParsing -Uri "$Download/SHA256SUMS" -OutFile $Sums
  $Expected = Get-Content $Sums | ForEach-Object {
    if ($_ -match '^([0-9a-fA-F]{64})\s+\*?(.+)$' -and $Matches[2] -eq $Asset) { $Matches[1].ToLowerInvariant() }
  } | Select-Object -First 1
  if (-not $Expected) { throw "Release v$Version is missing a checksum for $Asset" }
  Invoke-WebRequest -UseBasicParsing -Uri "$Download/$Asset" -OutFile $Archive
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Archive).Hash.ToLowerInvariant()
  if ($Actual -ne $Expected) { throw "Checksum mismatch for $Asset" }

  $Stage = Join-Path $Temp 'stage'
  New-Item -ItemType Directory -Path $Stage | Out-Null
  Expand-Archive -LiteralPath $Archive -DestinationPath $Stage -Force
  $Binary = Join-Path $Stage 'zzpi.exe'
  if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) { throw 'Archive does not contain zzpi.exe' }

  $Versions = Join-Path $Root 'versions'
  $Destination = Join-Path $Versions $Version
  $NewDestination = Join-Path $Versions ".new-$Version"
  New-Item -ItemType Directory -Force -Path $Versions,$Bin | Out-Null
  if (Test-Path -LiteralPath $NewDestination) { Remove-Item -Recurse -Force -LiteralPath $NewDestination }
  Move-Item -LiteralPath $Stage -Destination $NewDestination
  if (Test-Path -LiteralPath $Destination) { Remove-Item -Recurse -Force -LiteralPath $Destination }
  Move-Item -LiteralPath $NewDestination -Destination $Destination
  Set-Content -NoNewline -Encoding ascii -LiteralPath (Join-Path $Root 'current-version') -Value $Version

  $Launcher = Join-Path $Bin 'zzpi.cmd'
  @"
@echo off
set "ZZPI_INSTALL_ROOT=$Root"
set /p "ZZPI_VERSION=" < "%ZZPI_INSTALL_ROOT%\current-version"
"%ZZPI_INSTALL_ROOT%\versions\%ZZPI_VERSION%\zzpi.exe" %*
"@ | Set-Content -Encoding ascii -LiteralPath $Launcher

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $Entries = @($UserPath -split ';')
  if ($Entries -notcontains $Bin) {
    [Environment]::SetEnvironmentVariable('Path', (($Entries + $Bin | Where-Object { $_ }) -join ';'), 'User')
    Write-Host "Added $Bin to the user PATH. Open a new terminal if zzpi is not found yet."
  }
  Write-Host "Installed zzpi $Version at $Launcher"
} finally {
  if (Test-Path -LiteralPath $Temp) { Remove-Item -Recurse -Force -LiteralPath $Temp }
}
