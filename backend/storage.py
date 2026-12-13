import json
import os
import shutil
import threading
from pathlib import Path

from models import AppSettings, PartyState, SongRecord

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("LYNX_KARAOKE_DATA_DIR") or (BASE_DIR / "data"))
SONGS_DIR = DATA_DIR / "songs"
BUNDLED_MODELS_DIR = BASE_DIR / "models_cache"
MODELS_CACHE_DIR = BUNDLED_MODELS_DIR if BUNDLED_MODELS_DIR.exists() else (DATA_DIR / "models_cache")
SETTINGS_FILE = DATA_DIR / "settings.json"
PARTY_FILE = DATA_DIR / "party.json"

_LOCK = threading.RLock()


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SONGS_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_CACHE_DIR.mkdir(parents=True, exist_ok=True)


def song_dir(song_id: str) -> Path:
    d = SONGS_DIR / song_id
    d.mkdir(parents=True, exist_ok=True)
    return d


def _atomic_write_text(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def get_song(song_id: str) -> SongRecord | None:
    meta_path = SONGS_DIR / song_id / "meta.json"
    with _LOCK:
        if not meta_path.exists():
            return None
        return SongRecord.model_validate_json(meta_path.read_text(encoding="utf-8"))


def upsert_song(record: SongRecord) -> None:
    d = song_dir(record.id)
    meta_path = d / "meta.json"
    with _LOCK:
        _atomic_write_text(meta_path, record.model_dump_json(indent=2))


def list_songs() -> list[SongRecord]:
    ensure_dirs()
    records: list[SongRecord] = []
    with _LOCK:
        for child in SONGS_DIR.iterdir():
            if not child.is_dir():
                continue
            meta = child / "meta.json"
            if meta.exists():
                try:
                    records.append(SongRecord.model_validate_json(meta.read_text(encoding="utf-8")))
                except Exception:
                    continue
    records.sort(key=lambda r: r.created_at, reverse=True)
    return records


def delete_song(song_id: str) -> bool:
    d = SONGS_DIR / song_id
    with _LOCK:
        if not d.exists():
            return False
        shutil.rmtree(d, ignore_errors=True)
        return True


def get_settings() -> AppSettings:
    ensure_dirs()
    with _LOCK:
        if not SETTINGS_FILE.exists():
            return AppSettings()
        try:
            return AppSettings.model_validate_json(SETTINGS_FILE.read_text(encoding="utf-8"))
        except Exception:
            return AppSettings()


def save_settings(settings: AppSettings) -> AppSettings:
    ensure_dirs()
    with _LOCK:
        _atomic_write_text(SETTINGS_FILE, json.dumps(settings.model_dump(), indent=2))
    return settings


def get_party_state() -> PartyState:
    ensure_dirs()
    with _LOCK:
        if not PARTY_FILE.exists():
            return PartyState()
        try:
            return PartyState.model_validate_json(PARTY_FILE.read_text(encoding="utf-8"))
        except Exception:
            return PartyState()


def save_party_state(state: PartyState) -> PartyState:
    ensure_dirs()
    with _LOCK:
        _atomic_write_text(PARTY_FILE, state.model_dump_json(indent=2))
    return state
