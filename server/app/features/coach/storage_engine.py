"""Lossless content-addressed cold blobs and slim idempotency codec for Coach persistence."""

from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
from typing import Any

from ...core.models import utc_now_iso
from ...platform.compression import (
    COMPRESSION_THRESHOLD_BYTES,
    compress_bytes,
    decode_json_payload,
    decompress_bytes,
    encode_json_payload,
)
from .blob_gc import (
    BLOB_REF_SCHEMA,
    blob_owned_by_workspace,
    delete_session_blob_refs,
    gc_orphan_turn_blobs,
    record_turn_blob_ref,
    register_payload_blob_refs,
    sync_session_blob_refs,
)
from .session_tree import (
    SESSION_TREE_SCHEMA,
    append_session_node,
    find_session_message_node_id,
    fork_session_tree,
    list_active_session_messages,
    list_session_nodes,
    prune_idempotency_cache,
    record_compaction_node,
    sync_session_nodes_from_payload,
)

logger = logging.getLogger(__name__)

__all__ = [
    "BLOB_REF_KEY",
    "COACH_STORAGE_ENGINE_SCHEMA",
    "IDEM_SLIM_KEY",
    "append_session_node",
    "blob_owned_by_workspace",
    "compact_idempotency_payload",
    "decode_stored_row",
    "delete_session_blob_refs",
    "encode_stored_row",
    "externalize_heavy_fields",
    "find_session_message_node_id",
    "fork_session_tree",
    "gc_orphan_turn_blobs",
    "get_turn_blob",
    "hydrate_heavy_fields",
    "is_blob_ref",
    "list_active_session_messages",
    "list_session_nodes",
    "prune_idempotency_cache",
    "put_turn_blob",
    "reconstruct_idempotency_payload",
    "record_compaction_node",
    "register_payload_blob_refs",
    "strip_heavy_fields_for_transport",
    "strip_snapshot_for_transport",
    "sync_session_blob_refs",
    "sync_session_nodes_from_payload",
]

BLOB_REF_KEY = "__trainer_blob__"
IDEM_SLIM_KEY = "__trainer_idem_slim__"
PREVIEW_CHARS = 240
HEAVY_TEXT_KEYS = frozenset(
    {"reasoning", "thinking", "content", "output", "result", "llm_content", "ui_details", "arguments"}
)

COACH_STORAGE_ENGINE_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS turn_blobs (
        sha256 TEXT PRIMARY KEY,
        codec TEXT NOT NULL,
        raw_bytes INTEGER NOT NULL,
        data BLOB NOT NULL,
        created_at TEXT NOT NULL
    );
    """,
    *BLOB_REF_SCHEMA,
    *SESSION_TREE_SCHEMA,
)


def is_blob_ref(value: Any) -> bool:
    return isinstance(value, dict) and isinstance(value.get(BLOB_REF_KEY), str) and len(value[BLOB_REF_KEY]) == 64


def put_turn_blob(
    conn: sqlite3.Connection,
    raw_text: str,
    *,
    workspace_id: str = "",
    session_id: str = "",
) -> str:
    """Content-address and store UTF-8 text in ``turn_blobs``; record workspace ownership ref."""
    raw = raw_text.encode("utf-8")
    digest = hashlib.sha256(raw).hexdigest()
    codec, data = compress_bytes(raw)
    conn.execute(
        """
        INSERT OR IGNORE INTO turn_blobs (sha256, codec, raw_bytes, data, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (digest, codec, len(raw), data, utc_now_iso()),
    )
    if workspace_id:
        record_turn_blob_ref(conn, workspace_id=workspace_id, session_id=session_id, sha256=digest)
    return digest


def get_turn_blob(
    conn: sqlite3.Connection,
    sha256: str,
    *,
    workspace_id: str | None = None,
) -> str | None:
    """Fetch and transparently decompress one blob by SHA-256 (with optional workspace gate)."""
    cleaned = str(sha256 or "").strip().lower()
    if len(cleaned) != 64:
        return None
    if workspace_id is not None and not blob_owned_by_workspace(conn, cleaned, workspace_id):
        return None
    row = conn.execute("SELECT codec, data FROM turn_blobs WHERE sha256 = ? LIMIT 1", (cleaned,)).fetchone()
    if row is None:
        return None
    return decompress_bytes(str(row["codec"]), row["data"]).decode("utf-8")


