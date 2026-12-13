import json
import os
import threading
import urllib.request
from pathlib import Path
from typing import Any

from storage import DATA_DIR, MODELS_CACHE_DIR, get_settings, save_settings

CUSTOM_MODELS_FILE = DATA_DIR / "custom_models.json"
_LOCK = threading.RLock()
_DL_STATE: dict[str, Any] = {
    "model_id": None,
    "state": "idle",
    "progress": 0,
    "message": "",
    "error": None,
}

BUILTIN_MODELS: list[dict[str, Any]] = [
    {
        "id": "whisper:tiny",
        "kind": "whisper",
        "name": "Whisper Tiny (INT8 CPU)",
        "size_mb": 45,
        "description": "Ultra rápido para PCs muy básicas (~45 MB).",
        "model_key": "tiny",
    },
    {
        "id": "whisper:base",
        "kind": "whisper",
        "name": "Whisper Base (INT8 CPU)",
        "size_mb": 75,
        "description": "Rápido y liviano (~75 MB).",
        "model_key": "base",
    },
    {
        "id": "whisper:small",
        "kind": "whisper",
        "name": "Whisper Small (INT8 CPU)",
        "size_mb": 250,
        "description": "Equilibrado por defecto (~250 MB).",
        "model_key": "small",
    },
    {
        "id": "whisper:medium",
        "kind": "whisper",
        "name": "Whisper Medium (INT8 CPU)",
        "size_mb": 780,
        "description": "Alta precisión en español/inglés cantado (~780 MB).",
        "model_key": "medium",
    },
    {
        "id": "whisper:large-v3-turbo",
        "kind": "whisper",
        "name": "Whisper Large-v3-Turbo (INT8 CPU)",
        "size_mb": 850,
        "description": "Máxima precisión local (~850 MB, requiere buen CPU).",
        "model_key": "large-v3-turbo",
    },
    {
        "id": "mdx:cpu_fast",
        "kind": "mdx",
        "name": "MDX-Net Fast (1_9703)",
        "size_mb": 28,
        "description": "Separación de voz rápida para CPU (28 MB).",
        "filename": "UVR_MDXNET_1_9703.onnx",
        "url": "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR_MDXNET_1_9703.onnx",
    },
    {
        "id": "mdx:cpu_hq",
        "kind": "mdx",
        "name": "MDX-Net Karaoke HQ (KARA_2)",
        "size_mb": 50,
        "description": "Mayor calidad instrumental para karaoke (50 MB).",
        "filename": "UVR_MDXNET_KARA_2.onnx",
        "url": "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR_MDXNET_KARA_2.onnx",
    },
]


def _load_custom_models() -> list[dict[str, Any]]:
    if not CUSTOM_MODELS_FILE.exists():
        return []
    try:
        return json.loads(CUSTOM_MODELS_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []


def _save_custom_models(items: list[dict[str, Any]]) -> None:
    CUSTOM_MODELS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = CUSTOM_MODELS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(items, indent=2), encoding="utf-8")
    os.replace(tmp, CUSTOM_MODELS_FILE)


def _is_whisper_installed(model_key: str) -> bool:
    hf_cache = Path.home() / ".cache" / "huggingface" / "hub"
    if not hf_cache.exists():
        return False
    slug = model_key.replace("/", "--").lower()
    for d in hf_cache.iterdir():
        if d.is_dir() and slug in d.name.lower():
            return any((d / "snapshots").rglob("model.bin")) if (d / "snapshots").exists() else True
    return False


def _is_mdx_installed(filename: str) -> bool:
    p = MODELS_CACHE_DIR / filename
    return p.exists() and p.stat().st_size > 1_000_000


def list_all_models() -> list[dict[str, Any]]:
    settings = get_settings()
    all_items = BUILTIN_MODELS + _load_custom_models()
    out: list[dict[str, Any]] = []
    for m in all_items:
        item = dict(m)
        if item["kind"] == "whisper":
            item["installed"] = _is_whisper_installed(item["model_key"])
            item["active"] = settings.whisper_model == item["model_key"]
        else:
            item["installed"] = _is_mdx_installed(item["filename"])
            item["active"] = (
                (item["id"] == "mdx:cpu_fast" and settings.separation_mode == "cpu_fast")
                or (item["id"] == "mdx:cpu_hq" and settings.separation_mode == "cpu_hq")
            )
        out.append(item)
    return out


