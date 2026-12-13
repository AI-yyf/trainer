"""attempt_store helpers: _SCHEMA, utc_now, _ACTIVE_STATUSES, content_hash."""

from __future__ import annotations

import hashlib

from ....core.model_domains.foundations_and_provider import utc_now_iso

_SCHEMA = """
CREATE TABLE IF NOT EXISTS training_attempts (
    attempt_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS training_evidence (
    evidence_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_training_attempts_card
    ON training_attempts(workspace_id, card_id);
CREATE INDEX IF NOT EXISTS idx_training_evidence_attempt
    ON training_evidence(attempt_id);
"""


def utc_now() -> str:
    return utc_now_iso()

_ACTIVE_STATUSES = ("active", "answered", "implemented", "verified")


def content_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()
