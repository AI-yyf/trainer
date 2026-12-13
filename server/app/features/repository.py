"""Composed persistence root: connection pool + per-slice repositories + ordered schema.

Every method body lives in the slice that owns its data; this module only wires
the pool, the slice repositories, and the deterministic schema/migration order."""

from __future__ import annotations

from pathlib import Path

from ..platform.db import SqliteConnectionPool, apply_schema, backup_sqlite_database
from .coach.repo import COACH_SCHEMA, CoachRepository
from .learning.repo import LEARNING_SCHEMA, LearningRepository
from .library.repo import LIBRARY_SCHEMA, LibraryRepository
from .providers.repo import PROVIDERS_SCHEMA, ProvidersRepository
from .workspace.repo import WORKSPACE_SCHEMA, WorkspaceRepository

SCHEMA_USER_VERSION = 2


class TrainerRepository(
    SqliteConnectionPool,
    WorkspaceRepository,
    LearningRepository,
    LibraryRepository,
    CoachRepository,
    ProvidersRepository,
):
    """Single persistence entry point composed from the slice repositories."""

    def __init__(self, database_path: Path) -> None:
        SqliteConnectionPool.__init__(self, database_path)
        self._initialize()

    def _initialize(self) -> None:
        needs_backup = False
        if self.database_path.is_file() and self.database_path.stat().st_size > 0:
            with self._connect() as probe_conn:
                ver_row = probe_conn.execute("PRAGMA user_version").fetchone()
                current_user_version = int(ver_row[0]) if ver_row is not None else 0
                if current_user_version < SCHEMA_USER_VERSION:
                    needs_backup = True
                row = probe_conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name='identity_schema_migrations'"
                ).fetchone()
                if row is None:
                    needs_backup = True
                else:
                    done = {
                        str(r["migration_id"])
                        for r in probe_conn.execute("SELECT migration_id FROM identity_schema_migrations").fetchall()
                    }
                    if not {"workspace_identity_v1", "global_memory_v1"}.issubset(done):
                        needs_backup = True
        if needs_backup:
            backup_sqlite_database(self.database_path, reason="schema-migration")
        with self._connect() as connection:
            apply_schema(
                connection,
                WORKSPACE_SCHEMA,
                LEARNING_SCHEMA,
                LIBRARY_SCHEMA,
                COACH_SCHEMA,
                PROVIDERS_SCHEMA,
            )
            self._migrate_library_asset_schema(connection)
            self._migrate_legacy_workspace_identity(connection)
            self._migrate_legacy_memory_to_global(connection)
            self._backfill_structured_memory_columns(connection)
            self._backfill_session_columns(connection)
            connection.execute(f"PRAGMA user_version = {SCHEMA_USER_VERSION}")
