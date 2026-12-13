"""Isolated single-threaded PyMuPDF worker subprocess.

MuPDF / PyMuPDF is not safe for concurrent multi-threaded execution inside the
FastAPI sidecar process and can abort on pathological documents.  This module
runs every PyMuPDF viewer and export operation inside a dedicated child process
communicating over a length-prefixed binary pipe:

- Unfrozen (dev ``.venv``): ``[sys.executable, "-m", "app.features.library.resources.pdf_worker"]``
- Frozen (PyInstaller sidecar): ``[sys.executable, "--pdf-worker"]``

All parent calls are serialized under a single lock, guarded by a per-request
watchdog timer that kills a hung worker, and automatically respawn a fresh
worker after idle shutdown, crash, or timeout.
"""
from __future__ import annotations

import atexit
import logging
import os
import subprocess
import sys
import threading
import time  # noqa: F401 - monkeypatch target
from collections.abc import Mapping
from pathlib import Path
from typing import IO, Any, cast

from ....core.config import child_process_environment
from .pdf_worker_base import PdfWorkerError
from .pdf_worker_base import compute_safe_render_scale as compute_safe_render_scale
from .pdf_worker_canonical import _filled_rect_is_empty as _filled_rect_is_empty
from .pdf_worker_canonical import _worker_extract_canonical_pdf, _worker_extract_plain_pages
from .pdf_worker_export import DEFAULT_MAX_EXPORT_PAGES as DEFAULT_MAX_EXPORT_PAGES
from .pdf_worker_export import DEFAULT_MAX_EXPORT_SECONDS as DEFAULT_MAX_EXPORT_SECONDS
from .pdf_worker_export import _worker_export_markdown_pdf
from .pdf_worker_protocol import (
    _read_request_frame,
    _read_response_frame,
    _write_request_frame,
    _write_response_frame,
)
from .pdf_worker_viewer import (
    _worker_viewer_extract_all_pages_text,
    _worker_viewer_extract_page_text,
    _worker_viewer_info,
    _worker_viewer_render_page,
)

logger = logging.getLogger(__name__)

_DEFAULT_IDLE_SHUTDOWN_SECONDS = 120.0

_DEFAULT_REQUEST_TIMEOUT_SECONDS = 30.0

def resolve_pdf_worker_command() -> tuple[list[str], Path | None]:
    """Return ``(argv, cwd)`` compatible with both dev ``.venv`` and frozen PyInstaller builds."""
    if getattr(sys, "frozen", False):
        return [sys.executable, "--pdf-worker"], None
    server_root = Path(__file__).resolve().parents[4]
    return [sys.executable, "-m", "app.features.library.resources.pdf_worker"], server_root

