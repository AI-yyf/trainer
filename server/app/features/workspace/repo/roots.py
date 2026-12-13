"""Workspace slice persistence: roots, projects, provisioning, admission, reconcile."""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from ....core.models import (
    ProjectContext,
    ProjectProvisioning,
    TrainerProject,
    TrainerRoot,
    utc_now_iso,
)
from ..provisioning_paths import (
    canonical_workspace_path_key,
    workspace_path_is_within,
    workspace_paths_equal,
)

ROOTS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS project_provisionings (
        workspace_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_project_provisionings_project
    ON project_provisionings(project_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS trainer_roots (
        root_id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS trainer_projects (
        project_id TEXT PRIMARY KEY,
        root_id TEXT NOT NULL,
        project_path TEXT NOT NULL,
        payload TEXT NOT NULL,
        UNIQUE(root_id, project_path)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_trainer_projects_root
    ON trainer_projects(root_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS workspace_admission_modes (
        workspace_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS memory_share_grants (
        source_workspace_id TEXT NOT NULL,
        target_workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (source_workspace_id, target_workspace_id)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_memory_share_grants_target
    ON memory_share_grants(target_workspace_id);
    """,
)


class WorkspaceRootRepository:
    """Trainer roots, projects, provisioning, admission mode, and reconciliation."""
    if TYPE_CHECKING:
        _connect: Any
        _resolve_context_id: Any

    def get_trainer_root(self, root_id: str) -> TrainerRoot | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM trainer_roots WHERE root_id = ? LIMIT 1",
                (root_id,),
            ).fetchone()
        return TrainerRoot.model_validate_json(row["payload"]) if row else None

    @staticmethod
    def _find_root_row_by_path(connection: sqlite3.Connection, root_path: str) -> sqlite3.Row | None:
        row = connection.execute(
            "SELECT root_id, root_path, payload FROM trainer_roots WHERE root_path = ? LIMIT 1",
            (root_path,),
        ).fetchone()
        if row is not None:
            return row
        target_key = canonical_workspace_path_key(root_path)
        for candidate in connection.execute(
            "SELECT root_id, root_path, payload FROM trainer_roots"
        ).fetchall():
            if canonical_workspace_path_key(str(candidate["root_path"])) == target_key:
                return candidate
        return None

    @staticmethod
    def _find_project_row_by_path(
        connection: sqlite3.Connection, root_id: str, project_path: str
    ) -> sqlite3.Row | None:
        row = connection.execute(
            """
            SELECT project_id, project_path, payload FROM trainer_projects
            WHERE root_id = ? AND project_path = ?
            LIMIT 1
            """,
            (root_id, project_path),
        ).fetchone()
        if row is not None:
            return row
        target_key = canonical_workspace_path_key(project_path)
        for candidate in connection.execute(
            "SELECT project_id, project_path, payload FROM trainer_projects WHERE root_id = ?",
            (root_id,),
        ).fetchall():
            if canonical_workspace_path_key(str(candidate["project_path"])) == target_key:
                return candidate
        return None

    def get_trainer_root_by_path(self, root_path: str) -> TrainerRoot | None:
        with self._connect() as connection:
            row = self._find_root_row_by_path(connection, root_path)
        return TrainerRoot.model_validate_json(row["payload"]) if row else None

    def list_trainer_roots(self) -> list[TrainerRoot]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT payload FROM trainer_roots ORDER BY rowid DESC"
            ).fetchall()
        return [TrainerRoot.model_validate_json(row["payload"]) for row in rows]

    def register_trainer_root(self, root: TrainerRoot) -> TrainerRoot:
        """Persist a selected root without creating a project or bypassing authority."""
        with self._connect(immediate=True) as connection:
            by_id = connection.execute(
                "SELECT payload FROM trainer_roots WHERE root_id = ? LIMIT 1",
                (root.root_id,),
            ).fetchone()
            by_path = self._find_root_row_by_path(connection, root.root_path)
            if by_id is not None:
                current = TrainerRoot.model_validate_json(by_id["payload"])
                if by_path is not None and str(by_path["root_id"]) != root.root_id:
                    raise ValueError("Another Trainer root already owns this path.")
                if workspace_paths_equal(current.root_path, root.root_path):
                    return current
                return self.reconcile_trainer_root(root.root_id, root.root_path)
            if by_path is not None:
                return TrainerRoot.model_validate_json(by_path["payload"])
            connection.execute(
                "INSERT INTO trainer_roots (root_id, root_path, payload) VALUES (?, ?, ?)",
                (root.root_id, root.root_path, root.model_dump_json()),
            )
        return root

    def get_trainer_project(self, project_id: str) -> TrainerProject | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM trainer_projects WHERE project_id = ? LIMIT 1",
                (project_id,),
            ).fetchone()
        return TrainerProject.model_validate_json(row["payload"]) if row else None

    def get_trainer_project_by_path(self, root_id: str, project_path: str) -> TrainerProject | None:
        with self._connect() as connection:
            row = self._find_project_row_by_path(connection, root_id, project_path)
        return TrainerProject.model_validate_json(row["payload"]) if row else None

    def list_trainer_projects(self, root_id: str) -> list[TrainerProject]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT payload FROM trainer_projects WHERE root_id = ? ORDER BY rowid ASC",
                (root_id,),
            ).fetchall()
        return [TrainerProject.model_validate_json(row["payload"]) for row in rows]

    def get_project_provisioning(self, context_id_or_alias: str) -> ProjectProvisioning | None:
        with self._connect() as connection:
            context_id = self._resolve_context_id(connection, context_id_or_alias)
            if context_id is None:
                return None
            return self._load_project_provisioning(connection, context_id)

    @staticmethod
    def _load_project_provisioning(
        connection: sqlite3.Connection,
        context_id: str,
    ) -> ProjectProvisioning | None:
        row = connection.execute(
            """
            SELECT
                contexts.payload AS context_payload,
                roots.payload AS root_payload,
                projects.payload AS project_payload
            FROM project_contexts AS contexts
            JOIN trainer_roots AS roots ON roots.root_id = contexts.root_id
            JOIN trainer_projects AS projects ON projects.project_id = contexts.project_id
            WHERE contexts.context_id = ?
            LIMIT 1
            """,
            (context_id,),
        ).fetchone()
        if row is None:
            return None
        context = ProjectContext.model_validate_json(row["context_payload"])
        root = TrainerRoot.model_validate_json(row["root_payload"])
        project = TrainerProject.model_validate_json(row["project_payload"])
        return ProjectProvisioning(
            contextId=context.context_id,
            rootId=context.root_id,
            projectId=context.project_id,
            projectMemoryId=context.project_memory_id,
            projectPlanId=context.project_plan_id,
            projectTrainingId=context.project_training_id,
            projectAgentContextId=context.project_agent_context_id,
            agentSessionId=context.agent_session_id,
            legacyWorkspaceId=context.legacy_workspace_id,
            globalPlanId=context.global_plan_id,
            status=context.status,
            revision=context.revision,
            createdAt=context.created_at,
            updatedAt=context.updated_at,
            workspaceId=context.context_id,
            rootPath=root.root_path,
            projectPath=project.project_path,
            projectName=project.project_name,
            rootRevision=root.revision,
            projectRevision=project.revision,
        )

    def save_workspace_admission_mode(self, workspace_id: str, mode: str) -> None:
        """Persist the authoritative admission mode for a workspace.

        Browse-only admission must survive a sidecar restart: a workspace the learner
        chose to open read-only stays read-only until it is explicitly adopted, even if
        the host has not re-reported the decision yet.
        """
        cleaned_workspace = str(workspace_id or "").strip()
        cleaned_mode = str(mode or "").strip().lower()
        if not cleaned_workspace or not cleaned_mode:
            return
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO workspace_admission_modes (workspace_id, mode, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET
                    mode = excluded.mode,
                    updated_at = excluded.updated_at
                """,
                (cleaned_workspace, cleaned_mode, utc_now_iso()),
            )

    def load_workspace_admission_mode(self, workspace_id: str) -> str | None:
        cleaned_workspace = str(workspace_id or "").strip()
        if not cleaned_workspace:
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT mode FROM workspace_admission_modes WHERE workspace_id = ?",
                (cleaned_workspace,),
            ).fetchone()
        mode = str(row["mode"]).strip().lower() if row else ""
        return mode or None

    def reconcile_trainer_root(self, root_id: str, root_path: str) -> TrainerRoot:
        with self._connect(immediate=True) as connection:
            row = connection.execute(
                "SELECT payload FROM trainer_roots WHERE root_id = ? LIMIT 1",
                (root_id,),
            ).fetchone()
            if row is None:
                raise KeyError("Trainer root was not found.")
            current = TrainerRoot.model_validate_json(row["payload"])
            history = list(dict.fromkeys([*current.path_history, current.root_path]))
            updated = current.model_copy(
                update={
                    "root_path": root_path,
                    "path_history": [item for item in history if item != root_path][-24:],
                    "revision": current.revision + 1,
                    "updated_at": utc_now_iso(),
                }
            )
            conflict = self._find_root_row_by_path(connection, root_path)
            if conflict is not None and str(conflict["root_id"]) != root_id:
                raise ValueError("Another Trainer root already owns this path.")
            connection.execute(
                "UPDATE trainer_roots SET root_path = ?, payload = ? WHERE root_id = ?",
                (updated.root_path, updated.model_dump_json(), root_id),
            )
        return updated

    def reconcile_project_location(
        self,
        *,
        root_id: str,
        project_id: str,
        project_path: str,
        project_name: str | None = None,
    ) -> TrainerProject:
        with self._connect(immediate=True) as connection:
            root_row = connection.execute(
                "SELECT payload FROM trainer_roots WHERE root_id = ? LIMIT 1",
                (root_id,),
            ).fetchone()
            if root_row is None:
                raise KeyError("Trainer root was not found.")
            root = TrainerRoot.model_validate_json(root_row["payload"])
            if not workspace_path_is_within(project_path, root.root_path):
                raise ValueError("Project location must stay inside its Trainer root.")
            row = connection.execute(
                "SELECT payload FROM trainer_projects WHERE project_id = ? AND root_id = ? LIMIT 1",
                (project_id, root_id),
            ).fetchone()
            if row is None:
                raise KeyError("Trainer project was not found.")
            current = TrainerProject.model_validate_json(row["payload"])
            history = list(dict.fromkeys([*current.path_history, current.project_path]))
            updated = current.model_copy(
                update={
                    "project_path": project_path,
                    "project_name": (project_name or current.project_name).strip() or current.project_name,
                    "path_history": [item for item in history if item != project_path][-24:],
                    "revision": current.revision + 1,
                    "updated_at": utc_now_iso(),
                }
            )
            conflict = self._find_project_row_by_path(connection, root_id, project_path)
            if conflict is not None and str(conflict["project_id"]) != project_id:
                raise ValueError("Another project already owns this path under the Trainer root.")
            connection.execute(
                """
                UPDATE trainer_projects
                SET project_path = ?, payload = ?
                WHERE project_id = ?
                """,
                (updated.project_path, updated.model_dump_json(), project_id),
            )
        return updated
