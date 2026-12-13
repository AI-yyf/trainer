"""YAML front matter for canonical Markdown.

Split out of ``canonical`` so that module keeps one lane per file: rendering,
stripping and reading the front matter block, including the minimal YAML subset
the importer emits (no third-party YAML dependency).
"""

from __future__ import annotations

import json
import re
from typing import Any

FRONT_MATTER_PATTERN = re.compile(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n)*", re.DOTALL)


# --------------------------------------------------------------------------- #
# Front matter
# --------------------------------------------------------------------------- #


def _yaml_scalar(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value)
    if text and re.fullmatch(r"[A-Za-z0-9_./:@+\- ]+", text) and text == text.strip():
        if text.lower() not in {"true", "false", "null", "yes", "no", "on", "off"}:
            if not re.fullmatch(r"[-+]?\d+(?:\.\d+)?", text):
                return text
    return json.dumps(text, ensure_ascii=False)


def _yaml_lines(value: Any, indent: int = 0) -> list[str]:
    pad = " " * indent
    if isinstance(value, dict):
        if not value:
            return [f"{pad}{{}}"]
        lines: list[str] = []
        for key, item in value.items():
            if isinstance(item, dict) and item:
                lines.append(f"{pad}{key}:")
                lines.extend(_yaml_lines(item, indent + 2))
            elif isinstance(item, list) and item:
                lines.append(f"{pad}{key}:")
                lines.extend(_yaml_lines(item, indent + 2))
            elif isinstance(item, dict):
                lines.append(f"{pad}{key}: {{}}")
            elif isinstance(item, list):
                lines.append(f"{pad}{key}: []")
            else:
                lines.append(f"{pad}{key}: {_yaml_scalar(item)}")
        return lines
    if isinstance(value, list):
        lines = []
        for item in value:
            if isinstance(item, dict):
                if not item:
                    lines.append(f"{pad}- {{}}")
                    continue
                first = True
                for key, child in item.items():
                    prefix = f"{pad}- " if first else f"{pad}  "
                    if isinstance(child, (dict, list)) and child:
                        lines.append(f"{prefix}{key}:")
                        lines.extend(_yaml_lines(child, indent + 4))
                    elif isinstance(child, dict):
                        lines.append(f"{prefix}{key}: {{}}")
                    elif isinstance(child, list):
                        lines.append(f"{prefix}{key}: []")
                    else:
                        lines.append(f"{prefix}{key}: {_yaml_scalar(child)}")
                    first = False
            elif isinstance(item, list):
                lines.append(f"{pad}-")
                lines.extend(_yaml_lines(item, indent + 2))
            else:
                lines.append(f"{pad}- {_yaml_scalar(item)}")
        return lines
    return [f"{pad}{_yaml_scalar(value)}"]


def render_front_matter(payload: dict[str, Any]) -> str:
    return "---\n" + "\n".join(_yaml_lines(payload)) + "\n---\n\n"


def strip_front_matter(markdown: str) -> str:
    match = FRONT_MATTER_PATTERN.match(markdown)
    if match is None:
        return markdown
    return markdown[match.end() :]


def read_front_matter(markdown: str) -> dict[str, Any]:
    """Parse the small YAML subset emitted by :func:`render_front_matter`.

    This intentionally only understands the front matter this module writes
    (scalars, flow lists, nested maps and lists of maps); it is not a general
    YAML parser.
    """

    match = FRONT_MATTER_PATTERN.match(markdown)
    if match is None:
        return {}
    lines = [line for line in match.group(1).splitlines() if line.strip()]
    node, _index = _parse_yaml_node(lines, 0, 0)
    return node if isinstance(node, dict) else {}


def _indent_of(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _parse_yaml_node(lines: list[str], index: int, indent: int) -> tuple[Any, int]:
    if index >= len(lines):
        return {}, index
    if lines[index].strip().startswith("- "):
        items: list[Any] = []
        while index < len(lines):
            line = lines[index]
            if _indent_of(line) != indent or not line.strip().startswith("- "):
                break
            rest = line.strip()[2:].strip()
            index += 1
            if not rest:
                node, index = _parse_yaml_node(lines, index, indent + 2)
                items.append(node)
                continue
            if ":" in rest and not rest.startswith('"'):
                key, _sep, value = rest.partition(":")
                item: dict[str, Any] = {
                    key.strip(): _parse_scalar(value.strip()) if value.strip() else {}
                }
                while index < len(lines) and _indent_of(lines[index]) == indent + 2:
                    child_line = lines[index].strip()
                    if child_line.startswith("- "):
                        break
                    child_key, sep, child_value = child_line.partition(":")
                    if not sep:
                        index += 1
                        continue
                    if child_value.strip():
                        item[child_key.strip()] = _parse_scalar(child_value.strip())
                        index += 1
                    else:
                        index += 1
                        node, index = _parse_yaml_node(lines, index, indent + 4)
                        item[child_key.strip()] = node
                items.append(item)
                continue
            items.append(_parse_scalar(rest))
        return items, index
    result: dict[str, Any] = {}
    while index < len(lines):
        line = lines[index]
        if _indent_of(line) != indent:
            index += 1
            continue
        content = line.strip()
        if content.startswith("- "):
            break
        key, sep, value = content.partition(":")
        if not sep:
            index += 1
            continue
        key = key.strip()
        index += 1
        if value.strip():
            result[key] = _parse_scalar(value.strip())
        else:
            node, index = _parse_yaml_node(lines, index, indent + 2)
            result[key] = node
    return result, index


def _parse_scalar(value: str) -> Any:
    if value == "[]":
        return []
    if value == "{}":
        return {}
    if value.startswith('"') and value.endswith('"') and len(value) >= 2:
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value.strip('"')
    if value in {"true", "false"}:
        return value == "true"
    if value in {"null", "~"}:
        return None
    try:
        return int(value)
    except ValueError:
        pass
    try:
        return float(value)
    except ValueError:
        return value
