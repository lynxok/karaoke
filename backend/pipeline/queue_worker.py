import itertools
import logging
import threading
import traceback
from dataclasses import dataclass, field
from pathlib import Path

import soundfile as sf

import party_hub
from models import LyricLine, SongRecord, SongTracks
from pipeline.ffmpeg_utils import convert_to_wav_44k_stereo, encode_mp3, strip_video_audio
from pipeline.lyrics_hybrid import (
    align_lyrics_to_vocals,
    align_official_lines_with_whisper,
    align_plain_text_to_timed_lines,
    compute_vocal_envelope,
    estimate_intro_offset,
    fetch_lrclib,
    group_words_into_karaoke_lines,
    parse_youtube_json3,
    shift_lines,
    transcribe_whisper_words,
    vocal_envelope_from_audio,
)
from pipeline.structure_pitch import detect_song_sections, extract_vocal_pitch_contour
from pipeline.vocal_separator import separate_progressive
from pipeline.youtube import download_youtube_audio, download_youtube_video_bg
from storage import get_party_state, get_settings, get_song, list_songs, song_dir, upsert_song


@dataclass
class QueueTask:
    song_id: str
    youtube_url: str | None = None
    local_file: Path | None = None
    language: str = "auto"
    seq: int = field(default=0)


class _PartyAwareQueue:
    """
    FIFO queue that always hands out first the song that is on stage, then the songs in
    party-queue order, then the rest in arrival order. This way the next singer's song is
    separated while the current one is being sung.
    """

    def __init__(self) -> None:
        self._items: list[QueueTask] = []
        self._cond = threading.Condition()
        self._counter = itertools.count()

    def put(self, task: QueueTask) -> None:
        with self._cond:
            task.seq = next(self._counter)
            self._items.append(task)
            self._cond.notify()

    def _priority(self, task: QueueTask) -> tuple[int, int]:
        try:
            if party_hub.live_state.active_song_id == task.song_id:
                return (0, task.seq)
            order = [e.song_id for e in get_party_state().queue]
            if task.song_id in order:
                return (1 + order.index(task.song_id), task.seq)
        except Exception:
            pass
        return (10_000, task.seq)

    def get(self) -> QueueTask:
        with self._cond:
            while not self._items:
                self._cond.wait()
            best = min(self._items, key=self._priority)
            self._items.remove(best)
            return best

    def task_done(self) -> None:
        return None

    def pending_ids(self) -> list[str]:
        with self._cond:
            return [t.song_id for t in sorted(self._items, key=self._priority)]


log = logging.getLogger("lynx.worker")
_TASK_QUEUE = _PartyAwareQueue()
_WORKER_STARTED = False
_WORKER_LOCK = threading.Lock()


def enqueue_song(task: QueueTask) -> None:
    start_worker()
    _TASK_QUEUE.put(task)


def pending_song_ids() -> list[str]:
    return _TASK_QUEUE.pending_ids()


def start_worker() -> None:
    global _WORKER_STARTED
    with _WORKER_LOCK:
        if _WORKER_STARTED:
            return
        _WORKER_STARTED = True
        t = threading.Thread(target=_worker_loop, daemon=True, name="karaoke-worker")
        t.start()

        # Re-enqueue any unfinished queued songs on startup
        for rec in list_songs():
            if rec.status == "queued" and rec.youtube_id:
                _TASK_QUEUE.put(QueueTask(song_id=rec.id, youtube_url=f"https://www.youtube.com/watch?v={rec.youtube_id}"))


def _update_song(song_id: str, **fields) -> SongRecord | None:
    rec = get_song(song_id)
    if not rec:
        return None
    for k, v in fields.items():
        setattr(rec, k, v)
    if "stage_label" in fields and fields["stage_label"]:
        from datetime import datetime

        ts = datetime.now().strftime("%H:%M:%S")
        msg = f"[{ts}] {fields['stage_label']}"
        if fields.get("error"):
            msg += f" — ERROR: {fields['error']}"
        rec.logs.append(msg)
        rec.logs = rec.logs[-40:]
    upsert_song(rec)
    party_hub.notify_song_updated_threadsafe(rec)
    return rec


def _worker_loop() -> None:
    while True:
        task = _TASK_QUEUE.get()
        try:
            _process_task(task)
        except Exception:
            log.exception("Error procesando canción")
        finally:
            _TASK_QUEUE.task_done()


