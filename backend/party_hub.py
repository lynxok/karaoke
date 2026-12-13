import asyncio
import json
import socket
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import WebSocket

from models import LiveSyncState, PartyState, QueueEntry, RankingEntry, RankingSession, SongRecord
from storage import get_party_state, save_party_state

live_state = LiveSyncState()
_CONNECTIONS: dict[WebSocket, str] = {}
_AUTHORIZED: dict[WebSocket, bool] = {}
_MAIN_LOOP: asyncio.AbstractEventLoop | None = None


def set_main_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _MAIN_LOOP
    _MAIN_LOOP = loop


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return str(s.getsockname()[0])
    except Exception:
        return "127.0.0.1"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _record_recent_singer(party: PartyState, singers: str) -> None:
    clean = singers.strip().upper()
    if not clean:
        return
    party.recent_singers = [clean] + [s.upper() for s in party.recent_singers if s.lower() != clean.lower()]
    party.recent_singers = party.recent_singers[:12]


def add_to_queue(
    song_id: str, singers: str, play_now: bool = False, source: str = "organizer"
) -> tuple[PartyState, LiveSyncState]:
    party = get_party_state()
    clean_singers = singers.strip().upper() or "INVITADO"
    _record_recent_singer(party, clean_singers)

    entry = QueueEntry(
        entry_id=uuid.uuid4().hex[:10],
        song_id=song_id,
        singers=clean_singers,
        added_at=_now_iso(),
        status="singing" if play_now else "waiting",
        source="guest" if source == "guest" else "organizer",
    )

    if play_now:
        live_state.active_entry_id = entry.entry_id
        live_state.active_song_id = song_id
        live_state.active_singers = clean_singers
        live_state.tv_mode = "singing"
        live_state.is_playing = False
        live_state.anchor_song_time = 0.0
        live_state.anchor_server_ms = time.time() * 1000.0
    else:
        party.queue.append(entry)

    save_party_state(party)
    return party, live_state


def move_queue_entry(entry_id: str, direction: int) -> PartyState:
    party = get_party_state()
    idx = next((i for i, e in enumerate(party.queue) if e.entry_id == entry_id), -1)
    if idx >= 0:
        new_idx = max(0, min(len(party.queue) - 1, idx + direction))
        if new_idx != idx:
            item = party.queue.pop(idx)
            party.queue.insert(new_idx, item)
            save_party_state(party)
    return party


def update_queue_entry_singers(entry_id: str, singers: str) -> PartyState:
    party = get_party_state()
    clean = singers.strip().upper() or "INVITADO"
    _record_recent_singer(party, clean)
    for e in party.queue:
        if e.entry_id == entry_id:
            e.singers = clean
            break
    if live_state.active_entry_id == entry_id:
        live_state.active_singers = clean
    save_party_state(party)
    return party


def remove_queue_entry(entry_id: str) -> PartyState:
    party = get_party_state()
    party.queue = [e for e in party.queue if e.entry_id != entry_id]
    save_party_state(party)
    return party


def call_entry_to_stage(entry_id: str) -> tuple[PartyState, LiveSyncState]:
    party = get_party_state()
    target = next((e for e in party.queue if e.entry_id == entry_id), None)
    if target:
        for e in party.queue:
            e.status = "called" if e.entry_id == entry_id else "waiting"
        live_state.active_entry_id = target.entry_id
        live_state.active_song_id = target.song_id
        live_state.active_singers = target.singers
        live_state.tv_mode = "calling"
        live_state.is_playing = False
        live_state.anchor_song_time = 0.0
        live_state.anchor_server_ms = time.time() * 1000.0
        save_party_state(party)
    return party, live_state


def start_entry_singing(
    entry_id: str | None = None,
    song_id: str | None = None,
    singers: str | None = None,
) -> tuple[PartyState, LiveSyncState]:
    party = get_party_state()
    if entry_id:
        target = next((e for e in party.queue if e.entry_id == entry_id), None)
        if target:
            live_state.active_entry_id = target.entry_id
            live_state.active_song_id = target.song_id
            live_state.active_singers = singers.strip().upper() if singers else target.singers.upper()
            party.queue = [e for e in party.queue if e.entry_id != entry_id]
            save_party_state(party)
    else:
        if song_id:
            live_state.active_song_id = song_id
        if singers is not None:
            clean = singers.strip().upper()
            if clean:
                _record_recent_singer(party, clean)
                save_party_state(party)
            live_state.active_singers = clean

    live_state.tv_mode = "singing"
    return party, live_state


def record_score_and_celebrate(
    singers: str,
    song_title: str,
    song_artist: str | None,
    score: int,
    source: str = "manual",
) -> tuple[PartyState, LiveSyncState]:
    party = get_party_state()
    clamped = max(0, min(100, int(score)))
    clean_singers = singers.strip().upper() or "INVITADO"
    _record_recent_singer(party, clean_singers)

    entry = RankingEntry(
        id=uuid.uuid4().hex[:10],
        singers=clean_singers,
        song_title=song_title,
        song_artist=song_artist,
        score=clamped,
        source=source if source in ("mic", "manual", "hybrid") else "manual",  # type: ignore[arg-type]
        created_at=_now_iso(),
    )
    party.ranking.append(entry)
    party.ranking.sort(key=lambda r: (r.score, r.created_at), reverse=True)

    if live_state.active_entry_id:
        party.queue = [e for e in party.queue if e.entry_id != live_state.active_entry_id]

    save_party_state(party)

    live_state.last_celebration = entry
    live_state.tv_mode = "celebration"
    live_state.is_playing = False
    return party, live_state


