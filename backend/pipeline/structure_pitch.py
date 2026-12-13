import re
from pathlib import Path

import numpy as np
import soundfile as sf

from models import LyricLine, PitchPoint, SongSection


def _word_set(text: str) -> set[str]:
    cleaned = re.sub(r"[^\w\s]", "", text.lower())
    return {w for w in cleaned.split() if len(w) > 1}


def detect_song_sections(lyrics: list[LyricLine], duration: float) -> list[SongSection]:
    if not lyrics:
        if duration > 0:
            return [SongSection(label="Instrumental", kind="instrumental", start=0.0, end=round(duration, 2))]
        return []

    sections: list[SongSection] = []
    first_start = lyrics[0].start
    if first_start >= 3.0:
        sections.append(SongSection(label="Intro", kind="intro", start=0.0, end=round(first_start, 2)))

    # Group lines into blocks separated by gaps >= 4.5s
    blocks: list[list[LyricLine]] = [[lyrics[0]]]
    for ln in lyrics[1:]:
        if ln.start - blocks[-1][-1].end >= 4.5:
            blocks.append([ln])
        else:
            blocks[-1].append(ln)

    block_words = [_word_set(" ".join(l.text for l in blk)) for blk in blocks]
    is_chorus = [False] * len(blocks)
    for i in range(len(blocks)):
        for j in range(i + 1, len(blocks)):
            wi, wj = block_words[i], block_words[j]
            if not wi or not wj:
                continue
            jaccard = len(wi & wj) / float(len(wi | wj))
            if jaccard >= 0.55:
                is_chorus[i] = True
                is_chorus[j] = True

    verse_num = 1
    chorus_seen = 0
    for idx, blk in enumerate(blocks):
        b_start = blk[0].start
        b_end = blk[-1].end

        if idx > 0:
            prev_end = blocks[idx - 1][-1].end
            if b_start - prev_end >= 4.5:
                sections.append(
                    SongSection(
                        label="Instrumental",
                        kind="instrumental",
                        start=round(prev_end, 2),
                        end=round(b_start, 2),
                    )
                )

        if is_chorus[idx]:
            chorus_seen += 1
            sections.append(SongSection(label="Estribillo", kind="chorus", start=round(b_start, 2), end=round(b_end, 2)))
        elif chorus_seen >= 2 and idx == len(blocks) - 1:
            sections.append(SongSection(label="Puente", kind="bridge", start=round(b_start, 2), end=round(b_end, 2)))
        else:
            sections.append(
                SongSection(label=f"Estrofa {verse_num}", kind="verse", start=round(b_start, 2), end=round(b_end, 2))
            )
            verse_num += 1

    last_end = lyrics[-1].end
    if duration - last_end >= 4.0:
        sections.append(SongSection(label="Final", kind="outro", start=round(last_end, 2), end=round(duration, 2)))

    return sections


def extract_vocal_pitch_contour(vocals_wav: Path, step_sec: float = 0.1) -> list[PitchPoint]:
    """Fast 10 Hz autocorrelation pitch contour (MIDI) over 80..900 Hz."""
    if not vocals_wav.exists():
        return []

    audio, sr = sf.read(str(vocals_wav), dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if audio.size == 0 or sr <= 0:
        return []

    # Downsample by integer factor toward ~14.7 kHz for fast ACF
    decim = max(1, sr // 14700)
    if decim > 1:
        audio = audio[::decim]
        sr = sr // decim

    win_len = min(len(audio), int(0.064 * sr))
    step_len = max(1, int(step_sec * sr))
    min_lag = max(2, int(sr / 900.0))
    max_lag = min(win_len // 2, int(sr / 80.0))
    if max_lag <= min_lag:
        return []

    rms_all = float(np.sqrt(np.mean(audio * audio)))
    rms_gate = max(0.008, rms_all * 0.25)

    points: list[PitchPoint] = []
    for pos in range(0, len(audio) - win_len, step_len):
        frame = audio[pos : pos + win_len]
        rms = float(np.sqrt(np.mean(frame * frame)))
        if rms < rms_gate:
            continue

        frame_zm = frame - np.mean(frame)
        acf = np.correlate(frame_zm, frame_zm, mode="full")[win_len - 1 :]
        if acf[0] <= 1e-8:
            continue
        acf_norm = acf / acf[0]
        segment = acf_norm[min_lag : max_lag + 1]
        best_idx = int(np.argmax(segment))
        clarity = float(segment[best_idx])
        if clarity < 0.62:
            continue

        lag = min_lag + best_idx
        freq = float(sr / lag)
        midi = 69.0 + 12.0 * float(np.log2(freq / 440.0))
        points.append(PitchPoint(t=round(pos / sr, 2), midi=round(midi, 2)))

    return points
