"""Shared worker vocabulary: the cross-boundary error type, PyMuPDF import guard and bounded render scale."""
from __future__ import annotations

import math
from typing import Any

_MIN_RENDER_SCALE = 0.5

_MAX_RENDER_SCALE = 4.0

_MAX_RENDER_PIXELS_SIDE = 4096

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
