"""Isolated single-threaded PyMuPDF worker subprocess.

MuPDF / PyMuPDF is not safe for concurrent multi-threaded execution inside the
FastAPI sidecar process and can abort on pathological documents.  This module
runs every PyMuPDF viewer and export operation inside a dedicated child process
communicating over a length-prefixed binary pipe:

- Unfrozen (dev ``.venv``): ``[sys.executable, "-m", "app.resources.pdf_worker"]``
- Frozen (PyInstaller sidecar): ``[sys.executable, "--pdf-worker"]``

All parent calls are serialized under a single lock, guarded by a per-request
watchdog timer that kills a hung worker, and automatically respawn a fresh
worker after idle shutdown, crash, or timeout.
"""

from __future__ import annotations

import atexit
import io
import json
import logging
import math
import os
import struct
import subprocess
import sys
import threading
import time
from collections.abc import Mapping
from pathlib import Path
from typing import IO, Any, cast

logger = logging.getLogger(__name__)

_LEN_STRUCT = struct.Struct(">I")
_MAX_HEADER_BYTES = 64 * 1024 * 1024
_MAX_BINARY_BYTES = 64 * 1024 * 1024
_DEFAULT_IDLE_SHUTDOWN_SECONDS = 120.0
_DEFAULT_REQUEST_TIMEOUT_SECONDS = 30.0
_MIN_RENDER_SCALE = 0.5
_MAX_RENDER_SCALE = 4.0
_MAX_RENDER_PIXELS_SIDE = 4096
DEFAULT_MAX_EXPORT_PAGES = 250
DEFAULT_MAX_EXPORT_SECONDS = 25.0
_MAX_CONSECUTIVE_EMPTY_EXPORT_PAGES = 3
_MAX_CANONICAL_SINGLE_IMAGE_BYTES = 16 * 1024 * 1024
_MAX_CANONICAL_TOTAL_BINARY_BYTES = 48 * 1024 * 1024
_MAX_CANONICAL_IMAGES_PER_DOCUMENT = 200


