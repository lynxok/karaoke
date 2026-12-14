#define MyAppName "LYNX Karaoke"
#define MyAppVersion "1.1.1"
#define MyAppPublisher "LYNX"
#define MyAppExeName "LYNXKaraoke.vbs"
#define MyAppTvExeName "LYNXKaraokeTV.vbs"

[Setup]
AppId={{4E7D9A21-8C14-4F62-B931-7C3AED809001}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\LYNX Karaoke
DefaultGroupName={#MyAppName}
AllowNoIcons=yes
PrivilegesRequired=lowest
OutputDir=output
OutputBaseFilename=LYNX_Karaoke_Setup_{#MyAppVersion}
SetupIconFile=karaoke.ico
UninstallDisplayIcon={app}\karaoke.ico
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\backend\*.py"; DestDir: "{app}\backend"; Flags: ignoreversion
Source: "..\backend\requirements.txt"; DestDir: "{app}\backend"; Flags: ignoreversion
Source: "..\backend\pipeline\*.py"; DestDir: "{app}\backend\pipeline"; Flags: ignoreversion
Source: "..\backend\models_cache\UVR_MDXNET_1_9703.onnx"; DestDir: "{app}\backend\models_cache"; Flags: ignoreversion
Source: "..\backend\models_cache\model_data_new.json"; DestDir: "{app}\backend\models_cache"; Flags: ignoreversion
Source: "..\frontend\dist\*"; DestDir: "{app}\frontend\dist"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "launch.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup_env.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "stop_server.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "diagnostico.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "LYNXKaraokeDiag.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "LYNXKaraoke.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "LYNXKaraokeTV.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "karaoke.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\karaoke.ico"
Name: "{group}\{#MyAppName} - Pantalla TV"; Filename: "wscript.exe"; Parameters: """{app}\{#MyAppTvExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\karaoke.ico"
Name: "{group}\{#MyAppName} - Diagnóstico"; Filename: "wscript.exe"; Parameters: """{app}\LYNXKaraokeDiag.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\karaoke.ico"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\karaoke.ico"; Tasks: desktopicon
Name: "{autodesktop}\{#MyAppName} - Pantalla TV"; Filename: "wscript.exe"; Parameters: """{app}\{#MyAppTvExeName}"""; WorkingDir: "{app}"; IconFilename: "{app}\karaoke.ico"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup_env.ps1"""; Description: "Configurar motor de audio IA para PC sin GPU"; Flags: postinstall skipifsilent
Filename: "wscript.exe"; Parameters: """{app}\{#MyAppExeName}"""; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\stop_server.ps1"""; RunOnceId: "StopKaraokeServer"

[Code]
// Stop a running LYNX Karaoke server before overwriting its files (upgrade over an open app)
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := '';
end;

