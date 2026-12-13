import os
import subprocess
import tempfile
import threading
from pathlib import Path

import httpx

from version import APP_VERSION, GITHUB_REPO

_LOCK = threading.Lock()
_UPDATE_STATE: dict = {
    "state": "idle",
    "progress": 0,
    "message": "",
    "error": None,
}


def _parse_ver(v: str) -> tuple[int, ...]:
    cleaned = v.strip().lstrip("vV")
    parts: list[int] = []
    for p in cleaned.split("."):
        num = "".join(ch for ch in p if ch.isdigit())
        parts.append(int(num) if num else 0)
    return tuple(parts)


def get_update_status() -> dict:
    with _LOCK:
        return dict(_UPDATE_STATE)


def _set_state(**kwargs) -> None:
    with _LOCK:
        _UPDATE_STATE.update(kwargs)


def check_for_updates() -> dict:
    url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
    headers = {
        "User-Agent": f"LYNX-Karaoke/{APP_VERSION}",
        "Accept": "application/vnd.github+json",
    }
    try:
        with httpx.Client(timeout=8.0, headers=headers, follow_redirects=True) as client:
            resp = client.get(url)
            if resp.status_code != 200:
                return {
                    "current_version": APP_VERSION,
                    "latest_version": APP_VERSION,
                    "update_available": False,
                    "download_url": None,
                    "asset_name": None,
                    "release_notes": "",
                    "error": f"GitHub HTTP {resp.status_code}",
                }
            data = resp.json()
            tag = str(data.get("tag_name") or APP_VERSION)
            latest_ver = tag.lstrip("vV")
            assets = data.get("assets") or []
            exe_asset = next(
                (a for a in assets if str(a.get("name", "")).lower().endswith(".exe")),
                None,
            )
            return {
                "current_version": APP_VERSION,
                "latest_version": latest_ver,
                "update_available": _parse_ver(latest_ver) > _parse_ver(APP_VERSION),
                "download_url": exe_asset.get("browser_download_url") if exe_asset else None,
                "asset_name": exe_asset.get("name") if exe_asset else None,
                "release_notes": str(data.get("body") or ""),
                "error": None,
            }
    except Exception as exc:
        return {
            "current_version": APP_VERSION,
            "latest_version": APP_VERSION,
            "update_available": False,
            "download_url": None,
            "asset_name": None,
            "release_notes": "",
            "error": str(exc),
        }


def _download_and_apply(download_url: str, asset_name: str) -> None:
    try:
        _set_state(state="downloading", progress=5, message="Descargando actualización...", error=None)
        upd_dir = Path(tempfile.gettempdir()) / "LYNX_Karaoke_Update"
        upd_dir.mkdir(parents=True, exist_ok=True)
        exe_path = upd_dir / asset_name

        headers = {"User-Agent": f"LYNX-Karaoke/{APP_VERSION}"}
        with httpx.Client(timeout=180.0, headers=headers, follow_redirects=True) as client:
            with client.stream("GET", download_url) as resp:
                resp.raise_for_status()
                total = int(resp.headers.get("content-length") or 0)
                downloaded = 0
                with open(exe_path, "wb") as f:
                    for chunk in resp.iter_bytes(chunk_size=1024 * 128):
                        f.write(chunk)
                        downloaded += len(chunk)
                        if total > 0:
                            pct = min(95, max(5, int((downloaded / total) * 95)))
                            _set_state(progress=pct, message=f"Descargando... {pct}%")

        _set_state(state="installing", progress=98, message="Instalando actualización...")
        local_app = os.environ.get("LOCALAPPDATA", "")
        relaunch_vbs = Path(local_app) / "Programs" / "LYNX Karaoke" / "LYNXKaraoke.vbs"
        ps_script = upd_dir / "apply_update.ps1"
        ps_script.write_text(
            f"""Start-Sleep -Seconds 2
$conn = Get-NetTCPConnection -LocalPort 8090 -State Listen -ErrorAction SilentlyContinue
if ($conn) {{ $conn | ForEach-Object {{ Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }} }}
Start-Sleep -Milliseconds 600
& "{exe_path}" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS | Out-Null
if (Test-Path "{relaunch_vbs}") {{ Start-Process "wscript.exe" -ArgumentList '"{relaunch_vbs}"' }}
""",
            encoding="utf-8",
        )
        subprocess.Popen(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                str(ps_script),
            ],
            creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
        )
        _set_state(state="done", progress=100, message="Reiniciando aplicación...")
    except Exception as exc:
        _set_state(state="error", progress=0, message="Error al actualizar", error=str(exc))


def start_update_install(download_url: str, asset_name: str) -> dict:
    with _LOCK:
        if _UPDATE_STATE["state"] in ("downloading", "installing"):
            return dict(_UPDATE_STATE)
    t = threading.Thread(target=_download_and_apply, args=(download_url, asset_name), daemon=True)
    t.start()
    return {"state": "downloading", "progress": 5, "message": "Iniciando descarga...", "error": None}
