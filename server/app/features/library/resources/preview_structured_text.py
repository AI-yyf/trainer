"""Structured previews for JSON, plain text, markup, XML, tables and notebooks."""
from __future__ import annotations

import csv
import io
import json
import tomllib
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from .canonical import format_markdown_table, optional_import
from .preview_email_epub import _append_xml_outline, _count_xml_tags, _extract_html_outline
from .preview_tiers import STRUCTURED_XLSX_PREVIEW_ROWS, _xml_local_name


def _collection_stats(parsed: Any) -> dict[str, Any]:
    return {
        "topLevelType": "object" if isinstance(parsed, dict) else "array" if isinstance(parsed, list) else type(parsed).__name__,
        "keyCount": len(parsed) if isinstance(parsed, dict) else None,
        "itemCount": len(parsed) if isinstance(parsed, list) else None,
    }

def _structured_json_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    try:
        parsed = json.loads(content)
    except Exception:
        return _structured_text_preview(file_path, content, max_bytes=max_bytes)
    suffix = Path(file_path).suffix.lower()
    return _structured_serialized_preview(
        parsed,
        file_path=file_path,
        format_name="geojson" if suffix == ".geojson" else "json",
        kind="structured-text",
        max_bytes=max_bytes,
        extra=_collection_stats(parsed),
    )

def _structured_text_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    suffix = Path(file_path).suffix.lower()
    format_name = suffix.lstrip(".") or "text"
    parsed: Any = None
    if suffix == ".toml":
        try:
            parsed = tomllib.loads(content)
        except Exception:
            parsed = None
    elif suffix in {".yaml", ".yml"}:
        yaml_mod = optional_import("yaml")
        if yaml_mod is not None:
            try:
                parsed = yaml_mod.safe_load(content)
            except Exception:
                parsed = None
    if parsed is not None:
        return _structured_serialized_preview(
            parsed,
            file_path=file_path,
            format_name=format_name,
            kind="structured-text",
            max_bytes=max_bytes,
            extra=_collection_stats(parsed),
        )
    return _structured_serialized_preview(
        content,
        file_path=file_path,
        format_name=format_name,
        kind="structured-text",
        max_bytes=max_bytes,
        extra={},
        raw_text=True,
    )

def _structured_markup_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    parsed = _extract_html_outline(content)
    if parsed:
        return _structured_serialized_preview(
            parsed["content"],
            file_path=file_path,
            format_name=parsed["format"],
            kind="markup",
            max_bytes=max_bytes,
            extra=parsed["extra"],
            raw_text=True,
        )
    return _structured_serialized_preview(
        content,
        file_path=file_path,
        format_name=Path(file_path).suffix.lower().lstrip(".") or "markup",
        kind="markup",
        max_bytes=max_bytes,
        extra={},
        raw_text=True,
    )

def _structured_xml_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    try:
        root = ET.fromstring(content)
    except Exception:
        return _structured_markup_preview(file_path, content, max_bytes=max_bytes)
    lines: list[str] = []
    _append_xml_outline(lines, root, depth=0, max_items=24)
    outline = "\n".join(lines).strip() or content.strip()
    return _structured_serialized_preview(
        outline,
        file_path=file_path,
        format_name="xml",
        kind="markup",
        max_bytes=max_bytes,
        extra={"rootTag": _xml_local_name(root.tag), "tagCount": _count_xml_tags(root)},
        raw_text=True,
    )

def _structured_serialized_preview(
    value: Any,
    *,
    file_path: str,
    format_name: str,
    kind: str,
    max_bytes: int,
    extra: dict[str, Any],
    raw_text: bool = False,
) -> dict[str, Any]:
    if raw_text:
        content = str(value or "").strip()
    else:
        try:
            content = json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True)
        except Exception:
            content = str(value)
    truncated = len(content) > max_bytes
    if truncated:
        content = content[:max_bytes].rstrip()
    if not content:
        content = str(value)
    preview: dict[str, Any] = {
        "kind": kind,
        "format": format_name,
        "content": content,
        "truncated": truncated,
        "fileName": Path(file_path).name,
    }
    preview.update({k: v for k, v in extra.items() if v is not None})
    return preview

def _structured_table_markdown(content: str, *, delimiter: str) -> str | None:
    try:
        reader = csv.reader(io.StringIO(content), delimiter=delimiter)
    except Exception:
        return None
    header: list[str] | None = None
    rows: list[list[str]] = []
    for index, row in enumerate(reader):
        normalized = [str(cell).strip() for cell in row]
        if index == 0:
            header = normalized
            continue
        rows.append(normalized)
        if len(rows) >= STRUCTURED_XLSX_PREVIEW_ROWS:
            break
    if not header:
        return None
    rendered = format_markdown_table(
        rows,
        headers=header,
        fixed_width=True,
        max_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
    )
    return rendered or None

def _structured_table_preview(file_path: str, content: str | None, *, delimiter: str) -> dict[str, Any]:
    del file_path
    if not content:
        return {}
    try:
        reader = csv.reader(io.StringIO(content), delimiter=delimiter)
    except Exception:
        return {}
    header: list[str] | None = None
    sample_rows: list[list[str]] = []
    row_count = 0
    for row_index, row in enumerate(reader):
        if row_index == 0:
            header = [str(cell).strip() for cell in row]
            continue
        row_count += 1
        if header is None or len(sample_rows) >= STRUCTURED_XLSX_PREVIEW_ROWS:
            continue
        padded = [str(cell) for cell in row[: len(header)]]
        padded.extend([""] * max(0, len(header) - len(padded)))
        sample_rows.append(padded)
    if header is None:
        return {}
    return {
        "kind": "table",
        "format": "csv" if delimiter == "," else "tsv",
        "columns": header,
        "rows": sample_rows,
        "headers": header,
        "rowCount": row_count,
        "columnCount": len(header),
        "sampleRows": sample_rows,
        "truncated": row_count > len(sample_rows),
    }

def _structured_notebook_preview(file_path: str, content: str | None) -> dict[str, Any]:
    del file_path
    if not content:
        return {}
    try:
        notebook = json.loads(content)
    except Exception:
        return {}
    cells = notebook.get("cells") if isinstance(notebook, dict) else None
    if not isinstance(cells, list):
        return {}
    cell_summaries: list[dict[str, Any]] = []
    rendered_cells: list[dict[str, Any]] = []
    for index, cell in enumerate(cells[:6]):
        if not isinstance(cell, dict):
            continue
        source = cell.get("source") or []
        if isinstance(source, list):
            source_lines = [str(item).rstrip("\n") for item in source]
            source_text = "".join(source_lines)
        else:
            source_text = str(source)
            source_lines = source_text.splitlines()
        cell_type = str(cell.get("cell_type") or "unknown")
        raw_outputs = cell.get("outputs")
        outputs = raw_outputs if isinstance(raw_outputs, list) else []
        output_texts = [json.dumps(o, ensure_ascii=False)[:180] for o in outputs if isinstance(o, (dict, list))]
        cell_summaries.append({"cellType": cell_type, "sourcePreview": source_text[:180], "outputCount": len(outputs)})
        rendered_cells.append(
            {"index": index, "cellType": cell_type, "source": source_lines[:12], "outputs": output_texts[:4]}
        )
    return {
        "kind": "notebook",
        "format": "ipynb",
        "cells": rendered_cells,
        "cellCount": len(cells),
        "cellSummaries": cell_summaries,
        "truncated": len(cells) > len(rendered_cells),
    }
