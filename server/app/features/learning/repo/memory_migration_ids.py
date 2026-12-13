"""Learning slice persistence: stable ids for the legacy memory migration."""

from __future__ import annotations

import hashlib

LEGACY_MEMORY_MIGRATION_ID = "human-centric-memory-v1"


def _stable_migration_id(prefix: str, *parts: str) -> str:
    joined = "\x1f".join(part.strip() for part in parts)
    digest = hashlib.sha1(joined.encode("utf-8")).hexdigest()[:16]
    return f"mig-{prefix}-{digest}"
