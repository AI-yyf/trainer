"""Batch 2 document-bomb and PyMuPDF worker-isolation regressions.

Split out of ``test_batch2_backend_reliability.py`` so that file stays inside its
recorded size ceiling after the library packages moved under ``app.features.library``.
"""

from __future__ import annotations

import io
import struct
import time
import zipfile
import zlib
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest

from app.features.library.resources import (
    canonical,
    ingest,
    library_downloads,
    pdf_parser,
    pdf_worker,
    preview,
)
from app.features.library.resources.models import IngestionRequest, ResourceKind

# ---------------------------------------------------------------------------
# Item 9: Document bombs (ODF, XLSX, zlib, ZIP, spoofed entry.file_size) &
# complete PyMuPDF process isolation in canonical.py
# ---------------------------------------------------------------------------


def _craft_zip_with_spoofed_file_size(entries: list[tuple[str, bytes, int]]) -> bytes:
    """Build a valid ZIP where local & central headers lie about uncompressed file_size."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data, _spoofed in entries:
            zf.writestr(name, data)
    raw = bytearray(buf.getvalue())
    # Patch uncompressed size (offset +22 in local header PK\x03\x04, +24 in central header PK\x01\x02)
    for name, _data, spoofed_size in entries:
        name_bytes = name.encode("utf-8")
        # Local file header
        pos = 0
        while True:
            idx = raw.find(b"PK\x03\x04", pos)
            if idx == -1:
                break
            fname_len = struct.unpack_from("<H", raw, idx + 26)[0]
            if raw[idx + 30 : idx + 30 + fname_len] == name_bytes:
                struct.pack_into("<I", raw, idx + 22, spoofed_size)
            pos = idx + 4
        # Central directory header
        pos = 0
        while True:
            idx = raw.find(b"PK\x01\x02", pos)
            if idx == -1:
                break
            fname_len = struct.unpack_from("<H", raw, idx + 28)[0]
            if raw[idx + 46 : idx + 46 + fname_len] == name_bytes:
                struct.pack_into("<I", raw, idx + 24, spoofed_size)
            pos = idx + 4
    return bytes(raw)


def test_item9_document_bombs_and_canonical_pymupdf_worker_isolation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 9A: ODF number-columns-repeated="999999999" bomb is strictly capped (no OOM)
    ods_path = tmp_path / "bomb.ods"
    ods_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
        'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
        'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">'
        "<office:body><office:spreadsheet>"
        '<table:table table:name="BombSheet">'
        '<table:table-row><table:table-cell table:number-columns-repeated="999999999">'
        "<text:p>boom</text:p></table:table-cell></table:table-row>"
        "</table:table></office:spreadsheet></office:body></office:document-content>"
    )
    with zipfile.ZipFile(ods_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("content.xml", ods_xml)
    t0 = time.monotonic()
    ods_md, ods_meta = preview._odf_preview_summary(str(ods_path))
    assert time.monotonic() - t0 < 2.0
    assert ods_md is not None
    assert ods_meta["columnCount"] <= preview.MAX_PREVIEW_COLUMNS
    assert ods_meta["truncated"] is True

    # 9B: XLSX r="ZZZZZZZ1" column bomb is strictly capped (no OOM)
    xlsx_path = tmp_path / "bomb.xlsx"
    with zipfile.ZipFile(xlsx_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="inlineStr"><is><t>Header</t></is></c>'
            '<c r="ZZZZZZZ1" t="inlineStr"><is><t>OOM</t></is></c></row>'
            '<row r="2"><c r="A2" t="inlineStr"><is><t>Val</t></is></c></row>'
            "</sheetData></worksheet>",
        )
    t0 = time.monotonic()
    xlsx_md, xlsx_meta = preview._xlsx_preview_summary(str(xlsx_path))
    assert time.monotonic() - t0 < 2.0
    assert xlsx_md is not None
    assert xlsx_meta["columnCount"] <= preview.MAX_PREVIEW_COLUMNS
    assert xlsx_meta["truncated"] is True

    # 9C: PDF zlib decompression bomb is bounded and does not OOM
    giant_compressed = zlib.compress(b"(hello) " * (4 * 1024 * 1024))  # ~32 MiB inflated
    fake_pdf = b"%PDF-1.4\nstream\n" + giant_compressed + b"\nendstream\n%%EOF"
    t0 = time.monotonic()
    texts = canonical.extract_pdf_stream_texts(fake_pdf)
    assert time.monotonic() - t0 < 2.0
    assert texts == []

    # 9D: Bounded ZIP member reader rejects inflated bomb in canonical / ingest
    epub_bomb = tmp_path / "bomb.epub"
    monkeypatch.setattr(canonical, "MAX_ZIP_MEMBER_BYTES", 4096)
    monkeypatch.setattr("app.features.library.resources.ingest_extract.MAX_ZIP_MEMBER_BYTES", 4096)
    with zipfile.ZipFile(epub_bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
        )
        zf.writestr(
            "content.opf",
            '<package xmlns="http://www.idpf.org/2007/opf">'
            '<manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>'
            '<spine><itemref idref="c1"/></spine></package>',
        )
        zf.writestr("ch1.xhtml", "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>" + ("A" * 50_000) + "</p></body></html>")
    epub_text, epub_warnings, _meta = ingest._extract_epub_text(
        IngestionRequest(source_uri=str(epub_bomb), kind=ResourceKind.EPUB)
    )
    assert epub_text == ""
    assert any("oversized" in w.lower() or "decompression" in w.lower() for w in epub_warnings)

    # 9E: library_downloads enforces actual streamed byte cap even when entry.file_size is spoofed!
    monkeypatch.setattr(library_downloads, "MAX_EXTRACTED_BYTES", 1024)
    spoofed_zip_bytes = _craft_zip_with_spoofed_file_size(
        [("repo-main/big.txt", b"B" * 32_768, 4)]
    )
    with zipfile.ZipFile(io.BytesIO(spoofed_zip_bytes)) as zf:
        assert zf.infolist()[0].file_size == 4
    with pytest.raises(library_downloads.DownloadError):
        library_downloads._extract_repository_archive(spoofed_zip_bytes, tmp_path / "out-repo")
    assert not (tmp_path / "out-repo").exists()

    # Also verify streaming overrun when entry.file_size lies (4 bytes) and open() streams 32 KiB
    class _LyingEntry:
        filename = "repo-main/bomb.bin"
        external_attr = 0
        file_size = 4

        def is_dir(self) -> bool:
            return False

    class _LyingArchive:
        def __init__(self, _buf: Any) -> None:
            self.bytes_read = 0

        def __enter__(self) -> "_LyingArchive":
            return self

        def __exit__(self, *_a: object) -> bool:
            return False

        def infolist(self) -> list[_LyingEntry]:
            return [_LyingEntry()]

        def open(self, _entry: Any) -> io.BytesIO:
            return io.BytesIO(b"Z" * 32_768)

    with patch.object(library_downloads.zipfile, "ZipFile", _LyingArchive):
        with pytest.raises(library_downloads.DownloadError):
            library_downloads._extract_repository_archive(b"dummy", tmp_path / "out-lying")
    assert not (tmp_path / "out-lying").exists()

    # 9F: canonical.py extracts PDF via isolated pdf_worker subprocess (zero in-process pymupdf)
    pdf_srcs = [Path(str(m.__file__)).read_text(encoding="utf-8") for m in (canonical, pdf_parser)]
    assert not any("pymupdf" in s for s in pdf_srcs)

    # Build a real PDF using the worker's export op, then run build_canonical_document on it
    _, pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {"html": "<html><body><h1>Worker Canonical PDF</h1><p>Isolated extraction works.</p></body></html>"},
    )
    real_pdf = tmp_path / "isolated.pdf"
    real_pdf.write_bytes(pdf_bytes)

    worker_called = False
    orig_call = pdf_parser.call_pdf_worker

    def _spy_worker(op: str, params: Any = None, **kwargs: Any) -> tuple[dict[str, Any], bytes]:
        nonlocal worker_called
        if op == "extract_canonical_pdf":
            worker_called = True
        return orig_call(op, params, **kwargs)

    monkeypatch.setattr(pdf_parser, "call_pdf_worker", _spy_worker)
    doc = canonical.build_canonical_document(real_pdf, resource_id="res-iso-pdf")
    assert worker_called is True
    assert "Worker Canonical PDF" in doc.body
    assert "Isolated extraction works." in doc.body

    # Also test embedded image + scanned PDF OCR fallback through the isolated worker!
    # 1x1 red PNG
    tiny_png_b64 = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )
    _, img_pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {
            "html": (
                "<html><body><p>Diagram caption</p>"
                f'<img src="data:image/png;base64,{tiny_png_b64}" width="40" height="40"/>'
                "</body></html>"
            )
        },
    )
    img_pdf = tmp_path / "with-image.pdf"
    img_pdf.write_bytes(img_pdf_bytes)
    img_doc = canonical.build_canonical_document(img_pdf, resource_id="res-img-pdf")
    assert "Diagram caption" in img_doc.body
    assert len(img_doc.assets) >= 1
    assert all(asset.data for asset in img_doc.assets)

    # Scanned PDF (image only, no text layer) exercises scanned_pages render + parent ocr_image_bytes
    _, scan_pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {
            "html": (
                "<html><body>"
                f'<img src="data:image/png;base64,{tiny_png_b64}" width="80" height="80"/>'
                "</body></html>"
            )
        },
    )
    scan_pdf = tmp_path / "scanned.pdf"
    scan_pdf.write_bytes(scan_pdf_bytes)
    ocr_calls: list[int] = []

    def _fake_ocr(data: bytes) -> Any:
        ocr_calls.append(len(data))
        return SimpleNamespace(text="OCR recovered heading", warnings=[])

    monkeypatch.setattr(pdf_parser, "ocr_image_bytes", _fake_ocr)
    scan_doc = canonical.build_canonical_document(scan_pdf, resource_id="res-scan-pdf")
    assert ocr_calls and ocr_calls[0] > 0
    assert "OCR recovered heading" in scan_doc.body
    assert any(asset.filename == "page-001.png" for asset in scan_doc.assets)
