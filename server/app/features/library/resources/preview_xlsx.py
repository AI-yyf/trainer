"""XLSX workbook summaries: sheet discovery, shared strings and bounded cell previews."""
from __future__ import annotations

import logging
import posixpath
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from .canonical import read_zip_member_bounded
from .preview_odf import _rows_to_markdown
from .preview_tiers import (
    MAX_PREVIEW_ARCHIVE_MEMBER_BYTES,
    MAX_PREVIEW_COLUMNS,
    STRUCTURED_XLSX_PREVIEW_ROWS,
    _BoundedBinaryStream,
    _xml_local_name,
)

logger = logging.getLogger(__name__)


def _xlsx_zip_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    path = Path(file_path)
    if not path.exists():
        return None, {}
    try:
        with zipfile.ZipFile(path) as archive:
            sheet_entries = _xlsx_all_sheets(archive)
            if not sheet_entries:
                return None, {}
            sections: list[str] = []
            structured_sheets: list[dict[str, Any]] = []
            for sheet_name, sheet_path in sheet_entries:
                cols_truncated_flag: list[bool] = []
                row_count, max_column, sample_row_maps, needed = _xlsx_collect_sheet_preview(
                    archive,
                    sheet_path,
                    max_preview_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
                    truncated_out=cols_truncated_flag,
                )
                cols_truncated = bool(cols_truncated_flag)
                if row_count == 0 or not sample_row_maps:
                    continue
                shared = _xlsx_load_shared_strings(archive, needed)
                resolved_rows = _xlsx_resolve_preview_rows(sample_row_maps, shared, column_count=max_column)
                if not resolved_rows or not (headers := [str(cell).strip() for cell in resolved_rows[0]]):
                    continue
                data_rows = [list(row) for row in resolved_rows[1:]]
                section_markdown = _rows_to_markdown(sheet_name, headers, data_rows)
                if section_markdown:
                    sections.append(section_markdown)
                structured_sheets.append(
                    {
                        "sheetName": sheet_name,
                        "columns": headers,
                        "rows": data_rows,
                        "headers": headers,
                        "rowCount": max(0, row_count - 1),
                        "columnCount": min(MAX_PREVIEW_COLUMNS, max(max_column, len(headers))),
                        "sampleRows": data_rows,
                        "truncated": cols_truncated or row_count - 1 > len(data_rows),
                    }
                )
    except Exception as exc:
        logger.debug("XLSX zip summary failed for %s: %s", file_path, exc)
        return None, {}
    if not sections or not structured_sheets:
        return None, {}
    first = structured_sheets[0]
    return "\n\n".join(sections), {
        "kind": "table",
        "format": "xlsx",
        "fileName": path.name,
        "sheetName": first["sheetName"],
        "sheetNames": [sheet["sheetName"] for sheet in structured_sheets],
        "sheetCount": len(sheet_entries),
        "columns": first["columns"],
        "rows": first["rows"],
        "headers": first["headers"],
        "rowCount": first["rowCount"],
        "columnCount": first["columnCount"],
        "sampleRows": first["sampleRows"],
        "truncated": any(sheet["truncated"] for sheet in structured_sheets),
    }

