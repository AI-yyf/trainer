"""AttemptStore part 2/4: mark_evidence_resource_version_stale, clear_evidence_resource_version_stale, mark_evidence_source_deleted, clear_evidence_source_deleted, list_workspace_evidence, _write_evidence_row, list_evidence_rows, _read_attempt_row."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from .attempt_store_core import AttemptStoreCore
from .attempt_store_schema import utc_now


class AttemptStoreMarkEvidenceResource(AttemptStoreCore):

    def mark_evidence_resource_version_stale(
        self,
        *,
        workspace_id: str,
        resource_id: str,
        current_content_hash: str,
    ) -> int:
        """Flag evidence pinned to an older resource version as stale.

        The resource itself is still present, so this is not ``source_deleted``:
        old knowledge must stop counting until the learner verifies the new
        version (or the same version returns).
        """
        scope = str(workspace_id or "").strip()
        rid = str(resource_id or "").strip()
        current = str(current_content_hash or "").strip()
        if not scope or not rid or not current:
            return 0
        updated = 0
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT evidence_id, payload FROM training_evidence WHERE workspace_id = ?",
                (scope,),
            ).fetchall()
            now = utc_now()
            for row in rows:
                payload = json.loads(row["payload"])
                if payload.get("source_deleted") or payload.get("source_stale"):
                    continue
                if str(payload.get("resource_id") or "") != rid:
                    continue
                recorded = str(payload.get("resource_content_hash") or "").strip()
                if not recorded or recorded == current:
                    continue
                payload["source_stale"] = True
                payload["source_stale_reason"] = "resource_version_changed"
                payload["source_stale_at"] = now
                payload["source_stale_resource_id"] = rid
                payload["source_stale_content_hash"] = current
                connection.execute(
                    "UPDATE training_evidence SET payload = ? WHERE evidence_id = ?",
                    (json.dumps(payload, ensure_ascii=False), row["evidence_id"]),
                )
                updated += 1
            connection.commit()
        finally:
            connection.close()
        return updated

    def clear_evidence_resource_version_stale(
        self,
        *,
        workspace_id: str,
        resource_id: str,
        current_content_hash: str,
    ) -> int:
        """Clear staleness for evidence pinned to the current resource version."""
        scope = str(workspace_id or "").strip()
        rid = str(resource_id or "").strip()
        current = str(current_content_hash or "").strip()
        if not scope or not rid or not current:
            return 0
        updated = 0
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT evidence_id, payload FROM training_evidence WHERE workspace_id = ?",
                (scope,),
            ).fetchall()
            for row in rows:
                payload = json.loads(row["payload"])
                if not payload.get("source_stale"):
                    continue
                if str(payload.get("resource_id") or "") != rid:
                    continue
                if str(payload.get("resource_content_hash") or "").strip() != current:
                    continue
                payload["source_stale"] = False
                payload.pop("source_stale_reason", None)
                payload.pop("source_stale_at", None)
                payload.pop("source_stale_resource_id", None)
                payload.pop("source_stale_content_hash", None)
                connection.execute(
                    "UPDATE training_evidence SET payload = ? WHERE evidence_id = ?",
                    (json.dumps(payload, ensure_ascii=False), row["evidence_id"]),
                )
                updated += 1
            connection.commit()
        finally:
            connection.close()
        return updated

    def mark_evidence_source_deleted(
        self, *, workspace_id: str, content_hash: str, resource_id: str | None = None
    ) -> int:
        """Mark evidence records referencing a deleted resource's content hash.

        TR-076: old citations show "deleted source" instead of silently
        pointing to nothing. Returns the number of records flagged.
        """
        connection = self._connect()
        updated = 0
        try:
            # T-0040: the scan+update must hold the write lock so a concurrent
            # transactional record_evidence cannot interleave and have its
            # supersede pointer wiped by this method's pre-read payloads.
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT evidence_id, payload FROM training_evidence WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchall()
            for row in rows:
                payload = json.loads(row["payload"])
                if payload.get("source_deleted"):
                    continue
                cited_hash = payload.get("resource_content_hash") or payload.get("artifact_hash")
                if cited_hash != content_hash:
                    continue
                recorded_resource_id = payload.get("resource_id")
                if resource_id and recorded_resource_id and recorded_resource_id != resource_id:
                    continue
                payload["source_deleted"] = True
                payload["source_deleted_resource_id"] = resource_id or recorded_resource_id
                payload["limitations"] = list(payload.get("limitations") or []) + ["source deleted"]
                connection.execute(
                    "UPDATE training_evidence SET payload = ? WHERE evidence_id = ?",
                    (json.dumps(payload, ensure_ascii=False), row["evidence_id"]),
                )
                updated += 1
            connection.commit()
        finally:
            connection.close()
        return updated

    def clear_evidence_source_deleted(
        self, *, workspace_id: str, content_hash: str, resource_id: str | None = None
    ) -> int:
        """Undo TR-076 flags when a deleted resource is restored: citations
        point at real content again. Returns the number of records cleared."""
        connection = self._connect()
        updated = 0
        try:
            # T-0040: same write-lock discipline as the mark path.
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT evidence_id, payload FROM training_evidence WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchall()
            for row in rows:
                payload = json.loads(row["payload"])
                if not payload.get("source_deleted"):
                    continue
                cited_hash = payload.get("resource_content_hash") or payload.get("artifact_hash")
                if cited_hash != content_hash:
                    continue
                recorded_resource_id = payload.get("resource_id")
                deleted_resource_id = payload.get("source_deleted_resource_id")
                if resource_id and (recorded_resource_id or deleted_resource_id) and resource_id not in {
                    recorded_resource_id,
                    deleted_resource_id,
                }:
                    continue
                payload["source_deleted"] = False
                payload.pop("source_deleted_resource_id", None)
                limitations = [
                    item
                    for item in (payload.get("limitations") or [])
                    if item != "source deleted"
                ]
                payload["limitations"] = limitations
                connection.execute(
                    "UPDATE training_evidence SET payload = ? WHERE evidence_id = ?",
                    (json.dumps(payload, ensure_ascii=False), row["evidence_id"]),
                )
                updated += 1
            connection.commit()
        finally:
            connection.close()
        return updated

    def list_workspace_evidence(
        self,
        workspace_id: str,
        *,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Most-recent evidence for one workspace, newest first.

        Workspace scoping is enforced in SQL so the unified evidence view can
        never leak another workspace's artifacts.
        """
        scope = (workspace_id or "").strip()
        if not scope:
            return []
        safe_limit = max(1, min(int(limit), 200))
        connection = self._connect()
        try:
            rows = connection.execute(
                """
                SELECT payload FROM training_evidence
                WHERE workspace_id = ?
                ORDER BY created_at DESC, rowid DESC
                LIMIT ?
                """,
                (scope, safe_limit),
            ).fetchall()
        finally:
            connection.close()
        return [json.loads(row["payload"]) for row in rows]

    def _write_evidence_row(self, evidence_id: str, payload: dict[str, Any]) -> None:
        """Direct row write, retained for test seeding of mutated evidence
        states (self_reported demotion, source_deleted simulation)."""
        connection = self._connect()
        try:
            connection.execute(
                "INSERT OR REPLACE INTO training_evidence (evidence_id, workspace_id, attempt_id, created_at, payload) VALUES (?, ?, ?, ?, ?)",
                (
                    evidence_id,
                    payload.get("workspace_id", ""),
                    payload.get("attempt_id", ""),
                    payload.get("created_at", utc_now()),
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            connection.commit()
        finally:
            connection.close()

    def list_evidence_rows(self, attempt_id: str) -> list[sqlite3.Row]:
        connection = self._connect()
        try:
            return connection.execute(
                "SELECT evidence_id, workspace_id, attempt_id, created_at, payload FROM training_evidence WHERE attempt_id = ? ORDER BY created_at",
                (attempt_id,),
            ).fetchall()
        finally:
            connection.close()

    def _read_attempt_row(self, attempt_id: str) -> sqlite3.Row | None:
        connection = self._connect()
        try:
            return connection.execute(
                "SELECT attempt_id, workspace_id, card_id, payload FROM training_attempts WHERE attempt_id = ?",
                (attempt_id,),
            ).fetchone()
        finally:
            connection.close()

    def get_attempt_payload(self, attempt_id: str) -> dict[str, Any] | None:
        row = self._read_attempt_row(attempt_id)
        if row is None:
            return None
        return json.loads(row["payload"])
