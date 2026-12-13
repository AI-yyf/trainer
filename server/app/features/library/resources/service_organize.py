"""Resource organization: title/tag normalization and group file placement."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

from ....core.models import ResourceOrganizeRequest
from ....core.models import ResourceRecord as ApiResourceRecord
from . import governance
from .canonical_store import has_readable_markdown
from .search import index_search_resource
from .service_contract import ResourceServiceState
from .service_state import _RESERVED_GROUP_SEGMENTS
from .version_check import effective_capture_tags


class ResourceOrganizeMixin(ResourceServiceState):
    """Resource organization and group placement."""

    def organize_resource(self, workspace_id: str, request: ResourceOrganizeRequest) -> ApiResourceRecord:
        resource = self._require_workspace_resource(workspace_id, request.resource_id)
        updates: dict[str, Any] = {}
        if request.action == "rename":
            updates["name"] = self._normalize_resource_title(request.title)
        elif request.action == "set_tags":
            updates["capture_provenance_tags"] = list(effective_capture_tags(resource))
            updates["tags"] = self._normalize_resource_tags(request.tags or [])
        elif request.action == "set_group":
            group_path, collection_root = self._group_resource_file(workspace_id, resource, request.group or "")
            updates["source"] = group_path
            updates["collection_path"] = (
                f"{Path(collection_root).name}/{Path(group_path).name}" if collection_root is not None else None
            )
            updates["collection_root"] = collection_root
        else:  # pragma: no cover
            raise ValueError(f"Unsupported organize action: {request.action}")

        updated = resource.model_copy(update=updates)
        self.repository.save_resource(workspace_id, updated)
        governance.ensure_registry_resource(self.registry, updated)
        if updated.index_status == "indexed":
            chunks = self.registry.list_chunks(updated.id)
            combined_text = "\n\n".join(c.text for c in chunks if getattr(c, "text", None))
            if not combined_text.strip():
                combined_text = (
                    self._search_index(workspace_id).document_content(updated.id)
                    or updated.summary
                    or updated.name
                )
            index_search_resource(
                search_index=self._search_index(workspace_id),
                version_store=self.version_store,
                workspace_id=workspace_id,
                resource=updated,
                combined_text=combined_text,
                chunks=chunks,
            )
        return updated

    def _normalize_resource_title(self, value: str | None) -> str:
        text = " ".join(str(value or "").split())
        if not text:
            raise ValueError("A resource title cannot be empty.")
        if any(ord(ch) < 32 for ch in text):
            raise ValueError("A resource title cannot contain control characters.")
        return text[: self.MAX_RESOURCE_TITLE_CHARS - 1].rstrip() + "…" if len(text) > self.MAX_RESOURCE_TITLE_CHARS else text

    def _normalize_resource_tags(self, values: Iterable[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for value in values:
            text = " ".join(str(value or "").split())[: self.MAX_RESOURCE_TAG_CHARS]
            if text and text.casefold() not in seen:
                seen.add(text.casefold())
                normalized.append(text)
                if len(normalized) >= self.MAX_RESOURCE_TAGS:
                    break
        return normalized

    def _group_resource_file(
        self, workspace_id: str, resource: ApiResourceRecord, group: str
    ) -> tuple[str, str | None]:
        source_path = governance.local_source_path(resource.source)
        inline_root = self._inline_resource_root(workspace_id).resolve(strict=False)
        if source_path is None or not source_path.is_file():
            if has_readable_markdown(self._resolve_canonical_markdown_file(workspace_id, resource.canonical_markdown_path)):
                segments = self._normalize_group_segments(group)
                return str(resource.source), (str(inline_root.joinpath("groups", *segments)) if segments else None)
            raise ValueError("Only local library snapshots can be grouped.")
        resolved_source = source_path.resolve(strict=False)
        try:
            relative = resolved_source.relative_to(inline_root)
        except ValueError as exc:
            raise PermissionError(
                "This resource is not in Trainer's managed library storage; use the Coach organize flow for project files."
            ) from exc
        if relative.parts and relative.parts[0] == "collections":
            raise PermissionError("Imported folder collections keep their structure; group a copy instead.")
        segments = self._normalize_group_segments(group)
        target_dir = inline_root.joinpath("groups", *segments) if segments else inline_root
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / resolved_source.name
        if target_path.resolve(strict=False) == resolved_source:
            return str(resolved_source), str(resource.collection_root or "").strip() or None
        if target_path.exists():
            target_path = target_dir / f"{target_path.stem}-{resource.id.rsplit('-', 1)[-1][:8]}{target_path.suffix}"
        try:
            resolved_source.replace(target_path)
        except OSError as exc:
            raise ValueError(f"The resource file could not be moved: {exc}") from exc
        return str(target_path), (str(target_dir) if segments else None)

    def _normalize_group_segments(self, group: str) -> list[str]:
        candidate = str(group or "").strip().replace("\\", "/").strip("/")
        if not candidate:
            return []
        parts = [segment.strip() for segment in candidate.split("/")]
        if any(not segment or segment in {".", ".."} for segment in parts):
            raise ValueError("A group name cannot contain empty, current or parent segments.")
        if len(parts) > 3:
            raise ValueError("A group path may have at most three nested levels.")
        for segment in parts:
            if len(segment) > 60:
                raise ValueError("Each group segment must be 60 characters or fewer.")
            if any(ord(ch) < 32 for ch in segment):
                raise ValueError("Group names cannot contain control characters.")
            if segment.casefold() in _RESERVED_GROUP_SEGMENTS:
                raise ValueError(f"'{segment}' is reserved for Trainer storage.")
        return parts
