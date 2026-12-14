import asyncio
import uuid
from datetime import datetime, timezone
from pathlib import Path

import hmac
import shutil
import time as _time

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import applog
import model_manager
import party_hub
import updater
from models import AppSettings, LyricLine, LyricWord, SongRecord
from pipeline.ffmpeg_utils import ensure_ffmpeg_in_path
from pipeline.lyrics_hybrid import (
    align_official_lines_with_whisper,
    align_plain_text_to_timed_lines,
    compute_vocal_envelope,
    estimate_intro_offset,
    fetch_lrclib,
    group_words_into_karaoke_lines,
    shift_lines,
    transcribe_whisper_words,
)
from pipeline.queue_worker import QueueTask, enqueue_song, pending_song_ids, start_worker
from pipeline.structure_pitch import detect_song_sections
from pipeline.vocal_separator import is_onnx_ready
from pipeline.youtube import clean_song_metadata, search_youtube
from storage import (
    DATA_DIR,
    SONGS_DIR,
    delete_song,
    ensure_dirs,
    get_party_state,
    get_settings,
    get_song,
    list_songs,
    save_settings,
    song_dir,
    upsert_song,
)

ensure_dirs()
log = applog.setup_logging()
try:
    _ffmpeg = ensure_ffmpeg_in_path()
    log.info("FFmpeg: %s", _ffmpeg or "NO ENCONTRADO (no se van a poder procesar canciones)")
except Exception:  # never block the server start because of ffmpeg
    log.exception("No se pudo ubicar FFmpeg")

app = FastAPI(title="LYNX Karaoke API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/media", StaticFiles(directory=str(SONGS_DIR)), name="media")


# --- Organizer PIN (protects the console from other devices on the bar WiFi) ---

_LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient"}
_PUBLIC_PREFIXES = ("/api/guest/", "/api/auth/", "/api/health")
_PROTECTED_READ_PREFIXES = ("/api/settings", "/api/models", "/api/update", "/api/storage", "/api/wifi", "/api/logs", "/api/network-details")


def _is_local(host: str | None) -> bool:
    return (host or "") in _LOCAL_HOSTS


def _pin_ok(provided: str | None) -> bool:
    pin = get_settings().organizer_pin.strip()
    if not pin:
        return True
    return bool(provided) and hmac.compare_digest(str(provided).strip(), pin)


