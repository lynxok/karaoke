param(
    [switch]$Tv
)

# LYNX Karaoke launcher
# - Waits as long as the backend really needs (slow PCs / antivirus on first start)
# - Shows a small "Iniciando..." window meanwhile
# - Writes logs to %LOCALAPPDATA%\LYNX_Karaoke\logs and explains any failure in a dialog
$ErrorActionPreference = "Continue"
$AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $AppRoot "backend"
$PythonExe = Join-Path $BackendDir ".venv\Scripts\python.exe"
$SetupScript = Join-Path $AppRoot "setup_env.ps1"
$Port = 8090
$MaxWaitSec = 180

$DataRoot = Join-Path $env:LOCALAPPDATA "LYNX_Karaoke"
$env:LYNX_KARAOKE_DATA_DIR = Join-Path $DataRoot "data"
$LogDir = Join-Path $DataRoot "logs"
New-Item -ItemType Directory -Force $env:LYNX_KARAOKE_DATA_DIR | Out-Null
New-Item -ItemType Directory -Force $LogDir | Out-Null
$LaunchLog = Join-Path $LogDir "launch.log"
$OutLog = Join-Path $LogDir "backend.out.log"
$ErrLog = Join-Path $LogDir "backend.err.log"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Write-Log([string]$msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg
    Add-Content -Path $LaunchLog -Value $line -Encoding UTF8
}

function Show-Error([string]$msg) {
    Write-Log "ERROR: $msg"
    $msg = $msg + "`n`nPara más detalle abrí 'LYNX Karaoke - Diagnóstico' desde el menú Inicio."
    [System.Windows.Forms.MessageBox]::Show($msg, "LYNX Karaoke", "OK", "Error") | Out-Null
}

function Test-BackendReady {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 -UseBasicParsing
        return ($resp.StatusCode -eq 200)
    } catch { return $false }
}

function Test-PythonDeps {
    if (-not (Test-Path $PythonExe)) { return $false }
    $p = Start-Process -FilePath $PythonExe `
        -ArgumentList '-c "import uvicorn, fastapi, multipart, numpy, scipy, soundfile, onnxruntime, httpx, yt_dlp"' `
        -WorkingDirectory $BackendDir -WindowStyle Hidden -Wait -PassThru
    return ($p.ExitCode -eq 0)
}

function Open-Ui {
    $url = if ($Tv) { "http://127.0.0.1:$Port/?tv=1" } else { "http://127.0.0.1:$Port" }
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
}

function New-Splash {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = "LYNX Karaoke"
    $form.Size = New-Object System.Drawing.Size(420, 150)
    $form.StartPosition = "CenterScreen"
    $form.FormBorderStyle = "FixedDialog"
    $form.ControlBox = $false
    $form.TopMost = $true
    $form.BackColor = [System.Drawing.Color]::FromArgb(15, 23, 42)
    $icon = Join-Path $AppRoot "karaoke.ico"
    if (Test-Path $icon) { $form.Icon = New-Object System.Drawing.Icon($icon) }
    $label = New-Object System.Windows.Forms.Label
    $label.ForeColor = [System.Drawing.Color]::White
    $label.Font = New-Object System.Drawing.Font("Segoe UI", 11)
    $label.AutoSize = $false
    $label.Size = New-Object System.Drawing.Size(390, 90)
    $label.Location = New-Object System.Drawing.Point(12, 14)
    $label.Text = "Iniciando LYNX Karaoke..."
    $form.Controls.Add($label)
    $form.Show()
    [System.Windows.Forms.Application]::DoEvents()
    return @{ Form = $form; Label = $label }
}

function Set-Splash($splash, [string]$text) {
    if ($splash) {
        $splash.Label.Text = $text
        [System.Windows.Forms.Application]::DoEvents()
    }
}

function Close-Splash($splash) {
    if ($splash) { $splash.Form.Close(); $splash.Form.Dispose() }
}

