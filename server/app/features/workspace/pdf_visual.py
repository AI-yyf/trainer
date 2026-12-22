"""Shared read-only PDF page visual rendering and vision-availability helpers.

Renders target PDF pages via the isolated PyMuPDF worker (`viewer_render_page`),
compresses them into bounded RGB JPEG payloads via Pillow, and gates automatic
visual attachment strictly on model vision capability and workspace/library
path confinement. Never mutates disk.
"""

from __future__ import annotations

import base64
import hashlib
import io
import logging
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from PIL import Image

from ..library.resources.pdf_worker import PdfWorkerError, call_pdf_worker

logger = logging.getLogger("trainer.workspace.pdf_visual")

_DEFAULT_MAX_EDGE = 1400
_DEFAULT_MAX_BYTES = 360_000
_DEFAULT_SCALE = 1.75
_QUALITY_LADDER: tuple[int, ...] = (86, 74, 62, 50)
_VISUAL_CUE_RE = re.compile(
    r"(?:figure|fig\.?\s*\d|diagram|chart|graph|plot|formula|equation|matrix|table|circuit|"
    r"geometry|layout|screenshot|image|this\s+page|current\s+page|page\s+\d+|look\s+at|"
    r"图\s*\d*|插图|架构图|流程图|曲线|坐标|表格|公式|方程|矩阵|推导|几何|电路|排版|版面|截图|看图|"
    r"这一页|这页|当前页|第\s*\d+\s*页)",
    re.IGNORECASE,
)


def _compress_png_to_jpeg(
    png_bytes: bytes,
    *,
    max_edge: int,
    max_bytes: int,
) -> tuple[bytes, int, int]:
    """Convert raw PNG bytes into an RGB JPEG bounded by ``max_edge`` and ``max_bytes``."""
    with Image.open(io.BytesIO(png_bytes)) as opened:
        image = opened.convert("RGB")
        width, height = image.size
        longest = max(width, height, 1)
        if longest > max_edge:
            ratio = float(max_edge) / float(longest)
            width = max(1, int(round(width * ratio)))
            height = max(1, int(round(height * ratio)))
            image = image.resize((width, height), Image.Resampling.LANCZOS)

        for _attempt in range(4):
            for quality in _QUALITY_LADDER:
                buf = io.BytesIO()
                image.save(buf, format="JPEG", quality=quality, optimize=True)
                data = buf.getvalue()
                if len(data) <= max_bytes:
                    return data, width, height
            if max(width, height) <= 480:
                break
            width = max(1, int(round(width * 0.8)))
            height = max(1, int(round(height * 0.8)))
            image = image.resize((width, height), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=42, optimize=True)
        return buf.getvalue(), width, height


def encode_image_for_vision(
    raw_bytes: bytes,
    *,
    name: str,
    max_edge: int = 1280,
    max_bytes: int = 260_000,
    image_id: str | None = None,
) -> dict[str, Any] | None:
    """Compress raw image bytes into a bounded RGB JPEG ``_llm_images`` entry."""
    if not raw_bytes:
        return None
    try:
        jpeg_bytes, width, height = _compress_png_to_jpeg(raw_bytes, max_edge=max_edge, max_bytes=max_bytes)
    except (OSError, ValueError) as exc:
        logger.debug("Image vision compression failed for %s: %s", name, exc)
        return None
    if not jpeg_bytes or len(jpeg_bytes) > max_bytes:
        return None
    digest = hashlib.sha256(jpeg_bytes).hexdigest()[:10]
    return {
        "id": image_id or f"img-{digest}",
        "kind": "image",
        "mime_type": "image/jpeg",
        "data_base64": base64.b64encode(jpeg_bytes).decode("ascii"),
        "byte_size": len(jpeg_bytes),
        "width": width,
        "height": height,
        "name": name,
    }


def render_pdf_page_image(
    pdf_path: Path,
    page: int,
    *,
    max_edge: int = _DEFAULT_MAX_EDGE,
    max_bytes: int = _DEFAULT_MAX_BYTES,
    scale: float = _DEFAULT_SCALE,
) -> dict[str, Any] | None:
    """Render a single 1-based PDF page into a normalized image attachment dict."""
    if page < 1 or not pdf_path.is_file():
        return None
    try:
        _meta, png_bytes = call_pdf_worker(
            "viewer_render_page",
            {
                "path": str(pdf_path),
                "page": int(page),
                "scale": float(scale),
                "max_pixels_side": int(max_edge),
            },
        )
    except PdfWorkerError as exc:
        logger.debug("PDF visual render failed for %s page %s: %s", pdf_path, page, exc)
        return None
    item = encode_image_for_vision(
        png_bytes, name=f"{pdf_path.name} (p.{int(page)})", max_edge=max_edge, max_bytes=max_bytes
    )
    if item is None:
        return None
    item["id"] = f"pdf-p{int(page)}-{item['id'].removeprefix('img-')}"
    item["page"] = int(page)
    return item


