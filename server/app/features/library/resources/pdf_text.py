"""Bounded PDF text extraction helpers.

Split out of ``canonical`` so that module keeps one lane per file: literal-string
and stream text extraction with hard decompression caps, so a crafted PDF cannot
inflate without bound.
"""

from __future__ import annotations

import logging
import re

from .io_bounded import (
    MAX_PDF_STREAM_DECOMPRESSED_BYTES,
    MAX_PDF_TOTAL_DECOMPRESSED_BYTES,
    _decompress_zlib_bounded,
)

logger = logging.getLogger(__name__)


def _decode_pdf_literal_string(raw: bytes) -> str:
    text: list[str] = []
    index = 0
    length = len(raw)
    while index < length:
        char = raw[index]
        if char != 0x5C:
            text.append(chr(char))
            index += 1
            continue
        index += 1
        if index >= length:
            break
        escaped = raw[index]
        index += 1
        simple_escapes = {
            ord("n"): "\n",
            ord("r"): "\r",
            ord("t"): "\t",
            ord("b"): "\b",
            ord("f"): "\f",
        }
        if escaped in simple_escapes:
            text.append(simple_escapes[escaped])
        elif escaped in {ord("("), ord(")"), ord("\\"), ord("/")}:
            text.append(chr(escaped))
        elif 0x30 <= escaped <= 0x37:
            octal_digits = [chr(escaped)]
            while index < length and len(octal_digits) < 3 and 0x30 <= raw[index] <= 0x37:
                octal_digits.append(chr(raw[index]))
                index += 1
            try:
                text.append(chr(int("".join(octal_digits), 8)))
            except Exception as exc:
                logger.debug("Invalid octal literal escape in PDF stream: %s", exc)
                continue
        elif escaped in {ord("\n"), ord("\r")}:
            if escaped == ord("\r") and index < length and raw[index] == ord("\n"):
                index += 1
        else:
            text.append(chr(escaped))
    return "".join(text)


def extract_pdf_literal_text(data: bytes) -> str:
    """Decode literal text strings ``(...)`` from an uncompressed PDF stream."""
    if not data:
        return ""
    fragments: list[str] = []
    for match in re.finditer(rb"\((?:\\.|[^\\()])*\)", data):
        decoded = _decode_pdf_literal_string(match.group(0)[1:-1])
        if decoded.strip():
            fragments.append(decoded)
    return " ".join(fragments)


def extract_pdf_stream_texts(data: bytes) -> list[str]:
    """Extract literal text blocks from PDF ``stream ... endstream`` payloads."""
    stream_pattern = re.compile(rb"stream\r?\n(.*?)\r?\nendstream", re.DOTALL)
    texts: list[str] = []
    total_decompressed = 0
    for match in stream_pattern.finditer(data):
        stream = match.group(1)
        candidates: list[bytes] = []
        if len(stream) <= MAX_PDF_STREAM_DECOMPRESSED_BYTES:
            candidates.append(stream)
        if total_decompressed < MAX_PDF_TOTAL_DECOMPRESSED_BYTES:
            remaining = MAX_PDF_TOTAL_DECOMPRESSED_BYTES - total_decompressed
            decompressed = _decompress_zlib_bounded(
                stream,
                max_bytes=min(MAX_PDF_STREAM_DECOMPRESSED_BYTES, remaining),
            )
            if decompressed is not None:
                total_decompressed += len(decompressed)
                candidates.append(decompressed)
        for candidate in candidates:
            text = extract_pdf_literal_text(candidate)
            if text.strip():
                texts.append(text)
                break
    return texts


def _pdf_text_from_bytes(raw: bytes) -> list[str]:
    return [text for text in extract_pdf_stream_texts(raw) if text.strip()]


def _normalize_pdf_text(text: str) -> str:
    lines = [line.rstrip() for line in text.splitlines()]
    collapsed: list[str] = []
    blank = False
    for line in lines:
        if not line.strip():
            if blank:
                continue
            blank = True
            collapsed.append("")
            continue
        blank = False
        collapsed.append(line)
    return "\n".join(collapsed).strip()
