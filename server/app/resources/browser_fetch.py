"""2-channel cookie-inheriting browser fetch & search engine for Trainer.

Channel A — Live Chrome Extension Relay (``BrowserRelayHub``):
    Long-poll relay hub that dispatches read-only page/search extraction tasks
    to the paired Trainer Capture browser extension, inheriting the user's real
    browser cookies and active proxy settings without ever injecting credentials
    into sidecar memory.

Channel B — Standalone Chromium/Edge via CDP (``websockets.sync.client``):
    Mode B1: Direct CDP attach to ``TRAINER_BROWSER_CDP_URL`` or a live
             loopback ``http://127.0.0.1:9222/json/version`` session.
    Mode B2: Managed persistent ``--headless=new`` Chrome/Edge instance using
             ``~/.trainer/browser-profile`` (inherits OS system proxy natively
             and persists cookies across runs, with idle auto-shutdown and
             ``atexit`` cleanup so zero zombie browser processes leak).

Security & honesty invariants:
- Rejects non-public HTTP(S) URLs (localhost, ``*.local``, ``*.internal``,
  literal private/loopback/link-local/Fake-IP addresses) before touching any
  browser channel.
- Never clicks through, waits out, or bypasses CAPTCHAs or anti-bot challenges;
  honestly reports ``auth_gate`` (``"captcha_required"`` / ``"login_required"``).
"""

from __future__ import annotations

import asyncio
import atexit
import base64
import http.client
import json
import logging
import os
import platform
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse
from collections import deque
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from ..network_fetch import (
    ControlledFetchError,
    validate_public_http_target,
    validate_public_http_url,
)
from .browser_cookies import (
    StoredCookie,
    get_cookie_vault,
    redact_sensitive_text,
    redact_url_secrets,
    wrap_untrusted_web_page_context,
)

logger = logging.getLogger(__name__)

BrowserVia = Literal["chrome_relay", "chrome_cdp", "headless_chrome", "none"]
RelayTaskKind = Literal["fetch", "search"]

_MAX_EXTRACTED_TEXT_CHARS = 40_000
_MAX_EXTRACTED_LINKS = 25
_MAX_RELAY_PENDING_TASKS = 32
_DEFAULT_RELAY_STALE_SECONDS = 45.0
_DEFAULT_IDLE_SHUTDOWN_SECONDS = 300.0
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})

_SEARCH_ENGINE_INTERNAL_HOSTS = frozenset(
    {
        "duckduckgo.com",
        "html.duckduckgo.com",
        "lite.duckduckgo.com",
        "bing.com",
        "www.bing.com",
        "go.microsoft.com",
        "privacy.microsoft.com",
        "support.microsoft.com",
        "accounts.google.com",
        "policies.google.com",
        "support.google.com",
        "search.brave.com",
    }
)

_DOM_EXTRACTOR_JS = r"""(() => {
  const MAX_TEXT = 40000;
  const MAX_LINKS = 25;
  const finalUrl = String(window.location.href || '');
  if (!/^https?:\/\//i.test(finalUrl)) {
    return {
      final_url: finalUrl,
      title: '',
      text: '',
      links: [],
      auth_gate: '',
    };
  }
  const title = String(document.title || '').trim();

  const cleanText = (raw) =>
    String(raw || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  const bodyText = cleanText(document.body ? document.body.innerText : '');
  const mainEl =
    document.querySelector('article') ||
    document.querySelector('main') ||
    document.querySelector('[role="main"]');
  const mainText = mainEl ? cleanText(mainEl.innerText) : '';
  const text = (mainText.length >= 200 ? mainText : bodyText).slice(0, MAX_TEXT);

  let authGate = '';
  const captchaNode = document.querySelector(
    'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],' +
      '.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-form,#cf-challenge-running,' +
      'form[action*="captcha"]'
  );
  const sampleLower = (title + '\n' + bodyText.slice(0, 2200)).toLowerCase();
  const captchaTextMatch =
    bodyText.length < 3000 &&
    /(verify you are human|are you a robot|unusual traffic|complete the security check|just a moment\.\.\.|checking your browser|human verification|please solve the captcha|\bcaptcha\b)/i.test(
      sampleLower
    );
  if (captchaNode || captchaTextMatch) {
    authGate = 'captcha_required';
  } else {
    let pathname = '';
    try {
      pathname = new URL(finalUrl).pathname.toLowerCase();
    } catch (_err) {
      pathname = '';
    }
    const loginPath = /\/(login|signin|sign-in|log-in|accounts\/login|auth\/login|session\/new)(\b|\/|$)/i.test(
      pathname
    );
    const hasPassword = Boolean(document.querySelector('input[type="password"]'));
    if (loginPath || (hasPassword && text.length < 800)) {
      authGate = 'login_required';
    }
  }

  const links = [];
  const seenUrls = new Set();
  const pushLink = (rawHref, rawTitle, rawSnippet) => {
    if (links.length >= MAX_LINKS) return;
    let href = String(rawHref || '').trim();
    if (!href) return;
    try {
      const parsed = new URL(href, finalUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      href = parsed.href;
    } catch (_err) {
      return;
    }
    if (seenUrls.has(href)) return;
    const linkTitle = String(rawTitle || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (linkTitle.length < 3) return;
    const snippet = String(rawSnippet || '').replace(/\s+/g, ' ').trim().slice(0, 320);
    seenUrls.add(href);
    links.push({ title: linkTitle, url: href, snippet });
  };

  // Prefer structured search-result containers when present.
  const structuredCards = document.querySelectorAll(
    'article[data-testid="result"], div.result, li.b_algo, div.g, div.snippet[data-type="web"]'
  );
  for (const card of structuredCards) {
    if (links.length >= MAX_LINKS) break;
    const anchor =
      card.querySelector('h2 a[href], h3 a[href], a[data-testid="result-title-a"][href], a.result__a[href], a.result-link[href], a[href]');
    if (!anchor) continue;
    const snippetEl =
      card.querySelector('[data-result="snippet"], .result__snippet, .b_caption p, .VwiC3b, .snippet-description, p');
    pushLink(
      anchor.getAttribute('href') || anchor.href,
      anchor.innerText || anchor.textContent || anchor.getAttribute('title') || '',
      snippetEl ? snippetEl.innerText || snippetEl.textContent || '' : ''
    );
  }

  if (links.length < MAX_LINKS) {
    const scope = mainEl || document.body;
    if (scope) {
      for (const anchor of scope.querySelectorAll('a[href]')) {
        if (links.length >= MAX_LINKS) break;
        const linkText = anchor.innerText || anchor.textContent || '';
        const parentText =
          anchor.parentElement && anchor.parentElement.innerText
            ? anchor.parentElement.innerText
            : '';
        const snippet =
          parentText && parentText !== linkText
            ? parentText.replace(linkText, '').trim()
            : '';
        pushLink(anchor.getAttribute('href') || anchor.href, linkText, snippet);
      }
    }
  }

  return {
    final_url: finalUrl,
    title,
    text,
    links,
    auth_gate: authGate,
  };
})()"""


