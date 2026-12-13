import difflib
import json
import os
import re
import subprocess
import unicodedata
from pathlib import Path

import httpx
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt

from models import LyricLine, LyricWord
from pipeline.ffmpeg_utils import _FFMPEG_BIN
from storage import get_settings

_WHISPER_MODEL_CACHE: dict[str, object] = {}

_LRC_LINE_RE = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]")
_ENHANCED_WORD_RE = re.compile(r"<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>\s*([^\s<]+)")


def _parse_ts(mins: str, secs: str, frac: str | None) -> float:
    m = int(mins)
    s = int(secs)
    if not frac:
        return m * 60.0 + s
    if len(frac) == 1:
        ms = int(frac) * 100
    elif len(frac) == 2:
        ms = int(frac) * 10
    else:
        ms = int(frac[:3])
    return m * 60.0 + s + ms / 1000.0


def parse_lrc(lrc_text: str, total_duration: float = 0.0) -> list[LyricLine]:
    raw_entries: list[tuple[float, str]] = []
    for raw_line in lrc_text.splitlines():
        matches = list(_LRC_LINE_RE.finditer(raw_line.strip()))
        if not matches:
            continue
        text_part = raw_line[matches[-1].end() :].strip()
        if not text_part:
            continue
        for m in matches:
            t = _parse_ts(m.group(1), m.group(2), m.group(3))
            raw_entries.append((t, text_part))

    raw_entries.sort(key=lambda x: x[0])
    lines: list[LyricLine] = []
    for idx, (start_t, text_part) in enumerate(raw_entries):
        next_t = raw_entries[idx + 1][0] if idx + 1 < len(raw_entries) else (total_duration or start_t + 4.0)
        end_t = min(max(start_t + 0.6, next_t), start_t + 10.0)

        enhanced = list(_ENHANCED_WORD_RE.finditer(text_part))
        words: list[LyricWord] = []
        if enhanced:
            clean_tokens: list[str] = []
            for w_idx, wm in enumerate(enhanced):
                ws = _parse_ts(wm.group(1), wm.group(2), wm.group(3))
                we = (
                    _parse_ts(enhanced[w_idx + 1].group(1), enhanced[w_idx + 1].group(2), enhanced[w_idx + 1].group(3))
                    if w_idx + 1 < len(enhanced)
                    else end_t
                )
                w_str = wm.group(4).strip()
                if w_str:
                    clean_tokens.append(w_str)
                    words.append(LyricWord(word=w_str, start=round(ws, 3), end=round(max(ws + 0.08, we), 3)))
            clean_text = " ".join(clean_tokens)
        else:
            clean_text = re.sub(r"<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>", "", text_part).strip()

        if clean_text:
            lines.append(
                LyricLine(
                    start=round(start_t, 3),
                    end=round(end_t, 3),
                    text=clean_text,
                    words=words,
                )
            )
    return lines


def fetch_lrclib(title: str, artist: str, duration: float) -> tuple[list[LyricLine], str | None, str]:
    """
    Query LRCLIB for synced LRC or plain lyrics.
    Returns (lines, plain_text_if_unsynced, source_tag).
    """
    headers = {"User-Agent": "LYNX-Karaoke/1.0 (https://lnx.com.ar)"}
    try:
        with httpx.Client(timeout=6.0, headers=headers) as client:
            if artist:
                resp = client.get(
                    "https://lrclib.net/api/get",
                    params={"track_name": title, "artist_name": artist},
                )
                if resp.status_code == 200:
                    data = resp.json()
                    if abs(float(data.get("duration") or duration) - duration) <= 20.0 or duration <= 0:
                        if data.get("syncedLyrics"):
                            parsed = parse_lrc(data["syncedLyrics"], duration)
                            if parsed:
                                return parsed, None, "lrclib_synced"
                        if data.get("plainLyrics"):
                            return [], str(data["plainLyrics"]), "lrclib_plain"

            q = f"{artist} {title}".strip() if artist else title
            sresp = client.get("https://lrclib.net/api/search", params={"q": q})
            if sresp.status_code == 200:
                items = sresp.json() or []
                for item in items:
                    item_dur = float(item.get("duration") or 0.0)
                    if duration > 0 and item_dur > 0 and abs(item_dur - duration) > 22.0:
                        continue
                    if item.get("syncedLyrics"):
                        parsed = parse_lrc(item["syncedLyrics"], duration)
                        if parsed:
                            return parsed, None, "lrclib_synced"
                for item in items:
                    if item.get("plainLyrics"):
                        return [], str(item["plainLyrics"]), "lrclib_plain"
    except Exception:
        pass
    return [], None, "none"


