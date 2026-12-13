"""Provider slice persistence: capability cache rows."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

PROVIDERS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS provider_capability (
        cache_key TEXT PRIMARY KEY,
        states_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    """,
)


class ProvidersRepository:
    """Observed provider capability truth that must survive sidecar restarts."""
    if TYPE_CHECKING:
        _connect: Any

    def save_provider_capability(self, cache_key: str, states: dict[str, str]) -> None:
        """Upsert observed provider capability truth (survives sidecar restarts)."""
        from datetime import UTC, datetime

        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO provider_capability (cache_key, states_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    states_json = excluded.states_json,
                    updated_at = excluded.updated_at
                """,
                (cache_key, json.dumps(states), datetime.now(UTC).isoformat()),
            )

    def list_provider_capabilities(self) -> list[tuple[str, dict[str, str]]]:
        """Most-recently-updated capability truth first."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT cache_key, states_json FROM provider_capability ORDER BY updated_at DESC"
            ).fetchall()
        return [(row["cache_key"], json.loads(row["states_json"])) for row in rows]