def auth_gate_hint(auth_gate: str) -> str:
    """Return a clear, honest user hint when a page is behind login or CAPTCHA."""
    gate = str(auth_gate or "").strip().lower()
    if gate == "captcha_required":
        return (
            "This page presented a human-verification (CAPTCHA) challenge. "
            "Trainer does not bypass CAPTCHAs — please complete verification in your own browser "
            "or capture the page with the Trainer Chrome Extension."
        )
    if gate == "login_required":
        return (
            "This page requires signing in. Sign in via your paired Trainer Chrome Extension "
            "or click 'Open Browser to Sign In' in Trainer Settings so Trainer's browser profile "
            "inherits your session cookies."
        )
    return ""


@dataclass(frozen=True, slots=True)
class BrowserFetchResult:
    """Structured result from a browser-backed page fetch or search navigation."""

    ok: bool
    via: BrowserVia
    url: str
    final_url: str = ""
    title: str = ""
    text: str = ""
    links: list[dict[str, str]] = field(default_factory=list)
    status_code: int | None = None
    error: str = ""
    auth_gate: str = ""
    fetched_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat())

    def to_untrusted_context(self) -> str:
        """Return extracted text safely wrapped in ``<untrusted_web_page_context>``."""
        return wrap_untrusted_web_page_context(
            self.text,
            url=self.final_url or self.url,
            title=self.title,
            via=self.via,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "via": self.via,
            "url": self.url,
            "final_url": self.final_url or self.url,
            "title": self.title,
            "text": self.text,
            "untrusted_context": self.to_untrusted_context(),
            "links": list(self.links),
            "status_code": self.status_code,
            "error": self.error,
            "auth_gate": self.auth_gate,
            "auth_hint": auth_gate_hint(self.auth_gate),
            "fetched_at": self.fetched_at,
        }


def _validate_final_url(raw_final_url: str) -> tuple[bool, str]:
    """Validate final post-navigation URL fail-closed against SSRF/scheme/DNS redirects."""
    candidate = str(raw_final_url or "").strip()
    if not candidate:
        return False, "blocked_redirect_target: empty_url"
    try:
        normalized = validate_public_http_target(candidate)
        return True, normalized
    except ControlledFetchError as exc:
        return False, f"blocked_redirect_target: {exc.code}"


_BLOCKED_DATA_BLOB_RESOURCE_TYPES = frozenset(
    {
        "",
        "document",
        "subdocument",
        "iframe",
        "script",
        "xhr",
        "fetch",
        "websocket",
        "eventsource",
    }
)


def _validate_cdp_request_url(raw_url: str, *, resource_type: str = "") -> tuple[bool, str]:
    """Enforce public HTTP(S) + DNS network policy at request-execution time in CDP."""
    candidate = str(raw_url or "").strip()
    if not candidate:
        return False, "empty_url"
    if candidate == "about:blank":
        return True, candidate
    lowered = candidate.lower()
    normalized_type = resource_type.strip().lower()
    if lowered.startswith(("data:", "blob:")):
        if normalized_type in _BLOCKED_DATA_BLOB_RESOURCE_TYPES:
            return False, "unsupported_scheme"
        return True, candidate
    try:
        normalized = validate_public_http_target(candidate)
        return True, normalized
    except ControlledFetchError as exc:
        return False, exc.code


def _normalize_links(raw_links: object) -> list[dict[str, str]]:
    if not isinstance(raw_links, list):
        return []
    cleaned: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw_links:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "").strip()
        if not url.startswith(("http://", "https://")) or url in seen:
            continue
        title = " ".join(str(item.get("title") or "").split()).strip()[:240]
        if not title:
            continue
        snippet = " ".join(str(item.get("snippet") or "").split()).strip()[:320]
        seen.add(url)
        cleaned.append({"title": title, "url": url, "snippet": snippet})
        if len(cleaned) >= _MAX_EXTRACTED_LINKS:
            break
    return cleaned


@dataclass(slots=True)
class _PendingRelayTask:
    task_id: str
    kind: RelayTaskKind
    url: str
    timeout_ms: int
    created_at: float
    done: threading.Event = field(default_factory=threading.Event)
    result: BrowserFetchResult | None = None

    def to_payload(self) -> dict[str, Any]:
        return {
            "task_id": self.task_id,
            "kind": self.kind,
            "url": self.url,
            "timeout_ms": self.timeout_ms,
        }


