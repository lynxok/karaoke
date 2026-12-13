param(
    [switch]$Dev
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

# Kill stale process on port 8090
$conn = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
    $conn | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 400
}

Write-Host "Iniciando LYNX Karaoke Backend (:8090)..." -ForegroundColor Cyan
Start-Process powershell -WindowStyle Minimized -ArgumentList "-NoExit", "-Command", "Set-Location '$BackendDir'; & '$VenvPython' -m uvicorn main:app --host 0.0.0.0 --port 8090"

if ($Dev) {
    Write-Host "Iniciando Frontend Dev (:5174)..." -ForegroundColor Cyan
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$FrontendDir'; npm run dev"
    Start-Sleep -Seconds 3
    Start-Process "http://localhost:5174"
    exit 0
}

# Wait for /api/health
for ($i = 0; $i -lt 30; $i++) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:8090/api/health" -UseBasicParsing -TimeoutSec 2
        if ($resp.StatusCode -eq 200) { break }
    } catch {}
    Start-Sleep -Milliseconds 500
}

$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
if (Test-Path $chrome) {
    Start-Process $chrome "--app=http://127.0.0.1:8090"
} elseif (Test-Path $edge) {
    Start-Process $edge "--app=http://127.0.0.1:8090"
} else {
    Start-Process "http://127.0.0.1:8090"
}
