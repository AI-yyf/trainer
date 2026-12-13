"""Three-tier preview pipeline for resources.

Tier RICH (Rich Preview): syntax-highlighted code/text and native media rendering.
Tier CONVERTED (Converted): Markdown/text extraction for documents, tables, mail, EPUB, and archives.
Tier METADATA (Metadata): file info only, with native-open fallback.
"""
from __future__ import annotations

import html as html_escape
import logging
import zipfile
from pathlib import Path
from typing import Any

from .canonical import optional_import, read_zip_member_bounded
from .preview_convert import (
    _convert_archive_to_markdown,
    _convert_odf_to_markdown,
    _convert_pdf_to_markdown,
    _convert_rtf_to_markdown,
    _is_archive_preview_candidate,
    _looks_like_markdown,
    _markdown_to_html,
)
from .preview_email_epub import _convert_eml_to_markdown, _convert_epub_to_markdown
from .preview_metadata import (
    _build_metadata_html,
    _can_native_open,
    _format_metadata_text,
    _get_file_metadata,
    _read_file_content,
    _render_fallback,
)
from .preview_odf import _odf_preview_summary
from .preview_openxml import (
    _openxml_presentation_preview,
    _openxml_xml_paragraphs,
    _structured_openxml_document_preview,
)
from .preview_structured import (
    _bound_content,
    _structured_archive_preview,
    _structured_eml_preview,
    _structured_epub_preview,
    _structured_pdf_preview,
)
from .preview_structured_text import (
    _structured_json_preview,
    _structured_markup_preview,
    _structured_notebook_preview,
    _structured_table_markdown,
    _structured_table_preview,
    _structured_text_preview,
    _structured_xml_preview,
)
from .preview_tiers import (
    _AUDIO_EXTS,
    _IMAGE_EXTS,
    _VIDEO_EXTS,
    LEGACY_OFFICE_METADATA_SUFFIXES,
    MAX_PREVIEW_ARCHIVE_MEMBER_BYTES,
    STRUCTURED_PREVIEW_MAX_BYTES,
    TIER_CONVERTED,
    TIER_METADATA,
    TIER_RICH,
    PreviewResult,
    PreviewTier,
    _get_file_info,
)
from .preview_tiers import _EXTENSION_MAP as _EXTENSION_MAP
from .preview_tiers import ARCHIVE_CONVERTED_SUFFIXES as ARCHIVE_CONVERTED_SUFFIXES
from .preview_tiers import ARCHIVE_METADATA_SUFFIXES as ARCHIVE_METADATA_SUFFIXES
from .preview_tiers import MAX_PREVIEW_COLUMNS as MAX_PREVIEW_COLUMNS
from .preview_tiers import MAX_PREVIEW_ODF_ROWS as MAX_PREVIEW_ODF_ROWS
from .preview_tiers import STRUCTURED_XLSX_PREVIEW_ROWS as STRUCTURED_XLSX_PREVIEW_ROWS
from .preview_xlsx import _xlsx_collect_sheet_preview as _xlsx_collect_sheet_preview
from .preview_xlsx import _xlsx_zip_summary

logger = logging.getLogger(__name__)