class BrowserRelayHub:
    """Thread-safe + asyncio-compatible long-poll hub for Channel A (Chrome Extension Relay)."""

    def __init__(
        self,
        *,
        max_pending_tasks: int = _MAX_RELAY_PENDING_TASKS,
        stale_after_seconds: float = _DEFAULT_RELAY_STALE_SECONDS,
    ) -> None:
        self._lock = threading.Lock()
        self._max_pending_tasks = max(1, int(max_pending_tasks))
        self._stale_after_seconds = max(1.0, float(stale_after_seconds))
        self._queue: deque[_PendingRelayTask] = deque()
        self._inflight: dict[str, _PendingRelayTask] = {}
        self._async_waiters: list[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = []
        self._sync_condition = threading.Condition(self._lock)
        self._active_pollers = 0
        self._last_heartbeat_mono: float | None = None
        self._last_heartbeat_at: str | None = None

    @property
    def last_heartbeat_at(self) -> str | None:
        with self._lock:
            return self._last_heartbeat_at

    def is_connected(self, *, stale_after_seconds: float | None = None) -> bool:
        threshold = self._stale_after_seconds if stale_after_seconds is None else max(0.1, stale_after_seconds)
        with self._lock:
            if self._active_pollers > 0:
                return True
            if self._last_heartbeat_mono is None:
                return False
            return (time.monotonic() - self._last_heartbeat_mono) <= threshold

    def _notify_pollers_locked(self) -> None:
        self._sync_condition.notify_all()
        live_waiters: list[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = []
        for loop, event in self._async_waiters:
            if loop.is_closed():
                continue
            try:
                loop.call_soon_threadsafe(event.set)
                live_waiters.append((loop, event))
            except RuntimeError:
                continue
        self._async_waiters = live_waiters

    def _pop_next_task_locked(self) -> dict[str, Any] | None:
        now = time.monotonic()
        while self._queue:
            task = self._queue.popleft()
            if task.done.is_set():
                continue
            age_ms = (now - task.created_at) * 1000.0
            if age_ms > task.timeout_ms + 5000.0:
                self._inflight.pop(task.task_id, None)
                continue
            return task.to_payload()
        return None

    async def poll_next_async(self, *, wait_seconds: float = 10.0) -> dict[str, Any] | None:
        """Long-poll for the next relay task without blocking the FastAPI event loop."""
        clamped_wait = max(0.0, min(float(wait_seconds), 25.0))
        deadline = time.monotonic() + clamped_wait
        loop = asyncio.get_running_loop()
        event = asyncio.Event()

        with self._lock:
            self._active_pollers += 1
            self._last_heartbeat_mono = time.monotonic()
            self._last_heartbeat_at = datetime.now(UTC).isoformat()
            immediate = self._pop_next_task_locked()
            if immediate is not None or clamped_wait <= 0.0:
                self._active_pollers -= 1
                return immediate
            waiter = (loop, event)
            self._async_waiters.append(waiter)

        try:
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0.0:
                    return None
                event.clear()
                with self._lock:
                    task = self._pop_next_task_locked()
                    if task is not None:
                        return task
                try:
                    await asyncio.wait_for(event.wait(), timeout=min(remaining, 1.0))
                except TimeoutError:
                    pass
                with self._lock:
                    self._last_heartbeat_mono = time.monotonic()
                    self._last_heartbeat_at = datetime.now(UTC).isoformat()
                    task = self._pop_next_task_locked()
                    if task is not None:
                        return task
        finally:
            with self._lock:
                self._active_pollers = max(0, self._active_pollers - 1)
                self._last_heartbeat_mono = time.monotonic()
                self._last_heartbeat_at = datetime.now(UTC).isoformat()
                self._async_waiters = [item for item in self._async_waiters if item is not waiter]

    def poll_next(self, *, wait_seconds: float = 0.0) -> dict[str, Any] | None:
        """Synchronous polling helper (primarily for unit tests and sync consumers)."""
        clamped_wait = max(0.0, min(float(wait_seconds), 25.0))
        deadline = time.monotonic() + clamped_wait
        with self._sync_condition:
            self._active_pollers += 1
            self._last_heartbeat_mono = time.monotonic()
            self._last_heartbeat_at = datetime.now(UTC).isoformat()
            try:
                while True:
                    task = self._pop_next_task_locked()
                    if task is not None:
                        return task
                    remaining = deadline - time.monotonic()
                    if remaining <= 0.0:
                        return None
                    self._sync_condition.wait(timeout=remaining)
            finally:
                self._active_pollers = max(0, self._active_pollers - 1)
                self._last_heartbeat_mono = time.monotonic()
                self._last_heartbeat_at = datetime.now(UTC).isoformat()

    def enqueue_task(
        self,
        kind: RelayTaskKind,
        url: str,
        *,
        timeout_seconds: float = 15.0,
    ) -> _PendingRelayTask:
        """Enqueue a DNS-vetted public-URL task and wake any waiting pollers."""
        normalized_url = validate_public_http_target(url)
        timeout_ms = max(1000, min(int(timeout_seconds * 1000), 25_000))
        task = _PendingRelayTask(
            task_id=f"relay_{uuid4().hex[:12]}",
            kind=kind,
            url=normalized_url,
            timeout_ms=timeout_ms,
            created_at=time.monotonic(),
        )
        with self._lock:
            while len(self._queue) >= self._max_pending_tasks:
                dropped = self._queue.popleft()
                self._inflight.pop(dropped.task_id, None)
                dropped.result = BrowserFetchResult(
                    ok=False,
                    via="chrome_relay",
                    url=dropped.url,
                    error="relay_queue_full",
                )
                dropped.done.set()
            self._queue.append(task)
            self._inflight[task.task_id] = task
            self._notify_pollers_locked()
        return task

    def submit_task(
        self,
        kind: RelayTaskKind,
        url: str,
        *,
        timeout_seconds: float = 15.0,
    ) -> BrowserFetchResult:
        """Enqueue a task and block synchronously until the extension replies or times out."""
        task = self.enqueue_task(kind, url, timeout_seconds=timeout_seconds)
        finished = task.done.wait(timeout=max(0.1, float(timeout_seconds)))
        with self._lock:
            self._inflight.pop(task.task_id, None)
            if not finished:
                task.done.set()
        if finished and task.result is not None:
            return task.result
        return BrowserFetchResult(
            ok=False,
            via="chrome_relay",
            url=task.url,
            error="relay_timeout",
        )

    def submit_result(self, task_id: str, payload: dict[str, Any]) -> bool:
        """Resolve an in-flight relay task from ``POST /browser/relay/{task_id}/result``."""
        key = str(task_id or "").strip()
        if not key:
            return False
        with self._lock:
            task = self._inflight.pop(key, None)
            self._last_heartbeat_mono = time.monotonic()
            self._last_heartbeat_at = datetime.now(UTC).isoformat()
            if task is None:
                return False

        raw_ok = bool(payload.get("ok"))
        raw_final_url = str(payload.get("final_url") or payload.get("url") or task.url).strip() or task.url
        valid_final, final_or_err = _validate_final_url(raw_final_url)
        if not valid_final:
            logger.warning(
                "Blocked Chrome relay redirect target from %s to %s (%s)",
                redact_url_secrets(task.url),
                redact_url_secrets(raw_final_url),
                final_or_err,
            )
            task.result = BrowserFetchResult(
                ok=False,
                via="chrome_relay",
                url=task.url,
                final_url="",
                title="",
                text="",
                links=[],
                status_code=None,
                error=final_or_err,
                auth_gate="",
            )
            task.done.set()
            return True

        final_url = final_or_err
        title = " ".join(str(payload.get("title") or "").split()).strip()[:500]
        text = str(payload.get("text") or "").strip()[:_MAX_EXTRACTED_TEXT_CHARS]
        links = _normalize_links(payload.get("links"))
        raw_status = payload.get("status_code")
        status_code = int(raw_status) if isinstance(raw_status, int) else None
        auth_gate = str(payload.get("auth_gate") or "").strip().lower()
        error = redact_sensitive_text(str(payload.get("error") or "").strip())

        if auth_gate in {"captcha_required", "login_required"}:
            raw_ok = False
            if not error:
                error = auth_gate_hint(auth_gate)

        task.result = BrowserFetchResult(
            ok=raw_ok,
            via="chrome_relay",
            url=task.url,
            final_url=final_url,
            title=title,
            text=text,
            links=links,
            status_code=status_code,
            error=error,
            auth_gate=auth_gate,
        )
        task.done.set()
        return True

    def reset(self) -> None:
        """Clear queued tasks and heartbeat state (useful in tests)."""
        with self._lock:
            for task in list(self._inflight.values()):
                task.done.set()
            self._queue.clear()
            self._inflight.clear()
            self._last_heartbeat_mono = None
            self._last_heartbeat_at = None
            self._notify_pollers_locked()


_GLOBAL_RELAY_HUB = BrowserRelayHub()


def get_browser_relay_hub() -> BrowserRelayHub:
    """Return the process-wide Channel A Chrome Extension Relay hub."""
    return _GLOBAL_RELAY_HUB


def get_persistent_browser_profile_dir() -> Path:
    """Return the persistent Chromium profile directory used for cookie inheritance."""
    override = str(os.getenv("TRAINER_BROWSER_PROFILE_DIR", "") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".trainer" / "browser-profile"


def _safe_executable_file(path: Path) -> bool:
    try:
        return path.is_file() and os.access(path, os.X_OK)
    except OSError:
        return False


def discover_browser_executable() -> str | None:
    """Locate an installed Chromium-family browser (Chrome, Edge, Brave, Arc, Chromium)."""
    override = str(os.getenv("TRAINER_BROWSER_EXECUTABLE", "") or "").strip()
    if override:
        try:
            expanded = Path(override).expanduser()
        except OSError:
            expanded = None
        if expanded is not None and _safe_executable_file(expanded):
            return str(expanded)
        found = shutil.which(override)
        if found:
            return found

    system = platform.system().lower()
    candidates: list[str] = []
    if system == "darwin":
        try:
            home_apps: Path | None = Path.home() / "Applications"
        except OSError:
            home_apps = None
        app_relatives = (
            "Google Chrome.app/Contents/MacOS/Google Chrome",
            "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "Brave Browser.app/Contents/MacOS/Brave Browser",
            "Arc.app/Contents/MacOS/Arc",
            "Chromium.app/Contents/MacOS/Chromium",
        )
        for rel in app_relatives:
            candidates.append(str(Path("/Applications") / rel))
            if home_apps is not None:
                candidates.append(str(home_apps / rel))
    elif system == "windows":
        roots = [
            os.getenv("PROGRAMFILES", ""),
            os.getenv("PROGRAMFILES(X86)", ""),
            os.getenv("LOCALAPPDATA", ""),
        ]
        win_relatives = (
            r"Google\Chrome\Application\chrome.exe",
            r"Microsoft\Edge\Application\msedge.exe",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
            r"Chromium\Application\chrome.exe",
        )
        for root in roots:
            if not root:
                continue
            for rel in win_relatives:
                candidates.append(os.path.join(root, rel))
    else:
        for name in (
            "google-chrome",
            "google-chrome-stable",
            "microsoft-edge",
            "microsoft-edge-stable",
            "brave-browser",
            "chromium",
            "chromium-browser",
        ):
            found = shutil.which(name)
            if found:
                return found

    for path_str in candidates:
        if _safe_executable_file(Path(path_str)):
            return str(path_str)
    return None


def _is_loopback_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    host = (parsed.hostname or "").strip().lower()
    return host in _LOOPBACK_HOSTS


def _loopback_http_get_json(url: str, *, timeout_seconds: float = 0.25) -> dict[str, Any] | None:
    """Fetch JSON from a loopback HTTP endpoint directly (never through system proxies)."""
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        return None
    if parsed.scheme.lower() != "http":
        return None
    host = (parsed.hostname or "").strip().lower()
    if host not in _LOOPBACK_HOSTS:
        return None
    try:
        port = parsed.port or 80
    except ValueError:
        return None
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"
    conn = http.client.HTTPConnection(host, port, timeout=timeout_seconds)
    try:
        conn.request("GET", path, headers={"Host": f"{host}:{port}"})
        resp = conn.getresponse()
        if resp.status != 200:
            return None
        raw = resp.read(256 * 1024)
        decoded = json.loads(raw.decode("utf-8", errors="replace"))
        return decoded if isinstance(decoded, dict) else None
    except Exception:
        return None
    finally:
        conn.close()


def discover_cdp_endpoint(*, timeout_seconds: float = 0.25) -> tuple[str | None, str | None]:
    """Return ``(cdp_url, ws_debugger_url)`` if a local Chrome CDP endpoint is live."""
    configured = str(os.getenv("TRAINER_BROWSER_CDP_URL", "") or "").strip()
    if configured:
        if not _is_loopback_url(configured):
            logger.warning("Ignoring non-loopback TRAINER_BROWSER_CDP_URL: %s", configured)
            return None, None
        lower = configured.lower()
        if lower.startswith(("ws://", "wss://")):
            return configured, configured
        base = configured.rstrip("/")
        version_url = base if base.endswith("/json/version") else f"{base}/json/version"
        payload = _loopback_http_get_json(version_url, timeout_seconds=max(timeout_seconds, 0.5))
        if payload:
            ws_url = str(payload.get("webSocketDebuggerUrl") or "").strip()
            if ws_url and _is_loopback_url(ws_url):
                return base, ws_url
        return None, None

    default_base = "http://127.0.0.1:9222"
    payload = _loopback_http_get_json(f"{default_base}/json/version", timeout_seconds=timeout_seconds)
    if payload:
        ws_url = str(payload.get("webSocketDebuggerUrl") or "").strip()
        if ws_url and _is_loopback_url(ws_url):
            return default_base, ws_url
    return None, None


def _pick_free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class _ManagedHeadlessBrowser:
    """Single warm managed headless Chromium instance with persistent profile & idle cleanup."""

    def __init__(self, *, idle_timeout_seconds: float = _DEFAULT_IDLE_SHUTDOWN_SECONDS) -> None:
        self._lock = threading.Lock()
        self._idle_timeout_seconds = max(10.0, float(idle_timeout_seconds))
        self._process: subprocess.Popen[bytes] | None = None
        self._port: int | None = None
        self._ws_url: str | None = None
        self._fallback_profile_dir: Path | None = None
        self._idle_timer: threading.Timer | None = None

    def _cancel_timer_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _reset_idle_timer_locked(self) -> None:
        self._cancel_timer_locked()
        timer = threading.Timer(self._idle_timeout_seconds, self.shutdown)
        timer.daemon = True
        timer.start()
        self._idle_timer = timer

    def _is_alive_locked(self) -> bool:
        if self._process is None or self._process.poll() is not None or self._port is None:
            return False
        payload = _loopback_http_get_json(
            f"http://127.0.0.1:{self._port}/json/version",
            timeout_seconds=0.35,
        )
        if not payload:
            return False
        ws_url = str(payload.get("webSocketDebuggerUrl") or "").strip()
        if ws_url and _is_loopback_url(ws_url):
            self._ws_url = ws_url
            return True
        return False

    def _terminate_process_locked(self) -> None:
        self._cancel_timer_locked()
        proc = self._process
        self._process = None
        self._port = None
        self._ws_url = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=2.0)
                except Exception as exc:
                    logger.debug("Ignoring headless browser kill error during cleanup: %s", exc)
        if self._fallback_profile_dir is not None:
            shutil.rmtree(self._fallback_profile_dir, ignore_errors=True)
            self._fallback_profile_dir = None

    def _spawn_with_profile(self, executable: str, profile_dir: Path) -> tuple[subprocess.Popen[bytes], int, str] | None:
        profile_dir.mkdir(parents=True, exist_ok=True)
        port = _pick_free_loopback_port()
        cmd = [
            executable,
            "--headless=new",
            f"--user-data-dir={profile_dir}",
            f"--remote-debugging-port={port}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--mute-audio",
        ]
        if platform.system().lower() == "linux":
            cmd.append("--disable-dev-shm-usage")
        cmd.append("about:blank")

        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except OSError as exc:
            logger.debug("Failed to launch headless browser %s: %s", executable, exc)
            return None

        deadline = time.monotonic() + 8.0
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                return None
            payload = _loopback_http_get_json(
                f"http://127.0.0.1:{port}/json/version",
                timeout_seconds=0.3,
            )
            if payload:
                ws_url = str(payload.get("webSocketDebuggerUrl") or "").strip()
                if ws_url and _is_loopback_url(ws_url):
                    return proc, port, ws_url
            time.sleep(0.1)

        try:
            proc.terminate()
            proc.wait(timeout=2.0)
        except Exception:
            try:
                proc.kill()
            except Exception as exc:
                logger.debug("Ignoring headless browser kill error after startup timeout: %s", exc)
        return None

    def ensure_ws_url(self) -> str | None:
        with self._lock:
            if self._is_alive_locked() and self._ws_url:
                self._reset_idle_timer_locked()
                return self._ws_url

            self._terminate_process_locked()
            executable = discover_browser_executable()
            if not executable:
                return None

            profile_dir = get_persistent_browser_profile_dir()
            launched = self._spawn_with_profile(executable, profile_dir)
            if launched is None:
                # If the persistent profile is locked by an interactive Chrome window
                # (e.g. while the user is signing in), fall back cleanly to an ephemeral profile.
                fallback_dir = Path(tempfile.mkdtemp(prefix="trainer-browser-fallback-"))
                launched = self._spawn_with_profile(executable, fallback_dir)
                if launched is None:
                    shutil.rmtree(fallback_dir, ignore_errors=True)
                    return None
                self._fallback_profile_dir = fallback_dir

            proc, port, ws_url = launched
            self._process = proc
            self._port = port
            self._ws_url = ws_url
            self._reset_idle_timer_locked()
            return ws_url

    def live_ws_url(self) -> str | None:
        """Return the active managed CDP WebSocket URL if already running (never spawns)."""
        with self._lock:
            if self._is_alive_locked() and self._ws_url:
                self._reset_idle_timer_locked()
                return self._ws_url
            return None

    def shutdown(self) -> None:
        with self._lock:
            self._terminate_process_locked()


_MANAGED_BROWSER = _ManagedHeadlessBrowser()


def shutdown_managed_browser() -> None:
    """Terminate any managed headless browser child process cleanly."""
    _MANAGED_BROWSER.shutdown()


atexit.register(shutdown_managed_browser)


def _resolve_active_cdp_ws_url() -> str | None:
    """Return ONLY Trainer's exclusive managed browser CDP URL for credential mutations.

    Never attaches to an arbitrary user Chrome session discovered on localhost:9222,
    so Trainer cookie imports/clears can never contaminate or wipe the learner's own
    browser login state.
    """
    return _MANAGED_BROWSER.live_ws_url()


def _cdp_send_command(
    ws: Any,
    call_id: int,
    method: str,
    params: dict[str, Any] | None = None,
    *,
    cmd_session_id: str | None = None,
    timeout_seconds: float = 5.0,
) -> dict[str, Any]:
    frame: dict[str, Any] = {"id": call_id, "method": method}
    if params is not None:
        frame["params"] = params
    if cmd_session_id:
        frame["sessionId"] = cmd_session_id
    ws.send(json.dumps(frame))
    deadline = time.monotonic() + max(0.5, timeout_seconds)
    while True:
        rem = deadline - time.monotonic()
        if rem <= 0:
            raise TimeoutError(f"CDP {method} timed out.")
        raw_msg = ws.recv(timeout=rem)
        msg_text = raw_msg.decode("utf-8", errors="replace") if isinstance(raw_msg, bytes) else str(raw_msg)
        msg = json.loads(msg_text)
        if not isinstance(msg, dict):
            continue
        if msg.get("id") == call_id:
            if "error" in msg:
                err_obj = msg["error"]
                err_msg = (
                    str(err_obj.get("message") or err_obj)
                    if isinstance(err_obj, dict)
                    else str(err_obj)
                )
                raise RuntimeError(f"CDP {method} failed: {err_msg}")
            result = msg.get("result")
            return result if isinstance(result, dict) else {}


@contextmanager
def _cdp_network_session(
    ws_url: str,
    *,
    timeout_seconds: float,
    label: str,
) -> Iterator[Callable[[str, dict[str, Any] | None], dict[str, Any]] | None]:
    """Open an ephemeral blank CDP target with ``Network.enable`` and guarantee target cleanup."""
    import websockets.sync.client as ws_client

    target_id: str | None = None
    next_id = 1
    with ws_client.connect(
        ws_url,
        proxy=None,
        open_timeout=min(timeout_seconds, 3.0),
        close_timeout=2.0,
        max_size=4 * 1024 * 1024,
    ) as ws:
        try:
            created = _cdp_send_command(
                ws,
                next_id,
                "Target.createTarget",
                {"url": "about:blank"},
                timeout_seconds=timeout_seconds,
            )
            next_id += 1
            target_id = str(created.get("targetId") or "").strip()
            if not target_id:
                yield None
                return
            attached = _cdp_send_command(
                ws,
                next_id,
                "Target.attachToTarget",
                {"targetId": target_id, "flatten": True},
                timeout_seconds=timeout_seconds,
            )
            next_id += 1
            session_id = str(attached.get("sessionId") or "").strip()
            if not session_id:
                yield None
                return
            _cdp_send_command(
                ws,
                next_id,
                "Network.enable",
                cmd_session_id=session_id,
                timeout_seconds=timeout_seconds,
            )
            next_id += 1

            def send_network_cmd(
                method: str,
                params: dict[str, Any] | None = None,
            ) -> dict[str, Any]:
                nonlocal next_id
                call_id = next_id
                next_id += 1
                return _cdp_send_command(
                    ws,
                    call_id,
                    method,
                    params,
                    cmd_session_id=session_id,
                    timeout_seconds=timeout_seconds,
                )

            yield send_network_cmd
        finally:
            if target_id:
                try:
                    ws.send(
                        json.dumps(
                            {
                                "id": next_id + 1,
                                "method": "Target.closeTarget",
                                "params": {"targetId": target_id},
                            }
                        )
                    )
                except Exception as exc:
                    logger.debug("Ignoring CDP %s Target.closeTarget error: %s", label, exc)


def sync_cookies_to_cdp(
    cookies: Sequence[StoredCookie],
    *,
    timeout_seconds: float = 5.0,
) -> bool:
    """Inject cookies via CDP ``Network.setCookies`` into an active Chromium session when available."""
    items = [cookie for cookie in cookies if not cookie.is_expired()]
    if not items:
        return False
    ws_url = _resolve_active_cdp_ws_url()
    if not ws_url:
        return False

    try:
        with _cdp_network_session(ws_url, timeout_seconds=timeout_seconds, label="cookie-sync") as send_cmd:
            if send_cmd is None:
                return False
            cdp_cookies = [cookie.to_cdp_param() for cookie in items]
            try:
                send_cmd("Network.setCookies", {"cookies": cdp_cookies})
                return True
            except Exception:
                any_synced = False
                for single_cookie in cdp_cookies:
                    try:
                        send_cmd("Network.setCookies", {"cookies": [single_cookie]})
                        any_synced = True
                    except Exception as cookie_exc:
                        logger.debug(
                            "Skipping rejected CDP cookie %s: %s",
                            single_cookie.get("name", ""),
                            redact_sensitive_text(str(cookie_exc)),
                        )
                return any_synced
    except Exception as exc:
        logger.debug("CDP cookie sync skipped: %s", redact_sensitive_text(str(exc)))
        return False


def clear_cdp_cookies(
    *,
    cleared_cookies: Sequence[StoredCookie] = (),
    clear_all: bool = False,
    timeout_seconds: float = 5.0,
) -> bool:
    """Delete ONLY Trainer-managed cookies in Trainer's exclusive managed browser via CDP.

    Never invokes ``Network.clearBrowserCookies`` so unrelated browser state is
    guaranteed untouched even if ``clear_all=True`` is requested.
    """
    del clear_all
    if not cleared_cookies:
        return False
    ws_url = _resolve_active_cdp_ws_url()
    if not ws_url:
        return False

    try:
        with _cdp_network_session(ws_url, timeout_seconds=timeout_seconds, label="cookie-clear") as send_cmd:
            if send_cmd is None:
                return False
            any_cleared = False
            for cookie in cleared_cookies:
                try:
                    delete_params: dict[str, Any] = {
                        "name": cookie.name,
                        "path": cookie.path,
                    }
                    if cookie.host_only or cookie.name.startswith("__Host-"):
                        scheme = (
                            "https"
                            if (cookie.secure or cookie.name.startswith(("__Host-", "__Secure-")))
                            else "http"
                        )
                        delete_params["url"] = f"{scheme}://{cookie.normalized_domain}{cookie.path}"
                    else:
                        delete_params["domain"] = cookie.domain
                    send_cmd("Network.deleteCookies", delete_params)
                    any_cleared = True
                except Exception as cookie_exc:
                    logger.debug(
                        "Skipping failed CDP cookie delete %s: %s",
                        cookie.name,
                        redact_sensitive_text(str(cookie_exc)),
                    )
            return any_cleared
    except Exception as exc:
        logger.debug("CDP cookie clear skipped: %s", redact_sensitive_text(str(exc)))
        return False


def _cdp_fetch_page(
    ws_url: str,
    url: str,
    *,
    via: BrowserVia,
    timeout_seconds: float = 15.0,
) -> BrowserFetchResult:
    """Open a fresh CDP tab, navigate, extract clean DOM text/links, and close the tab."""
    import websockets.sync.client as ws_client

    normalized_url = validate_public_http_url(url)
    deadline = time.monotonic() + max(2.0, float(timeout_seconds))

    def remaining() -> float:
        rem = deadline - time.monotonic()
        if rem <= 0:
            raise TimeoutError("Browser navigation timed out.")
        return rem

    next_id = 1
    seen_load_event = False
    blocked_nav_error: str | None = None
    target_id: str | None = None
    session_id: str | None = None

    try:
        with ws_client.connect(
            ws_url,
            proxy=None,
            open_timeout=min(remaining(), 5.0),
            close_timeout=2.0,
            max_size=8 * 1024 * 1024,
        ) as ws:

            def send_fire_and_forget(
                method: str,
                params: dict[str, Any] | None = None,
                *,
                cmd_session_id: str | None = None,
            ) -> None:
                nonlocal next_id
                call_id = next_id
                next_id += 1
                frame: dict[str, Any] = {"id": call_id, "method": method}
                if params is not None:
                    frame["params"] = params
                if cmd_session_id:
                    frame["sessionId"] = cmd_session_id
                ws.send(json.dumps(frame))

            def handle_incoming_event(msg: dict[str, Any]) -> None:
                nonlocal seen_load_event, blocked_nav_error
                if session_id and msg.get("sessionId") not in {None, session_id}:
                    return
                method = msg.get("method")
                if method in {"Page.loadEventFired", "Page.frameStoppedLoading"}:
                    if not session_id or msg.get("sessionId") == session_id:
                        seen_load_event = True
                    return
                if method != "Fetch.requestPaused" or not session_id:
                    return
                params = msg.get("params")
                if not isinstance(params, dict):
                    return
                req_id = str(params.get("requestId") or "").strip()
                if not req_id:
                    return
                req_obj = params.get("request")
                req_url = str(req_obj.get("url") or "").strip() if isinstance(req_obj, dict) else ""
                resource_type = str(params.get("resourceType") or "").strip()
                allowed, detail = _validate_cdp_request_url(req_url, resource_type=resource_type)
                if allowed:
                    send_fire_and_forget(
                        "Fetch.continueRequest",
                        {"requestId": req_id},
                        cmd_session_id=session_id,
                    )
                    return
                send_fire_and_forget(
                    "Fetch.failRequest",
                    {"requestId": req_id, "errorReason": "BlockedByClient"},
                    cmd_session_id=session_id,
                )
                logger.warning(
                    "Blocked CDP request to %s (%s, resourceType=%s)",
                    redact_url_secrets(req_url),
                    detail,
                    resource_type or "unknown",
                )
                if resource_type.lower() in {"", "document"} and blocked_nav_error is None:
                    blocked_nav_error = f"blocked_redirect_target: {detail}"
                    try:
                        send_fire_and_forget("Page.stopLoading", cmd_session_id=session_id)
                    except Exception as stop_exc:
                        logger.debug("Ignoring CDP Page.stopLoading error: %s", stop_exc)

            def send_cmd(
                method: str,
                params: dict[str, Any] | None = None,
                *,
                cmd_session_id: str | None = None,
            ) -> dict[str, Any]:
                nonlocal next_id
                call_id = next_id
                next_id += 1
                frame: dict[str, Any] = {"id": call_id, "method": method}
                if params is not None:
                    frame["params"] = params
                if cmd_session_id:
                    frame["sessionId"] = cmd_session_id
                ws.send(json.dumps(frame))
                while True:
                    raw_msg = ws.recv(timeout=remaining())
                    msg_text = raw_msg.decode("utf-8", errors="replace") if isinstance(raw_msg, bytes) else str(raw_msg)
                    msg = json.loads(msg_text)
                    if not isinstance(msg, dict):
                        continue
                    handle_incoming_event(msg)
                    if msg.get("id") == call_id:
                        if "error" in msg:
                            err_obj = msg["error"]
                            err_msg = (
                                str(err_obj.get("message") or err_obj)
                                if isinstance(err_obj, dict)
                                else str(err_obj)
                            )
                            raise RuntimeError(f"CDP {method} failed: {err_msg}")
                        result = msg.get("result")
                        return result if isinstance(result, dict) else {}

            def blocked_result(err: str) -> BrowserFetchResult:
                return BrowserFetchResult(
                    ok=False,
                    via=via,
                    url=normalized_url,
                    final_url="",
                    title="",
                    text="",
                    links=[],
                    error=err,
                )

            try:
                created = send_cmd("Target.createTarget", {"url": "about:blank"})
                target_id = str(created.get("targetId") or "").strip()
                if not target_id:
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        error="cdp_create_target_failed",
                    )

                attached = send_cmd(
                    "Target.attachToTarget",
                    {"targetId": target_id, "flatten": True},
                )
                session_id = str(attached.get("sessionId") or "").strip()
                if not session_id:
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        error="cdp_attach_failed",
                    )

                send_cmd("Page.enable", cmd_session_id=session_id)
                send_cmd("Runtime.enable", cmd_session_id=session_id)
                # Request-stage enforcement: intercept EVERY navigation, redirect hop,
                # and subresource BEFORE Chromium sends packets on the wire.
                send_cmd(
                    "Fetch.enable",
                    {"patterns": [{"urlPattern": "*", "requestStage": "Request"}]},
                    cmd_session_id=session_id,
                )
                if via == "headless_chrome":
                    matching_cookies = get_cookie_vault().cookies_for_url(normalized_url)
                    if matching_cookies:
                        send_cmd("Network.enable", cmd_session_id=session_id)
                        cdp_cookies = [cookie.to_cdp_param() for cookie in matching_cookies]
                        try:
                            send_cmd(
                                "Network.setCookies",
                                {"cookies": cdp_cookies},
                                cmd_session_id=session_id,
                            )
                        except Exception:
                            for single_cookie in cdp_cookies:
                                try:
                                    send_cmd(
                                        "Network.setCookies",
                                        {"cookies": [single_cookie]},
                                        cmd_session_id=session_id,
                                    )
                                except Exception as cookie_exc:
                                    logger.debug(
                                        "Skipping rejected CDP cookie %s: %s",
                                        single_cookie.get("name", ""),
                                        redact_sensitive_text(str(cookie_exc)),
                                    )
                seen_load_event = False
                nav_res = send_cmd(
                    "Page.navigate",
                    {"url": normalized_url},
                    cmd_session_id=session_id,
                )
                if blocked_nav_error is not None:
                    return blocked_result(blocked_nav_error)
                nav_error = redact_sensitive_text(str(nav_res.get("errorText") or "").strip())
                if nav_error:
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        error=nav_error,
                    )

                # Wait for Page.loadEventFired while pumping request-stage Fetch interceptions.
                load_deadline = min(deadline - 1.5, time.monotonic() + max(1.5, timeout_seconds - 2.0))
                while not seen_load_event and blocked_nav_error is None and time.monotonic() < load_deadline:
                    wait_slice = max(0.05, min(0.5, load_deadline - time.monotonic()))
                    try:
                        raw_msg = ws.recv(timeout=wait_slice)
                    except TimeoutError:
                        continue
                    msg_text = raw_msg.decode("utf-8", errors="replace") if isinstance(raw_msg, bytes) else str(raw_msg)
                    try:
                        msg = json.loads(msg_text)
                    except ValueError:
                        continue
                    if isinstance(msg, dict):
                        handle_incoming_event(msg)

                if blocked_nav_error is not None:
                    return blocked_result(blocked_nav_error)

                # Brief DOM settle while continuing to intercept/validate client-side requests.
                settle_duration = min(0.35, max(0.0, deadline - time.monotonic() - 1.0))
                if settle_duration > 0:
                    settle_deadline = time.monotonic() + settle_duration
                    while blocked_nav_error is None and time.monotonic() < settle_deadline:
                        wait_slice = max(0.02, min(0.1, settle_deadline - time.monotonic()))
                        try:
                            raw_msg = ws.recv(timeout=wait_slice)
                        except TimeoutError:
                            continue
                        msg_text = (
                            raw_msg.decode("utf-8", errors="replace")
                            if isinstance(raw_msg, bytes)
                            else str(raw_msg)
                        )
                        try:
                            msg = json.loads(msg_text)
                        except ValueError:
                            continue
                        if isinstance(msg, dict):
                            handle_incoming_event(msg)

                if blocked_nav_error is not None:
                    return blocked_result(blocked_nav_error)

                evaluated = send_cmd(
                    "Runtime.evaluate",
                    {
                        "expression": _DOM_EXTRACTOR_JS,
                        "returnByValue": True,
                        "awaitPromise": False,
                    },
                    cmd_session_id=session_id,
                )
                if blocked_nav_error is not None:
                    return blocked_result(blocked_nav_error)
                result_obj = evaluated.get("result")
                value = result_obj.get("value") if isinstance(result_obj, dict) else None
                if not isinstance(value, dict):
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        error="cdp_empty_evaluation",
                    )

                raw_final_url = str(value.get("final_url") or normalized_url).strip() or normalized_url
                valid_final, final_or_err = _validate_final_url(raw_final_url)
                if not valid_final:
                    logger.warning(
                        "Blocked CDP redirect target from %s to %s (%s)",
                        redact_url_secrets(normalized_url),
                        redact_url_secrets(raw_final_url),
                        final_or_err,
                    )
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        final_url="",
                        title="",
                        text="",
                        links=[],
                        error=final_or_err,
                    )

                final_url = final_or_err
                title = " ".join(str(value.get("title") or "").split()).strip()[:500]
                text = str(value.get("text") or "").strip()[:_MAX_EXTRACTED_TEXT_CHARS]
                links = _normalize_links(value.get("links"))
                auth_gate = str(value.get("auth_gate") or "").strip().lower()
                if auth_gate in {"captcha_required", "login_required"}:
                    return BrowserFetchResult(
                        ok=False,
                        via=via,
                        url=normalized_url,
                        final_url=final_url,
                        title=title,
                        text=text[:1200],
                        links=[],
                        error=auth_gate_hint(auth_gate),
                        auth_gate=auth_gate,
                    )

                return BrowserFetchResult(
                    ok=bool(text or links),
                    via=via,
                    url=normalized_url,
                    final_url=final_url,
                    title=title,
                    text=text,
                    links=links,
                    error="" if (text or links) else "empty_browser_page",
                )
            finally:
                if target_id:
                    try:
                        ws.send(
                            json.dumps(
                                {
                                    "id": next_id + 1,
                                    "method": "Target.closeTarget",
                                    "params": {"targetId": target_id},
                                }
                            )
                        )
                    except Exception as exc:
                        logger.debug("Ignoring CDP Target.closeTarget cleanup error: %s", exc)
    except TimeoutError as exc:
        return BrowserFetchResult(
            ok=False,
            via=via,
            url=normalized_url,
            error=f"browser_timeout: {redact_sensitive_text(str(exc))}",
        )
    except Exception as exc:
        safe_exc = redact_sensitive_text(str(exc))
        logger.debug(
            "CDP browser fetch failed for %s via %s: %s",
            redact_url_secrets(normalized_url),
            via,
            safe_exc,
        )
        return BrowserFetchResult(
            ok=False,
            via=via,
            url=normalized_url,
            error=f"cdp_error: {safe_exc}",
        )


