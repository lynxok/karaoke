import hashlib
import json
import os
import urllib.request
from pathlib import Path
from typing import Callable

import numpy as np
import onnxruntime as ort
import scipy.signal as sig
import soundfile as sf

from storage import MODELS_CACHE_DIR

MODEL_URLS = {
    "cpu_fast": (
        "UVR_MDXNET_1_9703.onnx",
        "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR_MDXNET_1_9703.onnx",
    ),
    "cpu_hq": (
        "UVR_MDXNET_KARA_2.onnx",
        "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR_MDXNET_KARA_2.onnx",
    ),
}

MODEL_DATA_URL = "https://raw.githubusercontent.com/TRvlvr/application_data/main/mdx_model_data/model_data_new.json"

FALLBACK_PARAMS = {
    "UVR_MDXNET_1_9703.onnx": {
        "mdx_n_fft_scale_set": 6144,
        "mdx_dim_f_set": 2048,
        "mdx_dim_t_set": 8,
        "compensate": 1.035,
        "primary_stem": "Vocals",
    },
    "UVR_MDXNET_KARA_2.onnx": {
        "mdx_n_fft_scale_set": 6144,
        "mdx_dim_f_set": 3072,
        "mdx_dim_t_set": 8,
        "compensate": 1.035,
        "primary_stem": "Instrumental",
    },
}

_SESSION_CACHE: dict[str, tuple[ort.InferenceSession, dict]] = {}


def _download_file(url: str, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "LYNX-Karaoke/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(tmp, "wb") as f:
        while True:
            chunk = resp.read(1024 * 256)
            if not chunk:
                break
            f.write(chunk)
    os.replace(tmp, dst)


def _md5_file(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _load_model_metadata(model_path: Path, filename: str) -> dict:
    meta_file = MODELS_CACHE_DIR / "model_data_new.json"
    if not meta_file.exists():
        try:
            _download_file(MODEL_DATA_URL, meta_file)
        except Exception:
            pass

    if meta_file.exists():
        try:
            data = json.loads(meta_file.read_text(encoding="utf-8"))
            file_hash = _md5_file(model_path)
            if file_hash in data:
                return data[file_hash]
        except Exception:
            pass

    return FALLBACK_PARAMS.get(
        filename,
        {
            "mdx_n_fft_scale_set": 6144,
            "mdx_dim_f_set": 2048,
            "mdx_dim_t_set": 8,
            "compensate": 1.035,
            "primary_stem": "Vocals",
        },
    )


def get_onnx_session(mode: str = "cpu_fast") -> tuple[ort.InferenceSession, dict]:
    if mode not in MODEL_URLS:
        mode = "cpu_fast"
    filename, url = MODEL_URLS[mode]
    if filename in _SESSION_CACHE:
        return _SESSION_CACHE[filename]

    MODELS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    model_path = MODELS_CACHE_DIR / filename
    if not model_path.exists() or model_path.stat().st_size < 1_000_000:
        _download_file(url, model_path)

    params = _load_model_metadata(model_path, filename)

    opts = ort.SessionOptions()
    cpu_cnt = os.cpu_count() or 4
    opts.intra_op_num_threads = max(1, cpu_cnt - 1)
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

    sess = ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])

    # Validate dim_f / dim_t against actual ONNX input tensor shape [1, 4, dim_f, dim_t]
    inp_shape = sess.get_inputs()[0].shape
    if isinstance(inp_shape, (list, tuple)) and len(inp_shape) == 4:
        if isinstance(inp_shape[2], int):
            params["dim_f"] = inp_shape[2]
        if isinstance(inp_shape[3], int):
            params["dim_t"] = inp_shape[3]

    params.setdefault("dim_f", int(params.get("mdx_dim_f_set", 2048)))
    params.setdefault("dim_t", int(2 ** int(params.get("mdx_dim_t_set", 8))))
    params.setdefault("n_fft", int(params.get("mdx_n_fft_scale_set", 6144)))
    params.setdefault("compensate", float(params.get("compensate", 1.035)))
    params.setdefault("primary_stem", str(params.get("primary_stem", "Vocals")))

    _SESSION_CACHE[filename] = (sess, params)
    return sess, params


def is_onnx_ready(mode: str = "cpu_fast") -> bool:
    filename, _ = MODEL_URLS.get(mode, MODEL_URLS["cpu_fast"])
    p = MODELS_CACHE_DIR / filename
    return p.exists() and p.stat().st_size > 1_000_000


def _stft_numpy(chunk: np.ndarray, n_fft: int, hop: int, win: np.ndarray) -> np.ndarray:
    trim = n_fft // 2
    padded = np.pad(chunk, ((0, 0), (trim, trim)), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, n_fft, axis=-1)[:, ::hop, :]
    spec = np.fft.rfft(frames * win, axis=-1).transpose(0, 2, 1)
    return spec


