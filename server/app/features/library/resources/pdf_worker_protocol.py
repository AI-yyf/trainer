"""Length-prefixed binary framing for the parent/worker pipe."""
from __future__ import annotations

import json
import struct
from collections.abc import Mapping
from typing import IO, Any, cast

from .pdf_worker_base import PdfWorkerError

_LEN_STRUCT = struct.Struct(">I")

_MAX_HEADER_BYTES = 64 * 1024 * 1024

_MAX_BINARY_BYTES = 64 * 1024 * 1024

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
