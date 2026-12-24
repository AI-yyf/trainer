"""OS-native secret storage for standalone mode (macOS Keychain / Linux Secret Service / Windows DPAPI).

Keeps standalone API keys out of plaintext ``~/.trainer/browser/provider.json``
without adding any third-party native dependencies.
"""

from __future__ import annotations

import base64
import ctypes
import os
import shutil
import subprocess
import sys
from pathlib import Path

SERVICE_NAME = "trainer.standalone.provider"
DEFAULT_ACCOUNT = "default"


def _default_browser_home() -> Path:
    configured = os.getenv("TRAINER_HOME_DIR", "").strip() or os.getenv("TRAINER_FILE_STORE_ROOT", "").strip()
    base = Path(configured).expanduser().resolve(strict=False) if configured else (Path.home() / ".trainer")
    return base / "browser"


def _dpapi_path(home: Path | None = None) -> Path:
    root = home if home is not None else _default_browser_home()
    return root / "provider.key.dpapi"


def _dpapi_protect(secret: str) -> bytes | None:
    if os.name != "nt":
        return None
    crypt32 = getattr(getattr(ctypes, "windll", None), "crypt32", None)
    kernel32 = getattr(getattr(ctypes, "windll", None), "kernel32", None)
    if crypt32 is None or kernel32 is None:
        return None

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    raw = secret.encode("utf-8")
    buf = (ctypes.c_ubyte * len(raw))(*raw)
    in_blob = _DATA_BLOB(len(raw), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptProtectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
        return None
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(cipher: bytes) -> str | None:
    if os.name != "nt" or not cipher:
        return None
    crypt32 = getattr(getattr(ctypes, "windll", None), "crypt32", None)
    kernel32 = getattr(getattr(ctypes, "windll", None), "kernel32", None)
    if crypt32 is None or kernel32 is None:
        return None

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    buf = (ctypes.c_ubyte * len(cipher))(*cipher)
    in_blob = _DATA_BLOB(len(cipher), buf)
    out_blob = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)):
        return None
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData).decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        return None
    finally:
        kernel32.LocalFree(out_blob.pbData)


def store_standalone_api_key(
    secret: str,
    *,
    account: str = DEFAULT_ACCOUNT,
    home: Path | None = None,
) -> bool:
    """Persist ``secret`` in the host OS credential vault; returns True on success."""
    cleaned = str(secret or "").strip()
    if not cleaned:
        return False
    if sys.platform == "darwin":
        if "\r" in cleaned or "\n" in cleaned:
            return False
        if not (Path.home() / "Library" / "Keychains").is_dir():
            return False
        sec = shutil.which("security") or "/usr/bin/security"
        if not os.path.exists(sec):
            return False
        esc_s = SERVICE_NAME.replace("\\", "\\\\").replace('"', '\\"')
        esc_a = account.replace("\\", "\\\\").replace('"', '\\"')
        esc_k = cleaned.replace("\\", "\\\\").replace('"', '\\"')
        res = subprocess.run(
            [sec, "-i"],
            input=f'add-generic-password -U -s "{esc_s}" -a "{esc_a}" -w "{esc_k}"\n',
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return res.returncode == 0 and load_standalone_api_key(account=account, home=home) == cleaned
    if os.name == "nt":
        import tempfile

        encrypted = _dpapi_protect(cleaned)
        if not encrypted:
            return False
        target = _dpapi_path(home)
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(dir=target.parent, prefix=".provider-key-", suffix=".tmp")
        temp_path = Path(temp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(base64.b64encode(encrypted).decode("ascii"))
            os.replace(temp_path, target)
        finally:
            temp_path.unlink(missing_ok=True)
        return True
    secret_tool = shutil.which("secret-tool")
    if secret_tool:
        res = subprocess.run(
            [secret_tool, "store", "--label=Trainer Standalone Provider", "service", SERVICE_NAME, "account", account],
            input=cleaned,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return res.returncode == 0
    return False


def load_standalone_api_key(
    *,
    account: str = DEFAULT_ACCOUNT,
    home: Path | None = None,
) -> str:
    """Load the standalone API key from the host OS credential vault, or ``""``."""
    if sys.platform == "darwin":
        if not (Path.home() / "Library" / "Keychains").is_dir():
            return ""
        sec = shutil.which("security") or "/usr/bin/security"
        if not os.path.exists(sec):
            return ""
        res = subprocess.run(
            [sec, "find-generic-password", "-s", SERVICE_NAME, "-a", account, "-w"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return res.stdout.strip() if res.returncode == 0 else ""
    if os.name == "nt":
        target = _dpapi_path(home)
        if not target.is_file():
            return ""
        try:
            raw = base64.b64decode(target.read_text(encoding="ascii").strip())
        except (OSError, ValueError):
            return ""
        return _dpapi_unprotect(raw) or ""
    secret_tool = shutil.which("secret-tool")
    if secret_tool:
        res = subprocess.run(
            [secret_tool, "lookup", "service", SERVICE_NAME, "account", account],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        return res.stdout.strip() if res.returncode == 0 else ""
    return ""
