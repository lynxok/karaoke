$ErrorActionPreference = "Stop"
$AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $AppRoot "backend"
$VenvDir = Join-Path $BackendDir ".venv"
$PythonExe = Join-Path $VenvDir "Scripts\python.exe"
$BinDir = Join-Path $AppRoot "bin"

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  LYNX Karaoke - Configurando Motor CPU" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan

function Test-RealPython([string]$Exe) {
    if (-not $Exe -or -not (Test-Path $Exe)) { return $false }
    try {
        & $Exe -c "import sys; raise SystemExit(0 if sys.version_info >= (3,11) else 1)" 2>$null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}

function Find-RealPython {
    $cands = @(
        (Get-Command python -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue)
    )
    $cands += Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python31*\python.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
    $cands += Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3.12*\python.exe" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
    foreach ($c in $cands) {
        if (Test-RealPython $c) { return $c }
    }
    return $null
}

$sysPy = Find-RealPython
if (-not $sysPy) {
    Write-Host "[1/4] Instalando Python 3.12..." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        & winget install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements
    }
    $sysPy = Find-RealPython
    if (-not $sysPy) {
        $tmpSetup = Join-Path $env:TEMP "python312_setup.exe"
        Invoke-WebRequest -Uri "https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe" -OutFile $tmpSetup
        Start-Process $tmpSetup -ArgumentList "/quiet InstallAllUsers=0 PrependPath=1 Include_test=0" -Wait
        Remove-Item $tmpSetup -Force -ErrorAction SilentlyContinue
        $sysPy = Find-RealPython
    }
}

if (-not $sysPy) {
    Write-Host "ERROR: No se pudo instalar Python 3.12." -ForegroundColor Red
    Read-Host "Presiona Enter para salir"
    exit 1
}

if (-not (Test-Path $PythonExe)) {
    Write-Host "[1/4] Creando entorno virtual Python..." -ForegroundColor Green
    & $sysPy -m venv $VenvDir
    if (-not (Test-Path $PythonExe)) {
        Write-Host "ERROR: no se pudo crear el entorno de Python en $VenvDir" -ForegroundColor Red
        Read-Host "Presiona Enter para salir"
        exit 1
    }
}

Write-Host "[2/4] Instalando dependencias CPU (sin GPU)..." -ForegroundColor Green
& $PythonExe -m pip install --upgrade pip --quiet
& $PythonExe -m pip install -r (Join-Path $BackendDir "requirements.txt")
if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "ERROR: no se pudieron instalar las dependencias (revisar conexion a internet)." -ForegroundColor Red
    Write-Host "Volve a abrir LYNX Karaoke: el lanzador lo reintenta solo." -ForegroundColor Yellow
    Read-Host "Presiona Enter para salir"
    exit 1
}

$hasFfmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $BinDir "ffmpeg.exe"))
if (-not $hasFfmpeg) {
    Write-Host "[3/4] Instalando FFmpeg..." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        & winget install --id Gyan.FFmpeg -e --silent --accept-package-agreements --accept-source-agreements
    }
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
        New-Item -ItemType Directory -Force $BinDir | Out-Null
        $ffZip = Join-Path $env:TEMP "ffmpeg_ess.zip"
        $ffTmp = Join-Path $env:TEMP "ffmpeg_ext"
        Invoke-WebRequest -Uri "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $ffZip
        Expand-Archive -Path $ffZip -DestinationPath $ffTmp -Force
        Get-ChildItem $ffTmp -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1 | Copy-Item -Destination (Join-Path $BinDir "ffmpeg.exe") -Force
        Get-ChildItem $ffTmp -Recurse -Filter "ffprobe.exe" | Select-Object -First 1 | Copy-Item -Destination (Join-Path $BinDir "ffprobe.exe") -Force
        Remove-Item $ffZip, $ffTmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "[4/4] Verificando modelos IA locales..." -ForegroundColor Green
& $PythonExe -c "import sys; sys.path.insert(0, r'$BackendDir'); from pipeline.vocal_separator import get_onnx_session; get_onnx_session('cpu_fast'); print('Motor listo!')"
Write-Host "Instalacion completa." -ForegroundColor Cyan