def _process_task(task: QueueTask) -> None:
    sid = task.song_id
    log.info("Procesando canción %s (%s)", sid, task.youtube_url or task.local_file)
    out_dir = song_dir(sid)
    settings = get_settings()
    wav_path = out_dir / "input_tmp.wav"
    vocals_wav = out_dir / "vocals_tmp.wav"
    inst_wav = out_dir / "inst_tmp.wav"
    prev_wav = out_dir / "prev_tmp.wav"

    try:
        sub_file: Path | None = None
        yt_url = task.youtube_url

        if yt_url:
            _update_song(sid, status="downloading", progress=8, stage_label="Descargando audio de YouTube...")
            meta = download_youtube_audio(yt_url, out_dir)
            src_audio: Path = meta["audio_path"]
            sub_file = meta.get("sub_path")
            _update_song(
                sid,
                title=meta["title"],
                artist=meta["artist"],
                youtube_id=meta["youtube_id"],
                thumbnail=meta["thumbnail"],
                duration=meta["duration"],
                progress=15,
                stage_label="Convirtiendo audio...",
            )
        elif task.local_file and task.local_file.exists():
            src_audio = task.local_file
            if src_audio.suffix.lower() in (".mp4", ".mov", ".webm", ".mkv"):
                vid_out = out_dir / "video.mp4"
                try:
                    strip_video_audio(src_audio, vid_out)
                except Exception:
                    pass
        else:
            raise RuntimeError("No se encontró archivo ni URL de YouTube.")

        convert_to_wav_44k_stereo(src_audio, wav_path)
        info = sf.info(str(wav_path))
        duration = round(float(info.frames / info.samplerate), 2) if info.samplerate else 0.0

        original_mp3 = out_dir / "original.mp3"
        if src_audio.suffix.lower() == ".mp3" and src_audio.name == "upload.mp3":
            src_audio.replace(original_mp3)
        else:
            encode_mp3(wav_path, original_mp3)

        rec = get_song(sid)
        if not rec:
            return
        tracks = SongTracks(
            original=f"/media/{sid}/original.mp3",
            video=f"/media/{sid}/video.mp4" if (out_dir / "video.mp4").exists() else None,
        )
        _update_song(sid, duration=duration, tracks=tracks, progress=22, stage_label="Buscando letra sincronizada...")

        # Zero-CPU fast lyrics lookup before separation
        fast_lines: list[LyricLine] = []
        plain_lyrics: str | None = None
        lyrics_source = "none"

        fast_lines, plain_lyrics, lrclib_src = fetch_lrclib(rec.title, rec.artist or "", duration)
        if fast_lines:
            lyrics_source = lrclib_src
        elif sub_file and sub_file.exists():
            yt_lines = parse_youtube_json3(sub_file)
            if yt_lines:
                fast_lines = yt_lines
                lyrics_source = "youtube_subs"

        if fast_lines:
            aligned_fast, _ = align_lyrics_to_vocals(fast_lines, None, auto_shift=False)
            sections_fast = detect_song_sections(aligned_fast, duration)
            _update_song(
                sid,
                lyrics=aligned_fast,
                lyrics_source=lyrics_source,
                sections=sections_fast,
            )
        elif plain_lyrics:
            provisional = align_plain_text_to_timed_lines(plain_lyrics, [], duration)
            _update_song(
                sid,
                lyrics=provisional,
                lyrics_source="lrclib_plain_aligned",
                sections=detect_song_sections(provisional, duration),
            )

        _update_song(sid, status="previewing", progress=26, stage_label="Preparando primeros 35s sin voz (CPU)...")

        def on_preview(prev_inst, prev_voc, sr):
            nonlocal fast_lines
            sf.write(str(prev_wav), prev_inst, sr)
            prev_mp3 = out_dir / "instrumental_preview.mp3"
            encode_mp3(prev_wav, prev_mp3, bitrate="160k")
            prev_wav.unlink(missing_ok=True)

            cur = get_song(sid)
            if not cur:
                return
            if fast_lines and lyrics_source in ("lrclib_synced", "youtube_subs"):
                # Fix album-vs-video intro mismatch as soon as the first 35s of vocals exist
                try:
                    usable = [ln for ln in fast_lines if ln.end < 30.0]
                    if len(usable) >= 3:
                        env_p = vocal_envelope_from_audio(prev_voc, sr, hop_hz=50)
                        off_p = estimate_intro_offset(usable, env_p, hop_hz=50)
                        if abs(off_p) > 0.05:
                            fast_lines = shift_lines(fast_lines, off_p)
                            cur.lyrics = shift_lines(cur.lyrics, off_p)
                            cur.sections = detect_song_sections(cur.lyrics, duration)
                except Exception:
                    log.exception("Error procesando canción")
            if not fast_lines:
                prev_voc_wav = out_dir / "prev_voc_tmp.wav"
                try:
                    sf.write(str(prev_voc_wav), prev_voc, sr)
                    lang_p = None if task.language == "auto" else task.language
                    p_off = [
                        LyricLine(start=0.0, end=0.0, text=ln.strip())
                        for ln in (plain_lyrics or "").splitlines()
                        if ln.strip()
                    ]
                    p_prompt = " ".join(ln.text for ln in p_off)[:400] if p_off else None
                    pw_words, pw_src = transcribe_whisper_words(
                        prev_voc_wav,
                        language=lang_p,
                        groq_api_key=settings.groq_api_key,
                        initial_prompt=p_prompt,
                    )
                    if p_off and pw_words:
                        cur.lyrics = align_official_lines_with_whisper(p_off, pw_words)
                        cur.lyrics_source = "lrclib_plain_aligned"
                    elif pw_words:
                        cur.lyrics = group_words_into_karaoke_lines(pw_words)
                        cur.lyrics_source = pw_src
                    cur.sections = detect_song_sections(cur.lyrics, duration)
                except Exception:
                    pass
                finally:
                    prev_voc_wav.unlink(missing_ok=True)

            if cur.tracks:
                cur.tracks.instrumental_preview = f"/media/{sid}/instrumental_preview.mp3"
            cur.status = "ready_preview"
            cur.progress = 42
            cur.stage_label = "¡Listo para cantar! Terminando el resto en 2º plano..."
            upsert_song(cur)
            party_hub.notify_song_updated_threadsafe(cur)

        def on_prog(done_chunks: int, total_chunks: int):
            pct = 26 + int((done_chunks / max(1, total_chunks)) * 54)
            cur = get_song(sid)
            if cur and cur.status in ("previewing", "ready_preview", "separating"):
                cur.progress = min(80, pct)
                if cur.status == "ready_preview":
                    cur.stage_label = f"Separando resto de la pista ({done_chunks}/{total_chunks})..."
                upsert_song(cur)

        sep_mode = settings.separation_mode if settings.separation_mode in ("cpu_fast", "cpu_hq") else "cpu_fast"
        inst_arr, voc_arr, sr = separate_progressive(
            wav_path,
            mode=sep_mode,
            preview_seconds=35.0,
            on_preview_ready=on_preview,
            on_progress=on_prog,
        )

        sf.write(str(inst_wav), inst_arr, sr)
        sf.write(str(vocals_wav), voc_arr, sr)
        encode_mp3(inst_wav, out_dir / "instrumental.mp3")
        encode_mp3(vocals_wav, out_dir / "vocals.mp3")

        cur = get_song(sid)
        if not cur:
            return
        if cur.tracks:
            cur.tracks.instrumental = f"/media/{sid}/instrumental.mp3"
            cur.tracks.vocals = f"/media/{sid}/vocals.mp3"
        cur.progress = 85
        cur.status = "lyrics"
        cur.stage_label = "Sincronizando letra y melodía..."
        upsert_song(cur)

        # Finalize lyrics with real acoustic word-level Whisper alignment
        lang = None if task.language == "auto" else task.language
        env = compute_vocal_envelope(vocals_wav)
        line_timed = bool(fast_lines)
        if fast_lines and env is not None:
            # Whole-song cross-correlation: corrects any remaining intro offset (album vs video)
            try:
                off_full = estimate_intro_offset(fast_lines, env, hop_hz=50)
                if abs(off_full) > 0.05:
                    fast_lines = shift_lines(fast_lines, off_full)
                    _update_song(sid, stage_label=f"Desfase de intro corregido ({off_full:+.1f}s)")
            except Exception:
                log.exception("Error procesando canción")
        official_lines = fast_lines
        if not official_lines and plain_lyrics:
            official_lines = [
                LyricLine(start=0.0, end=0.0, text=ln.strip())
                for ln in plain_lyrics.splitlines()
                if ln.strip()
            ]

        prompt_txt = " ".join(ln.text for ln in official_lines)[:400] if official_lines else None
        w_words, w_src = transcribe_whisper_words(
            vocals_wav,
            language=lang,
            groq_api_key=settings.groq_api_key,
            initial_prompt=prompt_txt,
        )

        if official_lines and w_words:
            final_lines = align_official_lines_with_whisper(official_lines, w_words, env=env, line_timed=line_timed)
            if not fast_lines:
                lyrics_source = "lrclib_plain_aligned"
        elif w_words:
            final_lines = group_words_into_karaoke_lines(w_words)
            lyrics_source = w_src
        elif fast_lines:
            final_lines, _ = align_lyrics_to_vocals(fast_lines, vocals_wav, auto_shift=False)
        else:
            final_lines = fast_lines

        sections = detect_song_sections(final_lines, duration)
        pitch = extract_vocal_pitch_contour(vocals_wav)

        _update_song(
            sid,
            status="done",
            progress=100,
            stage_label="Karaoke listo",
            lyrics=final_lines,
            lyrics_source=lyrics_source,
            sections=sections,
            vocal_pitch=pitch,
        )
        log.info("Canción %s lista (letra: %s, %d líneas)", sid, lyrics_source, len(final_lines))

        # Optional lightweight 480p muted video in background after song is already done
        if yt_url and settings.download_video_bg:
            vid_path = download_youtube_video_bg(yt_url, out_dir)
            if vid_path and vid_path.exists():
                cur2 = get_song(sid)
                if cur2 and cur2.tracks:
                    cur2.tracks.video = f"/media/{sid}/video.mp4"
                    upsert_song(cur2)
                    party_hub.notify_song_updated_threadsafe(cur2)

    except Exception as exc:
        log.exception("Error procesando canción")
        _update_song(sid, status="error", progress=0, stage_label="Error en el procesamiento", error=str(exc))
    finally:
        for tmp in (wav_path, vocals_wav, inst_wav, prev_wav):
            tmp.unlink(missing_ok=True)