def _dispatch_worker_request(request: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    op = str(request.get("op") or "").strip()
    params = request.get("params")
    param_map: Mapping[str, Any] = params if isinstance(params, Mapping) else {}
    if op == "ping":
        return {"pid": os.getpid()}, b""
    if op == "viewer_info":
        return _worker_viewer_info(param_map)
    if op == "viewer_render_page":
        return _worker_viewer_render_page(param_map)
    if op == "viewer_extract_page_text":
        return _worker_viewer_extract_page_text(param_map)
    if op == "viewer_extract_all_pages_text":
        return _worker_viewer_extract_all_pages_text(param_map)
    if op == "extract_plain_pages":
        return _worker_extract_plain_pages(param_map)
    if op == "extract_canonical_pdf":
        return _worker_extract_canonical_pdf(param_map)
    if op == "export_markdown_pdf":
        return _worker_export_markdown_pdf(param_map)
    raise PdfWorkerError(400, "unknown_pdf_op", f"Unknown PDF worker operation: {op!r}")

def main() -> int:
    """Run the single-threaded PDF worker loop reading length-prefixed requests from stdin."""
    # Preserve raw fd 1 for binary protocol frames and redirect stdout fd 1 to stderr
    # so any accidental print/C-library stdout message never corrupts protocol framing.
    in_stream: IO[bytes] = sys.stdin.buffer
    out_stream: IO[bytes]
    try:
        proto_fd = os.dup(1)
        os.dup2(2, 1)
        out_stream = os.fdopen(proto_fd, "wb", buffering=0)
    except OSError:
        out_stream = sys.stdout.buffer

    try:
        while True:
            try:
                request = _read_request_frame(in_stream)
            except EOFError:
                return 0
            if request is None:
                return 0
            try:
                result, binary = _dispatch_worker_request(request)
                _write_response_frame(out_stream, {"ok": True, "result": result}, binary)
            except PdfWorkerError as exc:
                _write_response_frame(
                    out_stream,
                    {
                        "ok": False,
                        "status_code": exc.status_code,
                        "code": exc.code,
                        "detail": exc.detail,
                    },
                )
            except Exception as exc:  # noqa: BLE001 - worker boundary must never silently drop errors
                _write_response_frame(
                    out_stream,
                    {
                        "ok": False,
                        "status_code": 500,
                        "code": "pdf_worker_error",
                        "detail": str(exc),
                    },
                )
    finally:
        try:
            out_stream.close()
        except OSError:
            pass

class _PdfWorkerClient:
    """Thread-safe serialized client owning a single isolated PyMuPDF worker subprocess."""

    def __init__(self, *, idle_timeout_seconds: float = _DEFAULT_IDLE_SHUTDOWN_SECONDS) -> None:
        self._lock = threading.Lock()
        self._idle_timeout_seconds = max(5.0, float(idle_timeout_seconds))
        self._proc: subprocess.Popen[bytes] | None = None
        self._idle_timer: threading.Timer | None = None

    def _cancel_timer_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _arm_idle_timer_locked(self) -> None:
        self._cancel_timer_locked()
        timer = threading.Timer(self._idle_timeout_seconds, self.shutdown)
        timer.daemon = True
        timer.start()
        self._idle_timer = timer

    @staticmethod
    def _kill_process(proc: subprocess.Popen[bytes] | None) -> None:
        if proc is None:
            return
        if proc.stdin is not None:
            try:
                proc.stdin.close()
            except OSError:
                pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception as term_exc:
                logger.debug("PDF worker terminate did not exit cleanly, escalating to kill: %s", term_exc)
                try:
                    proc.kill()
                    proc.wait(timeout=1.5)
                except Exception as kill_exc:
                    logger.debug("Ignoring PDF worker kill error during cleanup: %s", kill_exc)
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass

    def _reset_process_locked(self) -> None:
        self._cancel_timer_locked()
        proc = self._proc
        self._proc = None
        self._kill_process(proc)

    def _ensure_process_locked(self) -> subprocess.Popen[bytes]:
        if (
            self._proc is not None
            and self._proc.poll() is None
            and self._proc.stdin is not None
            and self._proc.stdout is not None
        ):
            return self._proc

        self._reset_process_locked()
        cmd, cwd = resolve_pdf_worker_command()
        # Strip sidecar tokens and ambient provider/cloud secrets before parsing untrusted PDFs.
        env = child_process_environment()
        if cwd is not None:
            # CPython's Windows venv redirector spawns another process. Start
            # the interpreter directly so terminate/timeout owns the worker,
            # while the launcher hint keeps its venv packages importable.
            base = getattr(sys, "_base_executable", None)
            if os.name == "nt" and base and os.path.normcase(base) != os.path.normcase(sys.executable):
                cmd[0] = base
                env["__PYVENV_LAUNCHER__"] = sys.executable
            existing_pp = env.get("PYTHONPATH", "").strip()
            cwd_str = str(cwd)
            if not existing_pp:
                env["PYTHONPATH"] = cwd_str
            elif cwd_str not in existing_pp.split(os.pathsep):
                env["PYTHONPATH"] = f"{cwd_str}{os.pathsep}{existing_pp}"
        env.setdefault("PYTHONIOENCODING", "utf-8")

        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                cwd=str(cwd) if cwd is not None else None,
                env=env,
            )
        except OSError as exc:
            raise PdfWorkerError(
                503,
                "pdf_worker_spawn_failed",
                f"Failed to start PDF worker process: {exc}",
            ) from exc
        self._proc = proc
        return proc

    def call(
        self,
        op: str,
        params: Mapping[str, Any] | None = None,
        *,
        timeout_seconds: float = _DEFAULT_REQUEST_TIMEOUT_SECONDS,
    ) -> tuple[dict[str, Any], bytes]:
        effective_timeout = max(0.25, float(timeout_seconds))
        header: dict[str, Any] = {}
        binary = b""
        with self._lock:
            self._cancel_timer_locked()
            for attempt in range(2):
                reused_existing = self._proc is not None and self._proc.poll() is None
                proc = self._ensure_process_locked()
                stdin = proc.stdin
                stdout = proc.stdout
                if stdin is None or stdout is None:
                    self._reset_process_locked()
                    raise PdfWorkerError(
                        503,
                        "pdf_worker_unavailable",
                        "PDF worker pipes are unavailable.",
                    )

                timed_out = threading.Event()

                def _on_timeout(
                    target: subprocess.Popen[bytes] = proc,
                    flag: threading.Event = timed_out,
                ) -> None:
                    # Kill ONLY the child OS process from the watchdog thread so the kernel
                    # closes the child's pipe end and cleanly unblocks _read_response_frame
                    # without concurrently closing stdin/stdout file objects across threads.
                    flag.set()
                    try:
                        target.kill()
                    except OSError as kill_exc:
                        logger.debug("Ignoring PDF worker timeout kill error: %s", kill_exc)

                watchdog = threading.Timer(effective_timeout, _on_timeout)
                watchdog.daemon = True
                watchdog.start()
                try:
                    _write_request_frame(stdin, {"op": op, "params": dict(params or {})})
                    header, binary = _read_response_frame(stdout)
                except PdfWorkerError:
                    self._reset_process_locked()
                    raise
                except Exception as exc:
                    self._reset_process_locked()
                    if timed_out.is_set():
                        raise PdfWorkerError(
                            504,
                            "pdf_worker_timeout",
                            f"PDF operation '{op}' exceeded the {effective_timeout:.1f}s timeout.",
                        ) from exc
                    # If an already-running worker died between poll() and pipe I/O (e.g., OOM
                    # kill or OS signal before the kernel reaped it), transparently respawn once.
                    if (
                        reused_existing
                        and attempt == 0
                        and isinstance(exc, (BrokenPipeError, EOFError, OSError))
                    ):
                        continue
                    raise PdfWorkerError(
                        503,
                        "pdf_worker_crashed",
                        f"PDF worker terminated unexpectedly during '{op}': {exc}",
                    ) from exc
                finally:
                    watchdog.cancel()

                if timed_out.is_set():
                    self._reset_process_locked()
                    raise PdfWorkerError(
                        504,
                        "pdf_worker_timeout",
                        f"PDF operation '{op}' exceeded the {effective_timeout:.1f}s timeout.",
                    )
                break

            self._arm_idle_timer_locked()

        if not header.get("ok"):
            raise PdfWorkerError(
                int(header.get("status_code") or 500),
                str(header.get("code") or "pdf_worker_error"),
                str(header.get("detail") or "PDF worker operation failed."),
            )
        result = header.get("result")
        return (cast(dict[str, Any], result) if isinstance(result, dict) else {}), binary

    def live_pid(self) -> int | None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                return int(self._proc.pid)
            return None

    def shutdown(self) -> None:
        with self._lock:
            self._reset_process_locked()

_GLOBAL_PDF_WORKER = _PdfWorkerClient()

def call_pdf_worker(
    op: str,
    params: Mapping[str, Any] | None = None,
    *,
    timeout_seconds: float = _DEFAULT_REQUEST_TIMEOUT_SECONDS,
) -> tuple[dict[str, Any], bytes]:
    """Execute one PyMuPDF operation inside the isolated single-threaded worker subprocess."""
    return _GLOBAL_PDF_WORKER.call(op, params, timeout_seconds=timeout_seconds)

def get_pdf_worker_pid() -> int | None:
    """Return the PID of the currently running isolated PDF worker process, if any."""
    return _GLOBAL_PDF_WORKER.live_pid()

def shutdown_pdf_worker() -> None:
    """Terminate the isolated PDF worker subprocess cleanly."""
    _GLOBAL_PDF_WORKER.shutdown()

atexit.register(shutdown_pdf_worker)

if __name__ == "__main__":
    raise SystemExit(main())