def _fetch_via_channels(
    url: str,
    *,
    kind: RelayTaskKind,
    timeout_seconds: float = 15.0,
) -> BrowserFetchResult:
    try:
        normalized_url = validate_public_http_target(url)
    except ControlledFetchError as exc:
        return BrowserFetchResult(
            ok=False,
            via="none",
            url=redact_url_secrets(str(url or "")),
            error=f"{exc.code}: {redact_sensitive_text(exc.detail)}",
        )

    hub = get_browser_relay_hub()
    if hub.is_connected():
        relay_result = hub.submit_task(kind, normalized_url, timeout_seconds=timeout_seconds)
        if (
            relay_result.ok
            or relay_result.auth_gate
            or relay_result.error.startswith(("blocked_redirect_target", "blocked_address"))
        ):
            return relay_result

    _cdp_url, direct_ws_url = discover_cdp_endpoint(timeout_seconds=0.25)
    if direct_ws_url:
        cdp_result = _cdp_fetch_page(
            direct_ws_url,
            normalized_url,
            via="chrome_cdp",
            timeout_seconds=timeout_seconds,
        )
        if (
            cdp_result.ok
            or cdp_result.auth_gate
            or cdp_result.error.startswith(("blocked_redirect_target", "blocked_address"))
        ):
            return cdp_result

    managed_ws_url = _MANAGED_BROWSER.ensure_ws_url()
    if managed_ws_url:
        return _cdp_fetch_page(
            managed_ws_url,
            normalized_url,
            via="headless_chrome",
            timeout_seconds=timeout_seconds,
        )

    return BrowserFetchResult(
        ok=False,
        via="none",
        url=normalized_url,
        error="browser_engine_unavailable",
    )