def parse_youtube_json3(sub_path: Path) -> list[LyricLine]:
    try:
        data = json.loads(sub_path.read_text(encoding="utf-8"))
    except Exception:
        return []

    lines: list[LyricLine] = []
    for ev in data.get("events", []):
        segs = ev.get("segs")
        if not segs:
            continue
        t_start = float(ev.get("tStartMs", 0)) / 1000.0
        d_dur = float(ev.get("dDurationMs", 2500)) / 1000.0
        words: list[LyricWord] = []
        parts: list[str] = []
        for idx, seg in enumerate(segs):
            txt = str(seg.get("utf8", "")).replace("\n", " ").strip()
            if not txt or txt.startswith("[") and txt.endswith("]"):
                continue
            w_start = t_start + float(seg.get("tOffsetMs", 0)) / 1000.0
            if idx + 1 < len(segs) and "tOffsetMs" in segs[idx + 1]:
                w_end = t_start + float(segs[idx + 1]["tOffsetMs"]) / 1000.0
            else:
                w_end = max(w_start + 0.15, t_start + d_dur)
            parts.append(txt)
            words.append(LyricWord(word=txt, start=round(w_start, 3), end=round(w_end, 3)))

        full_text = " ".join(parts).strip()
        if full_text:
            lines.append(
                LyricLine(
                    start=round(t_start, 3),
                    end=round(max(t_start + 0.5, t_start + d_dur), 3),
                    text=full_text,
                    words=words,
                )
            )
    return lines


