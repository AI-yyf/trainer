"""End-to-end tests for universal read-only project file reading and seamless browser PDF support."""

from __future__ import annotations

import asyncio
import base64
import io
import sqlite3
import sys
import zipfile
from pathlib import Path
from typing import Any, cast

import fitz
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings
from app.features.browser_bridge.pdf_context import enrich_browser_pdf_page_context
from app.llm.tool_handlers.organization_and_sandbox import _handle_read_sandbox_file
from app.llm.tool_handlers.registry_core import ToolContext
from app.llm.tool_handlers.workspace_file_reader import _handle_read_workspace_file
from app.llm.tool_handlers.workspace_files import _handle_list_workspace_files
from app.llm.tool_handlers.workspace_grep import _handle_grep_workspace_files
from app.llm.tool_primitives import _grep_library_root
from app.main import create_app


class _FakeSandboxService:
    def __init__(self, root: Path) -> None:
        self._root = root

    def ensure_operation_root(self, _workspace_id: str) -> Path:
        self._root.mkdir(parents=True, exist_ok=True)
        return self._root

    def preview(self, _workspace_id: str, request: Any) -> Any:
        from types import SimpleNamespace

        target = self._root / request.path
        return SimpleNamespace(
            path=str(target),
            relative_path=request.path,
            title=target.name,
            file_kind="document",
            rendered_from="extracted-text",
            content="preview body",
            is_binary=False,
            is_editable=False,
        )


class _FakeRuntime:
    def __init__(self, project_root: Path, library_root: Path) -> None:
        self._project_root = project_root
        self.sandbox_service = _FakeSandboxService(library_root)

    def resolve_workspace_path(self, _workspace_id: str) -> Path:
        return self._project_root


def _make_pdf(path: Path, pages: list[str]) -> None:
    doc = fitz.open()
    try:
        for text in pages:
            page = doc.new_page()
            page.insert_text((72, 72), text)
        doc.set_toc([[1, "Intro", 1], [1, "Details", min(2, len(pages))]])
        doc.save(str(path))
    finally:
        doc.close()


def _make_docx(path: Path, text: str) -> None:
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", xml)


def _make_pptx(path: Path, text: str) -> None:
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
        ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        f"<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("ppt/slides/slide1.xml", xml)


def _make_xlsx(path: Path, value: str) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<sheets><sheet name="Data" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            "</Relationships>",
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>{value}</t></is></c></row></sheetData></worksheet>',
        )


def _ctx(project_root: Path, library_root: Path) -> ToolContext:
    runtime = _FakeRuntime(project_root, library_root)
    return ToolContext(
        workspace_id="ws-universal",
        session_id="sess-universal",
        runtime=cast(Any, runtime),
        extra={"workspace_root": str(project_root)},
    )


