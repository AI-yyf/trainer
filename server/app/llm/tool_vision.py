"""Multimodal tool-result image helpers shared by AgentLoop and all 4 wire codecs.

Tool handlers may emit ``_llm_images`` containing bounded JPEG/PNG/WebP/GIF dicts.
``harness.split_tool_result_channels`` strips them from both the serialized text
payload and UI details, while ``AgentLoop`` stores them on ``role == "tool"``
history entries as ``_tool_images``. Wire codecs encode only the most recent
tool batch(es) so older page images never bloat multi-step context or mutate
``messages[0]`` KV-Cache prefixes.
"""

from __future__ import annotations

from typing import Any

from .tool_handlers.argument_parsing import normalize_image_attachment

NormalizedToolImage = tuple[str, str, str]  # (mime_type, data_base64, label)


def extract_tool_images(
    raw_result: Any,
    *,
    max_images: int = 3,
) -> list[dict[str, str]]:
    """Extract normalized image dicts from a tool result's ``_llm_images`` channel."""
    if not isinstance(raw_result, dict):
        return []
    raw_images = raw_result.get("_llm_images")
    if not isinstance(raw_images, list) or not raw_images:
        return []
    cleaned: list[dict[str, str]] = []
    for idx, item in enumerate(raw_images):
        norm = normalize_image_attachment(item)
        if norm is None:
            continue
        mime, data_b64 = norm
        name = str(item.get("name") or f"tool-image-{idx + 1}").strip()[:120] if isinstance(item, dict) else f"tool-image-{idx + 1}"
        cleaned.append(
            {
                "kind": "image",
                "mime_type": mime,
                "data_base64": data_b64,
                "name": name,
            }
        )
        if len(cleaned) >= max_images:
            break
    return cleaned


def strip_tool_images_from_dict(raw_result: Any) -> Any:
    """Drop ``_llm_images`` from dict payloads before sending to UI/SSE or LLM JSON."""
    if isinstance(raw_result, dict) and "_llm_images" in raw_result:
        return {k: v for k, v in raw_result.items() if k != "_llm_images"}
    return raw_result


def _normalize_entry_images(raw_images: Any) -> list[NormalizedToolImage]:
    if not isinstance(raw_images, list) or not raw_images:
        return []
    out: list[NormalizedToolImage] = []
    for idx, item in enumerate(raw_images):
        norm = normalize_image_attachment(item)
        if norm is None:
            continue
        mime, data_b64 = norm
        label = str(item.get("name") or f"page-{idx + 1}").strip()[:120] if isinstance(item, dict) else f"page-{idx + 1}"
        out.append((mime, data_b64, label))
    return out


def collect_active_tool_images(
    messages: list[dict[str, Any]],
    *,
    max_total: int = 4,
) -> dict[int, list[NormalizedToolImage]]:
    """Return tool images only for the most recent contiguous tool batch(es), capped."""
    selected: dict[int, list[NormalizedToolImage]] = {}
    remaining = max(0, int(max_total))
    if remaining == 0:
        return selected
    saw_tool_batch = False
    for index in range(len(messages) - 1, -1, -1):
        role = str(messages[index].get("role") or "")
        if role != "tool":
            if saw_tool_batch and selected:
                break
            continue
        saw_tool_batch = True
        imgs = _normalize_entry_images(messages[index].get("_tool_images"))
        if not imgs:
            continue
        take = imgs[:remaining]
        if take:
            selected[index] = take
            remaining -= len(take)
            if remaining <= 0:
                break
    return selected


def _image_caption(images: list[NormalizedToolImage]) -> str:
    labels = [label for _, _, label in images if label]
    if not labels:
        return "Rendered PDF page image(s) from the preceding tool result:"
    return "Rendered page image(s) from the preceding tool result: " + ", ".join(labels)


def openai_chat_tool_image_followup(images: list[NormalizedToolImage]) -> dict[str, Any]:
    return {
        "role": "user",
        "content": [
            {"type": "text", "text": _image_caption(images)},
            *[
                {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}}
                for mime, data, _ in images
            ],
        ],
    }


def openai_responses_tool_image_followup(images: list[NormalizedToolImage]) -> dict[str, Any]:
    return {
        "role": "user",
        "content": [
            {"type": "input_text", "text": _image_caption(images)},
            *[
                {"type": "input_image", "image_url": f"data:{mime};base64,{data}"}
                for mime, data, _ in images
            ],
        ],
    }


def gemini_tool_image_followup(images: list[NormalizedToolImage]) -> dict[str, Any]:
    return {
        "role": "user",
        "parts": [
            {"text": _image_caption(images)},
            *[
                {"inlineData": {"mimeType": mime, "data": data}}
                for mime, data, _ in images
            ],
        ],
    }


def anthropic_tool_result_content(
    text: str,
    images: list[NormalizedToolImage] | None,
) -> str | list[dict[str, Any]]:
    if not images:
        return text
    blocks: list[dict[str, Any]] = []
    if text:
        blocks.append({"type": "text", "text": text})
    blocks.extend(
        {
            "type": "image",
            "source": {"type": "base64", "media_type": mime, "data": data},
        }
        for mime, data, _ in images
    )
    return blocks


def expand_tool_image_messages(
    messages: list[dict[str, Any]],
    *,
    vision_enabled: bool,
    max_total: int = 4,
) -> list[dict[str, Any]]:
    """Insert synthetic user vision-followup messages after active tool-result runs.

    Used by OpenAI Chat, OpenAI Responses, and Gemini wire encoders (whose tool
    result payloads are text/JSON-only) while leaving ``messages[0]`` untouched.
    """
    if not vision_enabled:
        return messages
    active = collect_active_tool_images(messages, max_total=max_total)
    if not active:
        return messages
    expanded: list[dict[str, Any]] = []
    pending: list[NormalizedToolImage] = []
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role != "tool" and pending:
            expanded.append({**openai_chat_tool_image_followup(pending), "_tool_image_followup": True})
            pending.clear()
        expanded.append(msg)
        if role == "tool" and (imgs := active.get(index)):
            pending.extend(imgs)
    if pending:
        expanded.append({**openai_chat_tool_image_followup(pending), "_tool_image_followup": True})
    return expanded


def flush_pending_tool_images(
    target: list[dict[str, Any]],
    pending: list[NormalizedToolImage],
    builder: Any,
) -> None:
    """Append a protocol-specific visual observation message after a tool-result run."""
    if pending:
        target.append(builder(list(pending)))
        pending.clear()