def _compute_vocal_envelope(vocals_wav: Path, hop_hz: int = 50) -> tuple[np.ndarray, float]:
    audio, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if audio.size == 0 or sr <= 0:
        return np.zeros(1, dtype=np.float32), 0.0

    # Bandpass 180Hz-3800Hz to isolate vocal energy
    sos = butter(4, [180.0, min(3800.0, sr * 0.45)], btype="bandpass", fs=sr, output="sos")
    filtered = sosfilt(sos, audio)

    step = max(1, sr // hop_hz)
    n_frames = len(filtered) // step
    if n_frames == 0:
        return np.zeros(1, dtype=np.float32), 0.0

    frames = filtered[: n_frames * step].reshape(n_frames, step)
    env = np.sqrt(np.mean(frames * frames, axis=1)).astype(np.float32)
    p95 = float(np.percentile(env, 95)) or 1e-6
    env_norm = np.clip(env / p95, 0.0, 1.5)
    return env_norm, float(len(audio) / sr)


def estimate_intro_offset(lines: list[LyricLine], env: np.ndarray, hop_hz: int = 50) -> float:
    """Fast 1D cross-correlation over [-15s, +35s] to auto-fix YouTube music video intros."""
    if not lines or len(env) < hop_hz * 5:
        return 0.0

    n_frames = len(env)
    mask = np.zeros(n_frames, dtype=np.float32)
    for ln in lines:
        i0 = max(0, int(ln.start * hop_hz))
        i1 = min(n_frames, int(ln.end * hop_hz))
        if i1 > i0:
            mask[i0:i1] = 1.0

    if float(np.sum(mask)) < 1.0:
        return 0.0

    env_active = (env > 0.12).astype(np.float32)
    best_shift = 0.0
    base_score = float(np.dot(mask, env_active)) / float(np.sum(mask))
    best_score = base_score

    for shift_tenth in range(-150, 351, 2):  # step 0.2s
        shift_sec = shift_tenth / 10.0
        k = int(round(shift_sec * hop_hz))
        if k == 0:
            continue
        if k > 0:
            shifted = np.pad(mask, (k, 0))[:n_frames]
        else:
            shifted = np.pad(mask, (0, -k))[-k : -k + n_frames]
        denom = float(np.sum(shifted))
        if denom < 1.0:
            continue
        score = float(np.dot(shifted, env_active)) / denom
        if score > best_score:
            best_score = score
            best_shift = shift_sec

    if best_score - base_score > 0.12:
        return round(best_shift, 2)
    return 0.0


def distribute_words_for_line(line: LyricLine, env: np.ndarray | None = None, hop_hz: int = 50) -> LyricLine:
    if line.words and len(line.words) >= len(line.text.split()):
        return line

    tokens = [t for t in line.text.strip().split() if t]
    if not tokens:
        return line

    start_t = line.start
    end_t = max(start_t + 0.3, line.end)

    # Tighten start/end to vocal activity if envelope available
    if env is not None and len(env) > 10:
        i0 = max(0, int(start_t * hop_hz))
        i1 = min(len(env), int(end_t * hop_hz))
        if i1 - i0 > 4:
            seg = env[i0:i1]
            active_idx = np.where(seg > 0.08)[0]
            if active_idx.size > 2:
                start_t = max(start_t, (i0 + int(active_idx[0])) / hop_hz)
                end_t = min(end_t, (i0 + int(active_idx[-1]) + 1) / hop_hz)
                if end_t <= start_t + 0.2:
                    end_t = start_t + 0.4

    weights = [max(2.0, len(re.sub(r"[^\w]", "", tok))) for tok in tokens]
    total_w = sum(weights) or float(len(tokens))
    span = end_t - start_t

    words: list[LyricWord] = []
    cur = start_t
    for tok, w in zip(tokens, weights):
        dur = span * (w / total_w)
        nxt = min(end_t, cur + dur)
        words.append(LyricWord(word=tok, start=round(cur, 3), end=round(max(cur + 0.05, nxt), 3)))
        cur = nxt

    return LyricLine(start=round(start_t, 3), end=round(end_t, 3), text=line.text, words=words, singer=line.singer)


def align_lyrics_to_vocals(
    lines: list[LyricLine],
    vocals_wav: Path | None,
    auto_shift: bool = True,
) -> tuple[list[LyricLine], float]:
    if not lines:
        return [], 0.0

    env: np.ndarray | None = None
    offset = 0.0
    if vocals_wav and vocals_wav.exists():
        env, _ = _compute_vocal_envelope(vocals_wav, hop_hz=50)
        if auto_shift:
            offset = estimate_intro_offset(lines, env, hop_hz=50)

    out: list[LyricLine] = []
    for ln in lines:
        shifted_words = [
            LyricWord(word=w.word, start=round(max(0.0, w.start + offset), 3), end=round(max(0.05, w.end + offset), 3))
            for w in ln.words
        ]
        shifted = LyricLine(
            start=round(max(0.0, ln.start + offset), 3),
            end=round(max(0.1, ln.end + offset), 3),
            text=ln.text,
            words=shifted_words,
            singer=ln.singer,
        )
        out.append(distribute_words_for_line(shifted, env=env, hop_hz=50))
    return out, offset


def decode_audio_16k_mono(audio_path: Path) -> np.ndarray:
    """Decode audio via ffmpeg into 16kHz mono float32 array (bypasses PyAV av.open)."""
    proc = subprocess.run(
        [_FFMPEG_BIN, "-i", str(audio_path), "-ar", "16000", "-ac", "1", "-f", "f32le", "-hide_banner", "-loglevel", "error", "-"],
        capture_output=True,
        check=True,
    )
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def _get_whisper_model(model_size: str = "small"):
    if model_size not in _WHISPER_MODEL_CACHE:
        from faster_whisper import WhisperModel

        cpu_threads = max(1, (os.cpu_count() or 4) - 1)
        _WHISPER_MODEL_CACHE[model_size] = WhisperModel(
            model_size, device="cpu", compute_type="int8", cpu_threads=cpu_threads
        )
    return _WHISPER_MODEL_CACHE[model_size]


def _rms_16k(audio_16k: np.ndarray, t0: float, t1: float) -> float:
    i0 = max(0, int(t0 * 16000))
    i1 = min(len(audio_16k), int(t1 * 16000))
    if i1 <= i0:
        return 0.0
    seg = audio_16k[i0:i1]
    return float(np.sqrt(np.mean(seg * seg)))


def sanitize_whisper_words(raw_words: list[LyricWord], audio_16k: np.ndarray | None = None) -> list[LyricWord]:
    """Fix Whisper singing pre-roll artifacts using RMS energy + gap clamping."""
    words = [LyricWord(word=w.word, start=float(w.start), end=float(w.end)) for w in raw_words]
    for i, w in enumerate(words):
        if audio_16k is not None and len(audio_16k) > 0:
            if i + 1 < len(words):
                nw = words[i + 1]
                if nw.start - w.end > 0.70 and _rms_16k(audio_16k, w.start, w.end) < _rms_16k(audio_16k, nw.start, nw.end) * 0.45:
                    dur = min(0.45, max(0.18, 0.08 * len(w.word)))
                    w.end = nw.start
                    w.start = max(0.0, nw.start - dur)
            if w.end - w.start > 0.75:
                steps = np.arange(w.start, w.end - 0.15, 0.05)
                energies = [_rms_16k(audio_16k, float(t), float(t) + 0.1) for t in steps]
                if energies:
                    pk = max(energies)
                    for t, e in zip(steps, energies):
                        if e >= pk * 0.28:
                            w.start = round(float(t), 3)
                            break

        clean_len = len(re.sub(r"[^\w]", "", w.word))
        if clean_len <= 3 and (w.end - w.start) > 0.65:
            if i + 1 < len(words) and (words[i + 1].start - w.end) < 0.25:
                w.start = max(w.start, round(w.end - 0.42, 3))

        w.end = min(w.end, round(w.start + 3.2, 3))
        w.start = round(max(0.0, w.start), 3)
        w.end = round(max(w.start + 0.06, w.end), 3)
    return words


def group_words_into_karaoke_lines(words: list[LyricWord]) -> list[LyricLine]:
    if not words:
        return []
    lines: list[LyricLine] = []
    cur: list[LyricWord] = []
    for idx, w in enumerate(words):
        cur.append(w)
        char_cnt = sum(len(x.word) + 1 for x in cur)
        gap = (words[idx + 1].start - w.end) if idx + 1 < len(words) else 99.0
        punct = w.word.endswith((".", "?", "!", ",", ";"))
        if gap >= 0.65 or punct or len(cur) >= 8 or char_cnt >= 46:
            lines.append(
                LyricLine(
                    start=cur[0].start,
                    end=cur[-1].end,
                    text=" ".join(x.word for x in cur),
                    words=cur,
                )
            )
            cur = []
    if cur:
        lines.append(
            LyricLine(start=cur[0].start, end=cur[-1].end, text=" ".join(x.word for x in cur), words=cur)
        )
    return lines


def _norm_phonetic(s: str) -> str:
    s = s.lower().strip()
    s = "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")
    s = re.sub(r"[^\w]", "", s)
    return s.replace("ll", "y").replace("v", "b").replace("z", "s").replace("ce", "se").replace("ci", "si").replace("h", "")


