"""Regression tests for multimodal token estimation, 4-protocol codecs, and vision fallbacks."""

from __future__ import annotations

import asyncio
import base64
import io
from pathlib import Path
from typing import Any, cast

import fitz
import pytest
from PIL import Image

from app.api.domains.stream_ops import build_conversation_history
from app.core.model_domains.memory_and_coach import ChatMessage, CurrentFilePayload
from app.features.browser_bridge.pdf_context import enrich_browser_pdf_page_context
from app.features.workspace.pdf_visual import (
    maybe_attach_current_pdf_page_image,
    provider_vision_available,
)
from app.features.workspace.universal_file_reader import read_universal_file
from app.llm import tool_vision
from app.llm.agent_binding_codecs import (
    _format_gemini_payload,
    _format_openai_messages,
    _format_openai_responses_input,
    _split_anthropic_messages,
)
from app.llm.harness import append_steering_messages, find_cut_point
from app.llm.provider.coaching_reply import build_agent_provider_for_service
from app.llm.provider.context_budget import (
    available_output_token_budget,
    compact_messages_for_context_budget,
    prepare_context_budget,
)
from app.llm.provider.errors import ContextBudgetExhaustedError
from app.llm.tool_handlers.organization_and_sandbox import _handle_read_sandbox_file
from app.llm.tool_handlers.registry_core import ToolContext, _snapshot_file_record
from app.llm.tool_handlers.workspace_file_reader import _handle_read_workspace_file
from app.platform.llm_client import IMAGE_TOKEN_ESTIMATE, estimate_messages_tokens

_TINY_PNG_B64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
).decode("ascii")


class _FakeVisionProvider:
    def __init__(self, *, agent_vision: bool = True, plain_vision: bool = False) -> None:
        self._agent_vision, self._plain_vision = agent_vision, plain_vision

    def describe_attachment_delivery(self, *, attachments: Any = None, use_agent_loop: bool = True, **_kw: Any) -> dict[str, Any]:
        enabled = self._agent_vision if use_agent_loop else self._plain_vision
        return {"attachments_present": bool(attachments), "attachments_delivered_to_model": enabled and bool(attachments)}


class _FakeSandbox:
    def __init__(self, root: Path) -> None:
        self._root, self.preview_called = root, False

    def ensure_operation_root(self, _ws: str) -> Path:
        return self._root

    def preview(self, _ws: str, _req: Any) -> Any:
        self.preview_called = True
        raise AssertionError("preview should be skipped for direct visual files")


class _FakeRuntime:
    def __init__(self, proj: Path, lib: Path, *, agent_vision: bool = True, plain_vision: bool = False) -> None:
        self._proj = proj
        self.provider_service = _FakeVisionProvider(agent_vision=agent_vision, plain_vision=plain_vision)
        self.sandbox_service = _FakeSandbox(lib)
        self.settings = self.repository = self.resource_service = None

    def resolve_workspace_path(self, _ws: str) -> Path:
        return self._proj

    def workspace_provider_service(self, _ws: str) -> _FakeVisionProvider:
        return self.provider_service


def _make_pdf_bytes(pages: list[str]) -> bytes:
    doc = fitz.open()
    try:
        for text in pages:
            page = doc.new_page(width=400, height=500)
            if text:
                page.insert_text((40, 80), text, fontsize=14)
        return bytes(doc.tobytes())
    finally:
        doc.close()


def _make_scanned_pdf(path: Path) -> None:
    doc = fitz.open()
    try:
        buf = io.BytesIO()
        Image.new("RGB", (400, 500), color=(240, 245, 255)).save(buf, format="PNG")
        page = doc.new_page(width=400, height=500)
        page.insert_image(page.rect, stream=buf.getvalue())
        doc.save(str(path))
    finally:
        doc.close()