class PdfWorkerError(RuntimeError):
    """Structured error surfaced across the PDF worker process boundary."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail


def compute_safe_render_scale(
    width_pt: float,
    height_pt: float,
    requested_scale: float,
    *,
    max_pixels_side: int = _MAX_RENDER_PIXELS_SIDE,
) -> float:
    """Compute a positive render scale strictly bounded to ``<= max_pixels_side`` pixels."""
    numeric_scale = float(requested_scale)
    if not math.isfinite(numeric_scale):
        numeric_scale = 1.5
    clamped_scale = max(_MIN_RENDER_SCALE, min(numeric_scale, _MAX_RENDER_SCALE))
    safe_cap = max(1, int(max_pixels_side))
    w_pt = float(width_pt)
    h_pt = float(height_pt)
    if not math.isfinite(w_pt) or w_pt <= 0.0:
        w_pt = 1.0
    if not math.isfinite(h_pt) or h_pt <= 0.0:
        h_pt = 1.0
    longest_side_pt = max(w_pt, h_pt, 1.0)
    max_allowed_scale = float(safe_cap) / longest_side_pt
    min_positive_scale = 1.0 / longest_side_pt
    effective_scale = max(min_positive_scale, min(clamped_scale, max_allowed_scale))
    if math.ceil(longest_side_pt * effective_scale) > safe_cap:
        effective_scale = max(min_positive_scale, (float(safe_cap) - 0.5) / longest_side_pt)
    return effective_scale


def resolve_pdf_worker_command() -> tuple[list[str], Path | None]:
    """Return ``(argv, cwd)`` compatible with both dev ``.venv`` and frozen PyInstaller builds."""
    if getattr(sys, "frozen", False):
        return [sys.executable, "--pdf-worker"], None
    server_root = Path(__file__).resolve().parents[2]
    return [sys.executable, "-m", "app.resources.pdf_worker"], server_root


def _read_exact(stream: IO[bytes], count: int) -> bytes:
    if count == 0:
        return b""
    chunks: list[bytes] = []
    remaining = count
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            raise EOFError("PDF worker stream closed unexpectedly.")
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def _write_request_frame(stream: IO[bytes], payload: Mapping[str, Any]) -> None:
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if len(encoded) > _MAX_HEADER_BYTES:
        raise PdfWorkerError(413, "pdf_request_too_large", "PDF worker request exceeds size limit.")
    stream.write(_LEN_STRUCT.pack(len(encoded)))
    stream.write(encoded)
    stream.flush()


def _read_request_frame(stream: IO[bytes]) -> dict[str, Any] | None:
    raw_len = stream.read(4)
    if not raw_len:
        return None
    if len(raw_len) < 4:
        raise EOFError("Truncated PDF worker request header.")
    (header_len,) = _LEN_STRUCT.unpack(raw_len)
    if header_len == 0 or header_len > _MAX_HEADER_BYTES:
        raise ValueError(f"Invalid PDF worker request length: {header_len}")
    raw_body = _read_exact(stream, header_len)
    decoded = json.loads(raw_body.decode("utf-8"))
    if not isinstance(decoded, dict):
        raise ValueError("PDF worker request must be a JSON object.")
    return cast(dict[str, Any], decoded)


def _write_response_frame(
    stream: IO[bytes],
    header: Mapping[str, Any],
    binary: bytes = b"",
) -> None:
    encoded = json.dumps(header, ensure_ascii=False).encode("utf-8")
    stream.write(_LEN_STRUCT.pack(len(encoded)))
    stream.write(encoded)
    stream.write(_LEN_STRUCT.pack(len(binary)))
    if binary:
        stream.write(binary)
    stream.flush()


def _read_response_frame(stream: IO[bytes]) -> tuple[dict[str, Any], bytes]:
    (header_len,) = _LEN_STRUCT.unpack(_read_exact(stream, 4))
    if header_len == 0 or header_len > _MAX_HEADER_BYTES:
        raise RuntimeError(f"Invalid PDF worker response header length: {header_len}")
    header_bytes = _read_exact(stream, header_len)
    header = json.loads(header_bytes.decode("utf-8"))
    if not isinstance(header, dict):
        raise RuntimeError("Invalid PDF worker response header object.")
    (bin_len,) = _LEN_STRUCT.unpack(_read_exact(stream, 4))
    if bin_len > _MAX_BINARY_BYTES:
        raise RuntimeError(f"PDF worker binary payload exceeds safety limit ({bin_len} bytes).")
    binary = _read_exact(stream, bin_len)
    return cast(dict[str, Any], header), binary


# ---------------------------------------------------------------------------
# Worker-side PyMuPDF execution (only ever runs inside the child process)
# ---------------------------------------------------------------------------


def _import_pymupdf_in_worker() -> Any:
    try:
        import pymupdf
    except ImportError as exc:
        raise PdfWorkerError(
            503,
            "pymupdf_unavailable",
            "PyMuPDF is not available in this Python environment.",
        ) from exc
    return pymupdf


def _ensure_readable_pdf(document: Any) -> None:
    if bool(getattr(document, "needs_pass", False)):
        raise PdfWorkerError(
            422,
            "pdf_encrypted",
            "This PDF is password-protected and cannot be previewed.",
        )


def _worker_viewer_info(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            metadata = document.metadata or {}
            doc_title = str(metadata.get("title") or "").strip()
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
            return {"page_count": page_count, "doc_title": doc_title, "outline": outline}, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_open_failed", f"Could not read PDF: {exc}") from exc


def _worker_viewer_render_page(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    page = int(params.get("page") or 1)
    raw_scale = params.get("scale")
    scale = 1.5 if raw_scale is None else float(raw_scale)
    max_pixels_side = max(1, int(params.get("max_pixels_side") or _MAX_RENDER_PIXELS_SIDE))
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfWorkerError(
                    400,
                    "invalid_page",
                    f"Page must be between 1 and {page_count}.",
                )
            page_obj = document.load_page(page - 1)
            rect = page_obj.rect
            raw_width_pt = float(rect.width)
            raw_height_pt = float(rect.height)
            width_pt = round(raw_width_pt, 2)
            height_pt = round(raw_height_pt, 2)
            effective_scale = compute_safe_render_scale(
                raw_width_pt,
                raw_height_pt,
                scale,
                max_pixels_side=max_pixels_side,
            )
            pixmap = page_obj.get_pixmap(
                matrix=pymupdf.Matrix(effective_scale, effective_scale),
                alpha=False,
            )
            # Final defense against MuPDF integer ceiling rounding above max_pixels_side.
            max_rendered = max(int(pixmap.width), int(pixmap.height), 1)
            if max_rendered > max_pixels_side:
                shrunk_scale = effective_scale * (float(max_pixels_side) / float(max_rendered))
                shrunk_scale = max(1.0 / max(raw_width_pt, raw_height_pt, 1.0), shrunk_scale * 0.999)
                pixmap = page_obj.get_pixmap(
                    matrix=pymupdf.Matrix(shrunk_scale, shrunk_scale),
                    alpha=False,
                )
            png_bytes = cast(bytes, pixmap.tobytes("png"))
            return (
                {
                    "width_pt": width_pt,
                    "height_pt": height_pt,
                    "pixel_width": int(pixmap.width),
                    "pixel_height": int(pixmap.height),
                },
                png_bytes,
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_render_failed", f"Could not render PDF page: {exc}") from exc


def _worker_viewer_extract_page_text(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    page = int(params.get("page") or 1)
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfWorkerError(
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
            return (
                {
                    "page": page,
                    "width": round(float(rect.width), 2),
                    "height": round(float(rect.height), 2),
                    "text": full_text,
                    "blocks": blocks,
                },
                b"",
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_text_failed", f"Could not extract PDF text: {exc}") from exc


def _worker_viewer_extract_all_pages_text(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            pages: list[list[Any]] = []
            for idx in range(int(document.page_count)):
                page_obj = document.load_page(idx)
                rect = page_obj.rect
                page_text = " ".join(str(page_obj.get_text("text") or "").split())
                pages.append([round(float(rect.width), 2), round(float(rect.height), 2), page_text])
            return {"pages": pages}, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_search_failed", f"Could not search PDF: {exc}") from exc


def _worker_extract_plain_pages(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    """Extract raw page text strings and page count for ingestion/preview without in-process fitz."""
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            pages: list[str] = []
            for idx in range(page_count):
                pages.append(str(document.load_page(idx).get_text("text") or ""))
            return {"page_count": page_count, "pages": pages}, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_extract_failed", f"Could not extract PDF pages: {exc}") from exc


def _worker_extract_canonical_pdf(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    """Extract page text, deduplicated embedded images, and bounded scanned-page renders in-worker."""
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    max_ocr_pages = max(1, min(int(params.get("max_ocr_pages") or 20), 50))
    max_binary = min(
        int(params.get("max_total_image_bytes") or _MAX_CANONICAL_TOTAL_BINARY_BYTES),
        _MAX_CANONICAL_TOTAL_BINARY_BYTES,
    )
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            pages: list[str] = []
            warnings: list[str] = []
            page_asset_refs: dict[str, list[str]] = {}
            embedded_assets: list[dict[str, Any]] = []
            scanned_pages: list[dict[str, Any]] = []
            binary_chunks: list[bytes] = []
            binary_total = 0
            seen_xrefs: dict[int, str] = {}
            image_cap_warned = False

            for page_index in range(page_count):
                page = document.load_page(page_index)
                page_number = page_index + 1
                pages.append(str(page.get_text("text") or ""))
                refs: list[str] = []
                for image_index, image in enumerate(page.get_images(full=True), start=1):
                    xref = int(image[0])
                    existing = seen_xrefs.get(xref)
                    if existing:
                        refs.append(existing)
                        continue
                    if len(embedded_assets) >= _MAX_CANONICAL_IMAGES_PER_DOCUMENT:
                        if not image_cap_warned:
                            image_cap_warned = True
                            warnings.append(
                                f"PDF embedded image extraction reached the {_MAX_CANONICAL_IMAGES_PER_DOCUMENT}-image cap."
                            )
                        continue
                    try:
                        extracted = document.extract_image(xref)
                    except Exception:
                        warnings.append(
                            f"Page {page_number}: an embedded image could not be extracted."
                        )
                        continue
                    data = extracted.get("image")
                    extension = str(extracted.get("ext") or "png").lower().lstrip(".")
                    if not isinstance(data, bytes) or not data:
                        warnings.append(f"Page {page_number}: an embedded image was empty.")
                        continue
                    if (
                        len(data) > _MAX_CANONICAL_SINGLE_IMAGE_BYTES
                        or binary_total + len(data) > max_binary
                    ):
                        warnings.append(
                            f"Page {page_number}: an embedded image exceeded the extraction byte limit and was skipped."
                        )
                        continue
                    if extension not in {"png", "jpg", "jpeg", "gif", "webp", "bmp"}:
                        extension = "png"
                    filename = f"page-{page_number:03d}-image-{image_index:03d}.{extension}"
                    offset = binary_total
                    binary_chunks.append(data)
                    binary_total += len(data)
                    embedded_assets.append(
                        {
                            "filename": filename,
                            "page_number": page_number,
                            "extension": extension,
                            "offset": offset,
                            "length": len(data),
                        }
                    )
                    ref = f"![{filename}](assets/{filename})"
                    seen_xrefs[xref] = ref
                    refs.append(ref)
                if refs:
                    page_asset_refs[str(page_number)] = refs

            ocr_limit = 0
            if not any(p.strip() for p in pages):
                ocr_limit = min(page_count, max_ocr_pages)
                for page_index in range(ocr_limit):
                    page = document.load_page(page_index)
                    page_number = page_index + 1
                    rect = page.rect
                    safe_scale = compute_safe_render_scale(
                        rect.width,
                        rect.height,
                        200.0 / 72.0,
                        max_pixels_side=_MAX_RENDER_PIXELS_SIDE,
                    )
                    pixmap = page.get_pixmap(
                        matrix=pymupdf.Matrix(safe_scale, safe_scale),
                        alpha=False,
                    )
                    image_bytes = bytes(pixmap.tobytes("png"))
                    if (
                        len(image_bytes) > _MAX_CANONICAL_SINGLE_IMAGE_BYTES
                        or binary_total + len(image_bytes) > max_binary
                    ):
                        warnings.append(
                            f"Page {page_number}: rendered scan image exceeded the extraction byte limit."
                        )
                        break
                    offset = binary_total
                    binary_chunks.append(image_bytes)
                    binary_total += len(image_bytes)
                    scanned_pages.append(
                        {
                            "page_number": page_number,
                            "filename": f"page-{page_number:03d}.png",
                            "offset": offset,
                            "length": len(image_bytes),
                        }
                    )

            return (
                {
                    "page_count": page_count,
                    "pages": pages,
                    "warnings": warnings,
                    "page_asset_refs": page_asset_refs,
                    "embedded_assets": embedded_assets,
                    "scanned_pages": scanned_pages,
                    "ocr_limit": ocr_limit,
                },
                b"".join(binary_chunks),
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(
            422, "pdf_canonical_failed", f"Could not extract canonical PDF content: {exc}"
        ) from exc


def _filled_rect_is_empty(filled: Any) -> bool:
    if filled is None:
        return True
    is_empty_attr = getattr(filled, "is_empty", None)
    if isinstance(is_empty_attr, bool):
        return is_empty_attr
    width_attr = getattr(filled, "width", None)
    height_attr = getattr(filled, "height", None)
    if width_attr is not None and height_attr is not None:
        try:
            return float(width_attr) <= 0.0 or float(height_attr) <= 0.0
        except (TypeError, ValueError):
            pass
    try:
        if len(filled) >= 4:
            x0, y0, x1, y1 = float(filled[0]), float(filled[1]), float(filled[2]), float(filled[3])
            return (x1 - x0) <= 0.0 or (y1 - y0) <= 0.0
    except (TypeError, ValueError, IndexError):
        return False
    return False


def _worker_export_markdown_pdf(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    html_doc = str(params.get("html") or "")
    max_pages = max(1, int(params.get("max_pages") or DEFAULT_MAX_EXPORT_PAGES))
    max_seconds = max(0.05, float(params.get("max_seconds") or DEFAULT_MAX_EXPORT_SECONDS))
    deadline = time.monotonic() + max_seconds

    story = pymupdf.Story(html=html_doc)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (42, 42, -42, -42)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    page_count = 0
    consecutive_empty = 0
    more: Any = True
    try:
        while more:
            if time.monotonic() > deadline:
                raise PdfWorkerError(
                    504,
                    "pdf_export_timeout",
                    f"PDF export exceeded the {max_seconds:.1f}s render time budget.",
                )
            if page_count >= max_pages:
                raise PdfWorkerError(
                    422,
                    "pdf_export_page_limit_exceeded",
                    f"PDF export exceeded the {max_pages}-page safety limit.",
                )
            dev = writer.begin_page(mediabox)
            more, filled = story.place(where)
            story.draw(dev, None)
            writer.end_page()
            page_count += 1
            if more and _filled_rect_is_empty(filled):
                consecutive_empty += 1
                if consecutive_empty >= _MAX_CONSECUTIVE_EMPTY_EXPORT_PAGES:
                    raise PdfWorkerError(
                        422,
                        "pdf_export_layout_stalled",
                        "PDF export layout failed to make pagination progress.",
                    )
            else:
                consecutive_empty = 0
    finally:
        writer.close()

    if time.monotonic() > deadline:
        raise PdfWorkerError(
            504,
            "pdf_export_timeout",
            f"PDF export exceeded the {max_seconds:.1f}s render time budget.",
        )

    doc = pymupdf.open(stream=buf.getvalue(), filetype="pdf")
    try:
        doc.subset_fonts()
        pdf_bytes = cast(bytes, doc.tobytes(deflate=True, garbage=3))
        return {"page_count": int(doc.page_count)}, pdf_bytes
    finally:
        doc.close()


def _dispatch_worker_request(request: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    op = str(request.get("op") or "").strip()
    params = request.get("params")
    param_map: Mapping[str, Any] = params if isinstance(params, Mapping) else {}
    if op == "ping":
        return {"pid": os.getpid()}, b""
    if op == "viewer_info":
        return _worker_viewer_info(param_map)
    if op == "viewer_render_page":
        return _worker_viewer_render_page(param_map)
    if op == "viewer_extract_page_text":
        return _worker_viewer_extract_page_text(param_map)
    if op == "viewer_extract_all_pages_text":
        return _worker_viewer_extract_all_pages_text(param_map)
    if op == "extract_plain_pages":
        return _worker_extract_plain_pages(param_map)
    if op == "extract_canonical_pdf":
        return _worker_extract_canonical_pdf(param_map)
    if op == "export_markdown_pdf":
        return _worker_export_markdown_pdf(param_map)
    raise PdfWorkerError(400, "unknown_pdf_op", f"Unknown PDF worker operation: {op!r}")


def main() -> int:
    """Run the single-threaded PDF worker loop reading length-prefixed requests from stdin."""
    # Preserve raw fd 1 for binary protocol frames and redirect stdout fd 1 to stderr
    # so any accidental print/C-library stdout message never corrupts protocol framing.
    in_stream: IO[bytes] = sys.stdin.buffer
    out_stream: IO[bytes]
    try:
        proto_fd = os.dup(1)
        os.dup2(2, 1)
        out_stream = os.fdopen(proto_fd, "wb", buffering=0)
    except OSError:
        out_stream = sys.stdout.buffer

    try:
        while True:
            try:
                request = _read_request_frame(in_stream)
            except EOFError:
                return 0
            if request is None:
                return 0
            try:
                result, binary = _dispatch_worker_request(request)
                _write_response_frame(out_stream, {"ok": True, "result": result}, binary)
            except PdfWorkerError as exc:
                _write_response_frame(
                    out_stream,
                    {
                        "ok": False,
                        "status_code": exc.status_code,
                        "code": exc.code,
                        "detail": exc.detail,
                    },
                )
            except Exception as exc:  # noqa: BLE001 - worker boundary must never silently drop errors
                _write_response_frame(
                    out_stream,
                    {
                        "ok": False,
                        "status_code": 500,
                        "code": "pdf_worker_error",
                        "detail": str(exc),
                    },
                )
    finally:
        try:
            out_stream.close()
        except OSError:
            pass


# ---------------------------------------------------------------------------
# Parent-side serialized client managing the warm isolated child worker
# ---------------------------------------------------------------------------


class _PdfWorkerClient:
    """Thread-safe serialized client owning a single isolated PyMuPDF worker subprocess."""

    def __init__(self, *, idle_timeout_seconds: float = _DEFAULT_IDLE_SHUTDOWN_SECONDS) -> None:
        self._lock = threading.Lock()
        self._idle_timeout_seconds = max(5.0, float(idle_timeout_seconds))
        self._proc: subprocess.Popen[bytes] | None = None
        self._idle_timer: threading.Timer | None = None

    def _cancel_timer_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _arm_idle_timer_locked(self) -> None:
        self._cancel_timer_locked()
        timer = threading.Timer(self._idle_timeout_seconds, self.shutdown)
        timer.daemon = True
        timer.start()
        self._idle_timer = timer

    @staticmethod
    def _kill_process(proc: subprocess.Popen[bytes] | None) -> None:
        if proc is None:
            return
        if proc.stdin is not None:
            try:
                proc.stdin.close()
            except OSError:
                pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception as term_exc:
                logger.debug("PDF worker terminate did not exit cleanly, escalating to kill: %s", term_exc)
                try:
                    proc.kill()
                    proc.wait(timeout=1.5)
                except Exception as kill_exc:
                    logger.debug("Ignoring PDF worker kill error during cleanup: %s", kill_exc)
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass

    def _reset_process_locked(self) -> None:
        self._cancel_timer_locked()
        proc = self._proc
        self._proc = None
        self._kill_process(proc)

    def _ensure_process_locked(self) -> subprocess.Popen[bytes]:
        if (
            self._proc is not None
            and self._proc.poll() is None
            and self._proc.stdin is not None
            and self._proc.stdout is not None
        ):
            return self._proc

        self._reset_process_locked()
        cmd, cwd = resolve_pdf_worker_command()
        env = dict(os.environ)
        if cwd is not None:
            # CPython's Windows venv redirector spawns another process. Start
            # the interpreter directly so terminate/timeout owns the worker,
            # while the launcher hint keeps its venv packages importable.
            base = getattr(sys, "_base_executable", None)
            if os.name == "nt" and base and os.path.normcase(base) != os.path.normcase(sys.executable):
                cmd[0] = base
                env["__PYVENV_LAUNCHER__"] = sys.executable
            existing_pp = env.get("PYTHONPATH", "").strip()
            cwd_str = str(cwd)
            if not existing_pp:
                env["PYTHONPATH"] = cwd_str
            elif cwd_str not in existing_pp.split(os.pathsep):
                env["PYTHONPATH"] = f"{cwd_str}{os.pathsep}{existing_pp}"
        env.setdefault("PYTHONIOENCODING", "utf-8")

        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                cwd=str(cwd) if cwd is not None else None,
                env=env,
            )
        except OSError as exc:
            raise PdfWorkerError(
                503,
                "pdf_worker_spawn_failed",
                f"Failed to start PDF worker process: {exc}",
            ) from exc
        self._proc = proc
        return proc

    def call(
        self,
        op: str,
        params: Mapping[str, Any] | None = None,
        *,
        timeout_seconds: float = _DEFAULT_REQUEST_TIMEOUT_SECONDS,
    ) -> tuple[dict[str, Any], bytes]:
        effective_timeout = max(0.25, float(timeout_seconds))
        with self._lock:
            self._cancel_timer_locked()
            proc = self._ensure_process_locked()
            stdin = proc.stdin
            stdout = proc.stdout
            if stdin is None or stdout is None:
                self._reset_process_locked()
                raise PdfWorkerError(
                    503,
                    "pdf_worker_unavailable",
                    "PDF worker pipes are unavailable.",
                )

            timed_out = threading.Event()

            def _on_timeout() -> None:
                # Kill ONLY the child OS process from the watchdog thread so the kernel
                # closes the child's pipe end and cleanly unblocks _read_response_frame
                # without concurrently closing stdin/stdout file objects across threads.
                timed_out.set()
                try:
                    proc.kill()
                except OSError as kill_exc:
                    logger.debug("Ignoring PDF worker timeout kill error: %s", kill_exc)

            watchdog = threading.Timer(effective_timeout, _on_timeout)
            watchdog.daemon = True
            watchdog.start()
            try:
                _write_request_frame(stdin, {"op": op, "params": dict(params or {})})
                header, binary = _read_response_frame(stdout)
            except PdfWorkerError:
                self._reset_process_locked()
                raise
            except Exception as exc:
                self._reset_process_locked()
                if timed_out.is_set():
                    raise PdfWorkerError(
                        504,
                        "pdf_worker_timeout",
                        f"PDF operation '{op}' exceeded the {effective_timeout:.1f}s timeout.",
                    ) from exc
                raise PdfWorkerError(
                    503,
                    "pdf_worker_crashed",
                    f"PDF worker terminated unexpectedly during '{op}': {exc}",
                ) from exc
            finally:
                watchdog.cancel()

            if timed_out.is_set():
                self._reset_process_locked()
                raise PdfWorkerError(
                    504,
                    "pdf_worker_timeout",
                    f"PDF operation '{op}' exceeded the {effective_timeout:.1f}s timeout.",
                )

            self._arm_idle_timer_locked()

        if not header.get("ok"):
            raise PdfWorkerError(
                int(header.get("status_code") or 500),
                str(header.get("code") or "pdf_worker_error"),
                str(header.get("detail") or "PDF worker operation failed."),
            )
        result = header.get("result")
        return (cast(dict[str, Any], result) if isinstance(result, dict) else {}), binary

    def live_pid(self) -> int | None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                return int(self._proc.pid)
            return None

    def shutdown(self) -> None:
        with self._lock:
            self._reset_process_locked()


_GLOBAL_PDF_WORKER = _PdfWorkerClient()


def call_pdf_worker(
    op: str,
    params: Mapping[str, Any] | None = None,
    *,
    timeout_seconds: float = _DEFAULT_REQUEST_TIMEOUT_SECONDS,
) -> tuple[dict[str, Any], bytes]:
    """Execute one PyMuPDF operation inside the isolated single-threaded worker subprocess."""
    return _GLOBAL_PDF_WORKER.call(op, params, timeout_seconds=timeout_seconds)


def get_pdf_worker_pid() -> int | None:
    """Return the PID of the currently running isolated PDF worker process, if any."""
    return _GLOBAL_PDF_WORKER.live_pid()


def shutdown_pdf_worker() -> None:
    """Terminate the isolated PDF worker subprocess cleanly."""
    _GLOBAL_PDF_WORKER.shutdown()


atexit.register(shutdown_pdf_worker)


if __name__ == "__main__":
    raise SystemExit(main())
