# bootstrap.ps1 - download the runtime bundle (yt-dlp.exe / ffmpeg.exe / node.exe / bgutil / kf.exe + fftw3.dll)
# into <skill>\bin. Safe to re-run: it skips when the bundle is already present.
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root   = Split-Path -Parent $PSScriptRoot
$bin    = Join-Path $root 'bin'
$cache  = Join-Path $root 'cache'

$url = $env:SDL_BIN_URL
if (-not $url) {
  $url = 'https://github.com/gjh66699/av-downloader-skill/releases/download/skill-bin-v1/sdl-bin-win-x64.zip'
}
$sha256 = '6093bd4d2c3df48b3d1dce0ccd194002ee439de4078f21040869862267cb214d'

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

# 优先用系统自带 curl.exe（PowerShell 5.1 的 Invoke-WebRequest 走代理容易卡死或下到半截文件）
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $curl)) { $curl = 'curl.exe' }

# 候选网络路径：环境变量代理 / 系统代理 / 直连，逐个尝试
$proxyList = New-Object System.Collections.Generic.List[string]
foreach ($k in 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy') {
  $v = [Environment]::GetEnvironmentVariable($k)
  if ($v -and -not $proxyList.Contains($v)) { $proxyList.Add($v) }
}
try {
  $is = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
  if ($is.ProxyEnable -eq 1 -and $is.ProxyServer) {
    $ps = [string]$is.ProxyServer
    if ($ps.Contains('=')) {
      $m = [regex]::Match($ps, '(?:https?)=([^;]+)')
      if ($m.Success) { $ps = $m.Groups[1].Value } else { $ps = ($ps -split ';')[0] -replace '^[^=]+=', '' }
    }
    $ps = 'http://' + $ps.Trim('/')
    if (-not $proxyList.Contains($ps)) { $proxyList.Add($ps) }
  }
} catch {}
if (-not $proxyList.Contains('direct')) { $proxyList.Add('direct') }

$tmp = Join-Path $env:TEMP ("sdl-bin-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
$zip = Join-Path $tmp 'bundle.zip'

try {
  Write-Output "downloading runtime bundle (~77 MB, one time only)..."
  $ok = $false
  foreach ($p in $proxyList) {
    for ($i = 1; $i -le 2; $i++) {
      if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
      $pArgs = @()
      if ($p -eq 'direct') { $pArgs = @('--noproxy', '*') } else { $pArgs = @('-x', $p) }
      try {
        & $curl -L --fail --silent --show-error --connect-timeout 20 --max-time 600 @pArgs -H 'Cache-Control: no-cache' -o $zip $url
        if ($LASTEXITCODE -eq 0 -and (Test-Path $zip) -and ((Get-Item $zip).Length -gt 10485760)) {
          if ($sha256 -and ($sha256 -notlike '__*')) {
            $actual = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
            if ($actual -eq $sha256.ToLower()) { $ok = $true; break }
            Write-Output ("  checksum mismatch (" + $p + "): got " + $actual.Substring(0, 12) + "...")
          } else { $ok = $true; break }
        } else {
          Write-Output ("  download attempt failed (" + $p + ", exit " + $LASTEXITCODE + ")")
        }
      } catch {
        Write-Output ("  download exception: " + $_.Exception.Message)
      }
    }
    if ($ok) { break }
  }
  if (-not $ok) {
    Write-Output 'ERROR: download failed or checksum mismatch. Check network / proxy, or set SDL_BIN_URL to a mirror.'
    exit 1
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
  if (-not (Test-Bundle $srcBin)) { throw 'bundle content is incomplete after extraction.' }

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

  if (Test-Bundle $bin) {
    Write-Output 'bin: installed OK'
    exit 0
  } else {
    Write-Output 'ERROR: bin is still incomplete.'
    exit 1
  }
} catch {
  Write-Output ("ERROR: " + $_.Exception.Message)
  exit 1
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