def test_token_estimation_strips_base64_and_charges_image_budget() -> None:
    huge_b64 = "A" * 400_000
    tool_msgs = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "look"},
        {"role": "tool", "tool_call_id": "c1", "content": "page text", "_tool_images": [{"kind": "image", "mime_type": "image/jpeg", "data_base64": huge_b64}]},
        {"role": "tool", "tool_call_id": "c2", "content": "inline", "_llm_images": [{"kind": "image", "mime_type": "image/png", "data_base64": huge_b64}]},
    ]
    assert IMAGE_TOKEN_ESTIMATE == 1200
    assert 2400 < estimate_messages_tokens(tool_msgs) < 3000

    inline_blocks = [
        {"role": "user", "content": [{"type": "text", "text": "hi"}, {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{huge_b64}"}}]},
        {"role": "user", "content": [{"type": "input_image", "image_url": f"data:image/png;base64,{huge_b64}"}]},
        {"role": "user", "parts": [{"inlineData": {"mimeType": "image/jpeg", "data": huge_b64}}]},
        {"role": "user", "content": [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": huge_b64}}]},
    ]
    assert 4800 < estimate_messages_tokens(inline_blocks) < 5500

    conv = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "q1"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "read", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "ok", "_tool_images": [{"data_base64": huge_b64}, {"data_base64": huge_b64}]},
    ]
    assert find_cut_point(conv, keep_recent_tokens=4000) == 1


def test_context_budget_counts_attachments_and_prevents_orphan_tool() -> None:
    atts = [
        {"kind": "image", "mime_type": "image/jpeg", "data_base64": _TINY_PNG_B64},
        {"kind": "image", "mime_type": "image/png", "data_base64": _TINY_PNG_B64},
        {"kind": "file", "mime_type": "text/plain", "name": "notes.txt"},
    ]
    msgs = [{"role": "user", "content": "Explain these"}]
    no_att = available_output_token_budget(msgs, desired_output_tokens=1024, context_window_tokens=10_000)
    with_att = available_output_token_budget(msgs, desired_output_tokens=1024, context_window_tokens=10_000, attachments=atts)
    assert no_att - with_att == 2 * IMAGE_TOKEN_ESTIMATE

    class _Cfg:
        context_window_tokens = 2500
        max_output_tokens = 512
        protocol = "openai_chat_completions"
        model = "gpt-test"
        request_defaults: dict[str, Any] = {}
        model_token_limits: dict[str, Any] = {}

    seen_atts: list[Any] = []

    class _Svc:
        _config = _Cfg()
        _agent_context_budget_states: dict[int, Any] = {}

        def recommended_generation_max_tokens(self, value: int, provider: Any = None) -> int:
            return value

        def _effective_output_token_budget(self, _messages: Any, **kw: Any) -> int:
            seen_atts.append(kw.get("attachments"))
            return 256

        def _prepare_context_budget(self, messages: Any, **kw: Any) -> tuple[Any, int]:
            seen_atts.append(kw.get("attachments"))
            return messages, 256

    with pytest.raises(ContextBudgetExhaustedError):
        prepare_context_budget(_Svc(), msgs, requested_max_tokens=512, attachments=atts)

    with pytest.MonkeyPatch.context() as mp:
        class _DummyProv:
            last_failure = None
            call_stream = None

            async def call(self, _m: Any, _t: Any) -> dict[str, Any]:
                return {"content": "ok", "tool_calls": []}

        class _DummyBinding:
            _max_tokens = 256

        mp.setattr("app.llm.agent_binding.build_agent_provider_for", lambda *_a, **_kw: (_DummyProv(), _DummyBinding()))
        prov, _binding = build_agent_provider_for_service(_Svc(), attachments=atts, messages=msgs)
        asyncio.run(cast(Any, prov.call(msgs, None)))
    assert seen_atts == [atts, atts]

    tool_heavy = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "u " * 400},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "read", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "content": "t1 " * 200},
        {"role": "tool", "tool_call_id": "c2", "content": "t2 " * 200},
    ]
    compacted = compact_messages_for_context_budget(tool_heavy, desired_output_tokens=512, minimum_output_tokens=128, context_window_tokens=700)
    non_sys = [m for m in compacted if m.get("role") not in {"system", "developer"}]
    assert not (non_sys and non_sys[0].get("role") == "tool")

    orphan = [{"role": "system", "content": "SYS"}, {"role": "tool", "tool_call_id": "c0", "content": "o " * 1000}, {"role": "user", "content": "hi"}]
    compacted_orphan = compact_messages_for_context_budget(orphan, desired_output_tokens=512, minimum_output_tokens=128, context_window_tokens=700)
    assert [m["role"] for m in compacted_orphan] == ["system", "user"]