def render_pdf_pages_images(
    pdf_path: Path,
    pages: Sequence[int],
    *,
    max_pages: int = 3,
    max_edge: int = _DEFAULT_MAX_EDGE,
    max_bytes: int = _DEFAULT_MAX_BYTES,
) -> list[dict[str, Any]]:
    """Render up to ``max_pages`` deduplicated 1-based PDF pages as image dicts."""
    seen: set[int] = set()
    images: list[dict[str, Any]] = []
    for raw_page in pages:
        page_num = int(raw_page)
        if page_num < 1 or page_num in seen:
            continue
        seen.add(page_num)
        rendered = render_pdf_page_image(
            pdf_path, page_num, max_edge=max_edge, max_bytes=max_bytes
        )
        if rendered is not None:
            images.append(rendered)
        if len(images) >= max_pages:
            break
    return images


def provider_vision_available(
    runtime_or_service: Any,
    workspace_id: str = "",
    *,
    protocol: str | None = None,
    use_agent_loop: bool = True,
) -> bool:
    """Return True when the active provider service can deliver images to the model."""
    provider_svc = runtime_or_service
    if runtime_or_service is not None and not callable(
        getattr(runtime_or_service, "describe_attachment_delivery", None)
    ):
        resolver = getattr(runtime_or_service, "workspace_provider_service", None)
        provider_svc = (
            resolver(workspace_id) if callable(resolver) and workspace_id else None
        ) or getattr(runtime_or_service, "provider_service", None)
    describe = getattr(provider_svc, "describe_attachment_delivery", None)
    if not callable(describe):
        return False
    probe = [{"kind": "image", "mime_type": "image/png", "data_base64": "AA=="}]
    try:
        delivery = describe(attachments=probe, protocol=protocol, use_agent_loop=use_agent_loop)
    except TypeError:
        try:
            delivery = describe(attachments=probe, protocol=protocol)
        except Exception as exc:
            logger.debug("Vision probe call failed: %s", exc)
            return False
    except Exception as exc:
        logger.debug("Vision probe call failed: %s", exc)
        return False
    return isinstance(delivery, dict) and bool(delivery.get("attachments_delivered_to_model"))


def prompt_requests_visual_inspection(message: str) -> bool:
    """Return True when a learner query references figures, equations, layout, or the page."""
    return bool(_VISUAL_CUE_RE.search(str(message or "")))


def _confined_pdf_path_for_current_file(
    current_file: dict[str, object],
    *,
    runtime: Any,
    workspace_id: str,
) -> Path | None:
    from ...llm.library_exec_process import sidecar_secret_read_deny_reason

    raw_path = str(current_file.get("path") or current_file.get("file_path") or "").strip()
    if not raw_path or not raw_path.lower().endswith(".pdf"):
        return None
    candidate = Path(raw_path).expanduser()
    allowed_roots: list[Path] = []
    if runtime is not None:
        ws_resolver = getattr(runtime, "resolve_workspace_path", None)
        ws_path = ws_resolver(workspace_id) if callable(ws_resolver) else None
        if ws_path:
            allowed_roots.append(Path(str(ws_path)).resolve())
        sandbox = getattr(runtime, "sandbox_service", None)
        ensure_root = getattr(sandbox, "ensure_operation_root", None)
        if callable(ensure_root):
            try:
                allowed_roots.append(Path(str(ensure_root(workspace_id))).resolve())
            except Exception as exc:
                logger.debug("Sandbox root lookup failed for %s: %s", workspace_id, exc)
    if not candidate.is_absolute():
        for root in allowed_roots:
            resolved = (root / candidate).resolve()
            if resolved.is_file():
                candidate = resolved
                break
        else:
            return None
    else:
        try:
            candidate = candidate.resolve()
        except OSError:
            return None
    if not candidate.is_file() or candidate.suffix.lower() != ".pdf":
        return None
    for root in allowed_roots:
        try:
            candidate.relative_to(root)
        except ValueError:
            continue
        if sidecar_secret_read_deny_reason(candidate, access_root=root) is None:
            return candidate
    return None


def _page_has_selectable_text(pdf_path: Path, page: int) -> bool:
    try:
        meta, _ = call_pdf_worker(
            "extract_plain_pages",
            {"path": str(pdf_path), "start_page": int(page), "end_page": int(page)},
        )
    except PdfWorkerError as exc:
        logger.debug("PDF text-layer check failed for %s p.%s: %s", pdf_path, page, exc)
        return True
    pages = meta.get("pages")
    if isinstance(pages, list) and pages:
        return bool(str(pages[0] or "").strip())
    return False


