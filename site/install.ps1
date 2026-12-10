# opsh installer for Windows: downloads a verified prebuilt binary into ~/.local/bin.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'Continue'

$Repo = 'opsh-dev/opsh'
$InstallDir = if ($env:OPSH_INSTALL_DIR) { $env:OPSH_INSTALL_DIR } else { Join-Path $HOME '.local\bin' }
$Version = $env:OPSH_VERSION
$ArchRaw = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }

$Arch = switch ($ArchRaw.ToUpperInvariant()) {
  'AMD64' { 'x64' }
  'ARM64' { 'arm64' }
  default { throw "Unsupported architecture: $ArchRaw" }
}

if ($Version) {
  $Version = $Version.TrimStart('v')
  $Base = "https://github.com/$Repo/releases/download/v$Version"
} else {
  $Base = "https://github.com/$Repo/releases/latest/download"
}

$Asset = "opsh-windows-$Arch.gz"
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ("opsh-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Temp | Out-Null

try {
  Write-Host "Downloading $Asset"
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/$Asset" -OutFile (Join-Path $Temp $Asset)
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/SHA256SUMS" -OutFile (Join-Path $Temp 'SHA256SUMS')

  $Line = Get-Content (Join-Path $Temp 'SHA256SUMS') |
    Where-Object { (($_ -split '\s+')[1]) -eq $Asset } |
    Select-Object -First 1
  if (-not $Line) { throw "SHA256SUMS does not list $Asset" }

  $Expected = (($Line -split '\s+')[0]).ToLowerInvariant()
  $Actual = (Get-FileHash -Algorithm SHA256 (Join-Path $Temp $Asset)).Hash.ToLowerInvariant()
  if ($Actual -ne $Expected) { throw "Checksum mismatch for $Asset" }

  Write-Host "Installing to $InstallDir"
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Write-Host "Extracting binary"
  $Source = [System.IO.File]::OpenRead((Join-Path $Temp $Asset))
  $Destination = [System.IO.File]::Create((Join-Path $InstallDir 'opsh.exe'))
  try {
    $Gzip = New-Object System.IO.Compression.GZipStream($Source, [System.IO.Compression.CompressionMode]::Decompress)
    try { $Gzip.CopyTo($Destination) } finally { $Gzip.Dispose() }
  } finally {
    $Source.Dispose()
    $Destination.Dispose()
  }

  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($UserPath -split ';') -notcontains $InstallDir) {
    $NewPath = if ([string]::IsNullOrEmpty($UserPath)) { $InstallDir } else { "$UserPath;$InstallDir" }
    [Environment]::SetEnvironmentVariable('Path', $NewPath, 'User')
    Write-Host "Added $InstallDir to the user PATH."
  }

  # `irm ... | iex` runs in this PowerShell process, so make the command
  # available immediately instead of waiting for a new terminal.
  if (($env:Path -split ';') -notcontains $InstallDir) {
    $env:Path = "$InstallDir;$env:Path"
  }

  & (Join-Path $InstallDir 'opsh.exe') --version
  Write-Host "opsh is ready. New terminals pick up the PATH entry after they restart."
} finally {
  Remove-Item -Recurse -Force $Temp -ErrorAction SilentlyContinue
}
