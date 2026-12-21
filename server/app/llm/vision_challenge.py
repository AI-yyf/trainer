"""Small randomized visual reading challenge; its answer is never in the prompt."""

from __future__ import annotations

import base64
import binascii
import io
import json
import re
import secrets
import struct
import zlib
from dataclasses import dataclass
from typing import Any

from PIL import Image, ImageOps

VISION_PROBE_VERSION = "random-grid-v2"

_DIGITS = (
    ("11111", "10001", "10001", "10001", "10001", "10001", "11111"),
    ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    ("11111", "00001", "00001", "11111", "10000", "10000", "11111"),
    ("11111", "00001", "00001", "11111", "00001", "00001", "11111"),
    ("10001", "10001", "10001", "11111", "00001", "00001", "00001"),
    ("11111", "10000", "10000", "11111", "00001", "00001", "11111"),
    ("11111", "10000", "10000", "11111", "10001", "10001", "11111"),
    ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    ("11111", "10001", "10001", "11111", "10001", "10001", "11111"),
    ("11111", "10001", "10001", "11111", "00001", "00001", "11111"),
)
_PROMPT = (
    "Inspect the supplied image. Read the two-digit number in each of the three "
    "panels from left to right. Reply only with a JSON object using the keys "
    '"left", "middle", "right" and string values for the numbers you actually see. '
    "If you cannot read the image, reply UNKNOWN. Do not guess."
)


@dataclass(frozen=True, slots=True)
class VisionChallenge:
    image_url: str
    expected: tuple[str, str, str]
    prompt: str = _PROMPT

    def matches(self, text: str) -> bool:
        normalized = text.strip()
        # A single JSON code block preserves the same image-dependent answer.
        # Accept that harmless formatting; never extract numbers from prose.
        fenced = re.fullmatch(r"```(?:json)?[ \t]*\r?\n(.*?)\r?\n```", normalized, re.S | re.I)
        if fenced is not None:
            normalized = fenced.group(1).strip()
        try:
            result = json.loads(normalized)
        except (ValueError, TypeError):
            return False
        if not isinstance(result, dict) or set(result) != {"left", "middle", "right"}:
            return False
        return tuple(result[key] for key in ("left", "middle", "right")) == self.expected


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def build_vision_challenge() -> VisionChallenge:
    """Generate visible six-digit content, without a font or imaging dependency."""
    expected = (
        str(10 + secrets.randbelow(90)),
        str(10 + secrets.randbelow(90)),
        str(10 + secrets.randbelow(90)),
    )
    width, height, scale = 384, 128, 7
    pixels = bytearray(b"\xff" * width * height * 3)

    def pixel(x: int, y: int, rgb: tuple[int, int, int]) -> None:
        offset = (y * width + x) * 3
        pixels[offset:offset + 3] = bytes(rgb)

    colors = ((32, 107, 179), (41, 139, 84), (192, 92, 26))
    for panel, text in enumerate(expected):
        x_origin = panel * 128
        for y in range(12, 116):
            for x in range(x_origin + 8, x_origin + 120):
                if y < 16 or y >= 112 or x < x_origin + 12 or x >= x_origin + 116:
                    pixel(x, y, colors[panel])
        for digit_index, digit in enumerate(text):
            for row, line in enumerate(_DIGITS[int(digit)]):
                for column, bit in enumerate(line):
                    if bit == "1":
                        for dy in range(scale):
                            for dx in range(scale):
                                pixel(
                                    x_origin + 24 + digit_index * 42 + column * scale + dx,
                                    39 + row * scale + dy,
                                    (18, 18, 18),
                                )
    rows = b"".join(b"\0" + pixels[y * width * 3:(y + 1) * width * 3] for y in range(height))
    png = (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + _chunk(b"IDAT", zlib.compress(rows))
        + _chunk(b"IEND", b"")
    )
    return VisionChallenge("data:image/png;base64," + base64.b64encode(png).decode(), expected)


_PREVIEW_MIME_ALIASES: dict[str, str] = {
    "image/jpg": "image/jpeg",
    "image/pjpeg": "image/jpeg",
    "image/x-png": "image/png",
    "image/x-webp": "image/webp",
}
_ALLOWED_PREVIEW_MIMES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
_DATA_URL_IMAGE_RE = re.compile(r"^data:(image/[a-z0-9.+-]+);base64,([\s\S]+)$", re.IGNORECASE)
_COMPACT_PREVIEW_B64_CHARS = 280_000
_MAX_RAW_PREVIEW_B64_CHARS = 2_800_000
_MAX_DECODED_PREVIEW_BYTES = 12 * 1024 * 1024