def delete_ranking_entry(rank_id: str) -> PartyState:
    party = get_party_state()
    party.ranking = [r for r in party.ranking if r.id != rank_id]
    save_party_state(party)
    return party


def clear_ranking() -> PartyState:
    party = get_party_state()
    if party.ranking:
        session = RankingSession(
            id=uuid.uuid4().hex[:10],
            closed_at=_now_iso(),
            venue_name=party.venue_name,
            entries=list(party.ranking),
        )
        party.ranking_history.insert(0, session)
        party.ranking_history = party.ranking_history[:50]
    party.ranking = []
    save_party_state(party)
    live_state.last_celebration = None
    if live_state.tv_mode == "celebration":
        live_state.tv_mode = "lobby"
    return party


def delete_ranking_history(session_id: str) -> PartyState:
    party = get_party_state()
    party.ranking_history = [h for h in party.ranking_history if h.id != session_id]
    save_party_state(party)
    return party


def _refresh_tv_count() -> None:
    live_state.tv_clients = sum(1 for role in _CONNECTIONS.values() if role == "tv")


async def register_ws(ws: WebSocket, role: str, authorized: bool = True) -> None:
    await ws.accept()
    _CONNECTIONS[ws] = role
    _AUTHORIZED[ws] = authorized
    _refresh_tv_count()
    await ws.send_text(
        json.dumps(
            {
                "type": "full_state",
                "party": get_party_state().model_dump(),
                "live": live_state.model_dump(),
                "server_ms": time.time() * 1000.0,
            }
        )
    )
    await broadcast_full_state(exclude=ws)


async def unregister_ws(ws: WebSocket) -> None:
    _CONNECTIONS.pop(ws, None)
    _AUTHORIZED.pop(ws, None)
    _refresh_tv_count()
    await broadcast_full_state()


async def broadcast_full_state(exclude: WebSocket | None = None) -> None:
    if not _CONNECTIONS:
        return
    payload = json.dumps(
        {
            "type": "full_state",
            "party": get_party_state().model_dump(),
            "live": live_state.model_dump(),
            "server_ms": time.time() * 1000.0,
        }
    )
    dead: list[WebSocket] = []
    for ws in list(_CONNECTIONS.keys()):
        if ws is exclude:
            continue
        try:
            await ws.send_text(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _CONNECTIONS.pop(ws, None)
    if dead:
        _refresh_tv_count()


async def broadcast_json(obj: dict[str, Any]) -> None:
    if not _CONNECTIONS:
        return
    payload = json.dumps(obj)
    dead: list[WebSocket] = []
    for ws in list(_CONNECTIONS.keys()):
        try:
            await ws.send_text(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _CONNECTIONS.pop(ws, None)
    if dead:
        _refresh_tv_count()


def notify_song_updated_threadsafe(song: SongRecord) -> None:
    if _MAIN_LOOP is None or not _CONNECTIONS:
        return
    try:
        _MAIN_LOOP.call_soon_threadsafe(
            asyncio.create_task,
            broadcast_json({"type": "song_updated", "song": song.model_dump()}),
        )
    except Exception:
        pass


async def handle_ws_message(ws: WebSocket, raw_text: str) -> None:
    try:
        msg: dict[str, Any] = json.loads(raw_text)
    except Exception:
        return

    mtype = msg.get("type")
    if mtype == "ping":
        await ws.send_text(
            json.dumps(
                {
                    "type": "pong",
                    "client_ms": msg.get("client_ms"),
                    "server_ms": time.time() * 1000.0,
                }
            )
        )
        return

    authorized = _AUTHORIZED.get(ws, True)
    role = _CONNECTIONS.get(ws, "organizer")

    if mtype == "sync_clock":
        # Only the audio host may drive the shared clock
        if not authorized and not (role == "tv" and live_state.audio_output == "tv"):
            return
        live_state.is_playing = bool(msg.get("is_playing", live_state.is_playing))
        live_state.anchor_song_time = float(msg.get("song_time", live_state.anchor_song_time))
        live_state.anchor_server_ms = time.time() * 1000.0
        if "guide_volume" in msg:
            live_state.guide_volume = float(msg["guide_volume"])
        if "pitch_semitones" in msg:
            live_state.pitch_semitones = int(msg["pitch_semitones"])
        if "stem_mode" in msg and msg["stem_mode"] in ("ai_stem", "instant_dsp"):
            live_state.stem_mode = msg["stem_mode"]
        if "show_video_bg" in msg:
            live_state.show_video_bg = bool(msg["show_video_bg"])
        if "show_pitch_lane" in msg:
            live_state.show_pitch_lane = bool(msg["show_pitch_lane"])
        if "live_mic_score" in msg:
            live_state.live_mic_score = int(msg["live_mic_score"])
        if "live_mic_note" in msg:
            live_state.live_mic_note = msg["live_mic_note"]
        if "live_mic_rating" in msg:
            live_state.live_mic_rating = str(msg["live_mic_rating"])

        out = json.dumps({"type": "live_sync", "live": live_state.model_dump()})
        for peer in list(_CONNECTIONS.keys()):
            if peer is not ws:
                try:
                    await peer.send_text(out)
                except Exception:
                    pass
        return

    if mtype == "command":
        if not authorized:
            return
        out = json.dumps(msg)
        for peer in list(_CONNECTIONS.keys()):
            if peer is not ws:
                try:
                    await peer.send_text(out)
                except Exception:
                    pass
