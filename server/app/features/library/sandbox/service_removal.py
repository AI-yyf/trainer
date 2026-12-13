"""Resource removal with trash recovery and shared-asset protection."""
from __future__ import annotations

from typing import Iterable

from ....core.models import ResourceRecord, SandboxPatchOperation, SandboxPatchRequest
from . import operations as ops
from .service_resources import SandboxResourcesMixin


class SandboxRemovalMixin(SandboxResourcesMixin):
    """Resource removal into trash."""

    def remove_resource(
        self,
        workspace_id: str,
        resource: ResourceRecord,
        *,
        linked_resources: Iterable[ResourceRecord] | None = None,
    ) -> dict[str, object]:
        root = self.ensure_operation_root(workspace_id).resolve(strict=False)
        items: list[SandboxPatchOperation] = []
        tracked_paths: dict[str, str] = {}
        seen_relatives: set[str] = set()
        shared_relatives: set[str] = set()

        for linked_resource in linked_resources or []:
            if linked_resource.id == resource.id:
                continue
            for candidate_path in (
                linked_resource.sandbox_path,
                linked_resource.extracted_artifact_path,
                linked_resource.canonical_markdown_path,
                linked_resource.canonical_original_path,
            ):
                if not str(candidate_path or "").strip():
                    continue
                try:
                    resolved_candidate = ops.resolve_within_root(
                        root,
                        str(candidate_path),
                        allow_missing=True,
                    )
                except (ValueError, FileNotFoundError):
                    continue
                if ops.path_exists(resolved_candidate):
                    shared_relatives.add(resolved_candidate.relative_to(root).as_posix())

        def add_trash_candidate(raw_path: str | None) -> None:
            normalized_path = str(raw_path or "").strip()
            if not normalized_path:
                return
            try:
                resolved = ops.resolve_within_root(root, normalized_path, allow_missing=True)
            except (ValueError, FileNotFoundError):
                return
            if not ops.path_exists(resolved):
                return
            relative = resolved.relative_to(root).as_posix()
            if not relative or relative in seen_relatives or relative in shared_relatives:
                return
            seen_relatives.add(relative)
            tracked_paths[relative] = normalized_path
            items.append(SandboxPatchOperation(op="delete", path=relative))

        add_trash_candidate(resource.sandbox_path)
        add_trash_candidate(resource.extracted_artifact_path)
        add_trash_candidate(resource.canonical_markdown_path)
        add_trash_candidate(resource.canonical_original_path)
        if str(resource.canonical_markdown_path or "").strip():
            try:
                md_resolved = ops.resolve_within_root(
                    root,
                    str(resource.canonical_markdown_path).strip(),
                    allow_missing=True,
                )
                md_rel = md_resolved.relative_to(root).as_posix()
                assets_sibling = md_resolved.parent / "assets" / md_resolved.stem
                if md_rel not in shared_relatives and ops.path_exists(assets_sibling):
                    add_trash_candidate(str(assets_sibling))
            except (ValueError, FileNotFoundError):
                pass

        if not items:
            return {
                "primary_trashed_path": None,
                "trashed_paths": {},
                "patch": [],
                "diff_summary": "",
                "checkpoint_id": "",
                "authority_summary": self.authority_summary(workspace_id),
            }

        patch_result = self.apply_patch(
            workspace_id,
            SandboxPatchRequest(
                workspace_id=workspace_id,
                label=f"Remove resource artifacts for {resource.id}",
                note=f"Trash sandbox-linked resource artifacts for {resource.id}",
                items=items,
            ),
        )

        raw_changes = patch_result.get("changes", [])
        changes = raw_changes if isinstance(raw_changes, list) else []
        raw_patch = patch_result.get("patch", [])
        patch = list(raw_patch) if isinstance(raw_patch, list) else []
        trashed_paths: dict[str, str] = {}
        for change in changes:
            if not isinstance(change, dict) or change.get("op") != "delete":
                continue
            relative = str(change.get("path") or "").strip()
            trashed_path = str(change.get("trashed_path") or "").strip()
            original_path = tracked_paths.get(relative)
            if original_path and trashed_path:
                trashed_paths[original_path] = trashed_path

        primary_trashed_path = trashed_paths.get(str(resource.sandbox_path or "").strip())
        if primary_trashed_path is None and trashed_paths:
            primary_trashed_path = next(iter(trashed_paths.values()))

        ledger_entry_id = ""
        if self._event_ledger is not None:
            entry = self._event_ledger.record_event(
                "sandbox_resource_removed",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={
                    "resource_id": resource.id,
                    "sandbox_path": resource.sandbox_path,
                    "extracted_artifact_path": resource.extracted_artifact_path,
                    "trashed_paths": dict(trashed_paths),
                    "patch": patch,
                    "diff_summary": str(patch_result.get("diff_summary") or ""),
                    "checkpoint_id": str(patch_result.get("checkpoint_id") or ""),
                },
                before_state_ref={
                    "resource_id": resource.id,
                    "sandbox_path": resource.sandbox_path,
                    "extracted_artifact_path": resource.extracted_artifact_path,
                },
                after_state_ref={
                    "resource_id": resource.id,
                    "sandbox_path": None,
                    "extracted_artifact_path": None,
                    "trashed_paths": dict(trashed_paths),
                },
                reversibility="compensatable",
                audit_note=f"Sandbox resource removed with managed artifacts: '{resource.id}'",
            )
            ledger_entry_id = entry.event_id

        return {
            "primary_trashed_path": primary_trashed_path,
            "trashed_paths": trashed_paths,
            "patch": patch,
            "diff_summary": str(patch_result.get("diff_summary") or ""),
            "checkpoint_id": str(patch_result.get("checkpoint_id") or ""),
            "ledger_entry_id": ledger_entry_id,
            "authority_summary": patch_result.get("authority_summary") or self.authority_summary(workspace_id),
        }
