param(
    [switch]$Tv
)

$ErrorActionPreference = "Stop"
$AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $AppRoot "backend"
$PythonExe = Join-Path $BackendDir ".venv\Scripts\python.exe"
$SetupScript = Join-Path $AppRoot "setup_env.ps1"

$env:LYNX_KARAOKE_DATA_DIR = Join-Path $env:LOCALAPPDATA "LYNX_Karaoke\data"
New-Item -ItemType Directory -Force $env:LYNX_KARAOKE_DATA_DIR | Out-Null

if (-not (Test-Path $PythonExe)) {
    Start-Process powershell -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$SetupScript`"" -Wait
    if (-not (Test-Path $PythonExe)) { exit 1 }
}

function Test-BackendReady {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8090/api/health" -TimeoutSec 1 -UseBasicParsing
        return ($resp.StatusCode -eq 200)
    } catch { return $false }
}

if (-not (Test-BackendReady)) {
    Start-Process -FilePath $PythonExe `
        -ArgumentList "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8090" `
        -WorkingDirectory $BackendDir `
        -WindowStyle Hidden

    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-BackendReady) { break }
    }
}

$url = if ($Tv) { "http://127.0.0.1:8090/?tv=1" } else { "http://127.0.0.1:8090" }
$chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
if (-not (Test-Path $chrome)) { $chrome = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe" }
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { $edge = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe" }

if (Test-Path $chrome) {
    Start-Process $chrome -ArgumentList "--app=$url"
} elseif (Test-Path $edge) {
    Start-Process $edge -ArgumentList "--app=$url"
} else {
    Start-Process $url
}
