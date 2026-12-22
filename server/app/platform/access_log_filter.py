"""Rate-limited ``uvicorn.access`` filter for retired legacy browser routes."""

from __future__ import annotations

import logging
import re
import time
from threading import Lock

_RETIRED_PATH_RE = re.compile(
    r"\"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/browser/(?:relay|status|events|chat)[^\s?]*)",
)
_STATUS_RE = re.compile(r"\b(401|404)\b")
_SUMMARY_INTERVAL_SECONDS = 600.0


class RetiredRouteAccessLogFilter(logging.Filter):
    """Suppress repeated 401/404 access lines for retired browser endpoints.

    Emits at most one INFO summary per retired path per 10 minutes so stale
    unreloaded browser extensions cannot flood VS Code logs while remaining
    observable. Never changes any HTTP response status code.
    """

    def __init__(self, *, interval_seconds: float = _SUMMARY_INTERVAL_SECONDS) -> None:
        super().__init__()
        self._interval = interval_seconds
        self._lock = Lock()
        self._suppressed: dict[str, int] = {}
        self._last_logged: dict[str, float] = {}
        self._summary_logger = logging.getLogger("trainer.access_filter")

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            return True
        path_match = _RETIRED_PATH_RE.search(message)
        if path_match is None or _STATUS_RE.search(message) is None:
            return True
        retired_path = path_match.group(1)
        now = time.monotonic()
        emit_count: int | None = None
        with self._lock:
            count = self._suppressed.get(retired_path, 0) + 1
            last = self._last_logged.get(retired_path)
            if last is None or now - last >= self._interval:
                self._last_logged[retired_path] = now
                self._suppressed[retired_path] = 0
                emit_count = count
            else:
                self._suppressed[retired_path] = count
        if emit_count is not None:
            self._summary_logger.info(
                "Retired legacy endpoint %s received unauthorized/missing request(s) "
                "(suppressed %d total in window; reload the browser extension).",
                retired_path,
                emit_count,
            )
        return False


_installed = False
_install_lock = Lock()


def install_retired_route_access_log_filter() -> None:
    """Attach the retired-route access filter to ``uvicorn.access`` once."""
    global _installed
    with _install_lock:
        if _installed:
            return
        uvicorn_access = logging.getLogger("uvicorn.access")
        if not any(isinstance(f, RetiredRouteAccessLogFilter) for f in uvicorn_access.filters):
            uvicorn_access.addFilter(RetiredRouteAccessLogFilter())
        _installed = True
