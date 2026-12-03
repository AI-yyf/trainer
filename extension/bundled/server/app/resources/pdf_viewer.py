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
from .pdf_worker import (
    PdfWorkerError,
    call_pdf_worker,
)
from .pdf_worker import (
    compute_safe_render_scale as compute_safe_render_scale,
)

logger = logging.getLogger(__name__)

_SAFE_RESOURCE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MIN_RENDER_SCALE = 0.5
_MAX_RENDER_SCALE = 4.0
_MAX_RENDER_PIXELS_SIDE = 4096
_MAX_SEARCH_MATCHES = 50
_MAX_PDF_TEXT_CACHE_DOCS = 8
_MAX_PDF_TEXT_CACHE_BYTES = 16 * 1024 * 1024

_PDF_TEXT_CACHE_LOCK = threading.Lock()
_PDF_TEXT_CACHE: OrderedDict[
    tuple[str, int, int],
    tuple[tuple[tuple[float, float, str], ...], int],
] = OrderedDict()
_PDF_TEXT_CACHE_TOTAL_BYTES = 0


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


def _estimate_pdf_text_snapshot_bytes(
    snapshot: tuple[tuple[float, float, str], ...],
) -> int:
    return sum(len(page_text.encode("utf-8")) + 64 for _w, _h, page_text in snapshot)


def clear_pdf_text_cache() -> None:
    """Clear the bounded PDF search text cache and reset its byte counter."""
    global _PDF_TEXT_CACHE_TOTAL_BYTES
    with _PDF_TEXT_CACHE_LOCK:
        _PDF_TEXT_CACHE.clear()
        _PDF_TEXT_CACHE_TOTAL_BYTES = 0


def _call_viewer_worker(
    op: str,
    params: dict[str, Any],
    *,
    timeout_seconds: float = 30.0,
) -> tuple[dict[str, Any], bytes]:
    try:
        return call_pdf_worker(op, params, timeout_seconds=timeout_seconds)
    except PdfWorkerError as exc:
        raise PdfViewerError(exc.status_code, exc.code, exc.detail) from exc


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


def _cached_pdf_pages(target: ResolvedPdfTarget) -> tuple[tuple[float, float, str], ...]:
    """Return cached ``(width_pt, height_pt, normalized_text)`` per page for ``target``."""
    global _PDF_TEXT_CACHE_TOTAL_BYTES
    try:
        stat = target.pdf_path.stat()
    except OSError as exc:
        raise PdfViewerError(404, "pdf_not_found", f"PDF file could not be stat'd: {exc}") from exc

    cache_key = (str(target.pdf_path), int(stat.st_mtime_ns), int(stat.st_size))
    with _PDF_TEXT_CACHE_LOCK:
        cached = _PDF_TEXT_CACHE.get(cache_key)
        if cached is not None:
            _PDF_TEXT_CACHE.move_to_end(cache_key)
            return cached[0]

    result, _binary = _call_viewer_worker(
        "viewer_extract_all_pages_text",
        {"path": str(target.pdf_path)},
    )
    raw_pages = result.get("pages")
    pages: list[tuple[float, float, str]] = []
    if isinstance(raw_pages, list):
        for entry in raw_pages:
            if isinstance(entry, (list, tuple)) and len(entry) >= 3:
                pages.append((float(entry[0]), float(entry[1]), str(entry[2])))
    snapshot = tuple(pages)
    entry_bytes = _estimate_pdf_text_snapshot_bytes(snapshot)

    # Bound cache by BOTH total byte budget and entry count.
    if entry_bytes <= _MAX_PDF_TEXT_CACHE_BYTES:
        with _PDF_TEXT_CACHE_LOCK:
            previous = _PDF_TEXT_CACHE.pop(cache_key, None)
            if previous is not None:
                _PDF_TEXT_CACHE_TOTAL_BYTES = max(0, _PDF_TEXT_CACHE_TOTAL_BYTES - previous[1])
            _PDF_TEXT_CACHE[cache_key] = (snapshot, entry_bytes)
            _PDF_TEXT_CACHE.move_to_end(cache_key)
            _PDF_TEXT_CACHE_TOTAL_BYTES += entry_bytes
            while (
                len(_PDF_TEXT_CACHE) > _MAX_PDF_TEXT_CACHE_DOCS
                or _PDF_TEXT_CACHE_TOTAL_BYTES > _MAX_PDF_TEXT_CACHE_BYTES
            ):
                _evicted_key, (_evicted_snap, evicted_bytes) = _PDF_TEXT_CACHE.popitem(last=False)
                _PDF_TEXT_CACHE_TOTAL_BYTES = max(0, _PDF_TEXT_CACHE_TOTAL_BYTES - evicted_bytes)
    return snapshot


def read_pdf_info(target: ResolvedPdfTarget) -> dict[str, Any]:
    """Read page count, title, and normalized outline via the isolated PyMuPDF worker."""
    result, _binary = _call_viewer_worker("viewer_info", {"path": str(target.pdf_path)})
    page_count = int(result.get("page_count") or 0)
    doc_title = str(result.get("doc_title") or "").strip()
    title = (target.title_override or "").strip() or doc_title or target.pdf_path.name
    outline = result.get("outline") if isinstance(result.get("outline"), list) else []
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
    numeric_scale = float(scale)
    if not math.isfinite(numeric_scale):
        numeric_scale = 1.5
    clamped_scale = max(_MIN_RENDER_SCALE, min(numeric_scale, _MAX_RENDER_SCALE))
    result, png_bytes = _call_viewer_worker(
        "viewer_render_page",
        {
            "path": str(target.pdf_path),
            "page": int(page),
            "scale": clamped_scale,
            "max_pixels_side": _MAX_RENDER_PIXELS_SIDE,
        },
    )
    return png_bytes, float(result.get("width_pt") or 0.0), float(result.get("height_pt") or 0.0)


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
    result, _binary = _call_viewer_worker(
        "viewer_extract_page_text",
        {"path": str(target.pdf_path), "page": int(page)},
    )
    blocks = result.get("blocks") if isinstance(result.get("blocks"), list) else []
    return {
        "ok": True,
        "page": int(result.get("page") or page),
        "width": float(result.get("width") or 0.0),
        "height": float(result.get("height") or 0.0),
        "text": str(result.get("text") or ""),
        "blocks": blocks,
    }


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