def _maybe_externalize_value(
    conn: sqlite3.Connection,
    value: Any,
    *,
    key: str,
    threshold: int,
    workspace_id: str,
    session_id: str,
) -> Any:
    if is_blob_ref(value):
        if workspace_id:
            record_turn_blob_ref(conn, workspace_id=workspace_id, session_id=session_id, sha256=value[BLOB_REF_KEY])
        return value
    if _is_lazy_pointer(value):
        if workspace_id:
            record_turn_blob_ref(conn, workspace_id=workspace_id, session_id=session_id, sha256=value["blob_id"])
        return value
    if isinstance(value, str) and key in HEAVY_TEXT_KEYS:
        raw_bytes = len(value.encode("utf-8"))
        if raw_bytes >= threshold:
            digest = put_turn_blob(conn, value, workspace_id=workspace_id, session_id=session_id)
            return {BLOB_REF_KEY: digest, "raw_bytes": raw_bytes, "preview": value[:PREVIEW_CHARS]}
        return value
    if isinstance(value, dict):
        if key in {"tool_result", "result", "ui_details", "llm_content", "arguments"}:
            serialized = json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)
            raw_bytes = len(serialized.encode("utf-8"))
            if raw_bytes >= threshold:
                digest = put_turn_blob(conn, serialized, workspace_id=workspace_id, session_id=session_id)
                return {BLOB_REF_KEY: digest, "raw_bytes": raw_bytes, "is_json": True, "preview": serialized[:PREVIEW_CHARS]}
        part_type = value.get("type")
        out: dict[str, Any] = {}
        for k, v in value.items():
            if part_type == "reasoning" and k == "text" and isinstance(v, str):
                raw_bytes = len(v.encode("utf-8"))
                if raw_bytes >= threshold:
                    digest = put_turn_blob(conn, v, workspace_id=workspace_id, session_id=session_id)
                    out[k] = {BLOB_REF_KEY: digest, "raw_bytes": raw_bytes, "preview": v[:PREVIEW_CHARS]}
                    continue
            out[k] = _maybe_externalize_value(conn, v, key=k, threshold=threshold, workspace_id=workspace_id, session_id=session_id)
        return out
    if isinstance(value, list):
        return [
            _maybe_externalize_value(conn, item, key=key, threshold=threshold, workspace_id=workspace_id, session_id=session_id)
            for item in value
        ]
    return value


def externalize_heavy_fields(
    conn: sqlite3.Connection,
    payload: dict[str, Any],
    *,
    threshold: int = COMPRESSION_THRESHOLD_BYTES,
    workspace_id: str = "",
    session_id: str = "",
) -> dict[str, Any]:
    """Replace heavy ``reasoning`` / ``tool_result`` / ``arguments`` values with blob refs."""
    result = _maybe_externalize_value(conn, payload, key="", threshold=threshold, workspace_id=workspace_id, session_id=session_id)
    return result if isinstance(result, dict) else payload


def _hydrate_value(conn: sqlite3.Connection, value: Any, *, cache: dict[str, str | None]) -> Any:
    if is_blob_ref(value):
        digest = value[BLOB_REF_KEY]
        if digest not in cache:
            cache[digest] = get_turn_blob(conn, digest)
        restored = cache[digest]
        if restored is None:
            return value
        if value.get("is_json") is True:
            try:
                return json.loads(restored)
            except (TypeError, ValueError):
                return restored
        return restored
    if isinstance(value, dict):
        return {k: _hydrate_value(conn, v, cache=cache) for k, v in value.items()}
    if isinstance(value, list):
        return [_hydrate_value(conn, item, cache=cache) for item in value]
    return value


