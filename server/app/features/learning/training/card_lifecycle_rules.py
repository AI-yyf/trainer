"""card_lifecycle helpers: _DEPENDENCY_KEY_ALIASES, _LEARNING_PHASE_ORDER, _CARD_PRIORITY, _ALLOWED_STATUS_TRANSITIONS, _normalize_dependency_key, _record_training_event, _record_persisted_card_activity."""

from __future__ import annotations

import logging
import re
import sqlite3
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ....core.event_ledger import (
    EVENT_EVALUATION_FEEDBACK_RECORDED,
)
from ....core.models import (
    TrainingCardCandidateSnapshot,
)
from .handoff import TrainingPhase

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService
    from ....features.learning.memory.structured_memory_service import StructuredMemoryService

logger = logging.getLogger(__name__)

_DEPENDENCY_KEY_ALIASES = {
    "react.js": "react",
    "reactjs": "react",
    "fast api": "fastapi",
    "python decorators": "python-decorators",
    "css flexbox": "css-flexbox",
    "depends": "fastapi",
    "fastapi depends": "fastapi",
}

_LEARNING_PHASE_ORDER = {phase.value: index for index, phase in enumerate(TrainingPhase)}

_CARD_PRIORITY = {
    "needs_primer": 0,
    "active": 1,
    "candidate": 2,
    "answered": 3,
    "implemented": 4,
    "reviewed": 5,
    "fed_back": 6,
    "blocked": 7,
    "skipped": 8,
    "archived": 9,
}

_ALLOWED_STATUS_TRANSITIONS = {
    "candidate": {"active", "needs_primer", "skipped", "blocked"},
    "active": {"needs_primer", "answered", "implemented", "completed", "skipped", "blocked"},
    "needs_primer": {"active", "skipped", "blocked"},
    "answered": {"active", "implemented", "completed", "reviewed"},
    "implemented": {"reviewed", "completed"},
    "completed": {"reviewed"},
    "reviewed": {"fed_back", "archived"},
    "fed_back": {"archived"},
    "blocked": {"active"},
    "skipped": {"active"},
    "archived": set(),
}


def _normalize_dependency_key(value: str) -> str:
    lowered = value.strip().lower()
    if lowered in _DEPENDENCY_KEY_ALIASES:
        return _DEPENDENCY_KEY_ALIASES[lowered]
    return re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")


def _record_training_event(
    structured: StructuredMemoryService,
    *,
    event_type: str,
    payload: dict[str, Any],
    created_at: str,
) -> dict[str, Any]:
    entry = {
        "event_id": f"evt-{uuid4().hex[:10]}",
        "event_type": event_type,
        "created_at": created_at,
        **payload,
    }
    structured._training_event_ledger.append(entry)
    structured._training_event_ledger = structured._training_event_ledger[-80:]
    return entry


def _record_persisted_card_activity(
    memory: MemoryService,
    workspace_id: str,
    card: TrainingCardCandidateSnapshot,
    event_type: str,
    event_key: str,
    result: str = "",
    *,
    verification_state: str = "",
    assistance_level: str = "",
    transaction: sqlite3.Connection | None = None,
) -> None:
    if memory._event_ledger is None:
        return
    binding = card.plan_binding
    try:
        canonical_ws = memory._canonical_workspace_id(workspace_id)
        payload_ref: dict[str, Any] = {
            "card_id": card.card_id,
            "title": card.title,
            "status": card.status,
            "result": result,
            "plan_id": binding.plan_id if binding else "",
            "stage_id": binding.stage_id if binding else "",
            "resource_id": card.resource_id,
            "resource_version_id": card.resource_version_id,
            "resource_content_hash": card.resource_content_hash,
        }
        if verification_state:
            payload_ref["verification_state"] = verification_state
        if assistance_level:
            payload_ref["assistance_level"] = assistance_level
        memory._event_ledger.record_event(
            event_type,
            project_id=canonical_ws,
            workspace_id=canonical_ws,
            scope="training",
            actor="system" if event_type == EVENT_EVALUATION_FEEDBACK_RECORDED else "learner",
            idempotency_key=f"{event_type}:{card.card_id}:{event_key}",
            payload_ref=payload_ref,
            transaction=transaction,
        )
    except Exception:
        if transaction is not None:
            raise
        logger.exception("Could not record persisted training activity in the event ledger")