def fetch_page_via_browser(
    url: str,
    *,
    timeout_seconds: float = 15.0,
) -> BrowserFetchResult:
    """Fetch a public web page via Chrome Relay -> Direct CDP -> Managed Headless Chrome."""
    return _fetch_via_channels(url, kind="fetch", timeout_seconds=timeout_seconds)


def _unwrap_search_redirect(href: str) -> str:
    try:
        parsed = urllib.parse.urlparse(href)
    except ValueError:
        return href
    host = parsed.netloc.lower()
    if "duckduckgo.com" in host and parsed.path.startswith("/l/"):
        uddg = urllib.parse.parse_qs(parsed.query).get("uddg", [""])[0]
        if uddg.startswith(("http://", "https://")):
            return uddg
    if "bing.com" in host and "/ck/a" in parsed.path:
        encoded = urllib.parse.parse_qs(parsed.query).get("u", [""])[0]
        if encoded.startswith("a1"):
            payload = encoded[2:]
            payload += "=" * (-len(payload) % 4)
            try:
                decoded = base64.urlsafe_b64decode(payload.encode("ascii")).decode("utf-8")
                if decoded.startswith(("http://", "https://")):
                    return decoded
            except (ValueError, UnicodeDecodeError):
                pass
    return href


def _extract_search_hits_from_links(
    links: list[dict[str, str]],
    *,
    limit: int,
    via: BrowserVia,
) -> list[dict[str, Any]]:
    hits: list[dict[str, Any]] = []
    seen: set[str] = set()
    for link in links:
        raw_url = _unwrap_search_redirect(str(link.get("url") or "").strip())
        try:
            clean_url = validate_public_http_url(raw_url)
        except ControlledFetchError:
            continue
        parsed = urllib.parse.urlparse(clean_url)
        domain = parsed.netloc.lower().removeprefix("www.")
        if not domain or domain in _SEARCH_ENGINE_INTERNAL_HOSTS or parsed.netloc.lower() in _SEARCH_ENGINE_INTERNAL_HOSTS:
            continue
        if clean_url in seen:
            continue
        title = " ".join(str(link.get("title") or "").split()).strip()
        if len(title) < 3:
            continue
        seen.add(clean_url)
        hits.append(
            {
                "title": title,
                "url": clean_url,
                "source": domain,
                "snippet": " ".join(str(link.get("snippet") or "").split()).strip()[:320],
                "rank": len(hits) + 1,
                "via": via,
            }
        )
        if len(hits) >= limit:
            break
    return hits


