"""OpenDocument text, presentation and spreadsheet previews."""
from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from .canonical import format_markdown_table, read_zip_member_bounded
from .preview_tiers import (
    MAX_PREVIEW_ARCHIVE_MEMBER_BYTES,
    MAX_PREVIEW_COLUMNS,
    MAX_PREVIEW_ODF_ROWS,
    STRUCTURED_XLSX_PREVIEW_ROWS,
    _normalize_preview_text,
    _xml_local_name,
)

logger = logging.getLogger(__name__)


def _odf_content_root(file_path: str) -> ET.Element | None:
    try:
        with zipfile.ZipFile(file_path) as archive:
            return ET.fromstring(
                read_zip_member_bounded(
                    archive, "content.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                )
            )
    except Exception as exc:
        logger.debug("ODF read failed for %s: %s", file_path, exc)
        return None

def _odf_text_preview(root: ET.Element, title: str) -> str | None:
    lines = [f"# {title}"]
    for element in root.iter():
        local_name = _xml_local_name(element.tag)
        if local_name not in {"h", "p"}:
            continue
        text = _normalize_preview_text("".join(element.itertext()))
        if not text:
            continue
        if local_name == "h":
            lines.append(f"{'#' * _odf_outline_level(element)} {text}")
        else:
            lines.append(text)
    return "\n\n".join(lines) if len(lines) > 1 else None

def _odf_presentation_preview(root: ET.Element, title: str) -> str | None:
    slides = [f"# {title}"]
    for index, page in enumerate((el for el in root.iter() if _xml_local_name(el.tag) == "page"), start=1):
        page_name = _odf_attr_value(page, "name") or f"Slide {index}"
        paragraphs = [
            text
            for el in page.iter()
            if _xml_local_name(el.tag) in {"h", "p"}
            and (text := _normalize_preview_text("".join(el.itertext())))
        ]
        if paragraphs:
            slides.append(f"## {page_name}")
            slides.extend(paragraphs)
    return "\n\n".join(slides) if len(slides) > 1 else None

def _odf_spreadsheet_preview(root: ET.Element, title: str) -> tuple[str | None, dict[str, Any]]:
    for table in (el for el in root.iter() if _xml_local_name(el.tag) == "table"):
        sheet_name = _odf_attr_value(table, "name") or title
        rows: list[list[str]] = []
        rows_truncated = False
        columns_truncated = False
        for row in table:
            if _xml_local_name(row.tag) != "table-row":
                continue
            if len(rows) >= MAX_PREVIEW_ODF_ROWS:
                rows_truncated = True
                break
            cells: list[str] = []
            for cell in row:
                if _xml_local_name(cell.tag) not in {"table-cell", "covered-table-cell"}:
                    continue
                remaining_cols = MAX_PREVIEW_COLUMNS - len(cells)
                if remaining_cols <= 0:
                    if _normalize_preview_text("".join(cell.itertext())):
                        columns_truncated = True
                    break
                repeat_count = max(1, _odf_int_attr(cell, "number-columns-repeated"))
                cell_text = _normalize_preview_text("".join(cell.itertext()))
                if repeat_count > remaining_cols:
                    if cell_text:
                        columns_truncated = True
                        cells.extend([cell_text] * remaining_cols)
                    break
                if not cell_text and repeat_count > 64:
                    # Defer giant trailing blank runs without OOM; keep bounded padding only if followed by data.
                    cells.extend([""] * min(repeat_count, remaining_cols))
                else:
                    cells.extend([cell_text] * repeat_count)
            while cells and not cells[-1]:
                cells.pop()
            if cells:
                rows.append(cells)
        if not rows:
            continue
        headers = rows[0]
        data_rows = rows[1 : 1 + STRUCTURED_XLSX_PREVIEW_ROWS]
        return _rows_to_markdown(sheet_name, headers, data_rows), {
            "kind": "table",
            "format": "ods",
            "sheetName": sheet_name,
            "columns": headers,
            "rows": data_rows,
            "headers": headers,
            "rowCount": max(0, len(rows) - 1),
            "columnCount": min(
                MAX_PREVIEW_COLUMNS,
                max(len(headers), max((len(row) for row in rows), default=0)),
            ),
            "sampleRows": data_rows,
            "truncated": rows_truncated or columns_truncated or len(rows) - 1 > len(data_rows),
        }
    return None, {}

def _rows_to_markdown(sheet_name: str, headers: list[str], sample_rows: list[list[str]]) -> str | None:
    table = format_markdown_table(
        sample_rows,
        headers=headers,
        fill_empty_headers=True,
        fixed_width=True,
        max_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
    )
    return f"### {sheet_name}\n\n{table}" if table else None

def _odf_attr_value(element: ET.Element, local_name: str) -> str:
    for key, value in element.attrib.items():
        if key.endswith(local_name):
            return str(value or "")
    return ""

def _odf_int_attr(element: ET.Element, local_name: str) -> int:
    try:
        return int(_odf_attr_value(element, local_name))
    except Exception:
        return 0

def _odf_outline_level(element: ET.Element) -> int:
    return max(1, min(_odf_int_attr(element, "outline-level") or 1, 6))

def _odf_preview_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    path = Path(file_path)
    root = _odf_content_root(file_path) if path.exists() else None
    return _odf_spreadsheet_preview(root, path.name) if root is not None else (None, {})
