param(
    [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

Write-Host "=== Instalador LYNX Karaoke (Modo CPU - Sin GPU) ===" -ForegroundColor Cyan

# 1. Check Python 3.12+
if (!(Test-Path $VenvPython)) {
    $pyCmd = $null
    $cand = Get-Command py -ErrorAction SilentlyContinue
    if ($cand) {
        & py -3.12 --version 2>$null
        if ($LASTEXITCODE -eq 0) { $pyCmd = "py -3.12" }
    }
    if (-not $pyCmd) {
        $realPy = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.12*\python.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($realPy) { $pyCmd = $realPy.FullName }
    }
    if (-not $pyCmd) { $pyCmd = "python" }

    Write-Host "Creando entorno Python en $BackendDir\.venv..." -ForegroundColor Yellow
    if ($pyCmd -eq "py -3.12") {
        & py -3.12 -m venv "$BackendDir\.venv"
    } else {
        & $pyCmd -m venv "$BackendDir\.venv"
    }
}

Write-Host "Instalando dependencias CPU (sin PyTorch)..." -ForegroundColor Yellow
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r (Join-Path $BackendDir "requirements.txt")

# 2. Check FFmpeg
$ff = Get-Command ffmpeg -ErrorAction SilentlyContinue
if (-not $ff) {
    Write-Host "Instalando FFmpeg con winget..." -ForegroundColor Yellow
    winget install Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
}

# 3. Pre-download ONNX fast model so first song starts in ~5s
Write-Host "Descargando modelo IA de voz (28 MB)..." -ForegroundColor Yellow
& $VenvPython -c "import sys; sys.path.insert(0, r'$BackendDir'); from pipeline.vocal_separator import get_onnx_session; get_onnx_session('cpu_fast'); print('ONNX listo!')"

# 4. Build frontend dist if npm exists
if (-not $SkipFrontendBuild -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "Compilando interfaz web..." -ForegroundColor Yellow
    Push-Location $FrontendDir
    # Always sync dependencies: new packages (e.g. qrcode-generator) must be installed before building
    npm install
    npm run build
    Pop-Location
}

Write-Host "Instalacion completa. Ejecuta 'Iniciar Karaoke.bat' para abrir la app." -ForegroundColor Green