def normalize_image_mime_and_base64(
    raw_mime: object,
    raw_base64: object,
) -> tuple[str, str]:
    """Strip any `data:image/...;base64,` prefix/whitespace and normalize MIME aliases."""
    mime = str(raw_mime or "").strip().lower().split(";", 1)[0].strip()
    b64 = str(raw_base64 or "").strip()
    match = _DATA_URL_IMAGE_RE.match(b64)
    if match:
        mime = match.group(1).strip().lower()
        b64 = re.sub(r"\s+", "", match.group(2))
    else:
        b64 = re.sub(r"\s+", "", b64)
    return _PREVIEW_MIME_ALIASES.get(mime, mime), b64


def _flatten_image_to_rgb(image: "Image.Image") -> "Image.Image":
    if image.mode in {"RGBA", "LA", "La", "RGBa", "PA"} or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.getchannel("A"))
        return bg
    if image.mode.startswith("I;16"):
        return image.convert("I").point([min(255, i >> 8) for i in range(65536)], mode="L").convert("RGB")
    return image.convert("RGB") if image.mode != "RGB" else image


def _compact_preview_data_url(raw_bytes: bytes) -> tuple[str, str] | None:
    """Create a compact persistent preview thumbnail for large valid attachments."""
    if not raw_bytes or len(raw_bytes) > _MAX_DECODED_PREVIEW_BYTES:
        return None
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            if opened.width <= 0 or opened.height <= 0 or opened.width * opened.height > 36_000_000:
                return None
            img = ImageOps.exif_transpose(opened)
            for max_edge, quality in ((1024, 82), (800, 74), (640, 65)):
                copy = img.copy()
                copy.thumbnail((max_edge, max_edge))
                rgb = _flatten_image_to_rgb(copy)
                buf = io.BytesIO()
                rgb.save(buf, format="JPEG", quality=quality, optimize=True)
                encoded = base64.b64encode(buf.getvalue()).decode("ascii")
                if len(encoded) <= _COMPACT_PREVIEW_B64_CHARS:
                    return "image/jpeg", encoded
            # Return the smallest attempt if it still stays well below the raw ceiling.
            buf = io.BytesIO()
            smallest = img.copy()
            smallest.thumbnail((512, 512))
            _flatten_image_to_rgb(smallest).save(buf, format="JPEG", quality=60, optimize=True)
            encoded = base64.b64encode(buf.getvalue()).decode("ascii")
            if len(encoded) <= _MAX_RAW_PREVIEW_B64_CHARS:
                return "image/jpeg", encoded
    except (OSError, ValueError, Image.DecompressionBombError):
        return None
    return None


def build_persisted_image_previews(attachments: object) -> list[dict[str, str]]:
    """Build bounded, reload-safe `image_previews` metadata without dropping valid 2–6 MB images."""
    if not isinstance(attachments, (list, tuple)):
        return []
    previews: list[dict[str, str]] = []
    for attachment in list(attachments)[:4]:
        if isinstance(attachment, dict):
            kind = str(attachment.get("kind") or "").strip().lower()
            raw_mime = attachment.get("mime_type") or attachment.get("mimeType")
            raw_b64 = attachment.get("data_base64") or attachment.get("dataBase64")
            raw_id = attachment.get("id")
            raw_name = attachment.get("name")
        else:
            kind = str(getattr(attachment, "kind", "") or "").strip().lower()
            raw_mime = getattr(attachment, "mime_type", "")
            raw_b64 = getattr(attachment, "data_base64", "")
            raw_id = getattr(attachment, "id", "")
            raw_name = getattr(attachment, "name", "")
        if kind != "image":
            continue
        mime_type, clean_b64 = normalize_image_mime_and_base64(raw_mime, raw_b64)
        if mime_type not in _ALLOWED_PREVIEW_MIMES or not clean_b64:
            continue
        out_mime = mime_type
        out_b64 = clean_b64
        if len(clean_b64) > _COMPACT_PREVIEW_B64_CHARS:
            try:
                decoded = base64.b64decode(clean_b64, validate=True)
            except (ValueError, binascii.Error):
                continue
            compacted = _compact_preview_data_url(decoded)
            if compacted is not None:
                out_mime, out_b64 = compacted
            elif len(clean_b64) > _MAX_RAW_PREVIEW_B64_CHARS:
                continue
        item_id = str(raw_id or "").strip() or f"img-{len(previews) + 1}"
        item_name = str(raw_name or "").strip()
        preview_item: dict[str, str] = {
            "id": item_id,
            "mime_type": out_mime,
            "data_url": f"data:{out_mime};base64,{out_b64}",
        }
        if item_name:
            preview_item["name"] = item_name
        previews.append(preview_item)
    return previews


def openai_responses_input_image_parts(*, prompt: str, image_url: str) -> list[dict[str, Any]]:
    """Build the canonical Responses message content for a vision input."""
    content: list[dict[str, Any]] = []
    if prompt:
        content.append({"type": "input_text", "text": prompt})
    content.append({"type": "input_image", "image_url": image_url})
    return [{"role": "user", "content": content}]