def search_web_via_browser(
    query: str,
    *,
    limit: int = 5,
    timeout_seconds: float = 15.0,
) -> list[dict[str, Any]]:
    """Search the public web via the 2-channel browser engine when HTTP scrapers fail."""
    cleaned = " ".join(str(query or "").split()).strip()
    if not cleaned:
        return []
    encoded = urllib.parse.quote_plus(cleaned)
    search_urls = (
        f"https://duckduckgo.com/?q={encoded}&ia=web",
        f"https://www.bing.com/search?q={encoded}",
    )
    per_engine_timeout = max(5.0, min(float(timeout_seconds), 15.0))
    for search_url in search_urls:
        result = _fetch_via_channels(search_url, kind="search", timeout_seconds=per_engine_timeout)
        if not result.ok or not result.links:
            continue
        hits = _extract_search_hits_from_links(result.links, limit=limit, via=result.via)
        if hits:
            return hits
    return []


def get_browser_engine_status() -> dict[str, Any]:
    """Return live availability across Channel A (relay), Channel B1 (CDP), and Channel B2 (headless)."""
    cdp_url, _ws_url = discover_cdp_endpoint(timeout_seconds=0.25)
    return {
        "ok": True,
        "relay_connected": get_browser_relay_hub().is_connected(),
        "cdp_available": bool(cdp_url),
        "cdp_url": cdp_url,
        "headless_browser_path": discover_browser_executable(),
        "profile_dir": str(get_persistent_browser_profile_dir()),
    }