def add_custom_model(name: str, kind: str, model_key_or_url: str) -> dict[str, Any]:
    with _LOCK:
        items = _load_custom_models()
        if kind == "whisper":
            entry = {
                "id": f"whisper:{model_key_or_url.strip()}",
                "kind": "whisper",
                "name": name.strip() or model_key_or_url.strip(),
                "size_mb": 0,
                "description": "Modelo Whisper personalizado (HuggingFace / CTranslate2).",
                "model_key": model_key_or_url.strip(),
                "custom": True,
            }
        else:
            url = model_key_or_url.strip()
            fname = url.split("/")[-1].split("?")[0] or "custom_mdx.onnx"
            if not fname.lower().endswith(".onnx"):
                fname += ".onnx"
            entry = {
                "id": f"mdx:custom:{fname}",
                "kind": "mdx",
                "name": name.strip() or fname,
                "size_mb": 0,
                "description": "Modelo ONNX personalizado.",
                "filename": fname,
                "url": url,
                "custom": True,
            }
        items = [x for x in items if x["id"] != entry["id"]]
        items.append(entry)
        _save_custom_models(items)
        return entry


def get_download_status() -> dict[str, Any]:
    with _LOCK:
        return dict(_DL_STATE)


def _download_worker(model: dict[str, Any]) -> None:
    mid = model["id"]
    try:
        with _LOCK:
            _DL_STATE.update(model_id=mid, state="downloading", progress=10, message=f"Descargando {model['name']}...", error=None)

        if model["kind"] == "whisper":
            from faster_whisper import WhisperModel

            cpu_threads = max(1, (os.cpu_count() or 4) - 1)
            WhisperModel(model["model_key"], device="cpu", compute_type="int8", cpu_threads=cpu_threads)
        else:
            MODELS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            dst = MODELS_CACHE_DIR / model["filename"]
            tmp = dst.with_suffix(".onnx.part")
            req = urllib.request.Request(model["url"], headers={"User-Agent": "LYNX-Karaoke/1.0"})
            with urllib.request.urlopen(req, timeout=180) as resp, open(tmp, "wb") as f:
                total = int(resp.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = resp.read(1024 * 256)
                    if not chunk:
                        break
                    f.write(chunk)
                    done += len(chunk)
                    if total > 0:
                        pct = min(98, max(10, int((done / total) * 98)))
                        with _LOCK:
                            _DL_STATE.update(progress=pct, message=f"Descargando {model['name']} ({pct}%)...")
            os.replace(tmp, dst)

        with _LOCK:
            _DL_STATE.update(state="done", progress=100, message=f"{model['name']} instalado")
    except Exception as exc:
        with _LOCK:
            _DL_STATE.update(state="error", progress=0, message="Error descargando modelo", error=str(exc))


def start_model_download(model_id: str) -> dict[str, Any]:
    with _LOCK:
        if _DL_STATE["state"] == "downloading":
            return dict(_DL_STATE)
    target = next((m for m in list_all_models() if m["id"] == model_id), None)
    if not target:
        return {"model_id": model_id, "state": "error", "progress": 0, "message": "Modelo no encontrado", "error": "not_found"}
    t = threading.Thread(target=_download_worker, args=(target,), daemon=True)
    t.start()
    return {"model_id": model_id, "state": "downloading", "progress": 5, "message": "Iniciando descarga...", "error": None}


def activate_model(model_id: str) -> dict[str, Any]:
    target = next((m for m in list_all_models() if m["id"] == model_id), None)
    if not target:
        return {"ok": False}
    settings = get_settings()
    if target["kind"] == "whisper":
        settings.whisper_model = target["model_key"]
    elif target["id"] == "mdx:cpu_fast":
        settings.separation_mode = "cpu_fast"
    elif target["id"] == "mdx:cpu_hq":
        settings.separation_mode = "cpu_hq"
    save_settings(settings)
    return {"ok": True, "settings": settings.model_dump()}
