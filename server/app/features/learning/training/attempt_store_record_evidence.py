"""AttemptStore part 3/4: record_evidence."""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from typing import Any

from .assistance import normalize_assistance_level
from .attempt_store_mark_evidence_resource import AttemptStoreMarkEvidenceResource
from .attempt_store_schema import utc_now
from .skill_projection import normalize_evidence_result


class AttemptStoreRecordEvidence(AttemptStoreMarkEvidenceResource):

    def record_evidence(
        self,
        *,
        attempt_id: str,
        caller_workspace_id: str | None = None,
        artifact_hash: str,
        result: str,
        runner_version: str = "trainer-sidecar",
        execution_location: str = "workspace",
        trust_level: str = "controlled_check",
        limitations: list[str] | None = None,
        execution_status: str | None = None,
        error_category: str | None = None,
        failure_reason: str | None = None,
        error_code: str | None = None,
        scenario: Any = None,
        environment: Any = None,
        constraints: Any = None,
        transfer_metadata: dict[str, Any] | None = None,
        dimension: str | None = None,
        evidence_kind: str | None = None,
        recall_delay_days: float | None = None,
        recall_rating: str | None = None,
        resource_id: str | None = None,
        resource_version_id: str | None = None,
        resource_content_hash: str | None = None,
        resource_location: dict[str, Any] | None = None,
        resource_git_sha: str | None = None,
        skip_if: Callable[[list[dict[str, Any]]], bool] | None = None,
    ) -> dict[str, Any] | None:
        # Identity derives from the stored attempt — the client cannot forge
        # another workspace's or card's evidence.
        attempt = self.get_attempt_payload(attempt_id)
        if attempt is None:
            return None
        workspace_id = attempt["workspace_id"]
        card_id = attempt["card_id"]
        if caller_workspace_id is not None and caller_workspace_id != workspace_id:
            return None
        now = utc_now()
        evidence_id = f"evidence-{uuid.uuid4().hex}"
        canonical_result = normalize_evidence_result(
            result,
            execution_status=execution_status,
            error_category=error_category,
            failure_reason=failure_reason,
            error_code=error_code,
            limitations=limitations,
        )

        payload = {
            "evidence_id": evidence_id,
            "schema_version": 1,
            "attempt_id": attempt_id,
            "workspace_id": workspace_id,
            "card_id": card_id,
            "artifact_hash": artifact_hash,
            "artifact_version": attempt.get("file_version", 1),
            "resource_id": resource_id,
            "resource_version_id": resource_version_id,
            "resource_content_hash": resource_content_hash,
            "resource_location": resource_location or {},
            # Git SHA→Evidence: resolved server-side from the project's pinned
            # symbol-index artifact — the client cannot declare it.
            "resource_git_sha": resource_git_sha or None,
            "runner_version": runner_version,
            "execution_location": execution_location,
            "trust_level": trust_level,
            "assistance_level": normalize_assistance_level(attempt.get("assistance_level")),
            "result": canonical_result,
            "limitations": limitations or [],
            "created_at": now,
            "superseded_by_evidence_id": None,
        }
        if dimension:
            payload["dimension"] = dimension
        if evidence_kind:
            payload["evidence_kind"] = evidence_kind
        if recall_delay_days is not None:
            payload["recall_delay_days"] = float(recall_delay_days)
        if recall_rating:
            payload["recall_rating"] = recall_rating
        if canonical_result != str(result or "").strip().lower().replace("-", "_").replace(" ", "_"):
            payload["original_result"] = result
        for key, value in (
            ("execution_status", execution_status),
            ("error_category", error_category),
            ("failure_reason", failure_reason),
            ("error_code", error_code),
            ("scenario", scenario),
            ("environment", environment),
            ("constraints", constraints),
            ("transfer_metadata", transfer_metadata),
        ):
            if value is not None:
                payload[key] = value

        # The whole supersede-scan + insert + attempt-status update is one
        # IMMEDIATE transaction (T-0031): a racing writer must see this
        # writer's row in its own scan, so exactly one live evidence row
        # survives per artifact and a newer failed evaluation demotes a
        # stale verified attempt.
        trust_rank = {"self_reported": 0, "model_review": 1, "static_analysis": 2, "controlled_check": 3}
        connection = self._connect()
        superseded_ids: list[str] = []
        try:
            connection.execute("BEGIN IMMEDIATE")
            live_rows = connection.execute(
                "SELECT evidence_id, payload FROM training_evidence WHERE attempt_id = ? ORDER BY created_at",
                (attempt_id,),
            ).fetchall()
            items = [json.loads(row["payload"]) for row in live_rows]
            if skip_if is not None and skip_if(items):
                connection.rollback()
                return None
            # T-0040: evidence for content whose source is already flagged
            # deleted is born flagged — a deleted-source citation must never
            # re-enter the live set through a later verification run.
            deleted_source = next(
                (
                    item
                    for item in items
                    if item.get("artifact_hash") == artifact_hash and item.get("source_deleted")
                ),
                None,
            )
            if deleted_source is not None:
                payload["source_deleted"] = True
                payload["source_deleted_resource_id"] = deleted_source.get(
                    "source_deleted_resource_id"
                )
                payload["limitations"] = list(payload.get("limitations") or []) + [
                    "source deleted"
                ]
            for prior, row in zip(items, live_rows, strict=True):
                if (
                    prior.get("superseded_by_evidence_id") is None
                    and trust_rank.get(trust_level, 0) >= trust_rank.get(prior.get("trust_level"), 0)
                ):
                    prior["superseded_by_evidence_id"] = evidence_id
                    superseded_ids.append(str(prior.get("evidence_id")))
                    connection.execute(
                        "UPDATE training_evidence SET payload = ? WHERE evidence_id = ?",
                        (json.dumps(prior, ensure_ascii=False), row["evidence_id"]),
                    )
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
            items.append(payload)
            verified = any(
                item.get("artifact_hash") == artifact_hash
                and item.get("trust_level") == "controlled_check"
                and item.get("result") == "passed"
                and not item.get("superseded_by_evidence_id")
                for item in items
            )
            attempt_row = connection.execute(
                "SELECT payload FROM training_attempts WHERE attempt_id = ?",
                (attempt_id,),
            ).fetchone()
            if attempt_row is not None:
                attempt_payload = json.loads(attempt_row["payload"])
                next_status = (
                    "returned" if attempt_payload.get("status") == "returned"
                    else "verified" if verified
                    else "implemented" if attempt_payload.get("status") == "verified"
                    else attempt_payload.get("status")
                )
                attempt_payload["status"] = next_status
                attempt_payload["file_hash"] = artifact_hash
                attempt_payload["updated_at"] = utc_now()
                connection.execute(
                    "UPDATE training_attempts SET payload = ? WHERE attempt_id = ?",
                    (json.dumps(attempt_payload, ensure_ascii=False), attempt_id),
                )
            if self._on_evidence_event is not None:
                self._on_evidence_event("training_evidence_recorded", payload, connection)
                for item in items:
                    if item.get("evidence_id") in superseded_ids:
                        self._on_evidence_event("training_evidence_superseded", item, connection)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()
        payload["is_current"] = True
        return payload