def open_persistent_browser_profile(url: str | None = None) -> dict[str, Any]:
    """Launch system Chrome/Edge visibly with ``~/.trainer/browser-profile`` for one-time sign-in."""
    profile_dir = get_persistent_browser_profile_dir()
    normalized_url = ""
    if url is not None and str(url).strip():
        normalized_url = validate_public_http_url(str(url).strip())

    executable = discover_browser_executable()
    if not executable:
        return {
            "ok": False,
            "launched": False,
            "error": "browser_not_found",
            "message": "No supported Chromium browser (Chrome, Edge, Brave, Arc, Chromium) was found.",
            "profile_dir": str(profile_dir),
            "url": normalized_url,
        }

    # Release profile lock held by our idle headless instance before opening the visible window.
    shutdown_managed_browser()
    profile_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        executable,
        f"--user-data-dir={profile_dir}",
        "--no-first-run",
        "--no-default-browser-check",
    ]
    if normalized_url:
        cmd.append(normalized_url)

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError as exc:
        return {
            "ok": False,
            "launched": False,
            "error": "browser_launch_failed",
            "message": f"Failed to launch browser: {exc}",
            "browser_path": executable,
            "profile_dir": str(profile_dir),
            "url": normalized_url,
        }

    return {
        "ok": True,
        "launched": True,
        "browser_path": executable,
        "profile_dir": str(profile_dir),
        "url": normalized_url,
        "pid": int(proc.pid),
    }


__all__ = [
    "BrowserFetchResult",
    "BrowserRelayHub",
    "BrowserVia",
    "RelayTaskKind",
    "auth_gate_hint",
    "clear_cdp_cookies",
    "discover_browser_executable",
    "discover_cdp_endpoint",
    "fetch_page_via_browser",
    "get_browser_engine_status",
    "get_browser_relay_hub",
    "get_persistent_browser_profile_dir",
    "open_persistent_browser_profile",
    "search_web_via_browser",
    "shutdown_managed_browser",
    "sync_cookies_to_cdp",
    "wrap_untrusted_web_page_context",
]