def test_remote_snapshot_binary_pdf_and_image_project_read(tmp_path: Path) -> None:
    pdf_bytes = _make_pdf_bytes(["Remote page one", "Remote page two secret needle"])
    pdf_b64 = base64.b64encode(pdf_bytes).decode("ascii")
    snapshot = {
        "contents": {
            "docs/remote.pdf": {"content": pdf_b64, "content_encoding": "base64", "byte_length": len(pdf_bytes)},
            "docs/alt.pdf": {"content_base64": pdf_b64, "contentEncoding": "base64"},
            "docs/bad.pdf": {"content": "!!!not-base64!!!", "content_encoding": "base64"},
            "docs/huge.pdf": {"content": "A" * ((25 * 1024 * 1024 // 3) * 4 + 100), "content_encoding": "base64"},
        }
    }
    ctx = ToolContext(workspace_id="ws-r", session_id="s-r", runtime=None, extra={"workspace_file_snapshot": snapshot, "vision_enabled": True})
    rec = _snapshot_file_record(ctx, "docs/alt.pdf")
    assert rec is not None and rec["content_encoding"] == "base64" and rec["content_base64"] == pdf_b64
    rec_pdf = _snapshot_file_record(ctx, "docs/remote.pdf")
    assert rec_pdf is not None and rec_pdf["byte_length"] == len(pdf_bytes)

    res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "docs/remote.pdf", "page": 2}))
    assert res["ok"] is True and res["source"] == "workspace_snapshot" and "secret needle" in res["content"] and res["page_count"] == 2
    res_alt = asyncio.run(_handle_read_workspace_file(ctx, {"path": "docs/alt.pdf", "page": 1}))
    assert res_alt["ok"] is True and "Remote page one" in res_alt["content"]
    assert asyncio.run(_handle_read_workspace_file(ctx, {"path": "docs/bad.pdf"}))["error"] == "invalid_snapshot_encoding"
    assert asyncio.run(_handle_read_workspace_file(ctx, {"path": "docs/huge.pdf"}))["error"] == "snapshot_too_large"
    assert list(tmp_path.iterdir()) == []


def test_current_pdf_page_resolution_selection_and_browser_analyze_mode(tmp_path: Path) -> None:
    proj, lib = tmp_path / "proj", tmp_path / "lib"
    proj.mkdir()
    lib.mkdir()
    text_pdf = proj / "notes.pdf"
    text_pdf.write_bytes(_make_pdf_bytes(["First page words", "Second page words"]))
    scan_pdf = proj / "scan.pdf"
    _make_scanned_pdf(scan_pdf)

    payload = CurrentFilePayload(path="notes.pdf", language_id="pdf", content="", page_number=2, cursor_line=1)
    assert payload.page_number == 2 and payload.cursor_line == 1

    rt = _FakeRuntime(proj, lib, agent_vision=True, plain_vision=False)
    assert provider_vision_available(rt, "ws", use_agent_loop=True) is True
    assert provider_vision_available(rt, "ws", use_agent_loop=False) is False

    assert maybe_attach_current_pdf_page_image({"path": str(text_pdf), "page_number": 2}, message="hello summarize", runtime=rt, workspace_id="ws", existing_attachments=[], vision_enabled=True) == []
    att = maybe_attach_current_pdf_page_image({"path": str(text_pdf), "content_excerpt": "Viewing page=2"}, message="explain the diagram", runtime=rt, workspace_id="ws", existing_attachments=[], vision_enabled=True)
    assert len(att) == 1 and att[0]["page"] == 2
    assert maybe_attach_current_pdf_page_image({"path": str(scan_pdf), "selection_text": "ocr snippet"}, message="thanks", runtime=rt, workspace_id="ws", existing_attachments=[], vision_enabled=True) == []
    assert len(maybe_attach_current_pdf_page_image({"path": str(scan_pdf)}, message="what is this", runtime=rt, workspace_id="ws", existing_attachments=[], vision_enabled=True)) == 1

    sanitized: dict[str, Any] = {"resource_composer_intent": {"mode": "analyze", "resource_ids": ["r1"]}}
    enrich_browser_pdf_page_context(sanitized, raw_body={"message": "explain figure on page 2", "page_context": {"url": f"{text_pdf.as_uri()}#page=2"}}, workspace_id="ws", runtime=rt)
    assert not sanitized.get("attachments") and "Visual page 2 attached" not in sanitized.get("browser_page_context", "")


