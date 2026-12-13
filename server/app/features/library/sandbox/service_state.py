"""Sandbox state listing and preview rendering."""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Iterable, Literal

from ....core.models import (
    ResourceRecord,
    SandboxPreview,
    SandboxPreviewRequest,
    SandboxState,
    WorkspaceAuthoritySummary,
)
from ..resources.preview import (
    _convert_archive_to_markdown,
    _convert_eml_to_markdown,
    _convert_epub_to_markdown,
    _convert_odf_to_markdown,
    _convert_openxml_to_markdown,
    _convert_pdf_to_markdown,
    _convert_rtf_to_markdown,
    _get_file_info,
    _markdown_to_html,
    _openxml_presentation_preview,
    _render_fallback,
    _structured_table_markdown,
    get_structured_preview_data,
    get_structured_preview_markdown,
)
from . import operations as ops
from .operations import TRAINER_SANDBOX_MANAGED_ROOTS
from .service_authority import SandboxAuthorityMixin

logger = logging.getLogger(__name__)



class SandboxStateMixin(SandboxAuthorityMixin):
    """State listing and preview rendering."""

    def list_state(
        self,
        workspace_id: str,
        resources: Iterable[ResourceRecord],
        *,
        selected_path: str | None = None,
        preview_path: str | None = None,
        workspace_root_path: str | None = None,
        authority_summary: WorkspaceAuthoritySummary | dict[str, object] | None = None,
    ) -> SandboxState:
        sandbox_root = self.ensure_workspace_root(workspace_id)
        active_workspace_root = self._active_workspace_root_path(workspace_id, workspace_root_path)
        resource_list = list(resources)
        res_index = ops.build_resource_index(resource_list, root=sandbox_root)
        nodes = ops.walk_nodes(sandbox_root, res_index)
        preview = (
            self.preview(workspace_id, SandboxPreviewRequest(workspace_id=workspace_id, path=preview_path))
            if preview_path
            else None
        )
        total_files = sum(1 for node in nodes if node.node_kind == "file")
        total_directories = sum(1 for node in nodes if node.node_kind == "directory")
        total_size_bytes = sum(int(getattr(node, "size_bytes", 0) or 0) for node in nodes)
        last_updated_at = max(
            (str(getattr(node, "updated_at", "") or "") for node in nodes if getattr(node, "updated_at", "")),
            default="",
        )
        resolved_authority_summary = self._normalized_authority_summary(
            workspace_id,
            authority_summary,
            active_workspace_root=active_workspace_root,
        )
        return SandboxState(
            workspace_id=workspace_id,
            root_path=str(sandbox_root),
            sandbox_root_path=str(sandbox_root),
            workspace_root_path=active_workspace_root,
            active_workspace_root=active_workspace_root,
            trash_root_path=str(ops.trash_root_path(sandbox_root)),
            managed_roots=list(TRAINER_SANDBOX_MANAGED_ROOTS),
            ready=True,
            linked_resource_count=sum(1 for resource in resource_list if resource.sandbox_path),
            total_files=total_files,
            total_directories=total_directories,
            total_size_bytes=total_size_bytes,
            last_updated_at=last_updated_at,
            nodes=nodes,
            selected_path=selected_path,
            preview=preview,
            recent_commands=[],
            latest_command=None,
            notes=ops.build_notes(resource_list, sandbox_root, total_files),
            capability_summary=ops.build_capability_summary(
                self,
                sandbox_root,
                workspace_id=workspace_id,
            ),
            authority=resolved_authority_summary,
        )

    def preview(self, workspace_id: str, request: SandboxPreviewRequest) -> SandboxPreview:
        from ....features.workspace.authority import OperationType

        root = self.ensure_operation_root(workspace_id)
        canonical_fallback = False
        try:
            target = ops.resolve_within_root(root, request.path)
        except FileNotFoundError:
            canonical_target = self._resolve_canonical_markdown_file(workspace_id, request.path)
            if canonical_target is None:
                raise
            target = canonical_target
            canonical_fallback = True
        except ValueError as exc:
            raise ValueError("Sandbox path must stay inside the active workspace root.") from exc
        if canonical_fallback:
            relative = str(request.path or "").strip().replace("\\", "/").lstrip("/")
        else:
            authority = self._workspace_authority(workspace_id)
            authority.check_permission(OperationType.PREVIEW, target)
            relative = ops.relative_path(root, target)
        if ops.path_is_dir(target):
            child_paths = ops.iterdir_paths(target)
            child_names = sorted(item.name for item in child_paths)[:24]
            body = "\n".join(child_names)
            return SandboxPreview(
                path=str(target),
                relative_path=relative,
                title=target.name or relative or workspace_id,
                node_kind="directory",
                file_kind="directory",
                rendered_from="directory",
                content=body,
                excerpt=body[:400],
                is_binary=False,
                is_editable=False,
                metadata={"child_count": len(child_paths), "children_preview": child_names},
            )

        suffix = target.suffix.lower()
        file_kind = ops.file_kind_for_path(target)
        editable = file_kind in {"text", "markdown", "code", "html", "document", "table", "notebook"}
        binary = file_kind in {"image", "binary", "archive"}
        preview_artifact_path: str | None = None
        structured_data: dict[str, object] | None = None
        preview_tier: Literal["rich", "converted", "metadata"] = "rich"
        preview_kind = "text"
        body = ""
        target_stat = ops.path_stat(target)
        structured_preview_limit = (
            self._STRUCTURED_PREVIEW_READ_LIMIT
            if suffix in {".csv", ".tsv", ".ipynb", ".xlsx", ".ods"}
            else None
        )
        structured_suffixes = {
            ".csv", ".tsv", ".pdf", ".docx", ".docm", ".epub", ".eml",
            ".ipynb", ".xlsx", ".ods", ".pptx", ".pptm", ".html", ".htm",
        }
        if suffix == ".pdf":
            body = _convert_pdf_to_markdown(str(target)) or f"PDF preview requires PyMuPDF. File: {target.name}"
            preview_artifact_path = ops.write_preview_artifact(
                self.data_root, workspace_id, source_path=target, rendered_from="extracted-text", body=body,
            )
            rendered_from = "extracted-text"
            preview_tier = "converted"
            preview_kind = "document"
        elif suffix in {".docx", ".docm", ".pptx", ".pptm"}:
            if suffix in {".pptx", ".pptm"}:
                converted_body, pptx_structured = _openxml_presentation_preview(str(target))
                body = converted_body or _convert_openxml_to_markdown(str(target)) or ""
                structured_data = pptx_structured or None
            else:
                body = _convert_openxml_to_markdown(str(target)) or ""
            preview_artifact_path = ops.write_preview_artifact(
                self.data_root, workspace_id, source_path=target, rendered_from="extracted-text", body=body,
            )
            rendered_from = "extracted-text"
            preview_tier = "converted"
            preview_kind = "document"
        elif suffix in {".odt", ".odp", ".rtf"}:
            body = (
                (_convert_odf_to_markdown(str(target)) if suffix != ".rtf" else _convert_rtf_to_markdown(str(target)))
                or ops.read_text_limited(target, limit=self._STRUCTURED_PREVIEW_READ_LIMIT)
                or ""
            )
            preview_artifact_path = ops.write_preview_artifact(
                self.data_root, workspace_id, source_path=target, rendered_from="converted-text", body=body,
            )
            rendered_from = "converted-text"
            preview_tier = "converted"
            preview_kind = "document"
        elif suffix == ".epub":
            body = (
                _convert_epub_to_markdown(str(target))
                or ops.read_text_limited(target, limit=self._STRUCTURED_PREVIEW_READ_LIMIT)
                or ""
            )
            preview_artifact_path = ops.write_preview_artifact(
                self.data_root, workspace_id, source_path=target, rendered_from="converted-text", body=body,
            )
            rendered_from = "converted-text"
            preview_tier = "converted"
            preview_kind = "document"
        elif suffix == ".eml":
            body = (
                _convert_eml_to_markdown(str(target))
                or ops.read_text_limited(target, limit=self._STRUCTURED_PREVIEW_READ_LIMIT)
                or ""
            )
            preview_artifact_path = ops.write_preview_artifact(
                self.data_root, workspace_id, source_path=target, rendered_from="converted-text", body=body,
            )
            rendered_from = "converted-text"
            preview_tier = "converted"
            preview_kind = "document"
        elif suffix in {".ods", ".xlsx"}:
            body = get_structured_preview_markdown(str(target)) or (
                _convert_odf_to_markdown(str(target)) if suffix == ".ods" else ""
            ) or ""
            rendered_from = "converted-table"
            preview_tier = "converted"
            preview_kind = "table"
        elif file_kind == "archive":
            body = _convert_archive_to_markdown(str(target)) or ""
            rendered_from = "converted-archive" if body.strip() else "archive-meta"
            preview_tier = "converted" if body.strip() else "metadata"
            preview_kind = "archive"
            structured_data = get_structured_preview_data(str(target)) or {
                "kind": "archive",
                "format": "unknown",
                "entryCount": 0,
                "previewEntries": [],
                "truncated": False,
            }
        elif binary:
            body = f"Binary file: {target.name}\nSize: {target_stat.st_size} bytes"
            rendered_from = "binary-meta"
            preview_tier = "metadata"
            preview_kind = "image" if file_kind == "image" else "text"
        else:
            if structured_preview_limit is not None:
                body = ops.read_text_limited(target, limit=structured_preview_limit)
            else:
                body = ops.read_text(target, encoding="utf-8", errors="replace")
            rendered_from = "raw"
            if suffix in {".csv", ".tsv"}:
                preview_kind = "table"
            elif suffix == ".ipynb":
                preview_kind = "notebook"
            elif suffix in {".html", ".htm"}:
                preview_kind = "markup"

        if structured_data is None and suffix in structured_suffixes:
            structured_data = get_structured_preview_data(str(target), body)

        if preview_artifact_path is None:
            if file_kind == "archive" and body.strip():
                preview_artifact_path = ops.write_preview_artifact(
                    self.data_root, workspace_id, source_path=target, rendered_from=rendered_from, body=body,
                )
            elif suffix in structured_suffixes:
                if suffix in {".csv", ".tsv"}:
                    artifact_body = _structured_table_markdown(body, delimiter="\t" if suffix == ".tsv" else ",") or body
                elif suffix in {".ods", ".xlsx"}:
                    artifact_body = body
                else:
                    artifact_body = get_structured_preview_markdown(str(target), body) or body
                if artifact_body.strip():
                    preview_artifact_path = ops.write_preview_artifact(
                        self.data_root,
                        workspace_id,
                        source_path=target,
                        rendered_from="structured-preview",
                        body=artifact_body,
                    )

        html: str | None = None
        if file_kind not in {"image", "audio", "video"}:
            try:
                if rendered_from == "raw":
                    _tier, _lang_id, _is_native = _get_file_info(str(target))
                    html = _render_fallback(body)
                elif rendered_from in {"binary-meta", "archive-meta"}:
                    html = self._preview_service.get_preview(str(target)).html
                else:
                    html = _markdown_to_html(body)
            except Exception as exc:
                logger.debug("Sandbox HTML preview rendering failed for %s: %s", target, exc)
                html = None

        return SandboxPreview(
            path=str(target),
            relative_path=relative,
            title=target.name,
            node_kind="file",
            file_kind=file_kind,
            preview_tier=preview_tier,
            preview_kind=preview_kind,
            language_hint=ops.language_hint(target) or "",
            rendered_from=rendered_from,
            content=body,
            html=html,
            excerpt=body[:1200],
            is_binary=binary,
            is_editable=editable and not binary and suffix != ".pdf",
            structured_data=structured_data,
            metadata={
                "size_bytes": target_stat.st_size,
                "updated_at": datetime.fromtimestamp(target_stat.st_mtime, tz=UTC).isoformat(),
                "preview_artifact_path": preview_artifact_path,
                "content_truncated": bool(structured_preview_limit is not None and target_stat.st_size > structured_preview_limit),
            },
        )