def _place_unanchored_run(
    tokens: list[str],
    win_start: float,
    win_end: float,
    env: np.ndarray | None,
    hop_hz: int = 50,
) -> list[LyricWord]:
    """Spread unmatched words inside [win_start, win_end], following vocal energy when available."""
    if not tokens:
        return []
    win_end = max(win_start + 0.15 * len(tokens), win_end)
    tmp = LyricLine(start=round(win_start, 3), end=round(win_end, 3), text=" ".join(tokens))
    placed = distribute_words_for_line(tmp, env=env, hop_hz=hop_hz)
    if len(placed.words) != len(tokens):
        step = (win_end - win_start) / len(tokens)
        return [
            LyricWord(word=t, start=round(win_start + i * step, 3), end=round(win_start + (i + 1) * step, 3))
            for i, t in enumerate(tokens)
        ]
    return list(placed.words)


def align_official_lines_with_whisper(
    official_lines: list[LyricLine],
    whisper_words: list[LyricWord],
    env: np.ndarray | None = None,
    line_timed: bool = False,
    hop_hz: int = 50,
    line_window_sec: float = 1.5,
) -> list[LyricLine]:
    """
    Phonetic Needleman-Wunsch DP alignment: official spelling + acoustic word timestamps.

    line_timed=True means official_lines come with human-curated line times (LRCLIB synced / subs):
    each word may only anchor to a Whisper word inside its own line window (+-line_window_sec), so
    Whisper refines word timing but can never drag a line away from where the LRC places it.
    Unanchored words are spread with the vocal energy envelope (env) and never across an
    instrumental break.
    """
    off_tokens: list[tuple[int, int, str, float]] = []
    for li, ln in enumerate(official_lines):
        toks = [t for t in ln.text.strip().split() if t]
        for wi, tok in enumerate(toks):
            off_tokens.append((li, wi, tok, ln.start))

    m, k = len(off_tokens), len(whisper_words)
    if m == 0 or k == 0:
        return official_lines

    off_p = [_norm_phonetic(t[2]) for t in off_tokens]
    wh_p = [_norm_phonetic(w.word) for w in whisper_words]

    # Coarse global offset estimate from unique exact matches
    diffs: list[float] = []
    wh_map: dict[str, list[float]] = {}
    for wp, w in zip(wh_p, whisper_words):
        if len(wp) >= 3:
            wh_map.setdefault(wp, []).append(w.start)
    for (_, _, _, approx_t), op in zip(off_tokens, off_p):
        if approx_t > 0 and len(op) >= 3 and len(wh_map.get(op, [])) == 1:
            diffs.append(wh_map[op][0] - approx_t)
    est_offset = float(np.median(diffs)) if len(diffs) >= 3 else 0.0
    if line_timed and abs(est_offset) > 4.0:
        # LRC lines were already shifted by the intro-offset step; a big residual means a bad match.
        est_offset = 0.0

    # Per-token allowed window (only when lines are human-timed)
    win_lo = np.full(m, -1e9, dtype=np.float64)
    win_hi = np.full(m, 1e9, dtype=np.float64)
    if line_timed:
        for i, (li, _, _, _) in enumerate(off_tokens):
            ln = official_lines[li]
            win_lo[i] = ln.start + est_offset - line_window_sec
            win_hi[i] = max(ln.end, ln.start + 0.5) + est_offset + line_window_sec

    # Similarity cache (pure-python SequenceMatcher is the hot spot)
    sim_cache: dict[tuple[str, str], float] = {}

    def sim(a: str, b: str) -> float:
        if not a or not b:
            return 0.0
        if a == b:
            return 1.0
        key = (a, b)
        v = sim_cache.get(key)
        if v is None:
            v = difflib.SequenceMatcher(None, a, b).ratio()
            sim_cache[key] = v
        return v

    wh_starts = [w.start for w in whisper_words]

    # DP table (M+1) x (K+1)
    dp = np.zeros((m + 1, k + 1), dtype=np.float32)
    bt = np.zeros((m + 1, k + 1), dtype=np.int8)  # 1=diag, 2=up(skip off), 3=left(skip wh)
    gap_pen = -0.55
    for i in range(1, m + 1):
        dp[i, 0] = i * gap_pen
        bt[i, 0] = 2
    for j in range(1, k + 1):
        dp[0, j] = j * gap_pen
        bt[0, j] = 3

    for i in range(1, m + 1):
        op = off_p[i - 1]
        approx_t = off_tokens[i - 1][3]
        lo, hi = win_lo[i - 1], win_hi[i - 1]
        for j in range(1, k + 1):
            ws = wh_starts[j - 1]
            if line_timed and (ws < lo or ws > hi):
                match_sc = -0.85
            else:
                r = sim(op, wh_p[j - 1])
                match_sc = (2.4 * r - 0.5) if r >= 0.52 else -0.85
                if approx_t > 0 and not line_timed:
                    dt = abs((ws - est_offset) - approx_t)
                    match_sc -= 0.03 * max(0.0, dt - 16.0)

            d_val = dp[i - 1, j - 1] + match_sc
            u_val = dp[i - 1, j] + gap_pen
            l_val = dp[i, j - 1] + gap_pen
            if d_val >= u_val and d_val >= l_val:
                dp[i, j] = d_val
                bt[i, j] = 1
            elif u_val >= l_val:
                dp[i, j] = u_val
                bt[i, j] = 2
            else:
                dp[i, j] = l_val
                bt[i, j] = 3

    anchors: list[LyricWord | None] = [None] * m
    i, j = m, k
    matched_cnt = 0
    while i > 0 and j > 0:
        move = bt[i, j]
        if move == 1:
            ws = wh_starts[j - 1]
            in_win = (not line_timed) or (win_lo[i - 1] <= ws <= win_hi[i - 1])
            if in_win and sim(off_p[i - 1], wh_p[j - 1]) >= 0.52:
                anchors[i - 1] = whisper_words[j - 1]
                matched_cnt += 1
            i -= 1
            j -= 1
        elif move == 2:
            i -= 1
        else:
            j -= 1

    if matched_cnt / float(m) < 0.30:
        return official_lines

    # Enforce monotonic anchors (drop any anchor that goes back in time)
    last_t = -1.0
    for idx in range(m):
        a = anchors[idx]
        if a is None:
            continue
        if a.start < last_t:
            anchors[idx] = None
        else:
            last_t = a.start

    # Resolve unanchored runs, split per lyric line so a run never spans an instrumental break
    resolved: list[LyricWord | None] = [None] * m
    for idx in range(m):
        a = anchors[idx]
        if a is not None:
            resolved[idx] = LyricWord(word=off_tokens[idx][2], start=a.start, end=a.end)

    idx = 0
    while idx < m:
        if resolved[idx] is not None:
            idx += 1
            continue
        end_run = idx
        while end_run < m and resolved[end_run] is None:
            end_run += 1
        prev_end = resolved[idx - 1].end if idx > 0 and resolved[idx - 1] else None  # type: ignore[union-attr]
        next_start = resolved[end_run].start if end_run < m and resolved[end_run] else None  # type: ignore[union-attr]
        prev_line = off_tokens[idx - 1][0] if idx > 0 else None
        next_line = off_tokens[end_run][0] if end_run < m else None

        # Group run tokens by line
        groups: list[tuple[int, list[int]]] = []
        for t_i in range(idx, end_run):
            li = off_tokens[t_i][0]
            if groups and groups[-1][0] == li:
                groups[-1][1].append(t_i)
            else:
                groups.append((li, [t_i]))

        for li, members in groups:
            ln = official_lines[li]
            n_tok = len(members)
            nominal = 0.32 * n_tok + 0.2
            lo = prev_end if prev_end is not None else 0.0
            hi = next_start if next_start is not None else lo + nominal

            if line_timed:
                l_lo = ln.start + est_offset
                l_hi = max(ln.end, ln.start + 0.5) + est_offset
                # Respect neighbours that are already resolved, but stay inside the line's window
                w_lo = max(lo, l_lo) if (prev_end is not None and li == prev_line) else max(l_lo, lo)
                w_hi = min(hi, l_hi) if next_start is not None else l_hi
                if w_hi - w_lo < 0.12 * n_tok:
                    w_lo, w_hi = max(lo, l_lo - 0.3), max(max(lo, l_lo - 0.3) + 0.15 * n_tok, min(hi, l_hi + 0.6))
            else:
                span = hi - lo
                if span > nominal * 2.0 + 2.0:
                    # Long silence inside the run: hug the side that belongs to the same lyric line
                    if prev_end is not None and li == prev_line:
                        w_lo, w_hi = lo, lo + nominal
                    elif next_start is not None and li == next_line:
                        w_lo, w_hi = hi - nominal, hi
                    elif prev_end is None:
                        w_lo, w_hi = max(0.0, hi - nominal), hi
                    else:
                        w_lo, w_hi = lo, lo + nominal
                else:
                    w_lo, w_hi = lo, hi

            placed = _place_unanchored_run([off_tokens[t][2] for t in members], w_lo, w_hi, env, hop_hz)
            for t_i, pw in zip(members, placed):
                resolved[t_i] = pw
            prev_end = placed[-1].end if placed else prev_end
            prev_line = li
        idx = end_run

    # Final monotonic clean-up
    out_words: list[LyricWord] = []
    cur = 0.0
    for rw in resolved:
        assert rw is not None
        s = max(cur, rw.start)
        e = max(s + 0.06, rw.end)
        out_words.append(LyricWord(word=rw.word, start=round(s, 3), end=round(e, 3)))
        cur = s + 0.02

    # Rebuild LyricLines (keeping duet / singer tags)
    line_buckets: dict[int, list[LyricWord]] = {}
    for (li, _, _, _), rw in zip(off_tokens, out_words):
        line_buckets.setdefault(li, []).append(rw)

    out_lines: list[LyricLine] = []
    for li, ln in enumerate(official_lines):
        wlist = line_buckets.get(li, [])
        if wlist:
            out_lines.append(
                LyricLine(start=wlist[0].start, end=wlist[-1].end, text=ln.text, words=wlist, singer=ln.singer)
            )
    return out_lines