def hydrate_heavy_fields(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Restore all blob references inside ``payload`` losslessly using a per-call cache."""
    cache: dict[str, str | None] = {}
    restored = _hydrate_value(conn, payload, cache=cache)
    return restored if isinstance(restored, dict) else payload


def _is_lazy_pointer(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and value.get("lazy") is True
        and isinstance(value.get("blob_id"), str)
        and len(value["blob_id"]) == 64
    )


def _persist_lazy_pointer(
    storer: Any,
    text: str,
    *,
    threshold: int,
    workspace_id: str,
    session_id: str,
) -> dict[str, Any] | None:
    raw_bytes = len(text.encode("utf-8"))
    if raw_bytes < threshold or not callable(storer) or not workspace_id:
        return None
    try:
        blob_id = storer(text, workspace_id=workspace_id, session_id=session_id)
    except Exception as exc:
        logger.debug("Falling back to inline transport field after blob persist failure: %s", exc)
        return None
    if isinstance(blob_id, str) and len(blob_id) == 64:
        return {"blob_id": blob_id, "byte_size": raw_bytes, "preview": text[:PREVIEW_CHARS], "lazy": True}
    return None


def strip_heavy_fields_for_transport(
    value: Any,
    *,
    threshold: int = COMPRESSION_THRESHOLD_BYTES,
    repository: Any | None = None,
    workspace_id: str = "",
    session_id: str = "",
) -> Any:
    """Replace heavy fields with lazy pointers ONLY when backed by a persisted ``turn_blobs`` row."""
    if is_blob_ref(value):
        return {
            "blob_id": value[BLOB_REF_KEY],
            "byte_size": int(value.get("raw_bytes") or 0),
            "preview": str(value.get("preview") or "")[:PREVIEW_CHARS],
            "lazy": True,
        }
    if isinstance(value, dict):
        if _is_lazy_pointer(value):
            return value
        storer = getattr(repository, "store_turn_blob", None) if repository is not None else None
        part_type = value.get("type")
        out: dict[str, Any] = {}
        for k, v in value.items():
            if k in {"reasoning", "thinking", "ui_details", "tool_result"} and isinstance(v, str):
                if (ptr := _persist_lazy_pointer(storer, v, threshold=threshold, workspace_id=workspace_id, session_id=session_id)) is not None:
                    out[k] = ptr
                    continue
            elif part_type == "reasoning" and k == "text" and isinstance(v, str):
                if (ptr := _persist_lazy_pointer(storer, v, threshold=threshold, workspace_id=workspace_id, session_id=session_id)) is not None:
                    out[k] = ptr
                    continue
            elif part_type == "tool_result" and k in {"result", "ui_details"} and not _is_lazy_pointer(v):
                if isinstance(v, str):
                    if (ptr := _persist_lazy_pointer(storer, v, threshold=threshold, workspace_id=workspace_id, session_id=session_id)) is not None:
                        out[k] = ptr
                        continue
                elif isinstance(v, dict) and v.get("ok") is not False and not v.get("error"):
                    serialized = json.dumps(v, ensure_ascii=False, separators=(",", ":"), default=str)
                    if (ptr := _persist_lazy_pointer(storer, serialized, threshold=threshold, workspace_id=workspace_id, session_id=session_id)) is not None:
                        out[k] = ptr
                        continue
            out[k] = strip_heavy_fields_for_transport(
                v, threshold=threshold, repository=repository, workspace_id=workspace_id, session_id=session_id
            )
        return out
    if isinstance(value, list):
        return [
            strip_heavy_fields_for_transport(
                item, threshold=threshold, repository=repository, workspace_id=workspace_id, session_id=session_id
            )
            for item in value
        ]
    return value


def strip_snapshot_for_transport(
    snapshot_dict: dict[str, Any],
    *,
    repository: Any | None,
    workspace_id: str,
    session_id: str,
    threshold: int = COMPRESSION_THRESHOLD_BYTES,
) -> dict[str, Any]:
    """Return a shallow copy of ``snapshot_dict`` whose heavy message parts are lazy blob pointers."""
    messages = snapshot_dict.get("messages")
    if not isinstance(messages, list):
        return snapshot_dict
    return {
        **snapshot_dict,
        "messages": strip_heavy_fields_for_transport(
            messages,
            threshold=threshold,
            repository=repository,
            workspace_id=workspace_id,
            session_id=session_id,
        ),
    }


def compact_idempotency_payload(
    conn: sqlite3.Connection,
    payload: dict[str, Any],
    *,
    workspace_id: str = "",
) -> dict[str, Any]:
    """Strip full ``snapshot`` and duplicate ``agent``/``agent_meta`` mirrors for replay cache."""
    if payload.get(IDEM_SLIM_KEY) is True:
        return payload
    session_id = str(payload.get("session_id") or "").strip()
    slim: dict[str, Any] = {IDEM_SLIM_KEY: True}
    for key, value in payload.items():
        if key == "snapshot":
            continue
        if key == "agent" and "agent_meta" in payload and value == payload.get("agent_meta"):
            continue
        if key in {"reply", "assistant_reply"} and isinstance(value, str) and len(value.encode("utf-8")) >= COMPRESSION_THRESHOLD_BYTES:
            slim[f"{key}_blob_ref"] = put_turn_blob(conn, value, workspace_id=workspace_id, session_id=session_id)
            continue
        slim[key] = _maybe_externalize_value(
            conn, value, key=key, threshold=COMPRESSION_THRESHOLD_BYTES, workspace_id=workspace_id, session_id=session_id
        )
    if "agent" in payload and "agent_meta" not in slim:
        slim["agent_meta"] = slim.pop("agent")
    return slim


def reconstruct_idempotency_payload(conn: sqlite3.Connection, stored: dict[str, Any]) -> dict[str, Any]:
    """Rehydrate a slim idempotency record back to the caller-expected response shape."""
    if stored.get(IDEM_SLIM_KEY) is not True:
        return stored
    restored: dict[str, Any] = {}
    for key, value in stored.items():
        if key == IDEM_SLIM_KEY:
            continue
        if key.endswith("_blob_ref") and isinstance(value, str):
            target_key = key[: -len("_blob_ref")]
            blob = get_turn_blob(conn, value)
            if blob is not None:
                restored[target_key] = blob
            continue
        restored[key] = value
    restored = hydrate_heavy_fields(conn, restored)
    if "agent_meta" in restored and "agent" not in restored:
        restored["agent"] = restored["agent_meta"]
    return restored


def decode_stored_row(value: bytes | bytearray | memoryview | str) -> Any:
    return decode_json_payload(value)


def encode_stored_row(payload: Any) -> bytes:
    return encode_json_payload(payload)
