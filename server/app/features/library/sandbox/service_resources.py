"""Resource synchronisation and plan/card/note persistence into the sandbox."""
from __future__ import annotations

from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Any

from ....core.models import (
    LearningPlan,
    ResourceRecord,
    SandboxPatchRequest,
    SandboxPreview,
    SandboxWriteRequest,
    TrainingCardCandidateSnapshot,
)
from . import operations as ops
from .service_writes import SandboxWritesMixin


class SandboxResourcesMixin(SandboxWritesMixin):
    """Resource sync and plan/card/note persistence."""

    def sync_resource(
        self,
        workspace_id: str,
        resource: ResourceRecord,
        *,
        force: bool = False,
    ) -> ResourceRecord:
        root = self.ensure_workspace_root(workspace_id)
        source_path = ops.local_path(resource.source)
        canonical_markdown = self._canonical_sandbox_markdown(
            workspace_id,
            resource,
            source_path,
        )
        relative_target = ops.resource_relative_path(resource)
        if canonical_markdown is not None and not relative_target.lower().endswith(".md"):
            relative_target = str(PurePosixPath(relative_target).with_suffix(".md"))
        if resource.sandbox_path:
            try:
                target_path = ops.resolve_within_root(root, resource.sandbox_path, allow_missing=True)
            except ValueError:
                target_path = ops.resolve_within_root(root, relative_target, allow_missing=True)
                ops.ensure_directory(target_path.parent)
            if canonical_markdown is not None and target_path.suffix.lower() != ".md":
                stale_target = target_path
                target_path = target_path.with_suffix(".md")
                if ops.path_exists(stale_target) and ops.path_is_file(stale_target):
                    ops.unlink_path(stale_target)
            preserve_existing = not force and ops.path_exists(target_path)
        else:
            target_path = ops.resolve_within_root(root, relative_target, allow_missing=True)
            ops.ensure_directory(target_path.parent)
            preserve_existing = False
        synced = False

        if canonical_markdown is not None:
            if not preserve_existing:
                self._sync_canonical_markdown_with_assets(target_path, canonical_markdown)
                synced = True
        elif resource.kind == "url":
            if not preserve_existing:
                ops.write_text(target_path, ops.url_resource_body(resource), encoding="utf-8")
                synced = True
        elif source_path is not None and ops.path_exists(source_path):
            if ops.path_is_dir(source_path):
                if not preserve_existing:
                    if ops.path_exists(target_path):
                        if ops.path_is_dir(target_path):
                            ops.remove_tree(target_path)
                        else:
                            ops.unlink_path(target_path)
                    ops.copy_tree(source_path, target_path)
                    synced = True
            elif not preserve_existing:
                if ops.path_exists(target_path) and ops.path_is_dir(target_path):
                    ops.remove_tree(target_path, ignore_errors=True)
                ops.ensure_directory(target_path.parent)
                ops.copy_file(source_path, target_path)
                synced = True

        if synced or resource.sandbox_path or ops.path_exists(target_path):
            synced_at = datetime.now(UTC).isoformat() if synced else (
                resource.sandbox_synced_at or datetime.now(UTC).isoformat()
            )
            result = resource.model_copy(
                update={
                    "sandbox_path": str(target_path),
                    "sandbox_origin": resource.source,
                    "sandbox_synced_at": synced_at,
                    "sandbox_dirty": False if synced else resource.sandbox_dirty,
                }
            )
            if synced and self._event_ledger is not None:
                self._event_ledger.record_event(
                    "sandbox_resource_synced",
                    actor="trainer",
                    scope="sandbox",
                    project_id=workspace_id,
                    payload_ref={
                        "resource_id": resource.id,
                        "sandbox_path": str(target_path),
                        "kind": resource.kind,
                    },
                    after_state_ref={"resource_id": resource.id, "synced": True},
                    reversibility="reversible",
                    audit_note=f"Sandbox resource synced: '{resource.name}' -> '{target_path}'",
                )
            return result
        return resource

    def persist_plan_snapshot(
        self,
        workspace_id: str,
        plan: LearningPlan,
        *,
        reason: str = "updated",
        overlay: dict[str, str] | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> SandboxPreview:
        return self.write(
            workspace_id,
            SandboxWriteRequest(
                workspace_id=workspace_id,
                path="plan/current-plan.md",
                content=ops.render_plan_markdown(
                    plan,
                    reason=reason,
                    overlay=overlay,
                    leftover_runtime=leftover_runtime,
                    leftover_task_title=leftover_task_title,
                ),
                create=True,
            ),
        )

    def persist_training_card(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        mark_current: bool = True,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> dict[str, SandboxPreview]:
        card_id = ops.safe_name(card.card_id or card.title or "training-card")
        family = ops.training_card_directory(card)
        content = ops.render_training_card_markdown(
            card,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )
        previews = {
            "family": self.write(
                workspace_id,
                SandboxWriteRequest(
                    workspace_id=workspace_id,
                    path=f"cards/{family}/{card_id}.md",
                    content=content,
                    create=True,
                ),
            )
        }
        if mark_current:
            previews["current"] = self.write(
                workspace_id,
                SandboxWriteRequest(
                    workspace_id=workspace_id,
                    path="cards/current/active.md",
                    content=content,
                    create=True,
                ),
            )
        return previews

    def persist_training_evaluation_note(
        self,
        workspace_id: str,
        *,
        card: TrainingCardCandidateSnapshot | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        evidence_source: str = "ide_current_file",
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> SandboxPreview:
        card_id = ops.safe_name(
            (card.card_id if card is not None else "") or focus_area or "training-handoff"
        )
        return self.write(
            workspace_id,
            SandboxWriteRequest(
                workspace_id=workspace_id,
                path=f"notes/training-handoffs/{card_id}.md",
                content=ops.render_training_evaluation_note_markdown(
                    card=card,
                    passed=passed,
                    summary=summary,
                    next_step=next_step,
                    focus_area=focus_area,
                    failed_checks=failed_checks or [],
                    missing_requirements=missing_requirements or [],
                    evidence_source=evidence_source,
                    leftover_plan=leftover_plan,
                    leftover_runtime=leftover_runtime,
                    leftover_task_title=leftover_task_title,
                ),
                create=True,
            ),
        )

    def apply_patch(self, workspace_id: str, request: SandboxPatchRequest) -> dict[str, object]:
        return ops.apply_sandbox_patch(self, workspace_id, request)

    def clear_workspace(self, workspace_id: str) -> None:
        ops.clear_sandbox_workspace(self, workspace_id)
