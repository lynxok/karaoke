# LYNX Karaoke - Diagnostico
# Works even when the server did NOT start: checks the server, the port, Python, FFmpeg and shows the logs.
$ErrorActionPreference = "Continue"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$AppRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $AppRoot "backend"
$PythonExe = Join-Path $BackendDir ".venv\Scripts\python.exe"
$LogDir = Join-Path $env:LOCALAPPDATA "LYNX_Karaoke\logs"
$Port = 8090

function Read-Shared([string]$path, [int]$lines) {
    if (-not (Test-Path $path)) { return @("(todavía no existe $([System.IO.Path]::GetFileName($path)))") }
    try {
        $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8, $true)
        $all = $sr.ReadToEnd()
        $sr.Close(); $fs.Close()
        $arr = $all -split "`r?`n" | Where-Object { $_ -ne "" }
        if ($arr.Count -gt $lines) { $arr = $arr[($arr.Count - $lines)..($arr.Count - 1)] }
        return $arr
    } catch { return @("(no se pudo leer: $($_.Exception.Message))") }
}

function Get-Status {
    $r = [ordered]@{}
    # 1. Server
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 3 -UseBasicParsing
        $h = $resp.Content | ConvertFrom-Json
        $r["Motor (servidor)"] = @($true, "Funcionando - versión $($h.version) - motor IA: $(if ($h.onnx_ready) {'listo'} else {'no disponible'})")
    } catch {
        $r["Motor (servidor)"] = @($false, "NO responde en http://127.0.0.1:$Port")
    }
    # 2. Port
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($conn) {
        $pr = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
        $name = if ($pr) { $pr.ProcessName } else { "?" }
        $ok = ($name -like "python*")
        $r["Puerto $Port"] = @($ok, "En uso por $name (PID $($conn.OwningProcess))" + $(if ($ok) { "" } else { " - OTRO PROGRAMA lo está ocupando" }))
    } else {
        $r["Puerto $Port"] = @($false, "Libre (el motor no está corriendo)")
    }
    # 3. Python environment
    if (-not (Test-Path $PythonExe)) {
        $r["Entorno Python"] = @($false, "No instalado ($PythonExe). Abrí LYNX Karaoke para que lo instale.")
    } else {
        $p = Start-Process -FilePath $PythonExe -ArgumentList '-c "import uvicorn, fastapi, multipart, numpy, scipy, soundfile, onnxruntime, httpx, yt_dlp"' -WorkingDirectory $BackendDir -WindowStyle Hidden -Wait -PassThru
        if ($p.ExitCode -eq 0) { $r["Entorno Python"] = @($true, "Completo") }
        else { $r["Entorno Python"] = @($false, "Faltan componentes (instalación incompleta). Abrí LYNX Karaoke con internet para repararlo.") }
    }
    # 4. FFmpeg
    $ff = (Get-Command ffmpeg -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $AppRoot "bin\ffmpeg.exe")) -or `
          (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg*" -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1)
    $r["FFmpeg"] = @([bool]$ff, $(if ($ff) { "Encontrado" } else { "No encontrado: no se van a poder procesar canciones nuevas" }))
    # 5. Network
    $ip = (Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1).IPv4Address.IPAddress
    $r["Red"] = @([bool]$ip, $(if ($ip) { "IP de esta PC: $ip (los celulares usan http://${ip}:$Port/?pedir=1)" } else { "Sin red con salida" }))
    return $r
}

$form = New-Object System.Windows.Forms.Form
$form.Text = "LYNX Karaoke - Diagnóstico"
$form.Size = New-Object System.Drawing.Size(860, 640)
$form.StartPosition = "CenterScreen"
$form.BackColor = [System.Drawing.Color]::FromArgb(15, 23, 42)
$form.ForeColor = [System.Drawing.Color]::White
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)
$icon = Join-Path $AppRoot "karaoke.ico"
if (Test-Path $icon) { $form.Icon = New-Object System.Drawing.Icon($icon) }

$statusBox = New-Object System.Windows.Forms.RichTextBox
$statusBox.Location = New-Object System.Drawing.Point(12, 12)
$statusBox.Size = New-Object System.Drawing.Size(820, 120)
$statusBox.ReadOnly = $true
$statusBox.BorderStyle = "None"
$statusBox.BackColor = [System.Drawing.Color]::FromArgb(30, 41, 59)
$statusBox.ForeColor = [System.Drawing.Color]::White
$statusBox.Font = New-Object System.Drawing.Font("Segoe UI", 10)
$statusBox.Anchor = "Top, Left, Right"
$form.Controls.Add($statusBox)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Location = New-Object System.Drawing.Point(12, 142)
$logBox.Size = New-Object System.Drawing.Size(820, 400)
$logBox.Multiline = $true
$logBox.ScrollBars = "Both"
$logBox.WordWrap = $false
$logBox.ReadOnly = $true
$logBox.BackColor = [System.Drawing.Color]::FromArgb(2, 6, 23)
$logBox.ForeColor = [System.Drawing.Color]::FromArgb(203, 213, 225)
$logBox.Font = New-Object System.Drawing.Font("Consolas", 9)
$logBox.Anchor = "Top, Bottom, Left, Right"
$form.Controls.Add($logBox)

function New-Btn([string]$text, [int]$x) {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $text
    $b.Location = New-Object System.Drawing.Point($x, 552)
    $b.Size = New-Object System.Drawing.Size(155, 34)
    $b.FlatStyle = "Flat"
    $b.BackColor = [System.Drawing.Color]::FromArgb(91, 33, 182)
    $b.ForeColor = [System.Drawing.Color]::White
    $b.Anchor = "Bottom, Left"
    $form.Controls.Add($b)
    return $b
}
$btnRefresh = New-Btn "Actualizar" 12
$btnStart = New-Btn "Iniciar / Reiniciar motor" 177
$btnFolder = New-Btn "Abrir carpeta de registros" 342
$btnCopy = New-Btn "Copiar diagnóstico" 507
$btnClose = New-Btn "Cerrar" 672

$script:lastReport = ""

function Refresh-All {
    $form.Cursor = "WaitCursor"
    $statusBox.Clear()
    $statusBox.AppendText("Revisando...")
    [System.Windows.Forms.Application]::DoEvents()
    $st = Get-Status
    $statusBox.Clear()
    $report = @("LYNX Karaoke - Diagnóstico $(Get-Date -Format 'yyyy-MM-dd HH:mm')", "Carpeta: $AppRoot", "")
    foreach ($k in $st.Keys) {
        $ok = $st[$k][0]; $msg = $st[$k][1]
        $statusBox.SelectionColor = if ($ok) { [System.Drawing.Color]::FromArgb(52, 211, 153) } else { [System.Drawing.Color]::FromArgb(248, 113, 113) }
        $statusBox.AppendText($(if ($ok) { "  OK    " } else { "  FALLA " }))
        $statusBox.SelectionColor = [System.Drawing.Color]::White
        $statusBox.AppendText("$k`: $msg`r`n")
        $report += "$(if ($ok) {'OK   '} else {'FALLA'}) $k`: $msg"
    }
    $sections = @(
        @("=== Lanzador (launch.log) ===", (Join-Path $LogDir "launch.log"), 40),
        @("=== Motor (backend.log) ===", (Join-Path $LogDir "backend.log"), 120),
        @("=== Errores de arranque (backend.err.log) ===", (Join-Path $LogDir "backend.err.log"), 40)
    )
    $text = @()
    foreach ($s in $sections) {
        $text += $s[0]
        $text += Read-Shared $s[1] $s[2]
        $text += ""
    }
    $logBox.Text = ($text -join "`r`n")
    $logBox.SelectionStart = $logBox.Text.Length
    $logBox.ScrollToCaret()
    $script:lastReport = (($report + "" + $text) -join "`r`n")
    $form.Cursor = "Default"
}

