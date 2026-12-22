"""Tests for multimodal PDF reading, 4-protocol tool images, and screenshot context."""

from __future__ import annotations

import asyncio
import base64
import io
from pathlib import Path
from typing import Any, cast

import fitz
from PIL import Image

from app.features.browser_bridge.pdf_context import enrich_browser_pdf_page_context
from app.features.workspace.pdf_visual import (
    maybe_attach_current_pdf_page_image,
    prompt_requests_visual_inspection,
    render_pdf_page_image,
)
from app.features.workspace.universal_file_reader import read_pdf_pages_readonly
from app.llm.agent_binding_codecs import (
    _format_gemini_payload,
    _format_openai_messages,
    _format_openai_responses_input,
    _split_anthropic_messages,
)
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.harness import split_tool_result_channels
from app.llm.tool_handlers.registry_core import ToolContext, ToolDefinition, ToolRegistry
from app.llm.tool_handlers.workspace_file_reader import _handle_read_workspace_file


class _FakeVisionProvider:
    def __init__(self, enabled: bool) -> None:
        self._enabled = enabled

    def describe_attachment_delivery(self, *, attachments: Any = None, **_kw: Any) -> dict[str, Any]:
        return {
            "attachments_present": bool(attachments),
            "attachments_delivered_to_model": self._enabled and bool(attachments),
        }


class _FakeRuntime:
    def __init__(self, project_root: Path, library_root: Path, *, vision: bool = True) -> None:
        self._project_root = project_root
        self._library_root = library_root
        self.provider_service = _FakeVisionProvider(vision)
        self.settings = None
        self.repository = None
        self.resource_service = None
        self.sandbox_service = _FakeSandbox(library_root)

    def resolve_workspace_path(self, _workspace_id: str) -> Path:
        return self._project_root

    def workspace_provider_service(self, _workspace_id: str) -> _FakeVisionProvider:
        return self.provider_service


class _FakeSandbox:
    def __init__(self, root: Path) -> None:
        self._root = root

    def ensure_operation_root(self, _workspace_id: str) -> Path:
        return self._root


def _make_text_pdf(path: Path, pages: list[str]) -> None:
    doc = fitz.open()
    try:
        for text in pages:
            page = doc.new_page(width=400, height=500)
            page.insert_text((40, 80), text, fontsize=14)
        doc.save(str(path))
    finally:
        doc.close()


def _make_scanned_pdf(path: Path, page_count: int = 2) -> None:
    """Create a pure image-only PDF with zero selectable text layer."""
    doc = fitz.open()
    try:
        for idx in range(page_count):
            img = Image.new("RGB", (600, 800), color=(250 - idx * 10, 250, 255))
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            page = doc.new_page(width=600, height=800)
            page.insert_image(page.rect, stream=buf.getvalue())
        doc.save(str(path))
    finally:
        doc.close()


def test_render_pdf_page_image_is_bounded_jpeg_and_readonly(tmp_path: Path) -> None:
    pdf = tmp_path / "diagram.pdf"
    _make_text_pdf(pdf, ["Figure 1 architecture", "Equation E=mc^2"])
    before = pdf.read_bytes()

    rendered = render_pdf_page_image(pdf, 2, max_edge=800, max_bytes=165_000)
    assert rendered is not None
    assert rendered["kind"] == "image"
    assert rendered["mime_type"] == "image/jpeg"
    assert rendered["page"] == 2
    assert rendered["byte_size"] <= 165_000
    assert base64.b64decode(rendered["data_base64"]).startswith(b"\xff\xd8")
    assert pdf.read_bytes() == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["diagram.pdf"]


def test_scanned_pdf_auto_vision_fallback_and_text_model_degradation(tmp_path: Path) -> None:
    scanned = tmp_path / "scan.pdf"
    _make_scanned_pdf(scanned, page_count=2)

    vision_res = read_pdf_pages_readonly(scanned, start_page=1, end_page=2, vision_available=True)
    assert vision_res["scanned_pdf"] is True
    assert vision_res["extracted_from"] == "pdf_vision_fallback"
    assert vision_res["visual_pages"] == [1, 2]
    assert len(vision_res["_llm_images"]) == 2
    assert all(img["mime_type"] == "image/jpeg" for img in vision_res["_llm_images"])

    text_only_res = read_pdf_pages_readonly(scanned, start_page=1, end_page=2, vision_available=False)
    assert "_llm_images" not in text_only_res
    assert text_only_res.get("detail")


