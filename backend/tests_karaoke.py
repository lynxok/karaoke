import tempfile
from pathlib import Path

import numpy as np
import scipy.signal as sig
import soundfile as sf

from models import LyricLine, LyricWord
from pipeline.lyrics_hybrid import (
    align_lyrics_to_vocals,
    align_official_lines_with_whisper,
    estimate_intro_offset,
    parse_lrc,
    sanitize_whisper_words,
)
from pipeline.structure_pitch import detect_song_sections, extract_vocal_pitch_contour
from pipeline.vocal_separator import _istft_numpy, _stft_numpy, separate_progressive


def test_stft_istft_roundtrip() -> None:
    rng = np.random.default_rng(42)
    x = rng.standard_normal((2, 44100)).astype(np.float32) * 0.25
    n_fft, hop = 6144, 1024
    win = sig.windows.hann(n_fft, sym=False).astype(np.float32)
    spec = _stft_numpy(x, n_fft, hop, win)
    rec = _istft_numpy(spec, n_fft, hop, win, x.shape[1])
    err = float(np.max(np.abs(x - rec)))
    assert err < 1e-5, f"STFT/iSTFT roundtrip error too high: {err}"
    print(f"[PASS] STFT/iSTFT roundtrip max error = {err:.2e}")


def test_lrc_and_intro_offset() -> None:
    lrc = "[00:05.00] Primera linea de prueba\n[00:09.00] Segunda linea cantada\n"
    parsed = parse_lrc(lrc, total_duration=30.0)
    assert len(parsed) == 2
    # Simulate vocal activity shifted by +12.0s (music video intro)
    hop_hz = 50
    env = np.zeros(30 * hop_hz, dtype=np.float32)
    env[int(17.0 * hop_hz) : int(20.5 * hop_hz)] = 0.8
    env[int(21.0 * hop_hz) : int(24.5 * hop_hz)] = 0.8
    offset = estimate_intro_offset(parsed, env, hop_hz=hop_hz)
    assert abs(offset - 12.0) <= 0.4, f"Expected ~12.0s offset, got {offset}"

    aligned, _ = align_lyrics_to_vocals(parsed, None, auto_shift=False)
    for ln in aligned:
        assert len(ln.words) >= 3
        for w in ln.words:
            assert w.start <= w.end
    print(f"[PASS] LRC parser + intro offset recovery = +{offset:.1f}s + word timestamps")


def test_sections_detection() -> None:
    lines = [
        LyricLine(start=6.0, end=9.0, text="En la ciudad de la furia"),
        LyricLine(start=10.0, end=13.0, text="donde nadie sabe de mi"),
        LyricLine(start=13.5, end=16.5, text="y yo soy parte de todos"),
        # 8s instrumental gap
        LyricLine(start=25.0, end=28.0, text="donde nadie sabe de mi"),
        LyricLine(start=28.5, end=31.5, text="y yo soy parte de todos"),
    ]
    secs = detect_song_sections(lines, duration=40.0)
    kinds = [s.kind for s in secs]
    assert "intro" in kinds
    assert "chorus" in kinds
    assert "instrumental" in kinds
    assert "outro" in kinds
    print(f"[PASS] Sections detected: {[s.label for s in secs]}")


def test_pitch_contour_440hz() -> None:
    sr = 44100
    t = np.linspace(0, 1.5, int(sr * 1.5), endpoint=False, dtype=np.float32)
    tone = 0.4 * np.sin(2 * np.pi * 440.0 * t) + 0.15 * np.sin(2 * np.pi * 880.0 * t)
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "a440.wav"
        sf.write(str(wav), tone, sr)
        pts = extract_vocal_pitch_contour(wav)
        assert len(pts) >= 5
        med_midi = float(np.median([p.midi for p in pts]))
        assert abs(med_midi - 69.0) <= 0.25, f"Expected MIDI 69.0, got {med_midi}"
        print(f"[PASS] Pitch contour 440Hz -> MIDI {med_midi:.2f}")


def test_onnx_cpu_separation() -> None:
    sr = 44100
    dur = 6.0
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)
    voc = 0.25 * np.sin(2 * np.pi * 330.0 * t)
    inst = 0.20 * np.sin(2 * np.pi * 110.0 * t)
    mix = np.stack([voc + inst, voc + inst * 0.8], axis=1).astype(np.float32)
    with tempfile.TemporaryDirectory() as td:
        wav = Path(td) / "mix.wav"
        sf.write(str(wav), mix, sr)
        preview_called = []
        inst_out, voc_out, out_sr = separate_progressive(
            wav,
            mode="cpu_fast",
            preview_seconds=3.0,
            on_preview_ready=lambda arr, voc, s: preview_called.append(arr.shape),
        )
        assert out_sr == sr
        assert inst_out.shape == mix.shape
        assert voc_out.shape == mix.shape
        assert len(preview_called) == 1
        print(f"[PASS] ONNX CPU separation (6s mix) -> inst {inst_out.shape}, preview {preview_called[0]}")


def test_phonetic_dp_and_sanitizer() -> None:
    official = [
        LyricLine(start=51.0, end=57.0, text="La lluvia derramada"),
        LyricLine(start=76.0, end=88.0, text="Y cegó nuestras miradas"),
    ]
    raw_wh = [
        LyricWord(word="La", start=56.2, end=58.19),
        LyricWord(word="suvia", start=58.19, end=59.21),
        LyricWord(word="derramada", start=59.21, end=62.03),
        LyricWord(word="y", start=80.97, end=82.97),
        LyricWord(word="seguo", start=83.02, end=83.95),
        LyricWord(word="nuestras", start=83.95, end=84.59),
        LyricWord(word="miradas", start=84.59, end=86.95),
    ]
    clean = sanitize_whisper_words(raw_wh, None)
    assert clean[0].end - clean[0].start <= 0.45, "Short word pre-roll not clamped"
    aligned = align_official_lines_with_whisper(official, clean)
    assert aligned[0].words[1].word == "lluvia" and abs(aligned[0].words[1].start - 58.19) < 0.05
    assert aligned[1].words[1].word == "cegó" and abs(aligned[1].words[1].start - 83.02) < 0.05
    print("[PASS] Phonetic DP aligner + short-word pre-roll sanitizer")


def test_party_queue_and_ranking() -> None:
    import party_hub

    party, live = party_hub.add_to_queue("song1", "Juan y Sofi", play_now=False)
    assert any(q.singers == "JUAN Y SOFI" for q in party.queue)
    entry_id = party.queue[-1].entry_id
    _, live_call = party_hub.call_entry_to_stage(entry_id)
    assert live_call.tv_mode == "calling"
    party, live_cel = party_hub.record_score_and_celebrate("Juan y Sofi", "Te Para 3", "Soda Stereo", 95, "manual")
    assert live_cel.tv_mode == "celebration"
    assert party.ranking[0].score == 95
    party_hub.delete_ranking_entry(party.ranking[0].id)
    assert party_hub.get_lan_ip()
    print("[PASS] Party queue, stage callout, hybrid ranking & LAN IP")


if __name__ == "__main__":
    test_stft_istft_roundtrip()
    test_lrc_and_intro_offset()
    test_phonetic_dp_and_sanitizer()
    test_sections_detection()
    test_pitch_contour_440hz()
    test_onnx_cpu_separation()
    test_party_queue_and_ranking()
    print("ALL KARAOKE TESTS PASSED")