$btnRefresh.Add_Click({ Refresh-All })
$btnFolder.Add_Click({
    New-Item -ItemType Directory -Force $LogDir | Out-Null
    Start-Process explorer.exe $LogDir
})
$btnCopy.Add_Click({
    if ($script:lastReport) {
        [System.Windows.Forms.Clipboard]::SetText($script:lastReport)
        [System.Windows.Forms.MessageBox]::Show("Diagnóstico copiado. Pegalo en WhatsApp o en un mail para soporte.", "LYNX Karaoke") | Out-Null
    }
})
$btnStart.Add_Click({
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conn) {
        $pr = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($pr -and $pr.ProcessName -like "python*") { Stop-Process -Id $pr.Id -Force -ErrorAction SilentlyContinue }
    }
    Start-Sleep -Milliseconds 800
    Start-Process wscript.exe -ArgumentList ('"' + (Join-Path $AppRoot "LYNXKaraoke.vbs") + '"')
    [System.Windows.Forms.MessageBox]::Show("Iniciando el motor. Cuando abra la app (o aparezca un error), tocá Actualizar.", "LYNX Karaoke") | Out-Null
})
$btnClose.Add_Click({ $form.Close() })

$form.Add_Shown({ Refresh-All })
[void]$form.ShowDialog()
