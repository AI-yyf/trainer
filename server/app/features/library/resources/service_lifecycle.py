"""Upload, delete, restore and the trash listing with its rollback compensation."""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from threading import RLock
from typing import Any
from uuid import uuid4

from ....core.models import ResourceIndexRequest, ResourceTrashItem, ResourceUploadRequest
from ....core.models import ResourceRecord as ApiResourceRecord
from . import governance
from .canonical import (
    CanonicalParseError,
    build_canonical_document,
    canonicalizable,
    read_bounded_local_bytes,
)
from .canonical_store import (
    canonical_version_bytes,
    original_filename_for,
    persist_pdf_original_copy,
)
from .service_contract import ResourceServiceState

logger = logging.getLogger(__name__)



class ResourceLifecycleMixin(ResourceServiceState):
    """Upload, delete, restore and trash listing."""

    def upload(
        self,
        workspace_id: str,
        request: ResourceUploadRequest,
        *,
        workspace_path: str | None = None,
    ) -> ApiResourceRecord:
        resolved_ws = governance.resolved_workspace_root(workspace_path) or self._resolved_workspace_path(workspace_id)
        allowed_roots = [
            root
            for root in (resolved_ws, self._resolved_library_root(workspace_id))
            if root is not None
        ]
        original_source = str(request.source or "").strip()
        had_inline_content = bool(request.content)
        request = governance.materialize_inline_content(
            request, materialized_dir=self._inline_resource_root(workspace_id)
        )
        if allowed_roots and original_source and not had_inline_content:
            governance.validate_source_within_allowed_roots(
                original_source, allowed_roots, source_type=request.source_type
            )
        governance.validate_source(request.source, source_type=request.source_type)
        canonical_src = governance.canonical_source(request.source)
        source_items = governance.normalize_source_items(request.source_items)
        collection_path = governance.normalize_collection_path(request.collection_path)
        collection_root = governance.normalize_collection_root(request.collection_root)
        governance.validate_collection_identity(
            request.source, collection_path=collection_path, collection_root=collection_root
        )
        if request.source_type == "folder" or source_items:
            governance.validate_folder_source_items(request.source, source_items)
        src_governance = governance.evaluate_source_intake_governance(
            source_uri=request.source,
            source_text="",
            declaration=request.source_declaration,
        )
        resource = ApiResourceRecord(
            id=f"resource-{uuid4().hex[:10]}",
            kind=request.kind,
            name=request.name,
            source=request.source,
            tags=request.tags,
            content_language=str(request.content_language).strip() if request.content_language else None,
            summary="Registered and waiting for parsing.",
            source_type=governance.source_type_for(request.kind, request.source),
            canonical_source=canonical_src,
            freshness=governance.freshness_for(request.kind, request.source, fetched_at=None),
            source_items=source_items,
            collection_path=collection_path,
            collection_root=collection_root,
            source_declaration=request.source_declaration,
            source_governance=src_governance,
        )
        source_path = governance.local_source_path(resource.source)
        if source_path is not None and source_path.is_file():
            if resource.kind == "pdf" and source_path.suffix.lower() == ".pdf":
                try:
                    raw_pdf = read_bounded_local_bytes(source_path)
                    if raw_pdf:
                        _, original_rel = persist_pdf_original_copy(
                            self._canonical_writable_root(workspace_id),
                            resource.id,
                            original_bytes=raw_pdf,
                            original_filename=original_filename_for(resource, source_path),
                        )
                        resource.canonical_original_path = original_rel
                except OSError as exc:
                    logger.debug("Initial PDF original copy skipped for %s: %s", resource.id, exc)
            try:
                if canonicalizable(source_path):
                    document = build_canonical_document(
                        source_path, resource_id=resource.id, original_name=source_path.name
                    )
                    self._record_resource_version(workspace_id, resource, canonical_version_bytes(document))
                else:
                    self._record_resource_version(
                        workspace_id, resource, read_bounded_local_bytes(source_path)
                    )
            except (OSError, CanonicalParseError, ValueError) as exc:
                logger.debug("Initial upload version digest skipped for %s: %s", resource.id, exc)
        self.repository.save_resource(workspace_id, resource)
        governance.ensure_registry_resource(self.registry, resource)
        return resource

    def delete(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        return self.delete_resource(workspace_id, resource_id, sandbox_service=sandbox_service)

    def delete_resource(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        resource = self._require_workspace_resource(workspace_id, resource_id)
        if sandbox_service is None and (
            str(resource.sandbox_path or "").strip() or str(resource.extracted_artifact_path or "").strip()
        ):
            raise PermissionError(
                "Resource is linked to an active workspace sandbox. Trash the workspace artifact first, then retry deletion."
            )
        if sandbox_service is not None:
            removal_result = dict(
                sandbox_service.remove_resource(
                    workspace_id, resource, linked_resources=self.repository.list_resources(workspace_id)
                )
            )
        else:
            removal_result = {
                "primary_trashed_path": None,
                "trashed_paths": {},
                "patch": [],
                "diff_summary": "",
                "checkpoint_id": "",
                "ledger_entry_id": "",
                "authority_summary": {},
            }
        deleted_at = datetime.now(UTC).isoformat()
        removed = self.repository.archive_and_delete_resource(
            workspace_id, resource, deletion_payload=removal_result, deleted_at=deleted_at
        )
        if not removed:
            return {"removed": False, "detail": "Resource deletion did not complete.", **removal_result}
        search_index_removed = self._search_index(workspace_id).delete_document(resource_id)
        semantic_removed = False
        delete_text = getattr(self.semantic_memory, "delete_text", None)
        if callable(delete_text):
            try:
                semantic_removed = bool(delete_text(resource_id))
            except Exception as exc:
                logger.debug("Failed to delete semantic index for resource %s: %s", resource_id, exc)
        self.registry._resources.pop(resource_id, None)
        self.registry._chunks.pop(resource_id, None)
        self.invalidate_search_cache(workspace_id)
        try:
            artifact_paths = self._archived_artifact_paths(removal_result)
        except ValueError:
            recoverable = False
        else:
            recoverable = not artifact_paths or bool(
                sandbox_service and sandbox_service.can_restore_resource_artifacts(workspace_id, artifact_paths)
            )
        return {
            "removed": removed,
            "detail": (
                "Resource removed from workspace and sandbox trash updated."
                if removal_result.get("patch")
                else "Resource removed from workspace."
            ),
            "search_index_removed": search_index_removed,
            "semantic_removed": semantic_removed,
            "recoverable": recoverable,
            "deleted_at": deleted_at,
            **removal_result,
        }

    def restore_resource(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        with self._resource_restore_lock(workspace_id, resource_id):
            archived = self.repository.get_deleted_resource(workspace_id, resource_id)
            if archived is None:
                raise KeyError(f"Unknown deleted resource_id: {resource_id}")
            resource, deletion_payload = archived
            artifact_paths = self._archived_artifact_paths(deletion_payload)
            sandbox_state = None
            artifact_restore: dict[str, Any] | None = None
            if artifact_paths:
                if sandbox_service is None:
                    raise PermissionError("Resource artifacts require the workspace sandbox for restoration.")
                try:
                    artifact_restore = sandbox_service.restore_resource_artifacts(workspace_id, artifact_paths)
                except Exception as exc:
                    raise ValueError("Resource artifacts could not be restored atomically.") from exc
            warnings = governance.append_unique(
                list(resource.warnings),
                ["Restored from Trash. Re-index this resource before relying on search or mastery evidence."],
            )
            restored = resource.model_copy(
                update={"parse_status": "pending", "index_status": "pending", "fetched_at": None, "warnings": warnings}
            )
            try:
                activated = self.repository.restore_deleted_resource(workspace_id, restored)
            except Exception as exc:
                self._compensate_tombstone_activation_failure(
                    workspace_id, sandbox_service=sandbox_service, artifact_restore=artifact_restore
                )
                raise ValueError("Resource record could not be activated from Trash.") from exc
            if not activated:
                self._compensate_tombstone_activation_failure(
                    workspace_id, sandbox_service=sandbox_service, artifact_restore=artifact_restore
                )
                raise ValueError("Resource record could not be activated from Trash.")
            governance.ensure_registry_resource(self.registry, restored)
            self.registry._chunks.pop(restored.id, None)
            reindexed = False
            try:
                indexed = self.index(
                    workspace_id,
                    ResourceIndexRequest(
                        session_id="",
                        workspace_id=workspace_id,
                        resource_id=restored.id,
                        enable_network=False,
                    ),
                )
                reindexed = str(getattr(indexed, "index_status", "") or "").lower() == "indexed"
            except Exception as exc:
                logger.debug("Best-effort FTS5 reindex after restore skipped for %s/%s: %s", workspace_id, resource_id, exc)
            if sandbox_service is not None:
                try:
                    sandbox_state = sandbox_service.list_state(
                        workspace_id, self.repository.list_resources(workspace_id)
                    )
                except Exception:
                    logger.warning(
                        "Resource restored but sandbox state refresh failed for %s/%s.",
                        workspace_id,
                        resource_id,
                        exc_info=True,
                    )
            return {
                "restored": True,
                "resource": self.repository.get_resource(workspace_id, restored.id) or restored,
                "sandbox_state": sandbox_state,
                "reindex_required": not reindexed,
            }

    def _resource_restore_lock(self, workspace_id: str, resource_id: str) -> RLock:
        key = (workspace_id, resource_id)
        with self._resource_restore_locks_guard:
            lock = self._resource_restore_locks.get(key)
            if lock is None:
                lock = RLock()
                self._resource_restore_locks[key] = lock
            return lock

    @staticmethod
    def _compensate_tombstone_activation_failure(
        workspace_id: str,
        *,
        sandbox_service: Any | None,
        artifact_restore: dict[str, Any] | None,
    ) -> None:
        if artifact_restore is None:
            return
        if sandbox_service is None:
            raise ValueError("Resource artifact compensation requires the workspace sandbox.")
        restore_handle = artifact_restore.get("restore_handle")
        if not isinstance(restore_handle, list):
            raise ValueError("Resource artifact restore did not return a valid compensation handle.")
        try:
            sandbox_service.compensate_resource_artifact_restore(workspace_id, restore_handle)
        except Exception as exc:
            raise ValueError(
                "Resource artifacts could not be returned to Trash after activation failed."
            ) from exc

    def list_trash(
        self,
        workspace_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> list[ResourceTrashItem]:
        items: list[ResourceTrashItem] = []
        for resource, deleted_at in self.repository.list_deleted_resources(workspace_id):
            try:
                col_path = governance.normalize_collection_path(resource.collection_path)
            except ValueError:
                col_path = None
            archived = self.repository.get_deleted_resource(workspace_id, resource.id)
            if archived is None:
                recoverable = False
            else:
                try:
                    artifact_paths = self._archived_artifact_paths(archived[1])
                    recoverable = not artifact_paths or bool(
                        sandbox_service and sandbox_service.can_restore_resource_artifacts(workspace_id, artifact_paths)
                    )
                except ValueError:
                    recoverable = False
            items.append(
                ResourceTrashItem(
                    resource_id=resource.id,
                    title=resource.name,
                    collection_path=col_path,
                    deleted_at=deleted_at,
                    recoverable=recoverable,
                )
            )
        return items

    @staticmethod
    def _archived_artifact_paths(deletion_payload: dict[str, Any]) -> dict[str, str]:
        raw_paths = deletion_payload.get("trashed_paths")
        if raw_paths is not None and not isinstance(raw_paths, dict):
            raise ValueError("Resource Trash metadata contains invalid artifact paths.")
        artifact_paths: dict[str, str] = {}
        for raw_dest, raw_src in (raw_paths or {}).items():
            dest, src = str(raw_dest or "").strip(), str(raw_src or "").strip()
            if not dest or not src:
                raise ValueError("Resource Trash metadata contains an incomplete artifact path.")
            artifact_paths[dest] = src
        primary_path = str(deletion_payload.get("primary_trashed_path") or "").strip()
        if primary_path and primary_path not in artifact_paths.values():
            artifact_paths[""] = primary_path
        return artifact_paths