def shift_lines(lines: list[LyricLine], offset: float) -> list[LyricLine]:
    if abs(offset) < 1e-6:
        return lines
    out: list[LyricLine] = []
    for ln in lines:
        out.append(
            LyricLine(
                start=round(max(0.0, ln.start + offset), 3),
                end=round(max(0.1, ln.end + offset), 3),
                text=ln.text,
                singer=ln.singer,
                words=[
                    LyricWord(word=w.word, start=round(max(0.0, w.start + offset), 3), end=round(max(0.05, w.end + offset), 3))
                    for w in ln.words
                ],
            )
        )
    return out


def vocal_envelope_from_audio(vocals: np.ndarray, sr: int, hop_hz: int = 50) -> np.ndarray:
    """Same envelope as _compute_vocal_envelope but from an in-memory array."""
    audio = vocals
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1 if audio.shape[1] <= 2 else 0)
    if audio.size == 0 or sr <= 0:
        return np.zeros(1, dtype=np.float32)
    sos = butter(4, [180.0, min(3800.0, sr * 0.45)], btype="bandpass", fs=sr, output="sos")
    filtered = sosfilt(sos, audio.astype(np.float32))
    step = max(1, sr // hop_hz)
    n_frames = len(filtered) // step
    if n_frames == 0:
        return np.zeros(1, dtype=np.float32)
    frames = filtered[: n_frames * step].reshape(n_frames, step)
    env = np.sqrt(np.mean(frames * frames, axis=1)).astype(np.float32)
    p95 = float(np.percentile(env, 95)) or 1e-6
    return np.clip(env / p95, 0.0, 1.5)


def compute_vocal_envelope(vocals_path: Path, hop_hz: int = 50) -> np.ndarray | None:
    try:
        if vocals_path.suffix.lower() == ".wav":
            env, _ = _compute_vocal_envelope(vocals_path, hop_hz=hop_hz)
            return env
        audio_16k = decode_audio_16k_mono(vocals_path)
        return vocal_envelope_from_audio(audio_16k, 16000, hop_hz=hop_hz)
    except Exception:
        return None


def transcribe_whisper_words(
    vocals_path: Path,
    language: str | None = None,
    groq_api_key: str = "",
    initial_prompt: str | None = None,
) -> tuple[list[LyricWord], str]:
    """Transcribe vocals to sanitized word-level timestamps using Groq or faster-whisper CPU."""
    if groq_api_key.strip():
        try:
            with httpx.Client(timeout=45.0) as client, open(vocals_path, "rb") as f:
                data = {
                    "model": "whisper-large-v3-turbo",
                    "response_format": "verbose_json",
                    "timestamp_granularities[]": "word",
                }
                if language and language != "auto":
                    data["language"] = language
                if initial_prompt:
                    data["prompt"] = initial_prompt[:400]
                resp = client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {groq_api_key.strip()}"},
                    data=data,
                    files={"file": (vocals_path.name, f, "audio/mpeg")},
                )
                if resp.status_code == 200:
                    payload = resp.json()
                    g_words = [
                        LyricWord(
                            word=str(w.get("word", "")).strip(),
                            start=round(float(w["start"]), 3),
                            end=round(float(w["end"]), 3),
                        )
                        for w in payload.get("words", [])
                        if str(w.get("word", "")).strip()
                    ]
                    if g_words:
                        return g_words, "groq_whisper"
        except Exception:
            pass

    audio_16k = decode_audio_16k_mono(vocals_path)
    whisper_size = get_settings().whisper_model or "small"
    model = _get_whisper_model(whisper_size)
    lang_arg = None if not language or language == "auto" else language
    segments, _ = model.transcribe(
        audio_16k,
        language=lang_arg,
        initial_prompt=initial_prompt[:400] if initial_prompt else None,
        vad_filter=True,
        word_timestamps=True,
        condition_on_previous_text=False,
    )

    raw_words: list[LyricWord] = []
    for seg in segments:
        txt = (seg.text or "").strip().lower()
        if not txt or "amara.org" in txt or "suscríbete" in txt:
            continue
        for w in seg.words or []:
            wt = (w.word or "").strip()
            if wt:
                raw_words.append(LyricWord(word=wt, start=float(w.start), end=float(w.end)))

    return sanitize_whisper_words(raw_words, audio_16k), "whisper_cpu"


