import asyncio
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import party_hub
import updater
from models import AppSettings, LyricLine, SongRecord
from pipeline.ffmpeg_utils import ensure_ffmpeg_in_path
from pipeline.lyrics_hybrid import (
    align_official_lines_with_whisper,
    align_plain_text_to_timed_lines,
    fetch_lrclib,
    group_words_into_karaoke_lines,
    transcribe_whisper_words,
)
from pipeline.queue_worker import QueueTask, enqueue_song, start_worker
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

ensure_ffmpeg_in_path()
ensure_dirs()

app = FastAPI(title="LYNX Karaoke API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/media", StaticFiles(directory=str(SONGS_DIR)), name="media")


@app.on_event("startup")
async def on_startup() -> None:
    start_worker()
    party_hub.set_main_loop(asyncio.get_running_loop())


@app.get("/api/health")
def health() -> dict:
    import os

    return {
        "status": "ok",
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
    if not official_lines:
        lrc_lines, plain_txt, lrc_src = fetch_lrclib(rec.title, rec.artist or "", rec.duration)
        if lrc_lines:
            official_lines = lrc_lines
            src_tag = lrc_src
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
        lines = align_official_lines_with_whisper(official_lines, w_words)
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


# --- Party Organizer, Queue, Ranking & TV Sync ---

@app.get("/api/network-info")
def api_network_info() -> dict:
    ip = party_hub.get_lan_ip()
    return {
        "lan_ip": ip,
        "port": 8090,
        "tv_url": f"http://{ip}:8090/?tv=1",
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


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket, role: str = "organizer") -> None:
    await party_hub.register_ws(websocket, role=role)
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
