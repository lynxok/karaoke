import re
from pathlib import Path
from typing import Any

import yt_dlp

from pipeline.ffmpeg_utils import ensure_ffmpeg_in_path, strip_video_audio

_NOISE_RE = re.compile(
    r"\s*[\(\[][^)\]]*(?:official|oficial|lyric|letra|audio|video|hd|4k|remaster|live|en\s*vivo|visualizer|mix|remix|edit|version|versión)[^)\]]*[\)\]]",
    re.IGNORECASE,
)
_FEAT_RE = re.compile(r"\s+(?:ft\.?|feat\.?)\s+.*$", re.IGNORECASE)


def clean_song_metadata(
    raw_title: str,
    uploader: str | None = None,
    artist: str | None = None,
    track: str | None = None,
) -> tuple[str, str]:
    """Return (clean_title, clean_artist) suitable for LRCLIB and display."""
    if track and artist:
        return _NOISE_RE.sub("", track).strip(), _FEAT_RE.sub("", artist).strip()

    cleaned = _NOISE_RE.sub("", raw_title or "").strip()
    if " - " in cleaned:
        parts = cleaned.split(" - ", 1)
        art = _FEAT_RE.sub("", parts[0]).strip()
        trk = _FEAT_RE.sub("", parts[1]).strip()
        return trk or cleaned, art

    art_fallback = _FEAT_RE.sub("", (uploader or "")).replace(" - Topic", "").strip()
    return cleaned or "Canción", art_fallback


def search_youtube(query: str, limit: int = 8) -> list[dict[str, Any]]:
    ensure_ffmpeg_in_path()
    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": "in_playlist",
        "skip_download": True,
    }
    results: list[dict[str, Any]] = []
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
        for entry in (info or {}).get("entries", []) or []:
            vid = entry.get("id")
            dur = entry.get("duration")
            if not vid or not dur:
                continue
            thumbs = entry.get("thumbnails") or []
            thumb = thumbs[-1].get("url") if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
            results.append(
                {
                    "video_id": vid,
                    "url": f"https://www.youtube.com/watch?v={vid}",
                    "title": entry.get("title") or "Sin título",
                    "channel": entry.get("channel") or entry.get("uploader") or "",
                    "duration": float(dur),
                    "thumbnail": thumb,
                }
            )
    return results


def download_youtube_audio(url: str, out_dir: Path) -> dict[str, Any]:
    ensure_ffmpeg_in_path()
    out_dir.mkdir(parents=True, exist_ok=True)
    opts = {
        "format": "bestaudio/best",
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "outtmpl": str(out_dir / "upload.%(ext)s"),
        "writesubtitles": True,
        "writeautomaticsub": False,
        "subtitleslangs": ["es", "en", "pt"],
        "subtitlesformat": "json3",
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }
        ],
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)

    title, artist = clean_song_metadata(
        str(info.get("title") or "YouTube Audio"),
        info.get("uploader"),
        info.get("artist"),
        info.get("track"),
    )
    sub_file: Path | None = None
    for lang in ("es", "en", "pt"):
        cand = out_dir / f"upload.{lang}.json3"
        if cand.exists():
            sub_file = cand
            break

    audio_file = out_dir / "upload.mp3"
    if not audio_file.exists():
        cands = list(out_dir.glob("upload.*"))
        audio_file = next((c for c in cands if c.suffix.lower() != ".json3"), audio_file)

    return {
        "audio_path": audio_file,
        "sub_path": sub_file,
        "youtube_id": info.get("id"),
        "title": title,
        "artist": artist,
        "duration": float(info.get("duration") or 0.0),
        "thumbnail": info.get("thumbnail"),
    }


def download_youtube_video_bg(url: str, out_dir: Path) -> Path | None:
    """Download lightweight <=480p muted MP4 in background for optional TV backdrop."""
    ensure_ffmpeg_in_path()
    raw_vid = out_dir / "video_raw.mp4"
    final_vid = out_dir / "video.mp4"
    if final_vid.exists():
        return final_vid

    opts = {
        "format": "bestvideo[height<=480][ext=mp4]/best[height<=480][ext=mp4]",
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "outtmpl": str(raw_vid),
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.extract_info(url, download=True)
        if raw_vid.exists():
            strip_video_audio(raw_vid, final_vid)
            raw_vid.unlink(missing_ok=True)
            return final_vid
    except Exception:
        raw_vid.unlink(missing_ok=True)
    return None