def test_project_read_render_images_and_harness_strips_llm_images(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    lib = tmp_path / "lib"
    proj.mkdir()
    lib.mkdir()
    pdf = proj / "paper.pdf"
    _make_text_pdf(pdf, ["Page 1 intro", "Page 2 figure caption"])
    runtime = _FakeRuntime(proj, lib, vision=True)
    ctx = ToolContext(
        workspace_id="ws-v",
        session_id="sess-v",
        runtime=cast(Any, runtime),
        extra={"workspace_root": str(proj), "vision_enabled": True},
    )

    raw = asyncio.run(_handle_read_workspace_file(ctx, {"path": "paper.pdf", "page": 2, "render_images": True}))
    assert raw["ok"] is True
    assert "Page 2 figure caption" in raw["content"]
    assert raw["visual_pages"] == [2]
    assert len(raw["_llm_images"]) == 1

    llm_content, ui_details = split_tool_result_channels("project_read", raw)
    assert "_llm_images" not in llm_content
    assert "_llm_images" not in ui_details
    assert ui_details["visual_pages"] == [2]

    ctx_no_vision = ToolContext(
        workspace_id="ws-v",
        session_id="sess-v",
        runtime=cast(Any, runtime),
        extra={"workspace_root": str(proj), "vision_enabled": False},
    )
    degraded = asyncio.run(_handle_read_workspace_file(ctx_no_vision, {"path": "paper.pdf", "page": 2, "render_images": True}))
    assert degraded.get("vision_unavailable") is True
    assert "_llm_images" not in degraded


def test_all_four_protocol_codecs_encode_active_tool_images_only() -> None:
    tiny_png = base64.b64encode(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
    ).decode("ascii")
    img_rec = {"kind": "image", "mime_type": "image/png", "data_base64": tiny_png, "name": "paper.pdf (p.2)"}
    old_img = {"kind": "image", "mime_type": "image/png", "data_base64": tiny_png, "name": "old.pdf (p.1)"}
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": "STATIC_PREFIX"},
        {"role": "user", "content": "Explain the diagram."},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "project_read", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "name": "project_read", "content": "old text", "_tool_images": [old_img]},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c2", "function": {"name": "project_read", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c2", "name": "project_read", "content": "new text", "_tool_images": [img_rec]},
    ]

    # OpenAI Chat
    oai = _format_openai_messages(messages, vision_enabled=True)
    assert oai[0]["content"] == "STATIC_PREFIX"
    oai_img_msgs = [m for m in oai if isinstance(m.get("content"), list) and any(p.get("type") == "image_url" for p in m["content"])]
    assert len(oai_img_msgs) == 1
    assert "paper.pdf (p.2)" in oai_img_msgs[0]["content"][0]["text"]
    assert _format_openai_messages(messages, vision_enabled=False) == [
        m for m in _format_openai_messages(messages, vision_enabled=False) if not isinstance(m.get("content"), list)
    ]

    # OpenAI Responses
    instr, inp = _format_openai_responses_input(messages, vision_enabled=True)
    assert instr == "STATIC_PREFIX"
    resp_img_msgs = [m for m in inp if isinstance(m.get("content"), list) and any(p.get("type") == "input_image" for p in m["content"])]
    assert len(resp_img_msgs) == 1
    assert "paper.pdf (p.2)" in resp_img_msgs[0]["content"][0]["text"]

    # Gemini
    gem = _format_gemini_payload(messages, None, vision_enabled=True)
    assert gem["systemInstruction"]["parts"][0]["text"] == "STATIC_PREFIX"
    gem_img_msgs = [c for c in gem["contents"] if any("inlineData" in p for p in c.get("parts", []))]
    assert len(gem_img_msgs) == 1

    # Anthropic embeds inside latest tool_result directly
    sys_text, anth = _split_anthropic_messages(messages, attachments=None, vision_enabled=True)
    assert sys_text == "STATIC_PREFIX"
    tool_blocks = [b for m in anth for b in m["content"] if isinstance(b, dict) and b.get("type") == "tool_result"]
    assert isinstance(tool_blocks[0]["content"], str)
    assert isinstance(tool_blocks[1]["content"], list)
    assert any(p.get("type") == "image" for p in tool_blocks[1]["content"])


