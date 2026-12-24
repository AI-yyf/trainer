"""Workspace slice persistence: context resolution, aliases, project context bundles."""

from __future__ import annotations

import contextlib
import json
import os
import re
import sqlite3
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING, Any

from ....core.models import (
    GlobalPlanProjectLink,
    LearningPlan,
    ProjectContext,
    ProjectProvisioning,
    TrainerProject,
    TrainerRoot,
    UserProfile,
)
from ..provisioning_paths import canonical_workspace_path_key

CONTEXTS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS project_contexts (
        context_id TEXT PRIMARY KEY,
        root_id TEXT NOT NULL,
        project_id TEXT NOT NULL UNIQUE,
        legacy_workspace_id TEXT UNIQUE,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_project_contexts_root
    ON project_contexts(root_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS workspace_context_aliases (
        alias TEXT PRIMARY KEY,
        context_id TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_workspace_context_aliases_context
    ON workspace_context_aliases(context_id);
    """,
)

WINDOWS_WORKSPACE_ALIAS_PATTERN = re.compile(r"^[A-Za-z]:[\\/]")


class WorkspaceContextRepository:
    """Workspace context ids, aliases, and project context bundles."""
    if TYPE_CHECKING:
        _connect: Any
        _load_project_provisioning: Any

    def resolve_context_id(self, context_id_or_alias: str | None) -> str | None:
        normalized = str(context_id_or_alias or "").strip()
        if not normalized:
            return None
        with self._connect() as connection:
            return self._resolve_context_id(connection, normalized)

    @staticmethod
    def _windows_workspace_alias_key(alias: str) -> str | None:
        normalized = alias.strip()
        if not WINDOWS_WORKSPACE_ALIAS_PATTERN.match(normalized):
            return None
        if os.name == "nt":
            with contextlib.suppress(OSError, RuntimeError):
                return str(PureWindowsPath(str(Path(normalized).resolve(strict=False)))).casefold()
        return str(PureWindowsPath(normalized.replace("/", "\\"))).casefold()

    @staticmethod
    def _posix_workspace_alias_key(alias: str) -> str | None:
        normalized = alias.strip()
        if not normalized or not (normalized.startswith("/") or normalized.startswith("~")):
            return None
        try:
            return str(Path(normalized).expanduser().resolve(strict=False))
        except (OSError, RuntimeError):
            return None

    @classmethod
    def _resolve_workspace_alias_context(
        cls,
        connection: sqlite3.Connection,
        alias: str,
    ) -> str | None:
        windows_key = cls._windows_workspace_alias_key(alias)
        if windows_key is None:
            row = connection.execute(
                "SELECT context_id FROM workspace_context_aliases WHERE alias = ? LIMIT 1",
                (alias,),
            ).fetchone()
            if row is not None:
                return str(row["context_id"])
            posix_key = cls._posix_workspace_alias_key(alias)
            if posix_key is None:
                return None
            if posix_key != alias:
                row = connection.execute(
                    "SELECT context_id FROM workspace_context_aliases WHERE alias = ? LIMIT 1",
                    (posix_key,),
                ).fetchone()
                if row is not None:
                    return str(row["context_id"])
            posix_matches = {
                str(r["context_id"])
                for r in connection.execute(
                    "SELECT alias, context_id FROM workspace_context_aliases "
                    "WHERE alias LIKE '/%' OR alias LIKE '~%'"
                ).fetchall()
                if cls._posix_workspace_alias_key(str(r["alias"])) == posix_key
            }
            if len(posix_matches) > 1:
                raise ValueError("Conflicting POSIX symlink workspace aliases.")
            return next(iter(posix_matches), None)

        matches = {
            str(row["context_id"])
            for row in connection.execute(
                "SELECT alias, context_id FROM workspace_context_aliases"
            ).fetchall()
            if cls._windows_workspace_alias_key(str(row["alias"])) == windows_key
        }
        if len(matches) > 1:
            raise ValueError("Conflicting case-insensitive Windows workspace aliases.")
        return next(iter(matches), None)

    @classmethod
    def _ensure_workspace_alias_available(
        cls,
        connection: sqlite3.Connection,
        alias: str,
        context_id: str,
    ) -> None:
        existing_context_id = cls._resolve_workspace_alias_context(connection, alias)
        if existing_context_id is not None and existing_context_id != context_id:
            raise ValueError("The legacy workspace alias already belongs to another context.")

    @classmethod
    def _resolve_context_id(cls, connection: sqlite3.Connection, context_id_or_alias: str) -> str | None:
        context = connection.execute(
            "SELECT context_id FROM project_contexts WHERE context_id = ? LIMIT 1",
            (context_id_or_alias,),
        ).fetchone()
        if context is not None:
            return str(context["context_id"])
        return cls._resolve_workspace_alias_context(connection, context_id_or_alias)

    def get_project_context(self, context_id_or_alias: str) -> ProjectContext | None:
        with self._connect() as connection:
            context_id = self._resolve_context_id(connection, context_id_or_alias)
            if context_id is None:
                return None
            row = connection.execute(
                "SELECT payload FROM project_contexts WHERE context_id = ? LIMIT 1",
                (context_id,),
            ).fetchone()
        return ProjectContext.model_validate_json(row["payload"]) if row else None

    def get_project_context_for_project(self, project_id: str) -> ProjectContext | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM project_contexts WHERE project_id = ? LIMIT 1",
                (project_id,),
            ).fetchone()
        return ProjectContext.model_validate_json(row["payload"]) if row else None

    def list_context_aliases(self, context_id_or_alias: str) -> list[str]:
        with self._connect() as connection:
            context_id = self._resolve_context_id(connection, context_id_or_alias)
            if context_id is None:
                return []
            rows = connection.execute(
                """
                SELECT alias FROM workspace_context_aliases
                WHERE context_id = ?
                ORDER BY created_at ASC, alias ASC
                """,
                (context_id,),
            ).fetchall()
        return [str(row["alias"]) for row in rows]

    def create_project_context_bundle(
        self,
        *,
        root: TrainerRoot,
        project: TrainerProject,
        context: ProjectContext,
        profile: UserProfile,
        plan: LearningPlan | None,
        structured_memory: dict[str, Any],
        session_payload: dict[str, Any],
        global_plan_link: GlobalPlanProjectLink | None = None,
    ) -> ProjectProvisioning:
        """Persist one Root/Project/Context and its lane state atomically."""

        if project.root_id != root.root_id:
            raise ValueError("Project does not belong to the supplied Trainer root.")
        if context.root_id != root.root_id or context.project_id != project.project_id:
            raise ValueError("Project context does not match the supplied Root/Project identity.")
        if plan is not None and plan.id != context.project_plan_id:
            raise ValueError("Project plan identity does not match the project context.")
        if str(session_payload.get("session_id") or "").strip() != context.agent_session_id:
            raise ValueError("Project session identity does not match the project context.")
        if str(session_payload.get("workspace_id") or "").strip() != context.context_id:
            raise ValueError("Project session must be stored under its context ID.")
        if global_plan_link is not None and (
            global_plan_link.workspace_id != context.context_id
            or global_plan_link.project_plan_id != context.project_plan_id
            or global_plan_link.global_plan_id != context.global_plan_id
        ):
            raise ValueError("Global-plan link does not match the project context.")

        root_payload = root.model_dump_json()
        project_payload = project.model_dump_json()
        context_payload = context.model_dump_json()
        profile_payload = profile.model_dump_json()
        plan_payload = plan.model_dump_json() if plan is not None else None
        structured_payload = json.dumps(structured_memory)
        session_serialized = json.dumps(session_payload)
        link_payload = global_plan_link.model_dump_json() if global_plan_link is not None else None

        with self._connect(immediate=True) as connection:
            existing = connection.execute(
                "SELECT context_id FROM project_contexts WHERE project_id = ? LIMIT 1",
                (project.project_id,),
            ).fetchone()
            if existing is not None:
                loaded = self._load_project_provisioning(connection, str(existing["context_id"]))
                if loaded is None:
                    raise RuntimeError("Existing project context is incomplete.")
                if loaded.root_id != root.root_id or loaded.project_id != project.project_id:
                    raise ValueError("Project identity conflicts with an existing context.")
                return loaded

            target_root_key = canonical_workspace_path_key(root.root_path)
            root_path_conflict = connection.execute(
                "SELECT root_id FROM trainer_roots WHERE root_path = ? LIMIT 1",
                (root.root_path,),
            ).fetchone()
            if root_path_conflict is None:
                for row in connection.execute("SELECT root_id, root_path FROM trainer_roots").fetchall():
                    if canonical_workspace_path_key(str(row["root_path"])) == target_root_key:
                        root_path_conflict = row
                        break
            if root_path_conflict is not None and str(root_path_conflict["root_id"]) != root.root_id:
                raise ValueError("A different Trainer root already owns this path.")
            connection.execute(
                """
                INSERT INTO trainer_roots (root_id, root_path, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(root_id) DO NOTHING
                """,
                (root.root_id, root.root_path, root_payload),
            )
            target_project_key = canonical_workspace_path_key(project.project_path)
            project_path_conflict = connection.execute(
                """
                SELECT project_id FROM trainer_projects
                WHERE root_id = ? AND project_path = ?
                LIMIT 1
                """,
                (project.root_id, project.project_path),
            ).fetchone()
            if project_path_conflict is None:
                for row in connection.execute(
                    "SELECT project_id, project_path FROM trainer_projects WHERE root_id = ?",
                    (project.root_id,),
                ).fetchall():
                    if canonical_workspace_path_key(str(row["project_path"])) == target_project_key:
                        project_path_conflict = row
                        break
            if project_path_conflict is not None and str(project_path_conflict["project_id"]) != project.project_id:
                raise ValueError("A different project already owns this path under the Trainer root.")
            connection.execute(
                """
                INSERT INTO trainer_projects (project_id, root_id, project_path, payload)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(project_id) DO NOTHING
                """,
                (project.project_id, project.root_id, project.project_path, project_payload),
            )
            if context.legacy_workspace_id:
                self._ensure_workspace_alias_available(
                    connection,
                    context.legacy_workspace_id,
                    context.context_id,
                )
            connection.execute(
                """
                INSERT INTO project_contexts (
                    context_id, root_id, project_id, legacy_workspace_id, payload
                )
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    context.context_id,
                    context.root_id,
                    context.project_id,
                    context.legacy_workspace_id,
                    context_payload,
                ),
            )
            if context.legacy_workspace_id:
                connection.execute(
                    """
                    INSERT INTO workspace_context_aliases (alias, context_id, created_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(alias) DO NOTHING
                    """,
                    (context.legacy_workspace_id, context.context_id, context.created_at),
                )
            connection.execute(
                """
                INSERT INTO user_profile (workspace_id, payload)
                VALUES (?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET payload = excluded.payload
                """,
                (context.context_id, profile_payload),
            )
            if plan is not None and plan_payload is not None:
                connection.execute(
                    """
                    INSERT INTO learning_plan (plan_id, workspace_id, payload)
                    VALUES (?, ?, ?)
                    """,
                    (plan.id, context.context_id, plan_payload),
                )
            connection.execute(
                """
                INSERT INTO structured_memory (workspace_id, payload)
                VALUES (?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET payload = excluded.payload
                """,
                (context.context_id, structured_payload),
            )
            connection.execute(
                """
                INSERT INTO sessions (session_id, workspace_id, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    workspace_id = excluded.workspace_id,
                    payload = excluded.payload
                """,
                (context.agent_session_id, context.context_id, session_serialized),
            )
            if global_plan_link is not None and link_payload is not None:
                connection.execute(
                    """
                    INSERT INTO global_plan_project_links (
                        global_plan_id, workspace_id, project_plan_id, payload
                    )
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(global_plan_id, workspace_id) DO UPDATE SET
                        project_plan_id = excluded.project_plan_id,
                        payload = excluded.payload
                    """,
                    (
                        global_plan_link.global_plan_id,
                        global_plan_link.workspace_id,
                        global_plan_link.project_plan_id,
                        link_payload,
                    ),
                )
            loaded = self._load_project_provisioning(connection, context.context_id)
            if loaded is None:
                raise RuntimeError("Project context could not be read after creation.")
            return loaded
