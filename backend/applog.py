"""
App-wide logging for LYNX Karaoke.

Writes to <logs>/backend.log (rotating, ~1 MB x 3). <logs> is the sibling of the data folder:
installed app -> %LOCALAPPDATA%\\LYNX_Karaoke\\logs (same place as the launcher's launch.log),
dev checkout -> backend/logs. Python opens the file with shared access, so the app itself and
the diagnostics tool can read it while the server is running.
"""

import logging
import os
import platform
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

from storage import DATA_DIR

LOG_DIR = DATA_DIR.parent / "logs"
BACKEND_LOG = LOG_DIR / "backend.log"
LAUNCH_LOG = LOG_DIR / "launch.log"
BACKEND_ERR_LOG = LOG_DIR / "backend.err.log"

_configured = False


def setup_logging() -> logging.Logger:
    global _configured
    logger = logging.getLogger("lynx")
    if _configured:
        return logger
    _configured = True
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        handler: logging.Handler = RotatingFileHandler(BACKEND_LOG, maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    except OSError:
        handler = logging.StreamHandler(sys.stderr)
    fmt = logging.Formatter("[%(asctime)s] %(levelname)s %(name)s: %(message)s", "%Y-%m-%d %H:%M:%S")
    handler.setFormatter(fmt)

    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    # uvicorn: keep startup/errors, drop one line per HTTP request (health polls would flood the log)
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    # uvicorn's own config stops "uvicorn" from propagating to root; "uvicorn.error" propagates to it
    logging.getLogger("uvicorn").addHandler(handler)

    def _excepthook(exc_type, exc, tb):
        logging.getLogger("lynx").critical("Error no controlado", exc_info=(exc_type, exc, tb))
        sys.__excepthook__(exc_type, exc, tb)

    sys.excepthook = _excepthook
    logger.info(
        "Python %s en %s | datos: %s | pid %s",
        platform.python_version(),
        platform.platform(),
        DATA_DIR,
        os.getpid(),
    )
    return logger


def tail(path: Path, lines: int = 200) -> list[str]:
    """Last `lines` lines of a text log (tolerant to encoding and to files in use)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 256_000))
            data = f.read()
    except OSError:
        return []
    for enc in ("utf-8-sig", "utf-8", "cp1252"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = data.decode("utf-8", errors="replace")
    return text.splitlines()[-lines:]