def transcribe_whisper_cpu(
    vocals_wav: Path,
    language: str | None = None,
    groq_api_key: str = "",
) -> tuple[list[LyricLine], str]:
    words, src = transcribe_whisper_words(vocals_wav, language=language, groq_api_key=groq_api_key)
    return group_words_into_karaoke_lines(words), src


def align_plain_text_to_timed_lines(plain_text: str, timed_lines: list[LyricLine], duration: float) -> list[LyricLine]:
    raw_lines = [ln.strip() for ln in plain_text.splitlines() if ln.strip()]
    if not raw_lines:
        return []
    if not timed_lines:
        step = (duration or len(raw_lines) * 3.5) / len(raw_lines)
        return [
            distribute_words_for_line(
                LyricLine(start=round(i * step, 3), end=round((i + 1) * step, 3), text=txt)
            )
            for i, txt in enumerate(raw_lines)
        ]

    # Map plain lines proportionally onto timed vocal span
    v_start = timed_lines[0].start
    v_end = timed_lines[-1].end
    span = max(1.0, v_end - v_start)
    step = span / len(raw_lines)
    out: list[LyricLine] = []
    for i, txt in enumerate(raw_lines):
        s = v_start + i * step
        e = v_start + (i + 1) * step
        # Snap to nearest timed line start if close
        best_match = min(timed_lines, key=lambda tl: abs(tl.start - s))
        if abs(best_match.start - s) < 2.5:
            ratio = difflib.SequenceMatcher(None, txt.lower(), best_match.text.lower()).ratio()
            if ratio > 0.35:
                s = best_match.start
                e = max(s + 0.5, best_match.end)
        out.append(distribute_words_for_line(LyricLine(start=round(s, 3), end=round(e, 3), text=txt)))
    return out
