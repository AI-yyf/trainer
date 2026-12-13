"""Resource export: markdown, canonical and text-snapshot export targets."""
from __future__ import annotations

import logging
from hashlib import sha256
from pathlib import Path
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from . import governance
from .canonical_store import is_managed_inline_source
from .pdf_export import render_markdown_pdf_bytes
from .service_contract import ResourceServiceState

logger = logging.getLogger(__name__)



class ResourceExportMixin(ResourceServiceState):
    """Resource export target resolution and rendering."""

    def export_resource(
        self, workspace_id: str, resource_id: str, *, export_format: str = "markdown"
    ) -> dict[str, Any]:
        fmt = str(export_format or "markdown").strip().lower()
        if fmt in {"md", "markdown"}:
            fmt = "markdown"
        elif fmt != "pdf":
            raise ValueError(f"Unsupported export format: {export_format!r}")
        resource = self._require_workspace_resource(workspace_id, resource_id)
        if fmt == "pdf" and str(resource.kind or "").strip().lower() == "pdf":
            orig_pdf = self._resolve_canonical_original_file(
                workspace_id,
                resource.canonical_original_path,
            )
            if orig_pdf is not None and orig_pdf.is_file() and orig_pdf.suffix.lower() == ".pdf":
                stem = self._safe_export_name(resource.name) or orig_pdf.stem
                filename = stem if stem.lower().endswith(".pdf") else f"{stem}.pdf"
                return {
                    "path": str(orig_pdf),
                    "filename": filename,
                    "media_type": "application/pdf",
                }
        resolved = self._resolve_markdown_export_target(workspace_id, resource)
        if fmt == "markdown":
            return resolved
        md_path = Path(str(resolved["path"]))
        pdf_bytes = render_markdown_pdf_bytes(resource.name or md_path.stem, md_path.read_text(encoding="utf-8", errors="replace"))
        cache_dir = md_path.parent / ".export-cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = cache_dir / f"{resource.id}-{sha256(pdf_bytes).hexdigest()[:12]}.pdf"
        if not pdf_path.is_file():
            pdf_path.write_bytes(pdf_bytes)
        md_name = str(resolved["filename"])
        stem = md_name[:-3] if md_name.lower().endswith(".md") else md_name
        return {"path": str(pdf_path), "filename": f"{stem}.pdf", "media_type": "application/pdf"}

    def _resolve_markdown_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any]:
        resolved = self._canonical_export_target(workspace_id, resource)
        if resolved is not None:
            return resolved
        materialized_md = ""
        try:
            self.analyze_canonical(workspace_id, [resource.id])
            results = self.materialize_canonical(workspace_id, [resource.id])
            for item in results:
                if item.get("resource_id") == resource.id and item.get("ok") and item.get("markdown_path"):
                    materialized_md = str(item["markdown_path"]).strip()
                    break
        except Exception as exc:
            logger.debug("On-demand canonical conversion failed for %s: %s", resource.id, exc)
        refreshed = self._require_workspace_resource(workspace_id, resource.id)
        if materialized_md and not refreshed.canonical_markdown_path:
            refreshed = refreshed.model_copy(update={"canonical_markdown_path": materialized_md})
            self.repository.save_resource(workspace_id, refreshed)
        resolved = self._canonical_export_target(workspace_id, refreshed) or self._text_snapshot_export_target(
            workspace_id, refreshed
        )
        if resolved is not None:
            return resolved
        raise ValueError("This resource has no canonical Markdown to export; convert or index it first.")

    def _canonical_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        md_path = self._resolve_canonical_markdown_file(workspace_id, resource.canonical_markdown_path)
        if md_path is None or not md_path.is_file():
            return None
        stem = self._safe_export_name(resource.name) or md_path.stem
        return {
            "path": str(md_path),
            "filename": stem if stem.lower().endswith(".md") else f"{stem}.md",
            "media_type": "text/markdown",
        }

    def _text_snapshot_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        if str(resource.kind or "").strip().lower() == "pdf":
            return None
        path = governance.local_source_path(resource.source)
        if path is None or not path.is_file() or not is_managed_inline_source(self.data_root, workspace_id, str(path)):
            return None
        try:
            path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None
        stem = self._safe_export_name(resource.name) or path.stem
        return {
            "path": str(path),
            "filename": stem if stem.lower().endswith(".md") else f"{stem}.md",
            "media_type": "text/markdown",
        }

    @staticmethod
    def _safe_export_name(value: str) -> str:
        text = str(value or "").strip()
        if not text:
            return ""
        return "".join(ch if (ch.isalnum() or ch in "._- ") else "-" for ch in text).strip(" .")[:120]