def test_agent_loop_passes_tool_images_into_next_step_history() -> None:
    tiny_jpeg = base64.b64encode(b"\xff\xd8\xff\xe0test").decode("ascii")
    captured_step2_messages: list[dict[str, Any]] = []
    calls = 0

    async def _handler(_ctx: ToolContext, _args: dict[str, Any]) -> dict[str, Any]:
        return {
            "ok": True,
            "content": "caption text",
            "_llm_images": [{"kind": "image", "mime_type": "image/jpeg", "data_base64": tiny_jpeg, "name": "fig.pdf (p.3)"}],
        }

    async def _provider_call(msgs: list[dict[str, Any]], _tools: Any) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            return {"content": "", "tool_calls": [{"id": "call-1", "name": "project_read", "arguments": {"action": "read"}}]}
        captured_step2_messages.extend(msgs)
        return {"content": "I can see the figure.", "tool_calls": []}

    registry = ToolRegistry()
    registry.register(ToolDefinition(name="project_read", description="read", parameters={"type": "object", "properties": {}}, handler=_handler))
    loop = CoachAgentLoop(
        provider=AgentProvider(protocol="openai_chat_completions", call=_provider_call),
        registry=registry,
        context=ToolContext(runtime=None, workspace_id="ws", session_id="s"),
        max_steps=3,
    )
    result = asyncio.run(loop.run([{"role": "system", "content": "SYS"}, {"role": "user", "content": "look"}]))
    assert result.final_content == "I can see the figure."
    tool_msgs = [m for m in captured_step2_messages if m.get("role") == "tool"]
    assert len(tool_msgs) == 1
    assert "_tool_images" in tool_msgs[0]
    assert "_llm_images" not in tool_msgs[0]["content"]


def test_current_pdf_and_browser_pdf_auto_attach_respect_confinement(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    lib = tmp_path / "lib"
    outside = tmp_path / "outside"
    proj.mkdir()
    lib.mkdir()
    outside.mkdir()
    inside_pdf = proj / "slides.pdf"
    outside_pdf = outside / "secret.pdf"
    _make_text_pdf(inside_pdf, ["Slide one text", "Slide two chart"])
    _make_text_pdf(outside_pdf, ["Outside secret"])

    assert prompt_requests_visual_inspection("请讲解这张架构图") is True
    assert prompt_requests_visual_inspection("explain figure 2") is True

    rt_vision = _FakeRuntime(proj, lib, vision=True)
    attached = maybe_attach_current_pdf_page_image(
        {"path": str(inside_pdf), "cursor_line": 2},
        message="请看这一页的图",
        runtime=rt_vision,
        workspace_id="ws-p",
        existing_attachments=[],
        vision_enabled=True,
    )
    assert len(attached) == 1
    assert attached[0]["mime_type"] == "image/jpeg"

    refused = maybe_attach_current_pdf_page_image(
        {"path": str(outside_pdf), "cursor_line": 1},
        message="请看这一页的图",
        runtime=rt_vision,
        workspace_id="ws-p",
        existing_attachments=[],
        vision_enabled=True,
    )
    assert refused == []

    # Browser context attaches <=165KB page JPEG when confined and vision available.
    sanitized: dict[str, Any] = {}
    enrich_browser_pdf_page_context(
        sanitized,
        raw_body={
            "message": "explain the figure on page 2",
            "page_context": {"url": f"{inside_pdf.as_uri()}#page=2", "title": "slides.pdf"},
        },
        workspace_id="ws-p",
        runtime=rt_vision,
    )
    assert "Visual page 2 attached" in sanitized.get("browser_page_context", "")
    assert len(sanitized.get("attachments", [])) == 1
    assert sanitized["attachments"][0]["byte_size"] <= 165_000

    # Outside file:// remains refused with no image attached.
    sanitized_out: dict[str, Any] = {}
    enrich_browser_pdf_page_context(
        sanitized_out,
        raw_body={
            "message": "explain page 1",
            "page_context": {"url": f"{outside_pdf.as_uri()}#page=1", "title": "secret.pdf"},
        },
        workspace_id="ws-p",
        runtime=rt_vision,
    )
    assert not sanitized_out.get("attachments")
    assert "Outside secret" not in sanitized_out.get("browser_page_context", "")
