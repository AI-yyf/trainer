"""Workspace slice persistence: legacy identity migration and storage moves."""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ....core.models import ProjectContext, TrainerProject, TrainerRoot, utc_now_iso

MIGRATION_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS identity_schema_migrations (
        migration_id TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
    );
    """,
)


class WorkspaceMigrationRepository:
    """Legacy workspace identity migration and storage relocation."""
    if TYPE_CHECKING:
        _resolve_workspace_alias_context: Any

    def _migrate_legacy_workspace_identity(self, connection: sqlite3.Connection) -> None:
        migration_id = "project-identity-v1"
        applied = connection.execute(
            "SELECT 1 FROM identity_schema_migrations WHERE migration_id = ? LIMIT 1",
            (migration_id,),
        ).fetchone()
        if applied is not None:
            return
        rows = connection.execute(
            "SELECT workspace_id, payload FROM project_provisionings ORDER BY rowid ASC"
        ).fetchall()
        for row in rows:
            legacy_workspace_id = str(row["workspace_id"])
            existing_alias = self._resolve_workspace_alias_context(connection, legacy_workspace_id)
            if existing_alias is not None:
                continue
            try:
                payload = json.loads(row["payload"])
                project_path = str(payload.get("project_path") or payload.get("projectPath") or "").strip()
                project_name = str(payload.get("project_name") or payload.get("projectName") or "").strip()
                if not project_path or not project_name:
                    raise ValueError("legacy project provisioning lacks a path or name")
                root = TrainerRoot(
                    rootId=f"root-{uuid4().hex}",
                    rootPath=project_path,
                    displayName=project_name,
                )
                project = TrainerProject(
                    projectId=f"project-{uuid4().hex}",
                    rootId=root.root_id,
                    projectPath=project_path,
                    projectName=project_name,
                )
                context = ProjectContext(
                    contextId=f"context-{uuid4().hex}",
                    rootId=root.root_id,
                    projectId=project.project_id,
                    projectMemoryId=str(payload.get("project_memory_id") or payload.get("projectMemoryId") or "").strip(),
                    projectPlanId=str(payload.get("project_plan_id") or payload.get("projectPlanId") or "").strip(),
                    projectTrainingId=str(payload.get("project_training_id") or payload.get("projectTrainingId") or "").strip(),
                    projectAgentContextId=str(
                        payload.get("project_agent_context_id") or payload.get("projectAgentContextId") or ""
                    ).strip(),
                    agentSessionId=str(payload.get("agent_session_id") or payload.get("agentSessionId") or "").strip(),
                    legacyWorkspaceId=legacy_workspace_id,
                    globalPlanId=payload.get("global_plan_id") or payload.get("globalPlanId"),
                )
            except (TypeError, ValueError, json.JSONDecodeError) as exc:
                raise RuntimeError("Legacy project provisioning cannot be migrated safely.") from exc
            connection.execute(
                "INSERT INTO trainer_roots (root_id, root_path, payload) VALUES (?, ?, ?)",
                (root.root_id, root.root_path, root.model_dump_json()),
            )
            connection.execute(
                """
                INSERT INTO trainer_projects (project_id, root_id, project_path, payload)
                VALUES (?, ?, ?, ?)
                """,
                (project.project_id, project.root_id, project.project_path, project.model_dump_json()),
            )
            connection.execute(
                """
                INSERT INTO project_contexts (
                    context_id, root_id, project_id, legacy_workspace_id, payload
                ) VALUES (?, ?, ?, ?, ?)
                """,
                (
                    context.context_id,
                    context.root_id,
                    context.project_id,
                    context.legacy_workspace_id,
                    context.model_dump_json(),
                ),
            )
            connection.execute(
                "INSERT INTO workspace_context_aliases (alias, context_id, created_at) VALUES (?, ?, ?)",
                (legacy_workspace_id, context.context_id, context.created_at),
            )
            self._move_workspace_storage(connection, legacy_workspace_id, context.context_id)
        connection.execute(
            "INSERT INTO identity_schema_migrations (migration_id, applied_at) VALUES (?, ?)",
            (migration_id, utc_now_iso()),
        )

    @staticmethod
    def _move_workspace_storage(
        connection: sqlite3.Connection,
        legacy_workspace_id: str,
        context_id: str,
    ) -> None:
        for table in (
            "user_profile",
            "learning_plan",
            "subplans",
            "resources",
            "resource_tombstones",
            "teaching_assets",
            "sessions",
            "structured_memory",
        ):
            connection.execute(
                f"UPDATE {table} SET workspace_id = ? WHERE workspace_id = ?",
                (context_id, legacy_workspace_id),
            )
        connection.execute(
            "UPDATE global_plan_project_links SET workspace_id = ? WHERE workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE asset_links SET workspace_id = ? WHERE workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE memory_share_grants SET source_workspace_id = ? WHERE source_workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE memory_share_grants SET target_workspace_id = ? WHERE target_workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE project_profile_override SET workspace_id = ? WHERE workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE personal_memory_items SET source_workspace_id = ? WHERE source_workspace_id = ?",
            (context_id, legacy_workspace_id),
        )
        connection.execute(
            "UPDATE personal_memory_items SET scope = ? WHERE scope = ?",
            (f"project:{context_id}", f"project:{legacy_workspace_id}"),
        )
        # Keep all auxiliary stores in sync during workspace-identity migration
        # so attempts, evidence, event ledger, goals, revisions, and library
        # assets are never orphaned under a retired legacy workspace_id.
        existing_tables = {
            str(r["name"])
            for r in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        for aux_table, col in (
            ("event_ledger", "workspace_id"),
            ("event_ledger", "project_id"),
            ("training_attempts", "workspace_id"),
            ("training_evidence", "workspace_id"),
            ("plan_revisions", "workspace_id"),
            ("resource_versions", "workspace_id"),
            ("resource_citations", "workspace_id"),
            ("goal_sessions", "workspace_id"),
            ("agent_turn_checkpoints", "workspace_id"),
            ("library_assets", "workspace_id"),
            ("semantic_documents", "workspace_id"),
        ):
            if aux_table not in existing_tables:
                continue
            cols = {
                str(c["name"])
                for c in connection.execute(f"PRAGMA table_info({aux_table})").fetchall()
            }
            if col in cols:
                connection.execute(
                    f"UPDATE {aux_table} SET {col} = ? WHERE {col} = ?",
                    (context_id, legacy_workspace_id),
                )
        session_rows = connection.execute(
            "SELECT session_id, payload FROM sessions WHERE workspace_id = ?",
            (context_id,),
        ).fetchall()
        for row in session_rows:
            from ....platform.compression import decode_json_payload, encode_json_payload

            payload = decode_json_payload(row["payload"])
            payload["workspace_id"] = context_id
            connection.execute(
                "UPDATE sessions SET payload = ? WHERE session_id = ?",
                (encode_json_payload(payload), row["session_id"]),
            )
        memory = connection.execute(
            "SELECT payload FROM structured_memory WHERE workspace_id = ?",
            (context_id,),
        ).fetchone()
        if memory is not None:
            from ....platform.compression import decode_json_payload, encode_json_payload

            payload = decode_json_payload(memory["payload"])
            workspace = payload.get("workspace")
            if isinstance(workspace, dict):
                workspace["workspace_id"] = context_id
            connection.execute(
                "UPDATE structured_memory SET payload = ? WHERE workspace_id = ?",
                (encode_json_payload(payload), context_id),
            )
