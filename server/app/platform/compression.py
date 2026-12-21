"""Transparent lossless compression codec for SQLite JSON payloads and cold blobs.

Header byte layout for binary payloads:
- ``0x00`` + raw UTF-8 bytes (small or incompressible payloads)
- ``0x01`` + ``zlib.compress(raw, level=6)`` (payloads >= 2048 B when smaller)

Legacy plain JSON ``str`` rows decode directly with zero migration cost.
"""

from __future__ import annotations

import json
import zlib
from typing import Any

CODEC_RAW = "raw"
CODEC_ZLIB6 = "zlib6"

MAGIC_RAW = b"\x00"
MAGIC_ZLIB6 = b"\x01"
COMPRESSION_THRESHOLD_BYTES = 2048
MIN_SAVINGS_BYTES = 32
ZLIB_LEVEL = 6


def compress_bytes(raw: bytes, *, threshold: int = COMPRESSION_THRESHOLD_BYTES) -> tuple[str, bytes]:
    """Compress ``raw`` with zlib(6) when large enough and beneficial."""
    if len(raw) >= threshold:
        compressed = zlib.compress(raw, level=ZLIB_LEVEL)
        if len(compressed) + MIN_SAVINGS_BYTES < len(raw):
            return CODEC_ZLIB6, compressed
    return CODEC_RAW, raw


def decompress_bytes(codec: str, data: bytes | memoryview) -> bytes:
    """Restore raw bytes from a ``turn_blobs`` row."""
    raw = bytes(data)
    if codec == CODEC_ZLIB6:
        return zlib.decompress(raw)
    if codec == CODEC_RAW:
        return raw
    raise ValueError(f"Unsupported blob codec: {codec!r}")


def encode_text_envelope(text: str, *, threshold: int = COMPRESSION_THRESHOLD_BYTES) -> bytes:
    """Encode a UTF-8 string into a self-describing lossless SQLite BLOB."""
    raw = text.encode("utf-8")
    codec, body = compress_bytes(raw, threshold=threshold)
    prefix = MAGIC_ZLIB6 if codec == CODEC_ZLIB6 else MAGIC_RAW
    return prefix + body


def decode_text_envelope(value: bytes | bytearray | memoryview | str) -> str:
    """Decode either a legacy plain ``str`` or a compressed envelope BLOB."""
    if isinstance(value, str):
        return value
    raw = bytes(value)
    if not raw:
        return ""
    head = raw[:1]
    if head == MAGIC_RAW:
        return raw[1:].decode("utf-8")
    if head == MAGIC_ZLIB6:
        return zlib.decompress(raw[1:]).decode("utf-8")
    # Raw legacy UTF-8 bytes without a magic header.
    return raw.decode("utf-8")


def encode_json_payload(payload: Any, *, ensure_ascii: bool = False) -> bytes:
    """Serialize ``payload`` to compact UTF-8 JSON and wrap in a lossless envelope."""
    text = json.dumps(payload, ensure_ascii=ensure_ascii, separators=(",", ":"), default=str)
    return encode_text_envelope(text)


def decode_json_payload(value: bytes | bytearray | memoryview | str) -> Any:
    """Parse legacy JSON strings or compressed envelope BLOBs back to Python objects."""
    return json.loads(decode_text_envelope(value))