def _xlsx_all_sheets(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    try:
        workbook_root = ET.fromstring(
            read_zip_member_bounded(
                archive, "xl/workbook.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
        )
        rels_root = ET.fromstring(
            read_zip_member_bounded(
                archive, "xl/_rels/workbook.xml.rels", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
        )
    except Exception:
        return []
    rel_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    rels = {
        str(rel.attrib.get("Id") or ""): str(rel.attrib.get("Target") or "")
        for rel in rels_root.findall("{http://schemas.openxmlformats.org/package/2006/relationships}Relationship")
        if str(rel.attrib.get("Id") or "") and str(rel.attrib.get("Target") or "")
        and str(rel.attrib.get("TargetMode") or "").lower() != "external"
    }
    sheets = workbook_root.findall(
        "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheets/{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet"
    )
    entries: list[tuple[str, str]] = []
    for sheet in sheets:
        rel_id = str(sheet.attrib.get(f"{rel_ns}id") or "")
        target = rels.get(rel_id, "")
        if rel_id and target:
            sheet_name = str(sheet.attrib.get("name") or f"Sheet{len(entries) + 1}")
            cleaned = target.lstrip("/")
            norm = posixpath.normpath(cleaned if cleaned.startswith("xl/") else posixpath.join("xl", cleaned))
            entries.append((sheet_name, norm))
    return entries

def _xlsx_collect_sheet_preview(
    archive: zipfile.ZipFile,
    sheet_path: str,
    *,
    max_preview_rows: int,
    truncated_out: list[bool] | None = None,
) -> tuple[int, int, list[dict[int, tuple[str, str | int]]], set[int]]:
    sample_row_maps: list[dict[int, tuple[str, str | int]]] = []
    needed_shared: set[int] = set()
    row_count = 0
    max_column = 0
    sample_limit = max_preview_rows + 1
    scan_limit = sample_limit + 1
    try:
        with archive.open(sheet_path) as raw_handle:
            bounded_handle = _BoundedBinaryStream(
                raw_handle, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
            for _event, elem in ET.iterparse(bounded_handle, events=("end",)):
                if _xml_local_name(elem.tag) != "row":
                    continue
                row_count += 1
                row_map: dict[int, tuple[str, str | int]] = {}
                for cell in elem:
                    if _xml_local_name(cell.tag) != "c":
                        continue
                    column_index = _xlsx_column_index(str(cell.attrib.get("r") or ""))
                    if column_index <= 0:
                        continue
                    if column_index > MAX_PREVIEW_COLUMNS:
                        if truncated_out is not None and not truncated_out:
                            truncated_out.append(True)
                        continue
                    max_column = max(max_column, column_index)
                    kind, value = _xlsx_cell_value(cell)
                    if kind == "shared_index":
                        row_map[column_index] = ("shared", value)
                        needed_shared.add(int(value))
                    else:
                        row_map[column_index] = ("text", str(value))
                if row_count <= sample_limit:
                    sample_row_maps.append(row_map)
                if row_count >= scan_limit:
                    break
                elem.clear()
    except Exception as exc:
        logger.debug("Sheet preview parse failed for %s: %s", sheet_path, exc)
        return 0, 0, [], set()
    return row_count, max_column, sample_row_maps, needed_shared

def _xlsx_load_shared_strings(archive: zipfile.ZipFile, needed_indices: set[int]) -> dict[int, str]:
    if not needed_indices:
        return {}
    try:
        with archive.open("xl/sharedStrings.xml") as raw_handle:
            bounded_handle = _BoundedBinaryStream(
                raw_handle, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
            result: dict[int, str] = {}
            current_index = -1
            for _event, elem in ET.iterparse(bounded_handle, events=("end",)):
                if _xml_local_name(elem.tag) != "si":
                    continue
                current_index += 1
                if current_index in needed_indices:
                    result[current_index] = "".join(elem.itertext())
                    if len(result) >= len(needed_indices):
                        break
                elem.clear()
            return result
    except Exception:
        return {}

def _xlsx_resolve_preview_rows(
    sample_row_maps: list[dict[int, tuple[str, str | int]]],
    shared_strings: dict[int, str],
    *,
    column_count: int,
) -> list[list[str]]:
    width = min(max(0, column_count), MAX_PREVIEW_COLUMNS)
    resolved: list[list[str]] = []
    for row_map in sample_row_maps:
        row = [""] * width
        for column_index, (kind, value) in row_map.items():
            pos = column_index - 1
            if 0 <= pos < width:
                row[pos] = shared_strings.get(int(value), "") if kind == "shared" else str(value)
        resolved.append(row)
    return resolved

def _xlsx_cell_value(cell: ET.Element) -> tuple[str, str | int]:
    cell_type = str(cell.attrib.get("t") or "")
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    if cell_type == "s":
        shared_text = cell.findtext(f"{ns}v") or "0"
        try:
            return "shared_index", int(shared_text)
        except ValueError:
            return "text", shared_text
    if cell_type == "inlineStr":
        inline = cell.find(f"{ns}is")
        return "text", "".join(inline.itertext()) if inline is not None else ""
    if cell_type == "b":
        return "text", "TRUE" if (cell.findtext(f"{ns}v") or "0").strip() == "1" else "FALSE"
    value = cell.findtext(f"{ns}v")
    return ("text", value) if value is not None else ("text", "".join(cell.itertext()))

def _xlsx_column_index(cell_ref: str) -> int:
    index = 0
    for character in cell_ref:
        if not character.isalpha():
            break
        code = ord(character.upper()) - ord("A") + 1
        if code < 1 or code > 26:
            return 0
        index = index * 26 + code
        if index > MAX_PREVIEW_COLUMNS:
            return MAX_PREVIEW_COLUMNS + 1
    return index