def test_project_read_handles_pdf_pages_and_grep_without_writing(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    lib = tmp_path / "lib"
    proj.mkdir()
    lib.mkdir()
    pdf = proj / "paper.pdf"
    _make_pdf(pdf, ["Alpha page one overview", "Beta page two needle theorem", "Gamma page three summary"])
    before_bytes = pdf.read_bytes()
    ctx = _ctx(proj, lib)

    page2 = asyncio.run(_handle_read_workspace_file(ctx, {"path": "paper.pdf", "page": 2}))
    assert page2["ok"] is True
    assert page2["page_count"] == 3
    assert page2["start_page"] == 2 and page2["end_page"] == 2
    assert "needle theorem" in page2["content"]
    assert "Alpha page one" not in page2["content"]

    ranged = asyncio.run(_handle_read_workspace_file(ctx, {"path": "paper.pdf", "start_page": 1, "end_page": 2}))
    assert "Alpha page one" in ranged["content"]
    assert "Beta page two" in ranged["content"]
    assert "Gamma page three" not in ranged["content"]

    hits = asyncio.run(_handle_grep_workspace_files(ctx, {"query": "needle theorem"}))
    assert hits["ok"] is True
    assert any(h["path"] == "paper.pdf" and h.get("page") == 2 for h in hits["matches"])
    assert pdf.read_bytes() == before_bytes
    assert sorted(p.name for p in proj.iterdir()) == ["paper.pdf"]


def test_project_read_handles_office_archive_image_sqlite_and_non_utf8_text(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    lib = tmp_path / "lib"
    proj.mkdir()
    lib.mkdir()
    _make_docx(proj / "spec.docx", "DocxSpecMarker")
    _make_pptx(proj / "deck.pptx", "SlideDeckMarker")
    _make_xlsx(proj / "sheet.xlsx", "SpreadsheetCellMarker")
    with zipfile.ZipFile(proj / "bundle.zip", "w") as zf:
        zf.writestr("hello.txt", "ArchiveInnerMarker")
    img_buf = io.BytesIO()
    Image.new("RGB", (32, 24), color=(20, 40, 60)).save(img_buf, format="PNG")
    (proj / "diagram.png").write_bytes(img_buf.getvalue())
    db_path = proj / "sample.sqlite3"
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE learners (id INTEGER PRIMARY KEY, name TEXT)")
    conn.execute("INSERT INTO learners (name) VALUES ('Ada')")
    conn.commit()
    conn.close()
    (proj / "gbk_note.txt").write_bytes("中文GBK测试内容".encode("gb18030"))
    (proj / "utf16_note.txt").write_bytes("中文UTF16测试".encode("utf-16"))
    (proj / "dist").mkdir()
    (proj / "dist" / "out.js").write_text("console.log('dist-ok');\n", encoding="utf-8")
    (proj / ".git").mkdir()
    (proj / ".git" / "config").write_text("secret", encoding="utf-8")
    ctx = _ctx(proj, lib)

    assert "DocxSpecMarker" in asyncio.run(_handle_read_workspace_file(ctx, {"path": "spec.docx"}))["content"]
    assert "SlideDeckMarker" in asyncio.run(_handle_read_workspace_file(ctx, {"path": "deck.pptx"}))["content"]
    assert "SpreadsheetCellMarker" in asyncio.run(_handle_read_workspace_file(ctx, {"path": "sheet.xlsx"}))["content"]
    assert "hello.txt" in asyncio.run(_handle_read_workspace_file(ctx, {"path": "bundle.zip"}))["content"]
    img_res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "diagram.png"}))
    assert "32x24" in img_res["content"]

    db_res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "sample.sqlite3"}))
    assert "CREATE TABLE learners" in db_res["content"]
    assert "(1 rows)" in db_res["content"]
    assert not (proj / "sample.sqlite3-wal").exists()
    assert not (proj / "sample.sqlite3-shm").exists()

    gbk_res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "gbk_note.txt"}))
    assert gbk_res["is_binary"] is False
    assert "中文GBK测试内容" in gbk_res["content"]
    assert "\ufffd" not in gbk_res["content"]

    u16_res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "utf16_note.txt"}))
    assert u16_res["is_binary"] is False
    assert "中文UTF16测试" in u16_res["content"]

    dist_list = asyncio.run(_handle_list_workspace_files(ctx, {"directory": "dist"}))
    assert any(item["path"] == "dist/out.js" for item in dist_list["items"])
    inc_list = asyncio.run(_handle_list_workspace_files(ctx, {"include_ignored": True}))
    assert any(item["path"] == "dist/out.js" for item in inc_list["items"])
    assert not any(".git" in item["path"] for item in inc_list["items"])