def maybe_attach_current_pdf_page_image(
    current_file: dict[str, object] | None,
    *,
    message: str,
    runtime: Any,
    workspace_id: str,
    existing_attachments: list[dict[str, Any]] | None,
    vision_enabled: bool,
) -> list[dict[str, Any]]:
    """Attach the active VS Code PDF page screenshot when vision is enabled and warranted."""
    attachments = list(existing_attachments or [])
    if not vision_enabled or not isinstance(current_file, dict) or len(attachments) >= 4:
        return attachments
    pdf_path = _confined_pdf_path_for_current_file(
        current_file, runtime=runtime, workspace_id=workspace_id
    )
    if pdf_path is None:
        return attachments
    raw_page = current_file.get("page_number") or current_file.get("cursor_line")
    if not raw_page:
        match = re.search(r"\bpage=(\d+)\b", str(current_file.get("content_excerpt") or ""), re.IGNORECASE)
        raw_page = match.group(1) if match else 1
    try:
        page = max(1, int(str(raw_page)))
    except (TypeError, ValueError):
        page = 1
    has_selection = bool(str(current_file.get("selection_text") or current_file.get("selection") or "").strip())
    if prompt_requests_visual_inspection(message):
        wants_visual = True
    elif has_selection:
        wants_visual = False
    else:
        wants_visual = not _page_has_selectable_text(pdf_path, page)
    if not wants_visual:
        return attachments
    rendered = render_pdf_page_image(
        pdf_path, page, max_edge=_DEFAULT_MAX_EDGE, max_bytes=_DEFAULT_MAX_BYTES
    )
    if rendered is not None:
        attachments.append(rendered)
    return attachments


def apply_pdf_visual_mode(
    info: dict[str, Any],
    pdf_path: Path,
    *,
    actual_start: int,
    actual_end: int,
    page_count: int,
    scanned: bool,
    render_images: bool,
    vision_available: bool,
) -> dict[str, Any]:
    """Attach rendered page images for scanned fallbacks or explicit ``render_images=True``."""
    if not (render_images or scanned):
        return info
    if not vision_available:
        if render_images:
            info["vision_unavailable"] = True
            info["detail"] = "Active model does not support image inputs; returning extracted text only."
        elif scanned:
            base = str(info.get("detail") or f"Scanned PDF ({page_count} pages, no selectable text layer).")
            info["detail"] = f"{base} Switch to a vision-capable model or install Tesseract OCR."
        return info
    end_cap = min(actual_end, actual_start + 2) if actual_end >= actual_start else actual_start
    pages = list(range(max(1, actual_start), max(1, end_cap) + 1))
    images = render_pdf_pages_images(
        pdf_path, pages, max_pages=3, max_edge=_DEFAULT_MAX_EDGE, max_bytes=_DEFAULT_MAX_BYTES
    )
    if not images:
        return info
    info["_llm_images"] = images
    info["visual_pages"] = [int(img["page"]) for img in images]
    if scanned:
        info["extracted_from"] = "pdf_vision_fallback"
        info["scanned_pdf"] = True
        info["detail"] = (
            f"Scanned PDF ({page_count} pages, no selectable text layer). "
            f"Rendered page(s) {info['visual_pages']} as images for direct visual reading."
        )
    else:
        existing = str(info.get("detail") or "").strip()
        note = f"Attached rendered image(s) for page(s) {info['visual_pages']} for visual inspection."
        info["detail"] = f"{existing} {note}".strip()
    return info


def resolve_agentic_pdf_vision(
    service: Any,
    *,
    current_file: dict[str, object] | None,
    message: str,
    coach_context: dict[str, Any] | None,
    attachments: list[dict[str, Any]] | None,
    protocol: str | None,
    initial_delivery: dict[str, Any],
) -> tuple[bool, list[dict[str, Any]] | None, dict[str, Any]]:
    """Compute vision eligibility and auto-attach the active PDF page when warranted."""
    vision_enabled = bool(initial_delivery.get("attachments_delivered_to_model")) or provider_vision_available(
        service, protocol=protocol
    )
    runtime_obj = (coach_context or {}).get("__runtime__") if coach_context else None
    workspace_id = str((coach_context or {}).get("workspace_id") or "workspace-default")
    orig_count = len(attachments or [])
    enriched = maybe_attach_current_pdf_page_image(
        current_file,
        message=message,
        runtime=runtime_obj,
        workspace_id=workspace_id,
        existing_attachments=attachments,
        vision_enabled=vision_enabled,
    )
    delivery = initial_delivery
    if len(enriched) != orig_count:
        delivery = service.describe_attachment_delivery(
            attachments=enriched, protocol=protocol, use_agent_loop=True
        )
    provider_attachments = (
        enriched if bool(delivery.get("attachments_delivered_to_model")) else None
    )
    return vision_enabled, provider_attachments, delivery
