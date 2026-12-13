"""Tolerant tool-call argument parsing, JSON repair, schema coercion, and ID/path hygiene.

Pure stdlib helpers shared by wire codecs, the agent loop, the tool registry,
and sandbox utilities so every layer normalizes relay quirks consistently
without introducing import cycles.
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

_CODE_FENCE_RE = re.compile(r"^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$", re.IGNORECASE)
_DATA_URL_IMAGE_RE = re.compile(r"^data:([^;,]+);base64,(.*)$", re.IGNORECASE | re.DOTALL)
_INT_STRING_RE = re.compile(r"^[+-]?\d+$")

_IMAGE_MIME_ALIASES: dict[str, str] = {
    "image/jpg": "image/jpeg",
    "image/pjpeg": "image/jpeg",
    "image/x-png": "image/png",
}


def _strip_json_code_fence(text: str) -> str:
    match = _CODE_FENCE_RE.match(text)
    return match.group(1).strip() if match else text


def _decode_json_object_stream(text: str, *, max_objects: int = 4) -> dict[str, Any] | None:
    """Decode one or concatenated JSON objects (e.g. ``{"a":1}{"a":1}`` or trailing noise)."""
    if not text.startswith("{"):
        return None
    decoder = json.JSONDecoder()
    try:
        first, end = decoder.raw_decode(text, 0)
    except json.JSONDecodeError:
        return None
    if not isinstance(first, dict):
        return None
    merged = dict(first)
    pos = end
    count = 1
    while count < max_objects:
        remainder = text[pos:].lstrip()
        if not remainder.startswith("{"):
            break
        next_start = len(text) - len(remainder)
        try:
            nxt, next_end = decoder.raw_decode(text, next_start)
        except json.JSONDecodeError:
            break
        if not isinstance(nxt, dict):
            break
        merged.update(nxt)
        pos = next_end
        count += 1
    return merged


def coerce_tool_arguments_dict(arguments: Any) -> dict[str, Any]:
    """Parse tool arguments into a dict while preserving unparseable/truncated payloads honestly.

    Handles:
    - ``None`` or empty string -> ``{}``
    - ``dict`` -> shallow copy
    - double-encoded JSON strings (e.g. ``'"{\\"path\\": \\"a.py\\"}"'``)
    - markdown-fenced JSON objects (`` ```json ... ``` ``)
    - concatenated ``{...}{...}`` objects or trailing non-JSON garbage after a complete object
    - genuinely truncated/malformed JSON -> ``{"_raw_arguments": text}`` (never silently ``{}``)
    """
    if arguments is None:
        return {}
    if isinstance(arguments, dict):
        return dict(arguments)
    if not isinstance(arguments, str):
        return {"_raw_arguments": arguments}

    raw_text = arguments.strip()
    if not raw_text:
        return {}
    candidate = _strip_json_code_fence(raw_text)
    if not candidate:
        return {}

    current: Any = candidate
    for _depth in range(3):
        if isinstance(current, dict):
            return current
        if not isinstance(current, str):
            return {"_raw_arguments": current}
        stripped = _strip_json_code_fence(current.strip())
        if not stripped:
            return {}
        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError:
            recovered = _decode_json_object_stream(stripped)
            if recovered is not None:
                return recovered
            return {"_raw_arguments": raw_text}
        if isinstance(parsed, dict):
            return parsed
        if isinstance(parsed, str):
            current = parsed
            continue
        return {"_raw_arguments": parsed}
    return {"_raw_arguments": raw_text}


def ensure_json_arguments_str(arguments: Any) -> str:
    """Serialize tool arguments as a valid JSON object string for wire history."""
    if arguments is None:
        return "{}"
    if isinstance(arguments, dict):
        try:
            return json.dumps(arguments, ensure_ascii=False)
        except (TypeError, ValueError):
            return json.dumps({"_raw_arguments": str(arguments)}, ensure_ascii=False)
    if isinstance(arguments, str):
        text = arguments.strip()
        if not text:
            return "{}"
        try:
            direct = json.loads(text)
            if isinstance(direct, dict):
                return text
        except json.JSONDecodeError:
            pass
        parsed = coerce_tool_arguments_dict(text)
        try:
            return json.dumps(parsed, ensure_ascii=False)
        except (TypeError, ValueError):
            return json.dumps({"_raw_arguments": text}, ensure_ascii=False)
    try:
        return json.dumps(arguments, ensure_ascii=False)
    except (TypeError, ValueError):
        return json.dumps({"_raw_arguments": str(arguments)}, ensure_ascii=False)


def canonical_arguments_json(arguments: Any) -> str:
    """Canonical key-sorted JSON string for doom-loop and deduplication signatures."""
    if arguments is None:
        return "{}"
    if isinstance(arguments, str):
        text = arguments.strip()
        if not text:
            return "{}"
        parsed = coerce_tool_arguments_dict(text)
        if "_raw_arguments" in parsed and list(parsed.keys()) == ["_raw_arguments"] and parsed["_raw_arguments"] == text:
            return text
        try:
            return json.dumps(parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        except (TypeError, ValueError):
            return text
    try:
        return json.dumps(arguments, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError):
        return str(arguments)


def _coerce_value_for_property(value: Any, prop_schema: dict[str, Any]) -> Any:
    if value is None or not isinstance(prop_schema, dict):
        return value
    expected_type = str(prop_schema.get("type") or "").strip().lower()
    if expected_type == "integer":
        if isinstance(value, bool):
            return value
        if isinstance(value, int):
            return value
        if isinstance(value, float) and math.isfinite(value) and value.is_integer():
            return int(value)
        if isinstance(value, str):
            trimmed = value.strip()
            if _INT_STRING_RE.match(trimmed):
                return int(trimmed)
        return value
    if expected_type == "number":
        if isinstance(value, bool) or isinstance(value, (int, float)):
            return value
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed:
                try:
                    parsed = float(trimmed)
                    if math.isfinite(parsed):
                        return parsed
                except ValueError:
                    return value
        return value
    if expected_type == "boolean":
        if isinstance(value, bool):
            return value
        if isinstance(value, str):
            lowered = value.strip().lower()
            if lowered in {"true", "1", "yes"}:
                return True
            if lowered in {"false", "0", "no"}:
                return False
        return value
    if expected_type == "array":
        if isinstance(value, list):
            return value
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed.startswith("["):
                try:
                    parsed = json.loads(trimmed)
                    if isinstance(parsed, list):
                        return parsed
                except json.JSONDecodeError:
                    return value
        return value
    if expected_type == "object":
        if isinstance(value, dict):
            return value
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed.startswith("{"):
                parsed_obj = coerce_tool_arguments_dict(trimmed)
                if "_raw_arguments" not in parsed_obj or '"_raw_arguments"' in trimmed:
                    return parsed_obj
        return value
    return value


def coerce_arguments_for_schema(
    arguments: dict[str, Any],
    parameters_schema: dict[str, Any] | None,
) -> dict[str, Any]:
    """Coerce stringified scalar/collection arguments according to a tool's JSON Schema."""
    if not isinstance(arguments, dict) or not isinstance(parameters_schema, dict):
        return arguments
    properties = parameters_schema.get("properties")
    if not isinstance(properties, dict) or not properties:
        return arguments
    coerced = dict(arguments)
    for key, prop_schema in properties.items():
        if key in coerced and isinstance(prop_schema, dict):
            coerced[key] = _coerce_value_for_property(coerced[key], prop_schema)
    return coerced


