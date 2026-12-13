"""Staged unpacked browser-extension metadata reader and real-time SSE change detection.

Pure stdlib helper for the browser bridge slice (no upward imports into `app.api`).
Reads `~/.trainer/browser-capture/trainer-browser-capture.json` (and `manifest.json`
fallback) behind a `(mtime_ns, size, ino)` stat cache so repeated checks cost a
single `os.stat()` syscall and detect atomic replacements instantaneously.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Protocol

STAGED_EXTENSION_POLL_SECONDS = 1.5
SSE_KEEPALIVE_SECONDS = 20.0

_FileStamp = tuple[int, int, int] | None
_CacheStamp = tuple[_FileStamp, _FileStamp]
_CACHE_LOCK = threading.Lock()
_METADATA_CACHE: dict[str, tuple[_CacheStamp, dict[str, str]]] = {}


class _EventBridgeProtocol(Protocol):
    def subscribe_events(
        self, loop: asyncio.AbstractEventLoop | None = None
    ) -> AbstractContextManager[asyncio.Queue[dict[str, object]]]: ...
    def pending_drafts(self, workspace_id: str) -> list[dict[str, str]]: ...


def staged_extension_dir() -> Path:
    """Resolve the managed unpacked browser-extension directory."""
    override = str(os.environ.get("TRAINER_BROWSER_CAPTURE_INSTALL_DIR") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".trainer" / "browser-capture"


def _file_stamp(path: Path) -> _FileStamp:
    try:
        stat = path.stat()
    except OSError:
        return None
    return (stat.st_mtime_ns, stat.st_size, stat.st_ino)


def _parse_json_dict(path: Path) -> dict[str, object] | None:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def read_staged_extension_metadata(*, force: bool = False) -> dict[str, str]:
    """Read staged extension version & content hash, cached by file stat stamps."""
    capture_dir = staged_extension_dir()
    cache_key = str(capture_dir)
    marker_path = capture_dir / "trainer-browser-capture.json"
    manifest_path = capture_dir / "manifest.json"
    stamp: _CacheStamp = (_file_stamp(marker_path), _file_stamp(manifest_path))

    if not force:
        with _CACHE_LOCK:
            cached = _METADATA_CACHE.get(cache_key)
            if cached is not None and cached[0] == stamp:
                return dict(cached[1])

    version = ""
    content_hash = ""
    if stamp[0] is not None:
        parsed = _parse_json_dict(marker_path)
        if parsed is not None:
            version = str(parsed.get("version") or "").strip()
            content_hash = str(parsed.get("contentHash") or "").strip()
    if not version and stamp[1] is not None:
        parsed_manifest = _parse_json_dict(manifest_path)
        if parsed_manifest is not None:
            version = str(parsed_manifest.get("version") or "").strip()

    result: dict[str, str] = {}
    if version:
        result["staged_extension_version"] = version
    if content_hash:
        result["staged_extension_hash"] = content_hash

    with _CACHE_LOCK:
        _METADATA_CACHE[cache_key] = (stamp, dict(result))
    return result


def staged_extension_signature(metadata: dict[str, str]) -> tuple[str, str]:
    """Return comparable `(version, content_hash)` tuple for change detection."""
    return (
        str(metadata.get("staged_extension_version") or "").strip(),
        str(metadata.get("staged_extension_hash") or "").strip(),
    )


def build_staged_extension_fields(
    *,
    version: object = "",
    content_hash: object = "",
) -> dict[str, str]:
    """Return non-empty wire fields for staged extension metadata."""
    fields: dict[str, str] = {}
    v = str(version or "").strip()
    h = str(content_hash or "").strip()
    if v:
        fields["staged_extension_version"] = v
    if h:
        fields["staged_extension_hash"] = h
    return fields


def resolve_staged_extension_notification(raw_body: bytes) -> dict[str, str]:
    """Read authoritative disk metadata with optional host-supplied fallback fields."""
    body: dict[str, object] = {}
    if raw_body:
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
            if isinstance(parsed, dict):
                body = parsed
        except (ValueError, UnicodeDecodeError):
            body = {}
    metadata = read_staged_extension_metadata(force=True)
    version = metadata.get("staged_extension_version") or str(
        body.get("staged_extension_version") or body.get("version") or ""
    ).strip()
    content_hash = metadata.get("staged_extension_hash") or str(
        body.get("staged_extension_hash") or body.get("content_hash") or body.get("contentHash") or ""
    ).strip()
    return build_staged_extension_fields(version=version, content_hash=content_hash)


async def browser_chat_event_frames(
    *,
    bridge: _EventBridgeProtocol,
    scope: str,
    is_disconnected: Callable[[], Awaitable[bool]],
    once: bool = False,
    max_events: int | None = None,
    poll_interval_seconds: float = STAGED_EXTENSION_POLL_SECONDS,
    keepalive_seconds: float = SSE_KEEPALIVE_SECONDS,
) -> AsyncIterator[str]:
    """Yield SSE frames for `/browser/chat/events/stream`, including real-time
    `staged_extension_updated` broadcasts from either host push or disk stat detection.
    """
    poll_timeout = max(0.05, min(float(poll_interval_seconds), 5.0))
    keepalive_interval = max(1.0, float(keepalive_seconds))
    loop = asyncio.get_running_loop()

    with bridge.subscribe_events(loop) as queue:
        initial_staged = read_staged_extension_metadata()
        last_staged_sig = staged_extension_signature(initial_staged)
        snapshot_payload: dict[str, object] = {
            "type": "snapshot",
            "workspace_id": scope,
            "drafts": bridge.pending_drafts(scope),
            **initial_staged,
        }
        yield f"event: snapshot\ndata: {json.dumps(snapshot_payload, ensure_ascii=False)}\n\n"
        if once:
            return

        emitted = 0
        event_limit = max_events if isinstance(max_events, int) and max_events > 0 else None
        last_keepalive_at = time.monotonic()

        while event_limit is None or emitted < event_limit:
            if await is_disconnected():
                break
            try:
                event = await asyncio.wait_for(queue.get(), timeout=poll_timeout)
            except TimeoutError:
                if await is_disconnected():
                    break
                current_staged = read_staged_extension_metadata()
                current_sig = staged_extension_signature(current_staged)
                if current_sig != last_staged_sig and (current_sig[0] or current_sig[1]):
                    last_staged_sig = current_sig
                    frame_payload: dict[str, object] = {
                        "type": "workspace_event",
                        "kind": "staged_extension_updated",
                        "seq": 0,
                        "workspace_id": scope,
                        "session_id": "",
                        **current_staged,
                    }
                    yield (
                        "event: workspace_event\n"
                        f"data: {json.dumps(frame_payload, ensure_ascii=False)}\n\n"
                    )
                    emitted += 1
                    last_keepalive_at = time.monotonic()
                    continue
                now = time.monotonic()
                if now - last_keepalive_at >= keepalive_interval:
                    yield ": keepalive\n\n"
                    last_keepalive_at = now
                continue

            event_ws = str(event.get("workspace_id") or "").strip()
            if event_ws not in {scope, "*"}:
                continue
            kind = str(event.get("kind") or "updated")
            extra_fields: dict[str, str] = {}
            if kind == "staged_extension_updated":
                extra_fields = build_staged_extension_fields(
                    version=event.get("staged_extension_version") or "",
                    content_hash=event.get("staged_extension_hash") or "",
                )
                if not extra_fields:
                    extra_fields = read_staged_extension_metadata(force=True)
                sig = staged_extension_signature(extra_fields)
                if sig[0] or sig[1]:
                    last_staged_sig = sig
            frame_payload = {
                "type": "workspace_event",
                "kind": kind,
                "seq": event.get("seq") if isinstance(event.get("seq"), int) else 0,
                "workspace_id": scope,
                "session_id": str(event.get("session_id") or ""),
                **extra_fields,
            }
            yield (
                "event: workspace_event\n"
                f"data: {json.dumps(frame_payload, ensure_ascii=False)}\n\n"
            )
            emitted += 1
            last_keepalive_at = time.monotonic()