def _istft_numpy(spec: np.ndarray, n_fft: int, hop: int, win: np.ndarray, target_len: int) -> np.ndarray:
    trim = n_fft // 2
    _, rec = sig.istft(
        spec / win.sum(),
        fs=1.0,
        window=win,
        nperseg=n_fft,
        noverlap=n_fft - hop,
        nfft=n_fft,
        boundary=None,
        input_onesided=True,
    )
    return rec[:, trim : trim + target_len].astype(np.float32)


def separate_progressive(
    wav_path: Path,
    mode: str = "cpu_fast",
    preview_seconds: float = 35.0,
    on_preview_ready: Callable[[np.ndarray, np.ndarray, int], None] | None = None,
    on_progress: Callable[[int, int], None] | None = None,
) -> tuple[np.ndarray, np.ndarray, int]:
    """
    Separate stereo WAV into (instrumental, vocals, sr) using pure NumPy/SciPy + ONNXRuntime CPU.
    Emits `on_preview_ready(preview_instrumental, sr)` as soon as the first `preview_seconds` are done.
    """
    mix, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    mix = mix.T  # [2, N]
    if mix.shape[0] == 1:
        mix = np.repeat(mix, 2, axis=0)
    elif mix.shape[0] > 2:
        mix = mix[:2]

    n_samples = mix.shape[1]
    sess, params = get_onnx_session(mode)
    input_name = sess.get_inputs()[0].name

    n_fft = int(params["n_fft"])
    dim_f = int(params["dim_f"])
    dim_t = int(params["dim_t"])
    compensate = float(params["compensate"])
    primary_stem = str(params["primary_stem"])

    hop = 1024
    chunk_size = hop * (dim_t - 1)
    trim = n_fft // 2
    gen_size = chunk_size - 2 * trim
    if gen_size <= 0:
        gen_size = chunk_size // 2
        trim = (chunk_size - gen_size) // 2

    win = sig.windows.hann(n_fft, sym=False).astype(np.float32)
    n_bins = n_fft // 2 + 1

    pad = gen_size - (n_samples % gen_size)
    mix_padded = np.concatenate(
        [
            np.zeros((2, trim), dtype=np.float32),
            mix,
            np.zeros((2, pad + trim), dtype=np.float32),
        ],
        axis=1,
    )

    total_chunks = (mix_padded.shape[1] - 2 * trim) // gen_size
    preview_samples = int(preview_seconds * sr)
    preview_chunks_needed = max(1, min(total_chunks, (preview_samples + gen_size - 1) // gen_size))
    preview_emitted = False

    out_chunks: list[np.ndarray] = []

    for idx in range(total_chunks):
        start = idx * gen_size
        chunk = mix_padded[:, start : start + chunk_size]
        if chunk.shape[1] < chunk_size:
            chunk = np.pad(chunk, ((0, 0), (0, chunk_size - chunk.shape[1])))

        spec = _stft_numpy(chunk, n_fft, hop, win)  # [2, n_bins, dim_t]
        spec_crop = spec[:, :dim_f, :dim_t]

        tensor_in = np.stack(
            [
                spec_crop[0].real,
                spec_crop[0].imag,
                spec_crop[1].real,
                spec_crop[1].imag,
            ],
            axis=0,
        )[None].astype(np.float32)

        pred_out = sess.run(None, {input_name: tensor_in})[0][0]  # [4, dim_f, dim_t]

        spec_rec = np.zeros((2, n_bins, dim_t), dtype=np.complex64)
        spec_rec[0, :dim_f, :] = pred_out[0] + 1j * pred_out[1]
        spec_rec[1, :dim_f, :] = pred_out[2] + 1j * pred_out[3]

        wave_rec = _istft_numpy(spec_rec, n_fft, hop, win, chunk_size)
        valid = wave_rec[:, trim : trim + gen_size] * compensate
        out_chunks.append(valid)

        if on_progress:
            on_progress(idx + 1, total_chunks)

        if not preview_emitted and (idx + 1) >= preview_chunks_needed and on_preview_ready is not None:
            preview_emitted = True
            prev_pred = np.concatenate(out_chunks, axis=1)[:, : min(n_samples, preview_samples)]
            prev_mix = mix[:, : prev_pred.shape[1]]
            if primary_stem.lower() == "vocals":
                prev_voc = prev_pred
                prev_inst = prev_mix - prev_pred
            else:
                prev_inst = prev_pred
                prev_voc = prev_mix - prev_pred
            for arr in (prev_inst, prev_voc):
                peak = float(np.max(np.abs(arr))) if arr.size else 0.0
                if peak > 0.98:
                    arr *= 0.98 / peak
            on_preview_ready(prev_inst.T, prev_voc.T, sr)

    pred_full = np.concatenate(out_chunks, axis=1)[:, :n_samples]
    if primary_stem.lower() == "vocals":
        vocals = pred_full
        instrumental = mix - vocals
    else:
        instrumental = pred_full
        vocals = mix - instrumental

    for arr in (instrumental, vocals):
        peak = float(np.max(np.abs(arr))) if arr.size else 0.0
        if peak > 0.98:
            arr *= 0.98 / peak

    return instrumental.T, vocals.T, sr