class PreviewService:
    """Service that provides three-tier previews for local files."""

    def select_tier(self, file_path: str) -> PreviewTier:
        """Select the best preview tier for *file_path*."""
        best_tier, _, _ = _get_file_info(file_path)
        return best_tier

    def get_preview(self, file_path: str, tier: PreviewTier | None = None) -> PreviewResult:
        """Return a ``PreviewResult`` for *file_path* at the requested *tier*."""
        if tier is None:
            tier = self.select_tier(file_path)
        best_tier, lang_id, is_native = _get_file_info(file_path)
        tier_order = {TIER_RICH: 3, TIER_CONVERTED: 2, TIER_METADATA: 1}
        if tier_order[tier] > tier_order[best_tier]:
            tier = best_tier

        if tier == TIER_RICH:
            if is_native:
                return self._render_native_media(file_path, best_tier, lang_id)
            return self._render_rich_text(file_path, best_tier, lang_id)
        if tier == TIER_CONVERTED:
            return self._render_converted(file_path, best_tier, lang_id)
        return self._render_metadata(file_path, best_tier, lang_id)

    def _render_rich_text(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier
        content = _read_file_content(file_path)
        if content is None:
            return PreviewResult(
                tier=TIER_RICH,
                file_path=file_path,
                error="Could not read file content",
                can_native_open=True,
            )
        html = _render_fallback(content)
        return PreviewResult(
            tier=TIER_RICH,
            file_path=file_path,
            content=content,
            html=html,
            language=lang_id,
            can_native_open=True,
            metadata=get_structured_preview_data(file_path, content),
        )

    def _render_native_media(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier
        path = Path(file_path)
        suffix = path.suffix.lower()
        safe_path = html_escape.escape(str(path.resolve()))
        if suffix in _IMAGE_EXTS:
            html = f'<img src="{safe_path}" alt="{html_escape.escape(path.name)}" style="max-width:100%;" />'
        elif suffix in _AUDIO_EXTS:
            html = f'<audio controls src="{safe_path}" style="width:100%;"></audio>'
        elif suffix in _VIDEO_EXTS:
            html = f'<video controls src="{safe_path}" style="max-width:100%;"></video>'
        else:
            html = f"<p>Media: {html_escape.escape(path.name)}</p>"
        return PreviewResult(
            tier=TIER_RICH,
            file_path=file_path,
            content=None,
            html=html,
            language=lang_id,
            can_native_open=True,
            metadata=_get_file_metadata(file_path),
        )

    def _render_converted(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        suffix = Path(file_path).suffix.lower()
        is_archive = _is_archive_preview_candidate(file_path)
        structured_override: dict[str, Any] | None = None
        content = _convert_with_markitdown(file_path)
        if content is not None and content.startswith("Content from the zip file"):
            content = None
        if content is None:
            if suffix in {".xlsx", ".xlsm"}:
                content, structured_override = _xlsx_preview_summary(file_path)
            elif suffix == ".ods":
                content, structured_override = _odf_preview_summary(file_path)
            elif suffix in {".pptx", ".pptm"}:
                content, structured_override = _openxml_presentation_preview(file_path)
            else:
                content = get_structured_preview_markdown(file_path)
        if content is None and suffix in {".odt", ".odp"}:
            content = _convert_odf_to_markdown(file_path)
        if content is None and suffix == ".rtf":
            content = _convert_rtf_to_markdown(file_path)
        if content is None and suffix in LEGACY_OFFICE_METADATA_SUFFIXES:
            return self._render_metadata(file_path, best_tier, lang_id)
        if content is None and not is_archive:
            content = _read_file_content(file_path)

        if content is None:
            if is_archive:
                return self._render_metadata(file_path, best_tier, lang_id)
            return PreviewResult(
                tier=TIER_CONVERTED,
                file_path=file_path,
                error="Could not extract text from file",
                can_native_open=True,
            )

        metadata = structured_override or get_structured_preview_data(file_path, content)
        return PreviewResult(
            tier=TIER_CONVERTED,
            file_path=file_path,
            content=content,
            html=_markdown_to_html(content),
            language="markdown" if _looks_like_markdown(content) else "text",
            can_native_open=True,
            metadata=metadata,
        )

    def _render_metadata(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier, lang_id
        metadata = _get_file_metadata(file_path)
        can_open = _can_native_open(file_path)
        return PreviewResult(
            tier=TIER_METADATA,
            file_path=file_path,
            content=_format_metadata_text(metadata),
            html=_build_metadata_html(metadata, file_path, can_open),
            metadata=metadata,
            can_native_open=can_open,
        )

def _convert_with_markitdown(file_path: str) -> str | None:
    markitdown_mod = optional_import("markitdown")
    if markitdown_mod is None:
        return None
    try:
        result = markitdown_mod.MarkItDown().convert(file_path)
        return result.text_content
    except Exception as exc:
        logger.debug("MarkItDown conversion failed for %s: %s", file_path, exc)
        return None

def _convert_openxml_to_markdown(file_path: str) -> str | None:
    suffix = Path(file_path).suffix.lower()
    if suffix not in {".docx", ".docm", ".pptx", ".pptm"}:
        return None
    markitdown_result = _convert_with_markitdown(file_path)
    if markitdown_result and not markitdown_result.startswith("Content from the zip file"):
        return markitdown_result
    if suffix in {".pptx", ".pptm"}:
        markdown, _ = _openxml_presentation_preview(file_path)
        return markdown
    try:
        with zipfile.ZipFile(file_path) as archive:
            paragraphs = _openxml_xml_paragraphs(
                read_zip_member_bounded(
                    archive, "word/document.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                )
            )
            return "\n\n".join(paragraphs) if paragraphs else None
    except Exception as exc:
        logger.debug("OpenXML fallback failed for %s: %s", file_path, exc)
        return None

def get_structured_preview_data(
    file_path: str,
    content: str | None = None,
    *,
    max_bytes: int = STRUCTURED_PREVIEW_MAX_BYTES,
) -> dict[str, Any]:
    """Return lightweight structured preview metadata for supported formats."""
    suffix = Path(file_path).suffix.lower()
    if suffix == ".eml":
        return _structured_eml_preview(file_path, max_bytes=max_bytes)
    if suffix == ".epub":
        return _structured_epub_preview(file_path, max_bytes=max_bytes)
    if suffix == ".pdf":
        return _structured_pdf_preview(file_path, content, max_bytes=max_bytes)
    if suffix in {".docx", ".docm"}:
        return _structured_openxml_document_preview(file_path)
    if suffix in {".pptx", ".pptm"}:
        return _openxml_presentation_preview(file_path)[1]
    bounded = _bound_content(file_path, content, max_bytes)
    if not bounded:
        return {}
    if suffix in {".json", ".geojson", ".jsonc"}:
        return _structured_json_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".yaml", ".yml", ".toml"}:
        return _structured_text_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".html", ".htm", ".xhtml"}:
        return _structured_markup_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".xml", ".xsd", ".xsl", ".xslt"}:
        return _structured_xml_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".csv", ".tsv"}:
        return _structured_table_preview(file_path, bounded, delimiter="\t" if suffix == ".tsv" else ",")
    if suffix in {".xlsx", ".xlsm"}:
        return _xlsx_preview_summary(file_path)[1]
    if suffix == ".ods":
        return _odf_preview_summary(file_path)[1]
    if suffix == ".ipynb":
        return _structured_notebook_preview(file_path, bounded)
    if _is_archive_preview_candidate(file_path):
        return _structured_archive_preview(file_path)
    return {}

def get_structured_preview_markdown(
    file_path: str,
    content: str | None = None,
    *,
    max_bytes: int = STRUCTURED_PREVIEW_MAX_BYTES,
) -> str | None:
    """Return lightweight Markdown for structured previews where available."""
    suffix = Path(file_path).suffix.lower()
    if suffix == ".eml":
        return _convert_eml_to_markdown(file_path)
    if suffix == ".epub":
        return _convert_epub_to_markdown(file_path)
    if suffix == ".pdf":
        return _convert_pdf_to_markdown(file_path)
    if suffix in {".docx", ".docm"}:
        return _convert_openxml_to_markdown(file_path)
    if suffix in {".json", ".geojson", ".jsonc", ".yaml", ".yml", ".toml", ".html", ".htm", ".xhtml", ".xml", ".xsd", ".xsl", ".xslt"}:
        bounded = _bound_content(file_path, content, max_bytes)
        if not bounded:
            return None
        structured = get_structured_preview_data(file_path, bounded, max_bytes=max_bytes)
        return str(structured.get("content") or "").strip() or bounded
    if suffix in {".xlsx", ".xlsm"}:
        return _xlsx_preview_summary(file_path)[0]
    if suffix == ".ods":
        return _odf_preview_summary(file_path)[0]
    if suffix in {".pptx", ".pptm"}:
        return _openxml_presentation_preview(file_path)[0]
    if _is_archive_preview_candidate(file_path):
        return _convert_archive_to_markdown(file_path)
    if suffix in {".csv", ".tsv"}:
        bounded = _bound_content(file_path, content, max_bytes)
        return _structured_table_markdown(bounded, delimiter="\t" if suffix == ".tsv" else ",") if bounded else None
    return None

def _xlsx_preview_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    zip_markdown, zip_structured = _xlsx_zip_summary(file_path)
    if zip_structured.get("truncated"):
        return zip_markdown, zip_structured
    markitdown_result = _convert_with_markitdown(file_path)
    if markitdown_result:
        if zip_structured:
            return markitdown_result, zip_structured
        return markitdown_result, {"kind": "table", "format": "xlsx", "fileName": Path(file_path).name, "source": "markitdown"}
    return zip_markdown, zip_structured

__all__ = [
    "ARCHIVE_CONVERTED_SUFFIXES",
    "ARCHIVE_METADATA_SUFFIXES",
    "LEGACY_OFFICE_METADATA_SUFFIXES",
    "PreviewResult",
    "PreviewService",
    "PreviewTier",
    "TIER_CONVERTED",
    "TIER_METADATA",
    "TIER_RICH",
    "get_structured_preview_data",
    "get_structured_preview_markdown",
]
