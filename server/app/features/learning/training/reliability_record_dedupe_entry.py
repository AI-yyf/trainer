"""reliability helpers: record_dedupe_entry, as_workspace_record."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ....core.models import utc_now
from .reliability_records import TRAINING_RELIABILITY_DEDUPE_LIMIT


def record_dedupe_entry(
    ledger: dict[str, Any] | None,
    key: str,
    *,
    outcome: str,
    snapshot_revision: int = 0,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Record one executed body in the bounded per-workspace ledger."""
    updated = dict(ledger or {})
    if not key:
        return updated
    updated[key] = {
        "outcome": outcome,
        "snapshot_revision": max(0, int(snapshot_revision or 0)),
        "recorded_at": (now or utc_now()).isoformat(),
    }
    if len(updated) > TRAINING_RELIABILITY_DEDUPE_LIMIT:
        ranked = sorted(
            updated.items(),
            key=lambda item: str((item[1] or {}).get("recorded_at") or ""),
            reverse=True,
        )
        updated = dict(ranked[:TRAINING_RELIABILITY_DEDUPE_LIMIT])
    return updated


def as_workspace_record(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "request_id": str(record.get("request_id") or ""),
        "idempotency_key": str(record.get("idempotency_key") or ""),
        "command_id": str(record.get("command_id") or ""),
        "card_id": str(record.get("card_id") or ""),
        "handoff_id": str(record.get("handoff_id") or ""),
        "phase": str(record.get("phase") or ""),
        "revision": int(record.get("revision") or 1),
        "snapshot_revision": int(record.get("snapshot_revision") or 0),
        "created_at": str(record.get("created_at") or ""),
        "updated_at": str(record.get("updated_at") or ""),
        "acked_at": str(record.get("acked_at") or ""),
        "timeout_at": str(record.get("timeout_at") or ""),
        "cancel_requested": bool(record.get("cancel_requested")),
        "cancel_after": bool(record.get("cancel_after")),
        "timeout_after": bool(record.get("timeout_after")),
        "outcome": str(record.get("outcome") or ""),
        "error": str(record.get("error") or ""),
        "recoverable": bool(record.get("recoverable")),
        "recovery_action": str(record.get("recovery_action") or ""),
        "learning_phase": str(record.get("learning_phase") or ""),
    }