@app.middleware("http")
async def organizer_pin_guard(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and not path.startswith(_PUBLIC_PREFIXES):
        needs_pin = request.method in ("POST", "PUT", "PATCH", "DELETE") or path.startswith(_PROTECTED_READ_PREFIXES)
        if needs_pin and not _is_local(request.client.host if request.client else None):
            if not _pin_ok(request.headers.get("x-karaoke-pin")):
                return JSONResponse(status_code=401, content={"detail": "PIN del organizador requerido."})
    return await call_next(request)


@app.get("/api/auth/check")
def api_auth_check(request: Request) -> dict:
    local = _is_local(request.client.host if request.client else None)
    pin_set = bool(get_settings().organizer_pin.strip())
    return {
        "pin_required": pin_set and not local,
        "pin_ok": local or _pin_ok(request.headers.get("x-karaoke-pin")),
        "is_local": local,
    }


@app.on_event("startup")
async def on_startup() -> None:
    from version import APP_VERSION

    start_worker()
    party_hub.set_main_loop(asyncio.get_running_loop())
    try:
        onnx = is_onnx_ready("cpu_fast")
    except Exception:
        onnx = False
    log.info(
        "LYNX Karaoke v%s INICIADO | IP de red %s | canciones %d | motor ONNX %s",
        APP_VERSION,
        party_hub.get_lan_ip(),
        len(list_songs()),
        "listo" if onnx else "NO disponible",
    )


@app.on_event("shutdown")
async def on_shutdown() -> None:
    log.info("Servidor detenido.")


@app.get("/api/logs")
def api_logs(lines: int = 200) -> dict:
    """Backend + launcher logs for the in-app viewer (organizer only)."""
    n = max(20, min(2000, lines))
    return {
        "backend": applog.tail(applog.BACKEND_LOG, n),
        "launch": applog.tail(applog.LAUNCH_LOG, 80),
        "backend_err": applog.tail(applog.BACKEND_ERR_LOG, 60),
        "log_dir": str(applog.LOG_DIR),
    }


@app.get("/api/health")
def health() -> dict:
    import os

    from version import APP_VERSION

    return {
        "status": "ok",
        "version": APP_VERSION,
        "cpu_threads": max(1, (os.cpu_count() or 4) - 1),
        "onnx_ready": is_onnx_ready("cpu_fast"),
    }


@app.get("/api/youtube/search")
def yt_search(q: str) -> list[dict]:
    query = q.strip()
    if len(query) < 2:
        return []
    try:
        return search_youtube(query, limit=8)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error buscando en YouTube: {exc}") from exc


@app.get("/api/songs", response_model=list[SongRecord])
def api_list_songs() -> list[SongRecord]:
    return list_songs()


@app.get("/api/songs/{song_id}", response_model=SongRecord)
def api_get_song(song_id: str) -> SongRecord:
    rec = get_song(song_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    return rec


class YouTubeAddRequest(BaseModel):
    url: str
    title: str | None = None
    artist: str | None = None
    thumbnail: str | None = None
    duration: float = 0.0
    language: str = "auto"
    singers: str = ""
    play_now: bool = False


@app.post("/api/songs/youtube", response_model=SongRecord)
async def api_add_youtube(payload: YouTubeAddRequest) -> SongRecord:
    url = payload.url.strip()
    if not (url.startswith("http://") or url.startswith("https://")) or (
        "youtube.com" not in url and "youtu.be" not in url
    ):
        raise HTTPException(status_code=400, detail="URL de YouTube inválida.")

    sid = uuid.uuid4().hex[:12]
    song_dir(sid)
    clean_title, clean_artist = clean_song_metadata(payload.title or "Descargando de YouTube...", payload.artist)

    rec = SongRecord(
        id=sid,
        title=clean_title,
        artist=clean_artist or None,
        thumbnail=payload.thumbnail,
        duration=payload.duration,
        created_at=datetime.now(timezone.utc).isoformat(),
        status="queued",
        progress=5,
        stage_label="En cola para procesar...",
    )
    upsert_song(rec)
    enqueue_song(QueueTask(song_id=sid, youtube_url=url, language=payload.language))
    if payload.singers.strip() or payload.play_now:
        party_hub.add_to_queue(sid, payload.singers, play_now=payload.play_now)
        await party_hub.broadcast_full_state()
    return rec


@app.post("/api/songs/upload", response_model=SongRecord)
async def api_upload_song(
    file: UploadFile = File(...),
    language: str = Form("auto"),
    singers: str = Form(""),
    play_now: bool = Form(False),
) -> SongRecord:
    if not file.filename:
        raise HTTPException(status_code=400, detail="Archivo inválido.")

    sid = uuid.uuid4().hex[:12]
    orig_name = Path(file.filename).name
    ext = Path(orig_name).suffix.lower() or ".mp3"
    target_dir = song_dir(sid)
    upload_path = target_dir / f"upload{ext}"
    upload_path.write_bytes(await file.read())

    clean_title, clean_artist = clean_song_metadata(Path(orig_name).stem)
    rec = SongRecord(
        id=sid,
        title=clean_title,
        artist=clean_artist or None,
        created_at=datetime.now(timezone.utc).isoformat(),
        status="queued",
        progress=5,
        stage_label="En cola para procesar...",
    )
    upsert_song(rec)
    enqueue_song(QueueTask(song_id=sid, local_file=upload_path, language=language))
    if singers.strip() or play_now:
        party_hub.add_to_queue(sid, singers, play_now=play_now)
        await party_hub.broadcast_full_state()
    return rec


@app.delete("/api/songs/{song_id}")
def api_delete_song(song_id: str) -> dict:
    if not delete_song(song_id):
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    return {"deleted": True, "id": song_id}


class OffsetUpdate(BaseModel):
    lyric_offset_sec: float


@app.patch("/api/songs/{song_id}/offset", response_model=SongRecord)
async def api_update_offset(song_id: str, payload: OffsetUpdate) -> SongRecord:
    rec = get_song(song_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    rec.lyric_offset_sec = round(float(payload.lyric_offset_sec), 2)
    upsert_song(rec)
    await party_hub.broadcast_json({"type": "song_updated", "song": rec.model_dump()})
    return rec


class LyricsEditRequest(BaseModel):
    plain_text: str


class TimedLyricsRequest(BaseModel):
    lines: list[LyricLine]
    duet_names: list[str] | None = None


@app.put("/api/songs/{song_id}/lyrics/timed", response_model=SongRecord)
async def api_edit_lyrics_timed(song_id: str, payload: TimedLyricsRequest) -> SongRecord:
    """Save lyrics edited with the tap-to-sync editor (line times, word times and duet singer)."""
    rec = get_song(song_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    clean: list[LyricLine] = []
    for ln in sorted(payload.lines, key=lambda x: x.start):
        text = ln.text.strip()
        if not text:
            continue
        start = max(0.0, float(ln.start))
        end = max(start + 0.2, float(ln.end))
        words = [
            LyricWord(word=w.word, start=round(max(start, w.start), 3), end=round(min(max(w.start + 0.05, w.end), end + 0.5), 3))
            for w in ln.words
            if w.word.strip()
        ]
        clean.append(
            LyricLine(start=round(start, 3), end=round(end, 3), text=text, words=words, singer=int(ln.singer) if ln.singer in (0, 1, 2) else 0)
        )
    rec.lyrics = clean
    rec.lyrics_source = "manual"
    if payload.duet_names is not None:
        rec.duet_names = [n.strip()[:40] for n in payload.duet_names[:2]]
    rec.sections = detect_song_sections(clean, rec.duration)
    upsert_song(rec)
    await party_hub.broadcast_json({"type": "song_updated", "song": rec.model_dump()})
    return rec


@app.put("/api/songs/{song_id}/lyrics", response_model=SongRecord)
async def api_edit_lyrics(song_id: str, payload: LyricsEditRequest) -> SongRecord:
    rec = get_song(song_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    aligned = align_plain_text_to_timed_lines(payload.plain_text, rec.lyrics, rec.duration)
    rec.lyrics = aligned
    rec.lyrics_source = "manual"
    rec.sections = detect_song_sections(aligned, rec.duration)
    upsert_song(rec)
    await party_hub.broadcast_json({"type": "song_updated", "song": rec.model_dump()})
    return rec


@app.post("/api/songs/{song_id}/retranscribe", response_model=SongRecord)
async def api_retranscribe(song_id: str, language: str = "auto") -> SongRecord:
    rec = get_song(song_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Canción no encontrada.")
    voc_mp3 = song_dir(song_id) / "vocals.mp3"
    if not voc_mp3.exists():
        raise HTTPException(status_code=400, detail="Pista vocal aún no disponible.")

    settings = get_settings()
    official_lines = rec.lyrics if rec.lyrics_source == "manual" and rec.lyrics else []
    src_tag = rec.lyrics_source
    line_timed = False
    env = compute_vocal_envelope(voc_mp3)
    if not official_lines:
        lrc_lines, plain_txt, lrc_src = fetch_lrclib(rec.title, rec.artist or "", rec.duration)
        if lrc_lines:
            if env is not None:
                off = estimate_intro_offset(lrc_lines, env, hop_hz=50)
                lrc_lines = shift_lines(lrc_lines, off)
            official_lines = lrc_lines
            src_tag = lrc_src
            line_timed = True
        elif plain_txt:
            official_lines = [
                LyricLine(start=0.0, end=0.0, text=ln.strip())
                for ln in plain_txt.splitlines()
                if ln.strip()
            ]
            src_tag = "lrclib_plain_aligned"

    prompt_txt = " ".join(ln.text for ln in official_lines)[:400] if official_lines else None
    w_words, w_src = transcribe_whisper_words(
        voc_mp3,
        language=None if language == "auto" else language,
        groq_api_key=settings.groq_api_key,
        initial_prompt=prompt_txt,
    )
    if official_lines and w_words:
        lines = align_official_lines_with_whisper(official_lines, w_words, env=env, line_timed=line_timed)
    elif official_lines:
        lines = official_lines
    else:
        lines = group_words_into_karaoke_lines(w_words)
        src_tag = w_src

    rec.lyrics = lines
    rec.lyrics_source = src_tag
    rec.lyric_offset_sec = 0.0
    rec.sections = detect_song_sections(lines, rec.duration)
    upsert_song(rec)
    await party_hub.broadcast_json({"type": "song_updated", "song": rec.model_dump()})
    return rec


@app.get("/api/settings", response_model=AppSettings)
def api_get_settings() -> AppSettings:
    return get_settings()


@app.put("/api/settings", response_model=AppSettings)
def api_put_settings(payload: AppSettings) -> AppSettings:
    return save_settings(payload)


# --- Extensible AI Models Manager ---

@app.get("/api/models")
def api_list_models() -> list[dict]:
    return model_manager.list_all_models()


class CustomModelRequest(BaseModel):
    name: str
    kind: str  # "whisper" | "mdx"
    source: str  # HuggingFace repo/size or .onnx URL


@app.post("/api/models/custom")
def api_add_custom_model(payload: CustomModelRequest) -> dict:
    return model_manager.add_custom_model(payload.name, payload.kind, payload.source)


@app.post("/api/models/download")
def api_download_model(model_id: str) -> dict:
    return model_manager.start_model_download(model_id)


@app.get("/api/models/download/status")
def api_download_model_status() -> dict:
    return model_manager.get_download_status()


@app.post("/api/models/activate")
def api_activate_model(model_id: str) -> dict:
    return model_manager.activate_model(model_id)


# --- Party Organizer, Queue, Ranking & TV Sync ---

def _guest_host() -> str:
    override = get_settings().guest_host_override.strip()
    if override:
        return override.replace("http://", "").replace("https://", "").rstrip("/").split("/")[0]
    return party_hub.get_lan_ip()


def parse_netsh_ssid(output: str) -> str | None:
    """Extract the connected SSID from `netsh wlan show interfaces` (any Windows language)."""
    connected = None
    for raw in output.splitlines():
        line = raw.strip()
        if ":" not in line:
            continue
        key, _, value = line.partition(":")
        key = key.strip().lower()
        value = value.strip()
        if key == "ssid" and value:
            connected = value
            break
    return connected


@app.get("/api/wifi/detect")
def api_wifi_detect() -> dict:
    """Name of the WiFi network this PC is connected to (Windows only; Ethernet returns none)."""
    import subprocess
    import sys

    if sys.platform != "win32":
        return {"ssid": None, "reason": "Solo disponible en Windows."}
    try:
        out = subprocess.run(
            ["netsh", "wlan", "show", "interfaces"],
            capture_output=True,
            timeout=6,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            text = out.stdout.decode("oem", errors="replace")  # console code page (Windows only codec)
        except LookupError:
            text = out.stdout.decode("utf-8", errors="replace")
        ssid = parse_netsh_ssid(text)
        if not ssid:
            return {"ssid": None, "reason": "Esta PC no está conectada por WiFi (¿cable?). Escribí el nombre a mano."}
        return {"ssid": ssid, "reason": None}
    except Exception as exc:
        return {"ssid": None, "reason": f"No se pudo detectar: {exc}"}


_NET_PS = r"""
$ip = '__IP__'
$cfg = Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.IPv4Address.IPAddress -contains $ip } | Select-Object -First 1
if (-not $cfg) { '{}' ; exit }
$ad = Get-NetAdapter -InterfaceIndex $cfg.InterfaceIndex -ErrorAction SilentlyContinue
$ipi = Get-NetIPInterface -InterfaceIndex $cfg.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue
[pscustomobject]@{
  adapter = $cfg.InterfaceAlias
  description = $ad.InterfaceDescription
  mac = $ad.MacAddress
  gateway = ($cfg.IPv4DefaultGateway | Select-Object -First 1).NextHop
  dhcp = [string]$ipi.Dhcp
  wireless = ($ad.PhysicalMediaType -match '802\.11') -or ($ad.InterfaceDescription -match 'Wi-?Fi|Wireless|802\.11')
} | ConvertTo-Json -Compress
"""


@app.get("/api/network-details")
def api_network_details() -> dict:
    """Data needed to reserve this PC's IP in the router (MAC, gateway) + IP-change warning."""
    import json as _json
    import subprocess
    import sys

    ip = party_hub.get_lan_ip()
    override = get_settings().guest_host_override.strip()
    override_host = override.replace("http://", "").replace("https://", "").split("/")[0].split(":")[0]
    out: dict = {
        "ip": ip,
        "override": override_host or None,
        "ip_changed": bool(override_host) and override_host != ip and override_host.replace(".", "").isdigit(),
        "adapter": None,
        "mac": None,
        "gateway": None,
        "dhcp": None,
        "wireless": None,
    }
    if sys.platform != "win32":
        return out
    try:
        res = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", _NET_PS.replace("__IP__", ip)],
            capture_output=True,
            timeout=12,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        data = _json.loads(res.stdout.decode("utf-8", errors="replace").strip() or "{}")
        for k in ("adapter", "mac", "gateway", "wireless"):
            out[k] = data.get(k)
        dh = str(data.get("dhcp") or "")
        out["dhcp"] = True if dh.lower() == "enabled" else False if dh.lower() == "disabled" else None
    except Exception:
        log.exception("No se pudieron leer los datos de red")
    return out


@app.get("/api/network-info")
def api_network_info() -> dict:
    ip = party_hub.get_lan_ip()
    gh = _guest_host()
    return {
        "lan_ip": ip,
        "port": 8090,
        "tv_url": f"http://{ip}:8090/?tv=1",
        "guest_url": f"http://{gh}:8090/?pedir=1" if ":" not in gh else f"http://{gh}/?pedir=1",
    }


@app.get("/api/party")
def api_get_party() -> dict:
    return {
        "party": get_party_state().model_dump(),
        "live": party_hub.live_state.model_dump(),
    }


class PartyQueueAdd(BaseModel):
    song_id: str
    singers: str = "Invitado"
    play_now: bool = False


@app.post("/api/party/queue")
async def api_party_queue_add(payload: PartyQueueAdd) -> dict:
    party, live = party_hub.add_to_queue(payload.song_id, payload.singers, play_now=payload.play_now)
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": live.model_dump()}


class PartyQueuePatch(BaseModel):
    singers: str | None = None
    move: int | None = None


@app.patch("/api/party/queue/{entry_id}")
async def api_party_queue_patch(entry_id: str, payload: PartyQueuePatch) -> dict:
    if payload.singers is not None:
        party = party_hub.update_queue_entry_singers(entry_id, payload.singers)
    elif payload.move is not None:
        party = party_hub.move_queue_entry(entry_id, payload.move)
    else:
        party = get_party_state()
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


@app.delete("/api/party/queue/{entry_id}")
async def api_party_queue_delete(entry_id: str) -> dict:
    party = party_hub.remove_queue_entry(entry_id)
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


class PartyStageRequest(BaseModel):
    action: str  # "lobby" | "call" | "sing" | "audio_output"
    entry_id: str | None = None
    song_id: str | None = None
    singers: str | None = None
    audio_output: str | None = None


@app.post("/api/party/stage")
async def api_party_stage(payload: PartyStageRequest) -> dict:
    if payload.audio_output in ("organizer", "tv"):
        party_hub.live_state.audio_output = payload.audio_output  # type: ignore[assignment]

    if payload.action == "lobby":
        party_hub.live_state.tv_mode = "lobby"
        party_hub.live_state.is_playing = False
        party = get_party_state()
        live = party_hub.live_state
    elif payload.action == "call" and payload.entry_id:
        party, live = party_hub.call_entry_to_stage(payload.entry_id)
    elif payload.action == "sing":
        party, live = party_hub.start_entry_singing(
            entry_id=payload.entry_id,
            song_id=payload.song_id,
            singers=payload.singers,
        )
        played = get_song(live.active_song_id) if live.active_song_id else None
        if played:
            played.last_played_at = datetime.now(timezone.utc).isoformat()
            upsert_song(played)
    else:
        party = get_party_state()
        live = party_hub.live_state

    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": live.model_dump()}


class PartyRankingAdd(BaseModel):
    singers: str
    song_title: str
    song_artist: str | None = None
    score: int
    source: str = "manual"


@app.post("/api/party/ranking")
async def api_party_ranking_add(payload: PartyRankingAdd) -> dict:
    party, live = party_hub.record_score_and_celebrate(
        singers=payload.singers,
        song_title=payload.song_title,
        song_artist=payload.song_artist,
        score=payload.score,
        source=payload.source,
    )
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": live.model_dump()}


@app.delete("/api/party/ranking/{rank_id}")
async def api_party_ranking_delete(rank_id: str) -> dict:
    party = party_hub.delete_ranking_entry(rank_id)
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


@app.delete("/api/party/ranking")
async def api_party_ranking_clear() -> dict:
    party = party_hub.clear_ranking()
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


@app.delete("/api/party/ranking/history/{session_id}")
async def api_party_ranking_history_delete(session_id: str) -> dict:
    party = party_hub.delete_ranking_history(session_id)
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


@app.post("/api/party/branding")
async def api_party_branding(
    venue_name: str | None = Form(None),
    clear_logo: bool = Form(False),
    logo: UploadFile | None = File(None),
) -> dict:
    import time
    from storage import save_party_state

    party = get_party_state()
    if venue_name is not None:
        party.venue_name = venue_name.strip()
    brand_dir = SONGS_DIR / "_branding"
    brand_dir.mkdir(parents=True, exist_ok=True)
    if clear_logo:
        for old in brand_dir.glob("logo_*"):
            old.unlink(missing_ok=True)
        party.venue_logo_url = None
    if logo and logo.filename:
        for old in brand_dir.glob("logo_*"):
            old.unlink(missing_ok=True)
        ext = Path(logo.filename).suffix.lower() or ".png"
        if ext not in (".png", ".jpg", ".jpeg", ".webp", ".svg", ".gif"):
            ext = ".png"
        fname = f"logo_{int(time.time() * 1000)}{ext}"
        (brand_dir / fname).write_bytes(await logo.read())
        party.venue_logo_url = f"/media/_branding/{fname}"
    save_party_state(party)
    await party_hub.broadcast_full_state()
    return {"party": party.model_dump(), "live": party_hub.live_state.model_dump()}


@app.get("/api/update/check")
def api_update_check() -> dict:
    return updater.check_for_updates()


@app.get("/api/update/status")
def api_update_status() -> dict:
    return updater.get_update_status()


class UpdateInstallRequest(BaseModel):
    download_url: str
    asset_name: str = "LYNX_Karaoke_Setup.exe"


@app.post("/api/update/install")
def api_update_install(payload: UpdateInstallRequest) -> dict:
    return updater.start_update_install(payload.download_url, payload.asset_name)


# --- Storage usage / cleanup ---

def _dir_size(path: Path) -> int:
    total = 0
    for f in path.rglob("*"):
        try:
            if f.is_file():
                total += f.stat().st_size
        except OSError:
            pass
    return total


@app.get("/api/storage")
def api_storage() -> dict:
    items = []
    total = 0
    for rec in list_songs():
        d = song_dir(rec.id)
        size = _dir_size(d)
        video = d / "video.mp4"
        video_size = video.stat().st_size if video.exists() else 0
        total += size
        items.append(
            {
                "id": rec.id,
                "title": rec.title,
                "artist": rec.artist,
                "bytes": size,
                "video_bytes": video_size,
                "created_at": rec.created_at,
                "last_played_at": rec.last_played_at,
                "status": rec.status,
            }
        )
    try:
        disk = shutil.disk_usage(str(SONGS_DIR))
        free = disk.free
    except Exception:
        free = None
    items.sort(key=lambda x: x["bytes"], reverse=True)
    return {"total_bytes": total, "disk_free_bytes": free, "songs": items}


class StorageCleanupRequest(BaseModel):
    unused_days: int | None = None  # delete songs not played in N days
    drop_videos: bool = False  # remove background videos only
    song_ids: list[str] | None = None  # explicit delete list


@app.post("/api/storage/cleanup")
async def api_storage_cleanup(payload: StorageCleanupRequest) -> dict:
    freed = 0
    deleted: list[str] = []
    protected = {e.song_id for e in get_party_state().queue}
    if party_hub.live_state.active_song_id:
        protected.add(party_hub.live_state.active_song_id)
    protected.update(pending_song_ids())
    now = datetime.now(timezone.utc)

    for rec in list_songs():
        if rec.id in protected:
            continue
        d = song_dir(rec.id)
        remove = False
        if payload.song_ids and rec.id in payload.song_ids:
            remove = True
        elif payload.unused_days is not None and rec.status in ("done", "error"):
            ref = rec.last_played_at or rec.created_at
            try:
                age_days = (now - datetime.fromisoformat(ref)).total_seconds() / 86400.0
            except Exception:
                age_days = 0.0
            remove = age_days >= payload.unused_days
        if remove:
            freed += _dir_size(d)
            delete_song(rec.id)
            deleted.append(rec.id)
            continue
        if payload.drop_videos:
            vid = d / "video.mp4"
            if vid.exists() and not (rec.youtube_id is None and rec.tracks and rec.tracks.video):
                freed += vid.stat().st_size
                vid.unlink(missing_ok=True)
                if rec.tracks:
                    rec.tracks.video = None
                upsert_song(rec)
    return {"freed_bytes": freed, "deleted": deleted}


# --- Guest requests from phones (QR on the TV) ---

_GUEST_HITS: dict[str, list[float]] = {}


class GuestRequest(BaseModel):
    singers: str
    song_id: str | None = None
    youtube_url: str | None = None
    title: str | None = None
    artist: str | None = None
    thumbnail: str | None = None
    duration: float = 0.0


@app.get("/api/guest/info")
def api_guest_info() -> dict:
    settings = get_settings()
    party = get_party_state()
    return {
        "enabled": settings.guest_requests != "off",
        "venue_name": party.venue_name,
        "venue_logo_url": party.venue_logo_url,
        "queue_length": len(party.queue),
        "max_pending": settings.guest_max_pending,
        # Public by design: it is the guest network shown on the TV and printed on the tables
        "wifi": (
            {
                "ssid": settings.wifi_ssid,
                "password": settings.wifi_password if settings.wifi_security != "nopass" else "",
                "security": settings.wifi_security,
                "hidden": settings.wifi_hidden,
            }
            if settings.wifi_show_qr and settings.wifi_ssid.strip()
            else None
        ),
    }


@app.get("/api/guest/songs")
def api_guest_songs() -> list[dict]:
    return [
        {"id": r.id, "title": r.title, "artist": r.artist, "thumbnail": r.thumbnail, "duration": r.duration}
        for r in list_songs()
        if r.status == "done"
    ]


@app.get("/api/guest/search")
def api_guest_search(q: str) -> list[dict]:
    if get_settings().guest_requests == "off":
        raise HTTPException(status_code=403, detail="Pedidos desactivados.")
    return yt_search(q)


@app.post("/api/guest/request")
async def api_guest_request(payload: GuestRequest, request: Request) -> dict:
    settings = get_settings()
    if settings.guest_requests == "off":
        raise HTTPException(status_code=403, detail="El organizador desactivó los pedidos por celular.")
    singers = payload.singers.strip()[:60]
    if not singers:
        raise HTTPException(status_code=400, detail="Poné tu nombre.")

    ip = request.client.host if request.client else "?"
    now = _time.time()
    hits = [t for t in _GUEST_HITS.get(ip, []) if now - t < 600]
    if len(hits) >= 6:
        raise HTTPException(status_code=429, detail="Demasiados pedidos seguidos. Esperá unos minutos.")

    party = get_party_state()
    pending_by_name = sum(1 for e in party.queue if e.source == "guest" and e.singers.lower() == singers.upper().lower())
    if pending_by_name >= max(1, settings.guest_max_pending):
        raise HTTPException(status_code=429, detail="Ya tenés canciones en la cola. Esperá tu turno.")

    if payload.song_id:
        rec = get_song(payload.song_id)
        if not rec:
            raise HTTPException(status_code=404, detail="Canción no encontrada.")
        song_id = rec.id
        title = rec.title
    elif payload.youtube_url:
        url = payload.youtube_url.strip()
        if not url.startswith("https://") or ("youtube.com" not in url and "youtu.be" not in url):
            raise HTTPException(status_code=400, detail="Enlace inválido.")
        song_id = uuid.uuid4().hex[:12]
        song_dir(song_id)
        clean_title, clean_artist = clean_song_metadata(payload.title or "Descargando de YouTube...", payload.artist)
        rec = SongRecord(
            id=song_id,
            title=clean_title,
            artist=clean_artist or None,
            thumbnail=payload.thumbnail,
            duration=payload.duration,
            created_at=datetime.now(timezone.utc).isoformat(),
            status="queued",
            progress=5,
            stage_label="Pedido desde celular — en cola...",
        )
        upsert_song(rec)
        enqueue_song(QueueTask(song_id=song_id, youtube_url=url))
        title = clean_title
    else:
        raise HTTPException(status_code=400, detail="Elegí una canción.")

    hits.append(now)
    _GUEST_HITS[ip] = hits
    party, _ = party_hub.add_to_queue(song_id, singers, source="guest")
    await party_hub.broadcast_full_state()
    position = next((i + 1 for i, e in enumerate(party.queue) if e.song_id == song_id), len(party.queue))
    return {"ok": True, "title": title, "position": position}


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket, role: str = "organizer", pin: str = "") -> None:
    host = websocket.client.host if websocket.client else None
    authorized = _is_local(host) or _pin_ok(pin)
    await party_hub.register_ws(websocket, role=role, authorized=authorized)
    try:
        while True:
            text = await websocket.receive_text()
            await party_hub.handle_ws_message(websocket, text)
    except WebSocketDisconnect:
        await party_hub.unregister_ws(websocket)
    except Exception:
        await party_hub.unregister_ws(websocket)


FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if (FRONTEND_DIST / "index.html").exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_frontend(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("media/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = (FRONTEND_DIST / full_path).resolve()
        if full_path and candidate.is_file() and candidate.is_relative_to(FRONTEND_DIST.resolve()):
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST / "index.html"), headers={"Cache-Control": "no-cache"})
