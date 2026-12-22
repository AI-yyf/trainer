"""Seamless PDF page-context enrichment for Bearer-authenticated browser coach turns.

Resolution order when a browser turn references a PDF URL without extracted body text:
1. Reuse the paired workspace's indexed library copy (canonical PDF or Markdown).
2. For ``file://...pdf``, allow reading strictly inside the paired ``<ProjectRoot>`` or
   ``<LibraryRoot>`` (full symlink + secret-path checks). Outside paths are refused.
3. For public HTTP(S) PDFs, fetch via ``network_fetch.fetch_url`` (full SSRF pinning
   intact) into a bounded LRU cache under ``data_root / ".pdf-context-cache"``.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from app.features.workspace.pdf_visual import (
    prompt_requests_visual_inspection,
    provider_vision_available,
    render_pdf_page_image,
)
from app.features.workspace.universal_file_reader import read_pdf_pages_readonly
from app.network_fetch import ControlledFetchError, fetch_url

from .v1_bearer_sanitize import build_page_context_text

logger = logging.getLogger("trainer.browser_bridge.pdf_context")

_MAX_CACHE_FILES = 24
_MAX_PDF_FETCH_BYTES = 25 * 1024 * 1024
_PDF_FETCH_TIMEOUT_SECONDS = 15.0
_MAX_PDF_CONTEXT_CHARS = 22_000
_PAGE_FRAGMENT_RE = re.compile(r"(?:^|[&#])(?:page|p)=(\d+)(?:&|$)", re.IGNORECASE)


def _is_pdf_page_ref(raw_url: str, raw_ctx: dict[str, Any]) -> bool:
    if str(raw_ctx.get("kind") or "").strip().lower() == "pdf":
        return True
    if str(raw_ctx.get("content_type") or "").strip().lower().startswith("application/pdf"):
        return True
    try:
        parsed = urlsplit(raw_url)
    except ValueError:
        return False
    host = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()
    if path.endswith(".pdf"):
        return True
    if host.endswith("arxiv.org") and path.startswith("/pdf/"):
        return True
    if host.endswith("openreview.net") and (path.startswith("/pdf") or path.startswith("/attachment")):
        return True
    return False


def _parse_requested_page(raw_url: str, raw_ctx: dict[str, Any]) -> int | None:
    raw_page = raw_ctx.get("page")
    if isinstance(raw_page, (int, str)) and not isinstance(raw_page, bool):
        try:
            num = int(raw_page)
            if num >= 1:
                return num
        except ValueError:
            pass
    try:
        frag = urlsplit(raw_url).fragment
    except ValueError:
        frag = ""
    match = _PAGE_FRAGMENT_RE.search(frag or "")
    if match:
        return max(1, int(match.group(1)))
    if (frag or "").strip().isdigit():
        return max(1, int(frag.strip()))
    return None


def _strip_fragment(raw_url: str) -> str:
    return raw_url.split("#", 1)[0].strip()


def _file_url_to_path(raw_url: str) -> Path | None:
    try:
        parsed = urlsplit(raw_url)
    except ValueError:
        return None
    if parsed.scheme.lower() != "file":
        return None
    if parsed.netloc and parsed.netloc.lower() != "localhost":
        return None
    decoded = unquote(parsed.path or "")
    if os.name == "nt" and re.match(r"^/[A-Za-z]:/", decoded):
        decoded = decoded[1:]
    if not decoded:
        return None
    try:
        return Path(decoded).resolve()
    except OSError:
        return None


def _is_confined_local_pdf(candidate: Path, runtime: Any, workspace_id: str) -> bool:
    from app.llm.library_exec_process import sidecar_secret_read_deny_reason

    allowed_roots: list[Path] = []
    if runtime is not None:
        ws_path = runtime.resolve_workspace_path(workspace_id) if callable(getattr(runtime, "resolve_workspace_path", None)) else None
        if ws_path:
            allowed_roots.append(Path(ws_path).resolve())
        sandbox = getattr(runtime, "sandbox_service", None)
        if sandbox is not None and callable(getattr(sandbox, "ensure_operation_root", None)):
            try:
                allowed_roots.append(Path(sandbox.ensure_operation_root(workspace_id)).resolve())
            except Exception as exc:
                logger.debug("Sandbox root unavailable for %s: %s", workspace_id, exc)
    for root in allowed_roots:
        try:
            candidate.relative_to(root)
        except ValueError:
            continue
        if sidecar_secret_read_deny_reason(candidate, access_root=root) is None:
            return True
    return False


def _match_library_pdf_or_md(runtime: Any, workspace_id: str, url_base: str) -> tuple[Path | None, Path | None]:
    repo = getattr(runtime, "repository", None)
    if repo is None or not callable(getattr(repo, "list_resources", None)):
        return None, None
    canonical_ws = repo.resolve_context_id(workspace_id) or workspace_id
    for record in repo.list_resources(canonical_ws):
        sources = {
            _strip_fragment(str(getattr(record, "canonical_source", "") or "")),
            _strip_fragment(str(getattr(record, "source", "") or "")),
        }
        if url_base not in sources:
            continue
        res_svc = getattr(runtime, "resource_service", None)
        orig_rel = getattr(record, "canonical_original_path", None)
        md_rel = getattr(record, "canonical_markdown_path", None)
        orig_path = res_svc._resolve_canonical_original_file(canonical_ws, orig_rel) if res_svc and orig_rel else None
        md_path = res_svc._resolve_canonical_markdown_file(canonical_ws, md_rel) if res_svc and md_rel else None
        if orig_path and orig_path.is_file() and orig_path.suffix.lower() == ".pdf":
            return orig_path, md_path
        if md_path and md_path.is_file():
            return None, md_path
    return None, None


def _prune_pdf_cache(cache_dir: Path) -> None:
    try:
        entries = sorted(
            (p for p in cache_dir.iterdir() if p.is_file() and p.suffix.lower() == ".pdf"),
            key=lambda p: p.stat().st_mtime,
        )
        while len(entries) > _MAX_CACHE_FILES:
            victim = entries.pop(0)
            victim.unlink(missing_ok=True)
    except OSError:
        pass


def _fetch_http_pdf_cached(runtime: Any, url_base: str) -> Path | None:
    settings = getattr(runtime, "settings", None)
    if settings is not None and not bool(getattr(settings, "enable_network_fetch", True)):
        return None
    data_root = getattr(runtime, "data_root", None) or (getattr(settings, "data_dir", None) if settings is not None else None)
    if not data_root:
        return None
    cache_dir = Path(data_root) / ".pdf-context-cache"
    digest = hashlib.sha256(url_base.encode("utf-8")).hexdigest()[:24]
    cached = cache_dir / f"{digest}.pdf"
    if cached.is_file() and cached.stat().st_size > 8:
        try:
            os.utime(cached, None)
        except OSError:
            pass
        return cached
    try:
        resp = fetch_url(
            url_base,
            network_enabled=True,
            max_response_bytes=_MAX_PDF_FETCH_BYTES,
            timeout_seconds=_PDF_FETCH_TIMEOUT_SECONDS,
        )
    except ControlledFetchError as exc:
        logger.debug("Browser PDF context fetch skipped for %s: %s", url_base, exc)
        return None
    if not resp.body or not resp.body.startswith(b"%PDF-"):
        return None
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        tmp = cached.with_suffix(".tmp")
        tmp.write_bytes(resp.body)
        os.replace(tmp, cached)
        _prune_pdf_cache(cache_dir)
        return cached
    except OSError:
        return None


def _extract_excerpt(pdf_path: Path, req_page: int | None) -> tuple[str, bool]:
    sp = max(1, req_page - 2) if req_page else 1
    ep = (req_page + 2) if req_page else 8
    info = read_pdf_pages_readonly(
        pdf_path, start_page=sp, end_page=ep, max_chars=_MAX_PDF_CONTEXT_CHARS, vision_available=False
    )
    text = str(info.get("content") or "").strip()
    scanned = bool(info.get("scanned_pdf"))
    if not text and info.get("detail"):
        return str(info["detail"]), scanned
    header = f"[PDF: {info.get('page_count', '?')} pages, showing {info.get('start_page', sp)}-{info.get('end_page', ep)}]"
    return (f"{header}\n\n{text}".strip() if text else ""), scanned


def _maybe_attach_browser_pdf_image(
    sanitized_payload: dict[str, Any],
    *,
    pdf_path: Path,
    target_page: int,
    scanned: bool,
    message: str,
    req_page: int | None,
    runtime: Any,
    workspace_id: str,
) -> bool:
    composer_intent = sanitized_payload.get("resource_composer_intent")
    if isinstance(composer_intent, dict) and str(composer_intent.get("mode") or "").strip().lower() == "analyze":
        return False
    existing = sanitized_payload.get("attachments")
    att_list = list(existing) if isinstance(existing, list) else []
    if len(att_list) >= 4:
        return False
    if not (scanned or req_page is not None or prompt_requests_visual_inspection(message)):
        return False
    if not provider_vision_available(runtime, workspace_id, use_agent_loop=True):
        return False
    rendered = render_pdf_page_image(pdf_path, max(1, target_page), max_edge=1280, max_bytes=165_000)
    if rendered is None:
        return False
    att_list.append(rendered)
    sanitized_payload["attachments"] = att_list
    return True


def enrich_browser_pdf_page_context(
    sanitized_payload: dict[str, Any],
    *,
    raw_body: dict[str, Any],
    workspace_id: str,
    runtime: Any,
) -> None:
    """Populate ``sanitized_payload['browser_page_context']`` (and optional page image) for PDFs."""
    raw_ctx = raw_body.get("page_context") or raw_body.get("pageContext")
    if not isinstance(raw_ctx, dict):
        return
    if str(raw_ctx.get("content") or raw_ctx.get("text") or "").strip():
        return
    raw_url = str(raw_ctx.get("url") or "").strip()
    if not raw_url or not _is_pdf_page_ref(raw_url, raw_ctx):
        return
    req_page = _parse_requested_page(raw_url, raw_ctx)
    url_base = _strip_fragment(raw_url)
    title = str(raw_ctx.get("title") or "").strip()
    selection = str(raw_ctx.get("selection") or "").strip()
    message = str(raw_body.get("message") or "").strip()

    extracted = ""
    scanned = False
    target_pdf: Path | None = None
    pdf_path, md_path = _match_library_pdf_or_md(runtime, workspace_id, url_base)
    if pdf_path is not None:
        target_pdf = pdf_path
        extracted, scanned = _extract_excerpt(pdf_path, req_page)
    elif md_path is not None:
        try:
            extracted = md_path.read_text(encoding="utf-8", errors="replace")[:_MAX_PDF_CONTEXT_CHARS].strip()
        except OSError:
            extracted = ""
    elif raw_url.lower().startswith("file://"):
        local_path = _file_url_to_path(raw_url)
        if local_path is not None and local_path.is_file() and _is_confined_local_pdf(local_path, runtime, workspace_id):
            target_pdf = local_path
            extracted, scanned = _extract_excerpt(local_path, req_page)
        else:
            extracted = (
                "This local file:// PDF is outside the paired project and library folders, so Trainer cannot read it "
                "directly from disk. Upload it in the Resources tab of the Side Panel to read and discuss it seamlessly."
            )
    elif raw_url.lower().startswith(("http://", "https://")):
        cached_pdf = _fetch_http_pdf_cached(runtime, url_base)
        if cached_pdf is not None:
            target_pdf = cached_pdf
            extracted, scanned = _extract_excerpt(cached_pdf, req_page)
        else:
            extracted = (
                "Trainer could not download this PDF directly for inline reading. "
                "Click Save PDF to add it to the library or upload the PDF file in the Side Panel."
            )

    if target_pdf is not None:
        page_num = req_page or 1
        if _maybe_attach_browser_pdf_image(
            sanitized_payload,
            pdf_path=target_pdf,
            target_page=page_num,
            scanned=scanned,
            message=message,
            req_page=req_page,
            runtime=runtime,
            workspace_id=workspace_id,
        ):
            note = f"[Visual page {page_num} attached for vision model]"
            extracted = f"{note}\n\n{extracted}".strip() if extracted else note
        elif scanned and "vision" not in extracted.lower():
            extracted = f"{extracted}\nSwitch to a vision-capable model or install Tesseract OCR to read scanned pages.".strip()

    if not extracted:
        return
    ctx_map = {
        "url": raw_url,
        **({"title": title} if title else {}),
        **({"selection": selection} if selection else {}),
        "content": extracted[:_MAX_PDF_CONTEXT_CHARS],
    }
    wrapped = build_page_context_text(ctx_map)
    if wrapped:
        sanitized_payload["browser_page_context"] = wrapped
