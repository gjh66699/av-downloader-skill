# bootstrap.ps1 - download the runtime bundle (yt-dlp.exe / ffmpeg.exe / node.exe / bgutil / kf.exe + fftw3.dll)
# into <skill>\bin. Safe to re-run: it skips when the bundle is already present.
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

$root   = Split-Path -Parent $PSScriptRoot
$bin    = Join-Path $root 'bin'
$cache  = Join-Path $root 'cache'

$url = $env:SDL_BIN_URL
if (-not $url) {
  $url = 'https://github.com/gjh66699/av-downloader-skill/releases/download/skill-bin-v1/sdl-bin-win-x64.zip'
}
$sha256 = 'df5f056b7372eb89a8ec76031d53f714d0636d4a174b796f665aa71684d8fe2d'

function Test-Bundle([string]$dir) {
  $need = @(
    (Join-Path $dir 'yt-dlp.exe'),
    (Join-Path $dir 'ffmpeg.exe'),
    (Join-Path $dir 'node.exe'),
    (Join-Path $dir 'bgutil_server\build\generate_once.js'),
    (Join-Path $dir 'plugins\bgutil\yt_dlp_plugins'),
    (Join-Path $dir 'kf.exe'),
    (Join-Path $dir 'fftw3.dll')
  )
  foreach ($p in $need) { if (-not (Test-Path $p)) { return $false } }
  return $true
}

if ((-not $Force) -and (Test-Bundle $bin)) {
  Write-Output 'bin: already installed'
  exit 0
}

$tmp = Join-Path $env:TEMP ("sdl-bin-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
$zip = Join-Path $tmp 'bundle.zip'

Write-Output "downloading runtime bundle (~77 MB, one time only)..."
$ok = $false
for ($i = 1; $i -le 3; $i++) {
  try {
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 900
    $ok = $true
    break
  } catch {
    Write-Output ("  attempt " + $i + " failed: " + $_.Exception.Message)
    Start-Sleep -Seconds (3 * $i)
  }
}
if (-not $ok) {
  Write-Output 'ERROR: download failed. Check network / system proxy, or set SDL_BIN_URL to a mirror.'
  exit 1
}

if ($sha256 -and ($sha256 -notlike '__*')) {
  $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
  if ($actual -ne $sha256.ToLower()) {
    Write-Output ("ERROR: checksum mismatch (got " + $actual + ")")
    exit 1
  }
}

$extract = Join-Path $tmp 'x'
New-Item -ItemType Directory -Path $extract -Force | Out-Null
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
if (Test-Path $tar) {
  & $tar -xf $zip -C $extract
  if ($LASTEXITCODE -ne 0) { throw "tar extract failed ($LASTEXITCODE)" }
} else {
  Expand-Archive -Path $zip -DestinationPath $extract -Force
}

$srcBin = Join-Path $extract 'bin'
if (-not (Test-Bundle $srcBin)) {
  Write-Output 'ERROR: bundle content is incomplete after extraction.'
  exit 1
}

# replace bin/ atomically-ish
$old = Join-Path $root 'bin.old'
if (Test-Path $old) { Remove-Item -Recurse -Force $old }
if (Test-Path $bin) { Move-Item $bin $old }
Move-Item $srcBin $bin
if (Test-Path $old) { Remove-Item -Recurse -Force $old }

$srcCache = Join-Path $extract 'cache'
if ((Test-Path $srcCache) -and (-not (Test-Path $cache))) {
  Move-Item $srcCache $cache
}

Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

if (Test-Bundle $bin) {
  Write-Output 'bin: installed OK'
  exit 0
} else {
  Write-Output 'ERROR: bin is still incomplete.'
  exit 1
}
