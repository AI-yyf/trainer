"""AttemptStore part 4/4: list_evidence, get_attempt, get_attempt_payload_for_workspace, update_attempt_for_workspace, close_attempt."""

from __future__ import annotations

import json
from typing import Any

from .attempt_store_record_evidence import AttemptStoreRecordEvidence
from .attempt_store_schema import content_hash as content_hash


class AttemptStore(AttemptStoreRecordEvidence):

    def list_evidence(self, attempt_id: str) -> list[dict[str, Any]]:
        rows = self.list_evidence_rows(attempt_id)
        items = [json.loads(row["payload"]) for row in rows]
        attempt = self.get_attempt_payload(attempt_id)
        current_hash = (attempt or {}).get("file_hash")
        for item in items:
            item["is_current"] = bool(
                item.get("superseded_by_evidence_id") is None
                and not item.get("source_deleted")
                and not item.get("source_stale")
                and current_hash
                and item.get("artifact_hash") == current_hash
            )
        return items

    def get_attempt(
        self, attempt_id: str, *, workspace_id: str | None = None
    ) -> dict[str, Any] | None:
        payload = self.get_attempt_payload(attempt_id)
        if payload is None:
            return None
        if workspace_id is not None and payload.get("workspace_id") != workspace_id:
            return None
        evidence = self.list_evidence(attempt_id)
        payload["evidence"] = evidence
        payload["has_current_evidence"] = any(item.get("is_current") for item in evidence)
        return payload

    def get_attempt_payload_for_workspace(
        self, attempt_id: str, workspace_id: str
    ) -> dict[str, Any] | None:
        payload = self.get_attempt_payload(attempt_id)
        if payload is None or payload.get("workspace_id") != workspace_id:
            return None
        return payload

    def update_attempt_for_workspace(
        self,
        attempt_id: str,
        *,
        workspace_id: str,
        **updates: Any,
    ) -> dict[str, Any] | None:
        # Workspace isolation: a caller bound to another workspace can neither
        # read nor write this attempt — fail closed.
        attempt = self.get_attempt_payload_for_workspace(attempt_id, workspace_id)
        if attempt is None:
            return None
        return self.update_attempt(attempt_id, **updates)

    def close_attempt(self, attempt_id: str, *, workspace_id: str) -> dict[str, Any] | None:
        # Return retires the attempt lifecycle without deleting history.
        return self.update_attempt_for_workspace(
            attempt_id, workspace_id=workspace_id, status="returned"
        )