Write-Log "---- Lanzando (Tv=$Tv) desde $AppRoot ----"

# 1) Already running? just open the UI
if (Test-BackendReady) {
    Write-Log "Backend ya estaba listo."
    Open-Ui
    exit 0
}

$splash = New-Splash

# 2) Something else listening on the port?
$conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($conn) {
    Set-Splash $splash "El motor ya se estaba iniciando. Esperando..."
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Seconds 1
        [System.Windows.Forms.Application]::DoEvents()
        if (Test-BackendReady) { Close-Splash $splash; Open-Ui; exit 0 }
    }
    $owner = Get-Process -Id ($conn | Select-Object -First 1).OwningProcess -ErrorAction SilentlyContinue
    $ownerName = if ($owner) { $owner.ProcessName } else { "desconocido" }
    if ($ownerName -like "python*") {
        Write-Log "Cerrando proceso python colgado en el puerto $Port (PID $($owner.Id))."
        Stop-Process -Id $owner.Id -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 800
    } else {
        Close-Splash $splash
        Show-Error "El puerto $Port lo está usando otro programa ($ownerName).`n`nCerralo (o reiniciá la PC) y volvé a abrir LYNX Karaoke."
        exit 1
    }
}

# 3) Python environment complete? (a failed pip install leaves the venv half-done)
Set-Splash $splash "Verificando el motor de audio..."
if (-not (Test-PythonDeps)) {
    Write-Log "Faltan dependencias de Python: ejecutando setup_env.ps1"
    Set-Splash $splash "Instalando componentes (solo la primera vez, puede tardar varios minutos y necesita internet)..."
    Start-Process powershell -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$SetupScript`"" -Wait
    if (-not (Test-PythonDeps)) {
        Close-Splash $splash
        Show-Error "No se pudieron instalar los componentes del motor (Python).`n`nRevisá que la PC tenga internet y volvé a abrir LYNX Karaoke.`n`nLog: $LaunchLog"
        exit 1
    }
}

# 4) Start backend with logs
foreach ($f in @($OutLog, $ErrLog)) {
    if (Test-Path $f) { Move-Item -Force $f "$f.prev" -ErrorAction SilentlyContinue }
}
Set-Splash $splash "Iniciando el motor... (la primera vez puede tardar hasta un minuto)"
Write-Log "Iniciando uvicorn con $PythonExe"
$proc = Start-Process -FilePath $PythonExe `
    -ArgumentList "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "$Port" `
    -WorkingDirectory $BackendDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $OutLog `
    -RedirectStandardError $ErrLog `
    -PassThru

$ready = $false
$sw = [System.Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt $MaxWaitSec) {
    if (Test-BackendReady) { $ready = $true; break }
    if ($proc.HasExited) { break }
    $secs = [int]$sw.Elapsed.TotalSeconds
    if ($secs -gt 30) {
        Set-Splash $splash "Sigue iniciando ($secs s)...`nPC lenta o antivirus revisando archivos. Esperá un poco más."
    }
    for ($k = 0; $k -lt 10; $k++) { Start-Sleep -Milliseconds 100; [System.Windows.Forms.Application]::DoEvents() }
}
Close-Splash $splash

if ($ready) {
    Write-Log ("Backend listo en {0:N1} s" -f $sw.Elapsed.TotalSeconds)
    Open-Ui
    exit 0
}

$tail = ""
if (Test-Path $ErrLog) { $tail = (Get-Content $ErrLog -Tail 12 -ErrorAction SilentlyContinue) -join "`n" }
if ($proc.HasExited) {
    Show-Error "El motor de LYNX Karaoke se cerró al iniciar (código $($proc.ExitCode)).`n`nÚltimas líneas del log:`n$tail`n`nLog completo: $ErrLog"
} else {
    Show-Error "El motor no respondió en $MaxWaitSec segundos.`n`nÚltimas líneas del log:`n$tail`n`nLog completo: $ErrLog"
}
exit 1