def deduplicate_tool_call_ids(tool_calls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Ensure every tool call in a batch carries a non-empty, unique ``id``."""
    if not tool_calls:
        return []
    seen: set[str] = set()
    normalized: list[dict[str, Any]] = []
    for idx, call in enumerate(tool_calls):
        if not isinstance(call, dict):
            continue
        name = str(call.get("name") or "").strip()
        raw_id = str(call.get("id") or "").strip()
        base_id = raw_id or name or f"call_{idx}"
        candidate = base_id
        suffix = idx
        while candidate in seen:
            candidate = f"{base_id}:{suffix}"
            suffix += 1
        seen.add(candidate)
        if candidate == call.get("id"):
            normalized.append(call)
        else:
            normalized.append({**call, "id": candidate})
    return normalized


def normalize_relative_posix_path(raw_path: Any) -> str:
    """Normalize relative POSIX paths without stripping leading dots from dotfiles (``.env``, ``.github/``)."""
    path = str(raw_path or "").strip().replace("\\", "/")
    while path.startswith("/"):
        path = path[1:]
    while path.startswith("./"):
        path = path[2:]
    return path


def normalize_image_mime(raw_mime: Any, *, default: str = "image/png") -> str:
    cleaned = str(raw_mime or "").split(";", 1)[0].strip().lower()
    if not cleaned:
        return default
    return _IMAGE_MIME_ALIASES.get(cleaned, cleaned)


def normalize_image_attachment(item: Any) -> tuple[str, str] | None:
    """Extract normalized ``(mime_type, raw_base64)`` from snake_case/camelCase/data-URI attachments."""
    if not isinstance(item, dict):
        return None
    if str(item.get("kind") or "image").strip().lower() != "image":
        return None
    raw_data = (
        item.get("data_base64")
        or item.get("dataBase64")
        or item.get("data_url")
        or item.get("dataUrl")
        or ""
    )
    data_str = str(raw_data).strip()
    if not data_str:
        return None
    explicit_mime = str(item.get("mime_type") or item.get("mimeType") or "").strip()
    inferred_mime = ""
    if data_str.lower().startswith("data:"):
        match = _DATA_URL_IMAGE_RE.match(data_str)
        if match:
            inferred_mime = match.group(1).strip()
            data_str = match.group(2).strip()
    cleaned_b64 = re.sub(r"\s+", "", data_str)
    if not cleaned_b64:
        return None
    mime_type = normalize_image_mime(explicit_mime or inferred_mime or "image/png")
    return mime_type, cleaned_b64


def extract_message_text_and_images(content: Any) -> tuple[str, list[tuple[str, str]]]:
    """Read text and embedded image blocks from string or multimodal-list message content."""
    if not isinstance(content, list):
        return str(content or ""), []
    texts: list[str] = []
    images: list[tuple[str, str]] = []
    for part in content:
        if isinstance(part, str):
            texts.append(part)
            continue
        if not isinstance(part, dict):
            continue
        ptype = str(part.get("type") or "").strip().lower()
        if ptype in {"text", "input_text", "output_text"}:
            texts.append(str(part.get("text") or ""))
        elif ptype == "image_url":
            img_obj = part.get("image_url")
            url = img_obj.get("url") if isinstance(img_obj, dict) else img_obj
            if (norm := normalize_image_attachment({"data_url": url})) is not None:
                images.append(norm)
        elif ptype == "input_image":
            if (norm := normalize_image_attachment({"data_url": part.get("image_url")})) is not None:
                images.append(norm)
        elif ptype == "image":
            src = part.get("source")
            if isinstance(src, dict) and (
                norm := normalize_image_attachment(
                    {"mime_type": src.get("media_type"), "data_base64": src.get("data")}
                )
            ) is not None:
                images.append(norm)
    return "".join(texts), images