def test_library_read_file_lines_and_grep_handle_pdf(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    lib = tmp_path / "lib"
    proj.mkdir()
    lib.mkdir()
    _make_pdf(lib / "notes.pdf", ["First lib page", "Second lib page targetphrase"])
    ctx = _ctx(proj, lib)

    res = asyncio.run(_handle_read_sandbox_file(ctx, {"path": "notes.pdf", "start_line": 1, "end_line": 10}))
    assert res["ok"] is True
    assert "%PDF-" not in res["content"]
    assert "First lib page" in res["content"]

    grep_res = _grep_library_root(lib, "targetphrase")
    assert grep_res["ok"] is True
    assert any(m["path"] == "notes.pdf" and m.get("page") == 2 for m in grep_res["matches"])


def test_browser_bearer_pdf_upload_inline_export_and_file_url_boundary(
    tmp_path: Path, monkeypatch
) -> None:
    data_dir = tmp_path / "data"
    proj = tmp_path / "project"
    outside = tmp_path / "outside"
    proj.mkdir()
    outside.mkdir()
    inside_pdf = proj / "chapter.pdf"
    outside_pdf = outside / "secret.pdf"
    _make_pdf(inside_pdf, ["Workspace chapter one", "Workspace chapter two uniqueval"])
    _make_pdf(outside_pdf, ["Secret outside pdf content"])

    host_token = "host-secret-token"
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)
    app = create_app(Settings(data_dir=data_dir, enable_network_fetch=False))
    with TestClient(app) as client:
        host_headers = {"x-trainer-token": host_token}
        started = client.post(
            "/v1/coach/sessions/action",
            headers=host_headers,
            json={
                "op": "start",
                "workspace_id": "ws-browser-pdf",
                "workspace_name": "PDF Study",
                "workspace_path": str(proj),
            },
        )
        assert started.status_code == 200, started.text
        sid = started.json()["session_id"]

        pair_code = "246810"
        issued = client.post(
            "/v1/browser-bridge/action",
            headers=host_headers,
            json={
                "op": "pair_code",
                "code": pair_code,
                "workspace_id": "ws-browser-pdf",
                "session_id": sid,
                "expires_in": 300,
            },
        )
        assert issued.status_code == 200, issued.text
        paired = client.post(
            "/v1/browser-bridge/pair",
            json={"code": pair_code},
        )
        assert paired.status_code == 200, paired.text
        bearer = {"authorization": f"Bearer {paired.json()['credential']}"}

        # Reject non-PDF base64 payload on Bearer lane.
        bad = client.post(
            "/v1/library/resources/upload",
            headers=bearer,
            json={
                "kind": "pdf",
                "name": "fake.pdf",
                "content": base64.b64encode(b"not a pdf").decode("ascii"),
                "content_encoding": "base64",
            },
        )
        assert bad.status_code == 422

        # Upload real PDF and verify inline export.
        pdf_b64 = base64.b64encode(inside_pdf.read_bytes()).decode("ascii")
        up = client.post(
            "/v1/library/resources/upload",
            headers=bearer,
            json={
                "kind": "pdf",
                "name": "chapter.pdf",
                "content": pdf_b64,
                "content_encoding": "base64",
            },
        )
        assert up.status_code == 200, up.text
        rid = up.json().get("resource_id") or up.json().get("id")
        assert rid

        exported = client.get(
            "/v1/library/resources/export",
            headers=bearer,
            params={"resource_id": rid, "format": "pdf", "disposition": "inline"},
        )
        assert exported.status_code == 200, exported.text
        assert exported.headers["content-type"].startswith("application/pdf")
        assert exported.headers.get("content-disposition", "").startswith("inline")
        assert exported.content.startswith(b"%PDF-")

        # Direct file:// enrichment allows workspace PDF and refuses outside PDF.
        runtime = app.state.runtime
        inside_payload: dict[str, Any] = {}
        enrich_browser_pdf_page_context(
            inside_payload,
            raw_body={"page_context": {"url": f"{inside_pdf.as_uri()}#page=2", "title": "chapter.pdf"}},
            workspace_id="ws-browser-pdf",
            runtime=runtime,
        )
        assert "uniqueval" in inside_payload.get("browser_page_context", "")

        outside_payload: dict[str, Any] = {}
        enrich_browser_pdf_page_context(
            outside_payload,
            raw_body={"page_context": {"url": outside_pdf.as_uri(), "title": "secret.pdf"}},
            workspace_id="ws-browser-pdf",
            runtime=runtime,
        )
        assert "Secret outside pdf content" not in outside_payload.get("browser_page_context", "")
        assert "outside the paired project and library folders" in outside_payload.get("browser_page_context", "")
