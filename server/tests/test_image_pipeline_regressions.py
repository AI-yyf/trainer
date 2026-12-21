from __future__ import annotations

import asyncio
import base64
import io
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api.domains.common import attachment_delivery_line
from app.api.domains.turn_metadata import build_user_message_metadata
from app.api.router_support import _resolve_agent_loop_enabled
from app.api.runtime import TrainerRuntime
from app.core.models import (
    CapabilityFlags,
    MessageAttachment,
    ProviderConfig,
    ResourceComposerIntent,
    SessionMessageRequest,
    UserProfile,
)
from app.llm.image_generation import (
    _try_provider_photorealistic_image,
    generate_pedagogical_image,
    resolve_generated_images_in_text,
    sanitize_generated_svg,
)
from app.llm.provider_service import ProviderService
from app.llm.vision_challenge import (
    build_persisted_image_previews,
    normalize_image_mime_and_base64,
    openai_responses_input_image_parts,
)
from app.main import create_app


def _make_png_bytes(width: int, height: int, *, mode: str = "RGB", noisy: bool = False) -> bytes:
    if noisy:
        raw = bytearray(width * height * (4 if mode == "RGBA" else 3))
        val = 17
        for idx in range(len(raw)):
            val = (val * 1103515245 + 12345) & 0x7FFFFFFF
            raw[idx] = (val >> 16) & 0xFF
        img = Image.frombytes(mode, (width, height), bytes(raw))
    else:
        color: tuple[int, ...] = (32, 120, 210, 180) if mode == "RGBA" else (32, 120, 210)
        img = Image.new(mode, (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_jpeg_bytes(width: int = 32, height: int = 32) -> bytes:
    img = Image.new("RGB", (width, height), (200, 90, 40))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue()


def _sample_png_attachment(att_id: str = "img-1") -> MessageAttachment:
    raw = _make_png_bytes(16, 16)
    return MessageAttachment(
        id=att_id,
        kind="image",
        mimeType="image/png",
        dataBase64=base64.b64encode(raw).decode("ascii"),
        name="screenshot.png",
        byteSize=len(raw),
    )


def test_router_keeps_image_attachments_on_vision_path_for_vision_only_providers() -> None:
    cfg = ProviderConfig(
        name="vision-no-tools",
        baseUrl="https://relay.example.com/v1",
        apiKeyRef="trainer.vision_only",
        model="gpt-4o",
        capabilities=CapabilityFlags(
            chat=True,
            vision=True,
            visionOverride=True,
            tools=False,
            toolsOverride=False,
            streaming=True,
        ),
    )
    service = ProviderService(config=cfg, api_key="sk-test")
    img = _sample_png_attachment()

    analyze_req = SessionMessageRequest(
        message="请总结这张截图和资料的关系",
        activeView="resources",
        resourceComposerIntent=ResourceComposerIntent(mode="analyze", resourceIds=["res-1"]),
        attachments=[img],
        useAgentLoop=False,
    )
    assert _resolve_agent_loop_enabled(analyze_req, service, payload={"useAgentLoop": False}) is True

    closed_req = SessionMessageRequest(
        message="看看我的草稿纸推导",
        activeView="resources",
        attachments=[img],
    )
    assert _resolve_agent_loop_enabled(closed_req, service, payload={"closed_book_assessment": True}) is True

    file_req = SessionMessageRequest(
        message="分析这个文件",
        attachments=[MessageAttachment(kind="file", name="notes.md")],
    )
    assert _resolve_agent_loop_enabled(file_req, service) is False


def test_attachment_delivery_line_provides_chinese_explanations_for_all_reasons() -> None:
    for reason in (
        "agent_loop_disabled",
        "vision_not_available",
        "tools_not_available",
        "non_image_attachments_not_supported",
    ):
        delivery = {
            "attachments_present": True,
            "image_attachment_count": 1,
            "attachments_delivered_to_model": False,
            "attachments_delivery_reason": reason,
        }
        zh = attachment_delivery_line(delivery, response_language="zh-CN")
        en = attachment_delivery_line(delivery, response_language="en-US")
        assert zh is not None and len(zh) > 20, reason
        assert zh.count("。") >= 2, f"Chinese reason suffix missing for {reason}: {zh}"
        assert en is not None and "did not reach the model." in en


def test_persisted_image_previews_compact_large_valid_images_and_normalize_inputs() -> None:
    jpeg_b64 = base64.b64encode(_make_jpeg_bytes()).decode("ascii")
    mime, clean_b64 = normalize_image_mime_and_base64(
        "image/jpg",
        f"  data:image/jpg;base64,{jpeg_b64[:20]}\n{jpeg_b64[20:]} ",
    )
    assert mime == "image/jpeg"
    assert clean_b64 == jpeg_b64

    small_previews = build_persisted_image_previews(
        [
            {
                "id": "a1",
                "kind": "image",
                "mimeType": "image/jpg",
                "dataBase64": f"data:image/jpg;base64,{jpeg_b64}",
                "name": "photo.jpg",
            }
        ]
    )
    assert len(small_previews) == 1
    assert small_previews[0]["mime_type"] == "image/jpeg"
    assert small_previews[0]["data_url"].startswith("data:image/jpeg;base64,")
    assert "data:image/jpg" not in small_previews[0]["data_url"]

    large_rgba_png = _make_png_bytes(800, 720, mode="RGBA", noisy=True)
    large_b64 = base64.b64encode(large_rgba_png).decode("ascii")
    assert len(large_b64) > 2_800_000
    req = SessionMessageRequest(
        message="帮我看这张高清截图",
        attachments=[
            MessageAttachment(
                id="big-1",
                kind="image",
                mimeType="image/png",
                dataBase64=large_b64,
                name="retina.png",
                byteSize=len(large_rgba_png),
            )
        ],
    )
    meta = build_user_message_metadata(
        req,
        UserProfile(),
        {"attachments_present": True, "image_attachment_count": 1, "attachments_delivered_to_model": True},
    )
    previews = meta.get("image_previews")
    assert isinstance(previews, list) and len(previews) == 1
    data_url = previews[0]["data_url"]
    assert data_url.startswith("data:image/jpeg;base64,")
    thumb_b64 = data_url.split(",", 1)[1]
    assert len(thumb_b64) <= 280_000
    with Image.open(io.BytesIO(base64.b64decode(thumb_b64))) as decoded:
        assert decoded.width > 0 and decoded.height > 0

    bad_previews = build_persisted_image_previews(
        [{"id": "bad-1", "kind": "image", "mime_type": "image/png", "data_base64": "A" * 2_900_000}]
    )
    assert bad_previews == []


def test_openai_responses_input_image_parts_omits_empty_text() -> None:
    url = "data:image/png;base64,abc"
    with_text = openai_responses_input_image_parts(prompt="Read this", image_url=url)
    assert with_text[0]["content"] == [
        {"type": "input_text", "text": "Read this"},
        {"type": "input_image", "image_url": url},
    ]
    image_only = openai_responses_input_image_parts(prompt="", image_url=url)
    assert image_only[0]["content"] == [{"type": "input_image", "image_url": url}]


def test_svg_sanitization_markdown_escaping_and_library_filename(tmp_path: Path) -> None:
    dirty_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg">'
        '<style>@import url("https://evil.example/a.css");</style>'
        "<script>alert(1)</script>"
        '<animate attributeName="href" to="javascript:alert(1)"/>'
        '<set attributeName="onbegin" to="alert(1)"/>'
        '<a href=javascript:alert(2)><rect width="10" height="10" onload="evil()"/></a>'
        '<image xlink:href="https://tracker.example/pixel.png"/>'
        '<use href="data:image/svg+xml;base64,PHN2Zz4="/>'
        "</svg>"
    )
    clean = sanitize_generated_svg(dirty_svg)
    assert "<rect" in clean
    for forbidden in (
        "<script",
        "<animate",
        "<set",
        "onload=",
        "javascript:",
        "tracker.example",
        "@import",
        "data:image/svg+xml",
    ):
        assert forbidden not in clean.lower(), f"Leaked {forbidden} in {clean}"

    runtime = SimpleNamespace(
        generated_images={},
        repository=SimpleNamespace(database_path=tmp_path / "trainer.db"),
    )
    ctx = SimpleNamespace(runtime=runtime, workspace_id="ws-1", response_language="en-US", extra={})
    result = asyncio.run(
        generate_pedagogical_image(
            ctx,
            prompt="TCP 3-way handshake",
            title="TCP [SYN/ACK] Flow",
            style="diagram",
            save_to_library=False,
        )
    )
    assert result["ok"] is True
    assert "![TCP (SYN/ACK) Flow](trainer-image://" in result["markdown"]
    resolved = resolve_generated_images_in_text("Here is the chart:", runtime, [result["image_id"]])
    assert "![TCP (SYN/ACK) Flow](data:image/svg+xml;base64," in resolved


def test_photorealistic_image_sniffs_mime_and_retries_response_format(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    jpeg_bytes = _make_jpeg_bytes()
    jpeg_b64 = base64.b64encode(jpeg_bytes).decode("ascii")
    seen_payloads: list[dict[str, Any]] = []

    class FakeAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> FakeAsyncClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(
            self,
            url: str,
            *,
            headers: dict[str, str],
            json: dict[str, Any],
        ) -> httpx.Response:
            seen_payloads.append(dict(json))
            if "response_format" in json:
                return httpx.Response(400, json={"error": "unsupported response_format"})
            return httpx.Response(200, json={"data": [{"b64_json": jpeg_b64}]})

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)
    provider = SimpleNamespace(
        _config=SimpleNamespace(
            protocol="openai_compatible",
            base_url="https://api.openai.com/v1",
            image_model="dall-e-3",
            request_defaults={},
            ignore_system_proxy=False,
        ),
        _api_key="sk-test",
    )
    outcome = asyncio.run(
        _try_provider_photorealistic_image(provider, prompt="sunset bridge", size="1024x1024")
    )
    assert outcome is not None
    raw, mime = outcome
    assert raw == jpeg_bytes
    assert mime == "image/jpeg"
    assert len(seen_payloads) == 2
    assert seen_payloads[0].get("response_format") == "b64_json"
    assert "response_format" not in seen_payloads[1]


def test_session_turn_allows_image_review_without_current_file_and_resolves_trainer_images(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path))
    app = create_app()
    assert isinstance(app, FastAPI)
    runtime = app.state.runtime
    assert isinstance(runtime, TrainerRuntime)
    client = TestClient(app)

    session = runtime.ensure_session("sess-img-review", workspace_id="ws-img-review")

    # Plain code review without current_file and without images still rejects with 400.
    empty_resp = client.post(
        "/v1/coach/messages",
        json={"mode": "turn", "sessionId": session.session_id,
            "workspaceId": session.workspace_id,
            "intent": "review",
            "message": "请评审我的代码",},
    )
    assert empty_resp.status_code == 400

    generated = asyncio.run(
        generate_pedagogical_image(
            SimpleNamespace(runtime=runtime, workspace_id=session.workspace_id, response_language="zh-CN", extra={}),
            prompt="binary tree",
            title="Tree [BST]",
            save_to_library=False,
        )
    )
    image_id = generated["image_id"]

    async def fake_agentic_attempt(*args: Any, **kwargs: Any) -> tuple[str, dict[str, Any], dict[str, Any], bool]:
        coach_turn = kwargs["coach_turn"]
        return (
            f"你的草稿纸推导正确！\n\n![Tree (BST)](trainer-image://{image_id})",
            coach_turn,
            {"agentic": True, "attachments_present": True, "attachments_delivered_to_model": True},
            False,
        )

    cfg = ProviderConfig(
        name="vision-coach",
        baseUrl="https://relay.example.com/v1",
        apiKeyRef="trainer.test",
        model="gpt-4o",
        capabilities=CapabilityFlags(chat=True, vision=True, visionOverride=True, tools=True, streaming=True),
    )
    fake_service = ProviderService(config=cfg, api_key="sk-test")
    monkeypatch.setattr("app.api.domains.session_turn.build_coaching_service", lambda *_a, **_k: fake_service)
    monkeypatch.setattr("app.api.domains.session_turn.provider_is_live_usable", lambda *_a, **_k: True)
    monkeypatch.setattr("app.api.domains.session_turn.ensure_coach_provider_ready", lambda *_a, **_k: None)
    monkeypatch.setattr("app.api.domains.session_turn.ensure_agent_tools_ready", lambda *_a, **_k: None)
    monkeypatch.setattr("app.api.domains.session_turn.run_agentic_coach_attempt", fake_agentic_attempt)

    png_b64 = base64.b64encode(_make_png_bytes(16, 16)).decode("ascii")
    img_resp = client.post(
        "/v1/coach/messages",
        json={"mode": "turn", "sessionId": session.session_id,
            "workspaceId": session.workspace_id,
            "intent": "review",
            "activeView": "training",
            "message": "请批改我的草稿纸推导",
            "attachments": [
                {
                    "id": "scratch-1",
                    "kind": "image",
                    "mimeType": "image/png",
                    "dataBase64": png_b64,
                    "name": "scratch.png",
                }
            ],},
    )
    assert img_resp.status_code == 200, img_resp.text
    body = img_resp.json()
    messages = body.get("snapshot", {}).get("messages", [])
    assistant_messages = [m for m in messages if m.get("role") == "assistant"]
    assert assistant_messages, body
    assistant_content = str(assistant_messages[-1].get("content") or "")
    assert "trainer-image://" not in assistant_content
    assert "data:image/svg+xml;base64," in assistant_content
    user_messages = [m for m in messages if m.get("role") == "user"]
    assert user_messages and user_messages[-1].get("metadata", {}).get("image_previews")