def test_gemini_alternation_stale_images_steering_library_and_history(tmp_path: Path) -> None:
    for removed in ("openai_responses_tool_image_followup", "gemini_tool_image_followup", "flush_pending_tool_images"):
        assert not hasattr(tool_vision, removed)

    img = {"kind": "image", "mime_type": "image/png", "data_base64": _TINY_PNG_B64, "name": "fig.png"}
    user_att = [{"kind": "image", "mime_type": "image/png", "data_base64": _TINY_PNG_B64, "name": "user.png"}]

    stale_msgs = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "check"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "r", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "name": "r", "content": "old", "_tool_images": [img]},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c2", "function": {"name": "r", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c2", "name": "r", "content": "new text only"},
    ]
    assert tool_vision.collect_active_tool_images(stale_msgs) == {}

    gem_msgs: list[dict[str, Any]] = [
        {"role": "system", "content": "SYS"},
        {"role": "user", "content": "orig question"},
        {"role": "control", "content": "control note"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "c1", "function": {"name": "r", "arguments": "{}"}}]},
        {"role": "tool", "tool_call_id": "c1", "name": "r", "content": "ok", "_tool_images": [img]},
        {"role": "control", "content": "post tool ctrl"},
    ]
    assert append_steering_messages(gem_msgs, ["steer now"]) == 1 and gem_msgs[-1]["_steering"] is True
    gem_msgs.append({"role": "user", "_truncation_continuation": True, "content": "continue"})

    gem = _format_gemini_payload(gem_msgs, None, attachments=user_att, vision_enabled=True)
    roles = [c["role"] for c in gem["contents"]]
    assert all((a == "model") != (b == "model") for a, b in zip(roles, roles[1:], strict=False))
    assert sum(1 for p in gem["contents"][0]["parts"] if "inlineData" in p) == 1
    assert any("inlineData" in p for p in gem["contents"][-1]["parts"])
    assert any("functionResponse" in p for p in gem["contents"][-1]["parts"])

    oai = _format_openai_messages(gem_msgs, attachments=user_att, vision_enabled=True)
    assert isinstance(oai[1]["content"], list) and any(p.get("type") == "image_url" for p in oai[1]["content"])
    assert all(not (isinstance((c := m.get("content")), list) and c[0].get("text") == "steer now") for m in oai)
    _instr, resp = _format_openai_responses_input(gem_msgs, attachments=user_att, vision_enabled=True)
    assert isinstance(resp[0]["content"], list) and any(p.get("type") == "input_image" for p in resp[0]["content"])
    _sys, anth = _split_anthropic_messages(gem_msgs, attachments=user_att, vision_enabled=True)
    assert any(b.get("type") == "image" for b in anth[0]["content"])

    proj, lib = tmp_path / "p2", tmp_path / "l2"
    proj.mkdir()
    lib.mkdir()
    _make_scanned_pdf(lib / "scan.pdf")
    Image.effect_noise((1600, 1200), 40).convert("RGB").save(lib / "big.png", format="PNG")
    rt = _FakeRuntime(proj, lib)
    ctx_lib = ToolContext(workspace_id="ws-l", session_id="s-l", runtime=cast(Any, rt), extra={"vision_enabled": True})
    pdf_res = asyncio.run(_handle_read_sandbox_file(ctx_lib, {"path": "scan.pdf"}))
    img_res = asyncio.run(_handle_read_sandbox_file(ctx_lib, {"path": "big.png"}))
    assert rt.sandbox_service.preview_called is False
    assert pdf_res["ok"] is True and pdf_res.get("_llm_images")
    encoded = img_res["_llm_images"][0]
    assert img_res["ok"] is True and encoded["mime_type"] == "image/jpeg" and encoded["byte_size"] <= 260_000 and max(encoded["width"], encoded["height"]) <= 1280
    assert not read_universal_file(lib / "big.png", vision_available=False).get("_llm_images")

    history = build_conversation_history([
        ChatMessage(role="user", content="check this", metadata={"image_previews": [{"id": "i1", "name": "chart.png"}]}),
        ChatMessage(role="user", content="", metadata={"image_previews": [{"id": "i2"}]}),
    ])
    assert "[Attached image(s): chart.png]" in history[0]["content"]
    assert history[1]["content"] == "[Attached image(s): i2]"
