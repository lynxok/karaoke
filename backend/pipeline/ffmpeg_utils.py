import os
import shutil
import subprocess
from pathlib import Path


def ensure_ffmpeg_in_path() -> str:
    """Resolve real ffmpeg.exe (avoiding broken WinGet Links) and prepend to PATH."""
    found = shutil.which("ffmpeg")
    if found and "WinGet\\Links" not in found:
        return found

    local_app = os.environ.get("LOCALAPPDATA", "")
    candidates: list[Path] = [
        Path(__file__).resolve().parent.parent.parent / "bin" / "ffmpeg.exe",
    ]
    if local_app:
        winget_pkgs = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
        if winget_pkgs.exists():
            candidates.extend(winget_pkgs.rglob("ffmpeg.exe"))
    candidates.extend([
        Path(r"C:\ffmpeg\bin\ffmpeg.exe"),
        Path(r"C:\Program Files\ffmpeg\bin\ffmpeg.exe"),
    ])

    for cand in candidates:
        if cand.is_file():
            bin_dir = str(cand.parent)
            if bin_dir not in os.environ.get("PATH", ""):
                os.environ["PATH"] = bin_dir + os.pathsep + os.environ.get("PATH", "")
            return str(cand)

    return found or "ffmpeg"


_FFMPEG_BIN = ensure_ffmpeg_in_path()


def run_ffmpeg(args: list[str]) -> None:
    proc = subprocess.run(
        [_FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error", *args],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg error: {proc.stderr.strip()}")


def convert_to_wav_44k_stereo(src: Path, dst_wav: Path) -> None:
    run_ffmpeg(["-i", str(src), "-ar", "44100", "-ac", "2", "-f", "wav", str(dst_wav)])


def encode_mp3(src_wav: Path, dst_mp3: Path, bitrate: str = "192k") -> None:
    run_ffmpeg(["-i", str(src_wav), "-c:a", "libmp3lame", "-b:a", bitrate, str(dst_mp3)])


def slice_wav(src_wav: Path, dst_wav: Path, max_seconds: float) -> None:
    run_ffmpeg(["-i", str(src_wav), "-t", f"{max_seconds:.2f}", "-c", "copy", str(dst_wav)])


def strip_video_audio(src_video: Path, dst_video: Path) -> None:
    run_ffmpeg(["-i", str(src_video), "-an", "-c:v", "copy", str(dst_video)])
