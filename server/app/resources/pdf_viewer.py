"""Authorized PyMuPDF study reader helpers (info, page PNG rendering, text extraction)."""

from __future__ import annotations

import logging
import math
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from .canonical_store import (
    inline_resource_root,
    is_pdf_original_path,
    library_root,
    managed_workspace_root,
)
from .governance import local_source_path

logger = logging.getLogger(__name__)

_SAFE_RESOURCE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MIN_RENDER_SCALE = 0.5
_MAX_RENDER_SCALE = 4.0
_MAX_RENDER_PIXELS_SIDE = 4096
_MAX_SEARCH_MATCHES = 50
_MAX_PDF_TEXT_CACHE_DOCS = 8

_PDF_TEXT_CACHE_LOCK = threading.Lock()
_PDF_TEXT_CACHE: OrderedDict[
    tuple[str, int, int],
    tuple[tuple[float, float, str], ...],
] = OrderedDict()


class PdfViewerError(Exception):
    """Typed HTTP-mapped error for PDF study endpoints."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail


@dataclass(frozen=True, slots=True)
class ResolvedPdfTarget:
    """Authorized local PDF path plus optional library resource metadata."""

    pdf_path: Path
    display_path: str
    resource_id: str | None = None
    title_override: str | None = None
    has_markdown: bool = False
    markdown_path: str | None = None


def _import_pymupdf() -> Any:
    try:
        import pymupdf
    except ImportError as exc:
        raise PdfViewerError(
            503,
            "pymupdf_unavailable",
            "PyMuPDF is not available in this Python environment.",
        ) from exc
    return pymupdf


def _has_traversal_segment(raw_path: str) -> bool:
    normalized = raw_path.strip()
    if normalized.lower().startswith("file://"):
        parsed = local_source_path(normalized)
        if parsed is None:
            return True
        normalized = str(parsed)
    parts = [part for part in re.split(r"[\\/]+", normalized) if part]
    return ".." in parts


def _is_within_root(root: Path, candidate: Path) -> bool:
    try:
        resolved_root = root.expanduser().resolve(strict=False)
        resolved_candidate = candidate.expanduser().resolve(strict=False)
        return resolved_candidate.is_relative_to(resolved_root)
    except (OSError, ValueError):
        return False


def _authorized_pdf_roots(runtime: Any, workspace_id: str) -> list[Path]:
    """Collect strictly workspace-scoped roots for ``workspace_id`` (never cross-workspace)."""
    roots: list[Path] = []
    seen: set[str] = set()

    def add(raw: str | Path | None) -> None:
        if raw is None:
            return
        text = str(raw).strip()
        if not text:
            return
        try:
            resolved = Path(text).expanduser().resolve(strict=False)
        except OSError:
            return
        key = str(resolved).lower()
        if key not in seen:
            seen.add(key)
            roots.append(resolved)

    repository = getattr(runtime, "repository", None)
    resolved_ctx_id = ""
    if repository is not None and callable(getattr(repository, "resolve_context_id", None)):
        try:
            resolved_ctx_id = str(repository.resolve_context_id(workspace_id) or "").strip()
        except Exception:
            resolved_ctx_id = ""

    scoped_ids = [wid for wid in dict.fromkeys((workspace_id, resolved_ctx_id)) if wid]

    resource_service = getattr(runtime, "resource_service", None)
    data_root = getattr(resource_service, "data_root", None)
    if isinstance(data_root, Path):
        for wid in scoped_ids:
            add(managed_workspace_root(data_root, wid))
            add(inline_resource_root(data_root, wid))
            safe_slug_fn = getattr(resource_service, "_safe_slug", None)
            if callable(safe_slug_fn):
                slug = str(safe_slug_fn(wid) or "").strip()
                if slug:
                    add(data_root / "sandboxes" / slug)
                    add(data_root / "canonical-resources" / slug)
        writable_root_fn = getattr(resource_service, "_canonical_writable_root", None)
        if callable(writable_root_fn):
            try:
                add(cast(Path, writable_root_fn(workspace_id)))
            except Exception as exc:
                logger.debug("Skipping canonical writable root during PDF root collection: %s", exc)

    resolve_ws = getattr(runtime, "resolve_workspace_path", None)
    if callable(resolve_ws):
        for wid in scoped_ids:
            add(cast(str | None, resolve_ws(wid)))

    resolve_carrier = getattr(runtime, "resolve_library_carrier_root", None)
    if callable(resolve_carrier):
        carrier = cast(Path | None, resolve_carrier(workspace_id))
        if carrier is not None:
            add(carrier)
            add(library_root(carrier))

    sandbox_service = getattr(runtime, "sandbox_service", None)
    if sandbox_service is not None and hasattr(sandbox_service, "ensure_workspace_root"):
        try:
            add(sandbox_service.ensure_workspace_root(workspace_id))
        except Exception as exc:
            logger.debug("Skipping sandbox root during PDF root collection: %s", exc)

    if repository is not None:
        get_context = getattr(repository, "get_project_context", None)
        if callable(get_context):
            for wid in scoped_ids:
                ctx = get_context(wid)
                if ctx is not None:
                    add(getattr(ctx, "project_path", None))
                    add(getattr(ctx, "canonical_project_path", None))

    return roots


def _resource_markdown_info(
    runtime: Any,
    workspace_id: str,
    resource: Any,
) -> tuple[bool, str | None]:
    resource_service = getattr(runtime, "resource_service", None)
    if resource_service is None:
        return False, None
    md_rel = getattr(resource, "canonical_markdown_path", None)
    if not md_rel:
        return False, None
    resolved_md = resource_service._resolve_canonical_markdown_file(workspace_id, md_rel)
    if resolved_md is not None and resolved_md.is_file():
        return True, str(resolved_md)
    return False, None


def _resource_pdf_candidates(
    runtime: Any,
    workspace_id: str,
    resource: Any,
) -> list[tuple[Path, bool]]:
    """Return ``(candidate_path, must_stay_within_roots)`` tuples for one resource."""
    candidates: list[tuple[Path, bool]] = []
    resource_service = getattr(runtime, "resource_service", None)

    canonical_orig = getattr(resource, "canonical_original_path", None)
    if canonical_orig and is_pdf_original_path(canonical_orig) and resource_service is not None:
        orig_file = resource_service._resolve_canonical_original_file(workspace_id, canonical_orig)
        if orig_file is not None:
            candidates.append((orig_file, True))

    sandbox_raw = getattr(resource, "sandbox_path", None)
    if sandbox_raw and is_pdf_original_path(sandbox_raw):
        sandbox_path = local_source_path(str(sandbox_raw))
        if sandbox_path is not None:
            candidates.append((sandbox_path, True))

    source_raw = getattr(resource, "source", None)
    if source_raw and is_pdf_original_path(source_raw):
        source_path = local_source_path(str(source_raw))
        if source_path is not None:
            candidates.append((source_path, True))

    return candidates


def resolve_authorized_pdf(
    runtime: Any,
    workspace_id: str,
    *,
    resource_id: str | None = None,
    path: str | None = None,
) -> ResolvedPdfTarget:
    """Resolve and strictly authorize a local `.pdf` target for study viewing."""
    clean_rid = str(resource_id or "").strip()
    clean_path = str(path or "").strip()
    if not clean_rid and not clean_path:
        raise PdfViewerError(422, "invalid_request", "Either path or resource_id is required.")

    roots = _authorized_pdf_roots(runtime, workspace_id)
    repository = runtime.repository

    if clean_rid:
        if not _SAFE_RESOURCE_ID_RE.fullmatch(clean_rid):
            raise PdfViewerError(422, "invalid_resource_id", "resource_id is invalid.")
        resource = repository.get_resource(workspace_id, clean_rid)
        if resource is None:
            raise PdfViewerError(404, "resource_not_found", "Resource not found.")
        has_md, md_path = _resource_markdown_info(runtime, workspace_id, resource)
        for candidate, must_check_roots in _resource_pdf_candidates(runtime, workspace_id, resource):
            try:
                resolved = candidate.expanduser().resolve(strict=False)
            except OSError:
                continue
            if must_check_roots and (not roots or not any(_is_within_root(root, resolved) for root in roots)):
                continue
            if resolved.suffix.lower() == ".pdf" and resolved.is_file():
                return ResolvedPdfTarget(
                    pdf_path=resolved,
                    display_path=str(resolved),
                    resource_id=resource.id,
                    title_override=resource.name,
                    has_markdown=has_md,
                    markdown_path=md_path,
                )
        raise PdfViewerError(404, "pdf_not_found", "No local PDF file is available for this resource.")

    if re.match(r"^https?://", clean_path, re.IGNORECASE):
        raise PdfViewerError(422, "remote_url_unsupported", "Only local PDF files can be opened directly.")
    if _has_traversal_segment(clean_path):
        raise PdfViewerError(403, "path_traversal_blocked", "Path traversal segments are not allowed.")

    local_candidate = local_source_path(clean_path)
    if local_candidate is None:
        raise PdfViewerError(422, "invalid_path", "A valid local PDF path is required.")
    try:
        resolved_target = local_candidate.expanduser().resolve(strict=False)
    except OSError as exc:
        raise PdfViewerError(422, "invalid_path", f"Invalid PDF path: {exc}") from exc

    in_authorized_root = bool(roots) and any(_is_within_root(root, resolved_target) for root in roots)
    if not in_authorized_root:
        raise PdfViewerError(
            403,
            "outside_authorized_roots",
            "PDF path is outside authorized workspace and library roots.",
        )

    matched_resource: Any = None
    for candidate_resource in repository.list_resources(workspace_id):
        for cand_path, _must_check in _resource_pdf_candidates(runtime, workspace_id, candidate_resource):
            try:
                if cand_path.expanduser().resolve(strict=False) == resolved_target:
                    matched_resource = candidate_resource
                    break
            except OSError:
                continue
        if matched_resource is not None:
            break

    if resolved_target.suffix.lower() != ".pdf":
        raise PdfViewerError(400, "not_a_pdf", "Only .pdf files are supported.")
    if not resolved_target.is_file():
        raise PdfViewerError(404, "pdf_not_found", "PDF file does not exist.")

    if matched_resource is not None:
        has_md, md_path = _resource_markdown_info(runtime, workspace_id, matched_resource)
        return ResolvedPdfTarget(
            pdf_path=resolved_target,
            display_path=str(resolved_target),
            resource_id=matched_resource.id,
            title_override=matched_resource.name,
            has_markdown=has_md,
            markdown_path=md_path,
        )

    return ResolvedPdfTarget(
        pdf_path=resolved_target,
        display_path=str(resolved_target),
    )


def _ensure_readable_pdf(document: Any) -> None:
    if bool(getattr(document, "needs_pass", False)):
        raise PdfViewerError(
            422,
            "pdf_encrypted",
            "This PDF is password-protected and cannot be previewed.",
        )


def _cached_pdf_pages(target: ResolvedPdfTarget) -> tuple[tuple[float, float, str], ...]:
    """Return cached ``(width_pt, height_pt, normalized_text)`` per page for ``target``."""
    pymupdf = _import_pymupdf()
    try:
        stat = target.pdf_path.stat()
    except OSError as exc:
        raise PdfViewerError(404, "pdf_not_found", f"PDF file could not be stat'd: {exc}") from exc

    cache_key = (str(target.pdf_path), int(stat.st_mtime_ns), int(stat.st_size))
    with _PDF_TEXT_CACHE_LOCK:
        cached = _PDF_TEXT_CACHE.get(cache_key)
        if cached is not None:
            _PDF_TEXT_CACHE.move_to_end(cache_key)
            return cached

    try:
        with pymupdf.open(target.pdf_path) as document:
            _ensure_readable_pdf(document)
            pages: list[tuple[float, float, str]] = []
            for idx in range(int(document.page_count)):
                page_obj = document.load_page(idx)
                rect = page_obj.rect
                page_text = " ".join(str(page_obj.get_text("text") or "").split())
                pages.append((round(float(rect.width), 2), round(float(rect.height), 2), page_text))
            snapshot = tuple(pages)
    except PdfViewerError:
        raise
    except Exception as exc:
        raise PdfViewerError(422, "pdf_search_failed", f"Could not search PDF: {exc}") from exc

    with _PDF_TEXT_CACHE_LOCK:
        _PDF_TEXT_CACHE[cache_key] = snapshot
        _PDF_TEXT_CACHE.move_to_end(cache_key)
        while len(_PDF_TEXT_CACHE) > _MAX_PDF_TEXT_CACHE_DOCS:
            _PDF_TEXT_CACHE.popitem(last=False)
    return snapshot


def read_pdf_info(target: ResolvedPdfTarget) -> dict[str, Any]:
    """Read page count, title, and normalized outline via PyMuPDF."""
    pymupdf = _import_pymupdf()
    try:
        with pymupdf.open(target.pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            metadata = document.metadata or {}
            doc_title = str(metadata.get("title") or "").strip()
            title = (target.title_override or "").strip() or doc_title or target.pdf_path.name
            outline: list[dict[str, Any]] = []
            for entry in document.get_toc(simple=True) or []:
                if not isinstance(entry, (list, tuple)) or len(entry) < 3:
                    continue
                level_raw, raw_title, raw_page = entry[0], entry[1], entry[2]
                entry_title = str(raw_title or "").strip()
                try:
                    page_num = int(raw_page)
                    level = int(level_raw)
                except (TypeError, ValueError):
                    continue
                if entry_title and 1 <= page_num <= page_count:
                    outline.append({"title": entry_title, "page": page_num, "level": max(1, level)})
    except PdfViewerError:
        raise
    except Exception as exc:
        raise PdfViewerError(422, "pdf_open_failed", f"Could not read PDF: {exc}") from exc

    return {
        "ok": True,
        "title": title,
        "page_count": page_count,
        "outline": outline,
        "path": target.display_path,
        "resource_id": target.resource_id,
        "has_markdown": target.has_markdown,
        "markdown_path": target.markdown_path,
    }


def render_pdf_page_png_with_dimensions(
    target: ResolvedPdfTarget,
    *,
    page: int,
    scale: float = 1.5,
) -> tuple[bytes, float, float]:
    """Render one 1-indexed PDF page to PNG bytes alongside unscaled ``(width_pt, height_pt)``."""
    pymupdf = _import_pymupdf()
    numeric_scale = float(scale)
    if not math.isfinite(numeric_scale):
        numeric_scale = 1.5
    clamped_scale = max(_MIN_RENDER_SCALE, min(numeric_scale, _MAX_RENDER_SCALE))
    try:
        with pymupdf.open(target.pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfViewerError(
                    400,
                    "invalid_page",
                    f"Page must be between 1 and {page_count}.",
                )
            page_obj = document.load_page(page - 1)
            rect = page_obj.rect
            width_pt = round(float(rect.width), 2)
            height_pt = round(float(rect.height), 2)
            longest_side_pt = max(width_pt, height_pt, 1.0)
            effective_scale = min(clamped_scale, _MAX_RENDER_PIXELS_SIDE / longest_side_pt)
            effective_scale = max(0.1, effective_scale)
            matrix = pymupdf.Matrix(effective_scale, effective_scale)
            pixmap = page_obj.get_pixmap(matrix=matrix, alpha=False)
            return cast(bytes, pixmap.tobytes("png")), width_pt, height_pt
    except PdfViewerError:
        raise
    except Exception as exc:
        raise PdfViewerError(422, "pdf_render_failed", f"Could not render PDF page: {exc}") from exc


def render_pdf_page_png(target: ResolvedPdfTarget, *, page: int, scale: float = 1.5) -> bytes:
    """Render one 1-indexed PDF page to crisp PNG bytes."""
    png_bytes, _width_pt, _height_pt = render_pdf_page_png_with_dimensions(
        target,
        page=page,
        scale=scale,
    )
    return png_bytes


def extract_pdf_page_text(target: ResolvedPdfTarget, *, page: int) -> dict[str, Any]:
    """Extract ordered text blocks and bounding boxes for one 1-indexed PDF page."""
    pymupdf = _import_pymupdf()
    try:
        with pymupdf.open(target.pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfViewerError(
                    400,
                    "invalid_page",
                    f"Page must be between 1 and {page_count}.",
                )
            page_obj = document.load_page(page - 1)
            rect = page_obj.rect
            raw_blocks = page_obj.get_text("blocks") or []
            parsed_blocks: list[tuple[float, float, dict[str, Any]]] = []
            for block in raw_blocks:
                if not isinstance(block, (list, tuple)) or len(block) < 7:
                    continue
                x0, y0, x1, y1, raw_text, _block_no, block_type = block[:7]
                if int(block_type) != 0:
                    continue
                cleaned = str(raw_text or "").strip()
                if not cleaned:
                    continue
                parsed_blocks.append(
                    (
                        float(y0),
                        float(x0),
                        {
                            "text": cleaned,
                            "bbox": [
                                round(float(x0), 2),
                                round(float(y0), 2),
                                round(float(x1), 2),
                                round(float(y1), 2),
                            ],
                        },
                    )
                )
            parsed_blocks.sort(key=lambda item: (round(item[0], 1), round(item[1], 1)))
            blocks = [item[2] for item in parsed_blocks]
            full_text = "\n\n".join(str(item["text"]) for item in blocks).strip()
            if not full_text:
                full_text = str(page_obj.get_text("text") or "").strip()
            return {
                "ok": True,
                "page": page,
                "width": round(float(rect.width), 2),
                "height": round(float(rect.height), 2),
                "text": full_text,
                "blocks": blocks,
            }
    except PdfViewerError:
        raise
    except Exception as exc:
        raise PdfViewerError(422, "pdf_text_failed", f"Could not extract PDF text: {exc}") from exc


def search_pdf_text(target: ResolvedPdfTarget, *, query: str) -> dict[str, Any]:
    """Search across all pages of an authorized PDF and return page snippets."""
    cleaned_query = " ".join(str(query or "").split()).strip()
    if not cleaned_query:
        return {"ok": True, "query": "", "matches": []}
    lowered = cleaned_query.casefold()
    matches: list[dict[str, Any]] = []
    pages = _cached_pdf_pages(target)
    for idx, (_w, _h, page_text) in enumerate(pages):
        pos = page_text.casefold().find(lowered)
        if pos < 0:
            continue
        start = max(0, pos - 48)
        end = min(len(page_text), pos + len(cleaned_query) + 88)
        snippet = page_text[start:end].strip()
        if start > 0:
            snippet = f"…{snippet}"
        if end < len(page_text):
            snippet = f"{snippet}…"
        matches.append({"page": idx + 1, "snippet": snippet})
        if len(matches) >= _MAX_SEARCH_MATCHES:
            break

    return {"ok": True, "query": cleaned_query, "matches": matches}
