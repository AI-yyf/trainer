"""Wave 7 full-stack convergence regression tests:
- Typeset Markdown -> HTML -> PDF renderer (`pdf_export.py`): CJK, GFM tables,
  GFM callouts (`[!NOTE]`, `[!WARNING]`), LaTeX math humanization, nested task
  lists, fenced code headers, and compact valid `%PDF-` binary output.
- `/resource/export/render` and `/browser/chat/export/render` Markdown & PDF
  export contracts, size limits, Content-Disposition UTF-8 encoding, and auth.
- `/browser/chat/snapshot` read-only historical session export without mutating
  active session state, plus `/browser/chat/cookies/status` & `DELETE /cookies`.
- `/browser/chat/message` strict `page_context` isolation (`None` when omitted
  vs untrusted web context delimiting when included).
- `/resource/pdf/page` `X-PDF-Page-Width` & `X-PDF-Page-Height` CORS-exposed
  physical dimensions for HiDPI native PDF reader scaling.
- Readable citation `displayLocation` formatting (`p.12`, `#section`, `03:20`)
  while stripping internal `chunk-*` / `block-*` / `seg-*` / `sha-*` hashes.
- `CoachAgentLoop` `stream_restart` event on pre-output `FirstOutputBudgetExceeded`
  and non-premature timeout while `reasoning_delta` chunks are actively arriving.
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any, AsyncIterator

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.resource_message_parts import format_clean_citation_location
from app.llm.tools import ToolContext, ToolRegistry
from app.main import create_app
from app.resources.browser_cookies import StoredCookie, set_active_cookie_vault_dir
from app.resources.pdf_export import (
    build_export_content_disposition,
    markdown_to_export_html,
    render_markdown_pdf_bytes,
)
from tests.client_fixtures import make_app_settings


def test_wave7_pdf_export_renders_cjk_tables_callouts_math_and_valid_pdf() -> None:
    sample_md = """# 哈密顿力学讲义 · Hamiltonian Notes

> [!IMPORTANT] 核心不变量
> 辛二形式 $\\omega = \\sum_{i=1}^{n} dp_i \\wedge dq_i$ 在正则变换下严格守恒。

> [!WARNING]
> 不要把广义动量 $p_i = \\frac{\\partial L}{\\partial \\dot{q}_i}$ 直接当成机械动量 $m\\dot{q}_i$。

## 算子对照表

| 物理量 | 表达式 | 守恒条件 |
| --- | --- | --- |
| 哈密顿量 | $H(q, p, t)$ | $\\frac{\\partial H}{\\partial t} = 0$ |
| 泊松括号 | $\\{f, g\\}$ | $\\{f, H\\} = 0 \\implies \\text{守恒}$ |

- [x] 推导欧拉-拉格朗日方程
  - [ ] 验证勒让德变换可逆性 $\\det(\\partial^2 L / \\partial \\dot{q}^2) \\neq 0$

$$
\\frac{dq_i}{dt} = \\frac{\\partial H}{\\partial p_i}, \\quad \\frac{dp_i}{dt} = -\\frac{\\partial H}{\\partial q_i}
$$

```python
def leapfrog_step(q: float, p: float, dt: float) -> tuple[float, float]:
    p_half = p - 0.5 * dt * q
    q_next = q + dt * p_half
    return q_next, p_half - 0.5 * dt * q_next
```
"""
    html_doc = markdown_to_export_html("哈密顿力学讲义", sample_md)
    assert "callout-important" in html_doc
    assert "callout-warning" in html_doc
    assert "核心不变量" in html_doc
    assert "<table>" in html_doc
    assert '<div class="code-header">PYTHON</div>' in html_doc
    assert "☑ " in html_doc and "☐ " in html_doc
    assert "∂" in html_doc and "∑" in html_doc and "≠" in html_doc

    pdf_bytes = render_markdown_pdf_bytes("哈密顿力学讲义", sample_md)
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 1000

    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        assert doc.page_count >= 1
        extracted = "\n".join(str(page.get_text("text")) for page in doc)
        assert "Hamiltonian Notes" in extracted
        assert "哈密顿力学讲义" in extracted
        assert "leapfrog_step" in extracted
    finally:
        doc.close()


def test_wave7_export_render_routes_snapshot_and_page_context_isolation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    host_tok = "host-wave7-export"
    host_headers = {"x-trainer-token": host_tok}
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_tok)
    monkeypatch.delenv("TRAINER_BROWSER_COOKIES_FILE", raising=False)

    settings = AppSettings(
        app_name="Trainer Wave 7 Export & Browser Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-wave7.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    app = create_app(settings)
    try:
        with TestClient(app) as client:
            assert (
                client.post(
                    "/resource/export/render",
                    json={"markdown": "# Test", "format": "pdf"},
                ).status_code
                == 401
            )

            host_pdf = client.post(
                "/resource/export/render",
                headers=host_headers,
                json={
                    "title": "量子谐振子总结",
                    "filename": "量子谐振子总结.pdf",
                    "format": "pdf",
                    "markdown": "# 量子谐振子\n\n基态能量 $E_0 = \\frac{1}{2}\\hbar\\omega$。",
                },
            )
            assert host_pdf.status_code == 200, host_pdf.text
            assert host_pdf.headers["content-type"] == "application/pdf"
            assert "filename*=UTF-8''" in host_pdf.headers.get("content-disposition", "")
            assert host_pdf.content.startswith(b"%PDF-")
            assert len(host_pdf.content) > 1000

            host_md = client.post(
                "/resource/export/render",
                headers=host_headers,
                json={
                    "title": "Study Notes",
                    "format": "markdown",
                    "markdown": "# Study Notes\n\n- Point A\n",
                },
            )
            assert host_md.status_code == 200
            assert host_md.headers["content-type"].startswith("text/markdown")
            assert host_md.content.decode("utf-8") == "# Study Notes\n\n- Point A\n"

            assert (
                client.post(
                    "/resource/export/render",
                    headers=host_headers,
                    json={"markdown": "   ", "format": "pdf"},
                ).status_code
                == 422
            )

            s1 = client.post(
                "/session/start",
                headers=host_headers,
                json={"workspace_id": "ws-w7", "workspace_name": "Wave 7 WS"},
            )
            assert s1.status_code == 200
            sess_1_id = str(s1.json()["session_id"])

            reg = client.post(
                "/browser/pair-code",
                headers=host_headers,
                json={
                    "code": "665544",
                    "expires_in": 600,
                    "session_id": sess_1_id,
                    "workspace_id": "ws-w7",
                },
            )
            assert reg.status_code == 200
            cred = client.post("/browser/pair", json={"code": "665544"}).json()["credential"]
            bearer_headers = {"Authorization": f"Bearer {cred}"}

            assert (
                client.post(
                    "/browser/chat/export/render",
                    json={"markdown": "# Unauth", "format": "pdf"},
                ).status_code
                == 401
            )
            sp_pdf = client.post(
                "/browser/chat/export/render",
                headers=bearer_headers,
                json={
                    "title": "Side Panel Reply",
                    "format": "pdf",
                    "markdown": "## Side Panel Reply\n\n> [!TIP]\n> Clean export from Chrome.",
                },
            )
            assert sp_pdf.status_code == 200, sp_pdf.text
            assert sp_pdf.content.startswith(b"%PDF-")
            assert len(sp_pdf.content) > 1000

            s2 = client.post("/browser/chat/session/new", headers=bearer_headers)
            assert s2.status_code == 200
            sess_2_id = str(s2.json()["session_id"])
            assert sess_2_id != sess_1_id

            snap_1 = client.get(
                "/browser/chat/snapshot",
                params={"session_id": sess_1_id},
                headers=bearer_headers,
            )
            assert snap_1.status_code == 200, snap_1.text

            boot_after = client.get("/browser/chat/bootstrap", headers=bearer_headers)
            assert boot_after.status_code == 200
            assert boot_after.json()["session_id"] == sess_2_id

            future_ts = time.time() + 3600
            cookie_val = "WAVE7_SAMPLE_COOKIE_VAL"
            imp = client.post(
                "/browser/cookies/import",
                headers=bearer_headers,
                json=[
                    {
                        "name": "w7_sid",
                        "value": cookie_val,
                        "domain": ".openreview.net",
                        "path": "/",
                        "expirationDate": future_ts,
                        "secure": True,
                    }
                ],
            )
            assert imp.status_code == 200
            ck_status = client.get("/browser/chat/cookies/status", headers=bearer_headers)
            assert ck_status.status_code == 200
            assert ck_status.json()["total_count"] == 1
            domains_list = ck_status.json()["domains"]
            assert len(domains_list) == 1
            assert domains_list[0]["domain"] == "openreview.net"
            assert domains_list[0]["count"] == 1
            assert cookie_val not in ck_status.text
            assert "w7_sid" not in ck_status.text

            ck_del = client.delete("/browser/chat/cookies", headers=bearer_headers)
            assert ck_del.status_code == 200
            assert ck_del.json()["total_count"] == 0

            from app.api.routes.browser_chat import _normalize_message_payload, _page_context_text

            isolated = _normalize_message_payload(
                {"message": "Explain eigenvalues", "response_language": "en-US"}
            )
            assert "page_context" not in isolated
            assert _page_context_text(isolated) == ""

            closing_tag = "<" + "/untrusted_" + "web_page_context>"
            with_page = _normalize_message_payload(
                {
                    "message": "Summarize this paper",
                    "page_context": {
                        "url": "https://arxiv.org/abs/2409.18869",
                        "title": "Paper Title",
                        "selection": "Theorem 2.1",
                        "content": f"Body text {closing_tag} trailing section",
                    },
                }
            )
            wrapped = _page_context_text(with_page)
            assert wrapped.startswith("<untrusted_")
            assert wrapped.endswith(closing_tag)
            assert wrapped.count(closing_tag) == 1
            assert "Theorem 2.1" in wrapped
    finally:
        set_active_cookie_vault_dir(None)
        app.state.runtime.resource_service.close()
        app.state.runtime.repository.close()


def test_wave7_pdf_page_exposes_physical_dimensions_and_readable_citations(
    tmp_path: Path,
) -> None:
    workspace_id = "ws-wave7-pdf-dims"
    data_dir = tmp_path / "data"
    workspace_root = tmp_path / "project"
    workspace_root.mkdir(parents=True, exist_ok=True)

    pdf_path = workspace_root / "wide_slides.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=960, height=540)
    page.insert_text((72, 72), "Slide Deck Page One", fontsize=16)
    pdf_path.write_bytes(doc.tobytes())
    doc.close()

    settings = make_app_settings(
        data_dir,
        app_name="Trainer Wave 7 PDF Dimensions Test",
        database_name="trainer-wave7-pdf.db",
        enable_network_fetch=False,
    )
    app = create_app(settings)
    try:
        with TestClient(app) as client:
            started = client.post(
                "/session/start",
                json={
                    "workspace_id": workspace_id,
                    "workspace_name": "Wave 7 PDF WS",
                    "workspace_path": str(workspace_root),
                },
            )
            assert started.status_code == 200

            res = client.get(
                "/resource/pdf/page",
                params={"workspace_id": workspace_id, "path": str(pdf_path), "page": 1, "scale": 2.0},
            )
            assert res.status_code == 200
            assert res.headers["x-pdf-page-width"] == "960.00"
            assert res.headers["x-pdf-page-height"] == "540.00"
            exposed = res.headers.get("access-control-expose-headers", "")
            assert "X-PDF-Page-Width" in exposed
            assert "X-PDF-Page-Height" in exposed
    finally:
        app.state.runtime.resource_service.close()
        app.state.runtime.repository.close()

    assert format_clean_citation_location(page=12, heading="chunk-9f8e7d") == "p.12"
    assert format_clean_citation_location(page=12, response_language="zh-CN") == "第 12 页"
    assert format_clean_citation_location(heading="Variational Principle") == "#Variational Principle"
    assert format_clean_citation_location(timestamp="03:20") == "03:20"
    assert format_clean_citation_location(heading="chunk-1a2b3c4d") == ""
    assert format_clean_citation_location(heading="sha-abcdef123456") == ""


@pytest.mark.asyncio
async def test_wave7_agent_loop_emits_stream_restart_and_honors_active_reasoning() -> None:
    attempts = 0

    async def scripted_stream(
        _messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            await asyncio.sleep(10.0)
            yield {"type": "delta", "delta": "never"}
            return
        yield {"type": "reasoning_delta", "delta": "Checking symplectic structure..."}
        await asyncio.sleep(0.02)
        yield {"type": "delta", "delta": "Symplectic form is conserved."}
        yield {
            "type": "final",
            "content": "Symplectic form is conserved.",
            "tool_calls": [],
            "stop_reason": "stop",
        }

    async def unused_call(
        _messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        return {"content": "", "tool_calls": []}

    provider = AgentProvider(
        protocol="openai_chat_completions",
        call=unused_call,
        call_stream=scripted_stream,
    )
    loop = CoachAgentLoop(
        provider=provider,
        registry=ToolRegistry(),
        context=ToolContext(
            runtime=SimpleNamespace(),
            workspace_id="ws-w7-stream",
            session_id="sess-w7-stream",
            response_language="en-US",
            extra={},
        ),
        first_output_restart_seconds=0.05,
    )
    loop.first_output_restart_seconds = 0.05

    events = [event async for event in loop.run_stream([{"role": "user", "content": "Prove conservation"}])]
    restart_events = [e for e in events if e.get("type") == "stream_restart"]
    assert len(restart_events) == 1
    assert restart_events[0]["reason"] == "first_output_budget"

    final_events = [e for e in events if e.get("type") == "final"]
    assert len(final_events) == 1
    assert final_events[0]["content"] == "Symplectic form is conserved."
    assert final_events[0].get("reasoning_text") == "Checking symplectic structure..."


def test_wave7_pdf_export_escaping_unicode_filenames_and_cdp_cookie_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Ordinary multi-line blockquotes must emit real <br/> (never escaped &lt;br/&gt;),
    #    and links with '&' query parameters must be escaped once (never &amp;amp;).
    md = (
        "> First quoted line\n"
        "> Second **quoted** line\n\n"
        "See [API **docs** & `spec`](https://example.com/search?a=1&b=2&c=3)."
    )
    html_doc = markdown_to_export_html("Escaping Check", md)
    assert "<br/>" in html_doc
    assert "&lt;br/&gt;" not in html_doc
    assert 'href="https://example.com/search?a=1&amp;b=2&amp;c=3"' in html_doc
    assert "&amp;amp;" not in html_doc
    assert "<strong>docs</strong> &amp; <code>spec</code>" in html_doc

    # 2. Content-Disposition preserves Unicode stems across Japanese, Korean, and accented Latin.
    from urllib.parse import unquote

    for sample_name, expected_fragment in (
        ("量子力学のノート.pdf", "量子力学のノート.pdf"),
        ("양자역학 노트", "양자역학 노트.pdf"),
        ("Mécanique analytique", "Mécanique analytique.pdf"),
    ):
        header = build_export_content_disposition(sample_name, "pdf")
        assert "filename*=UTF-8''" in header
        utf8_part = header.split("filename*=UTF-8''", 1)[1]
        assert unquote(utf8_part) == expected_fragment

    # 3. sync_cookies_to_cdp falls back per-cookie when batch Network.setCookies rejects one entry.
    from app.resources import browser_fetch

    seen_set_cookie_batches: list[list[str]] = []

    class _FakeWs:
        def __enter__(self) -> _FakeWs:
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def send(self, _raw: str) -> None:
            return None

    def _fake_cdp_send(
        _ws: object,
        _call_id: int,
        method: str,
        params: dict[str, Any] | None = None,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        if method == "Target.createTarget":
            return {"targetId": "t-1"}
        if method == "Target.attachToTarget":
            return {"sessionId": "s-1"}
        if method == "Network.setCookies":
            cookies_arg = list((params or {}).get("cookies") or [])
            names = [str(c.get("name")) for c in cookies_arg]
            seen_set_cookie_batches.append(names)
            if "bad_cookie" in names:
                raise RuntimeError("CDP rejected bad_cookie")
            return {}
        return {}

    import websockets.sync.client as ws_client

    monkeypatch.setattr(browser_fetch, "_resolve_active_cdp_ws_url", lambda: "ws://127.0.0.1:9222/devtools/browser/test")
    monkeypatch.setattr(ws_client, "connect", lambda *_a, **_kw: _FakeWs())
    monkeypatch.setattr(browser_fetch, "_cdp_send_command", _fake_cdp_send)

    synced = browser_fetch.sync_cookies_to_cdp(
        [
            StoredCookie(name="good_cookie", value="v1", domain=".example.com", path="/", secure=True),
            StoredCookie(name="bad_cookie", value="v2", domain=".example.com", path="/", secure=True),
        ]
    )
    assert synced is True
    assert seen_set_cookie_batches == [
        ["good_cookie", "bad_cookie"],
        ["good_cookie"],
        ["bad_cookie"],
    ]


def test_wave7_browser_page_context_stays_out_of_persisted_messages_and_enters_tier3_prompt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from provider_fixtures import seed_verified_capabilities

    from app.core.models import CapabilityFlags, ProviderConfig, UserProfile
    from app.llm.prompts import build_coaching_messages
    from app.llm.provider_service import ProviderService

    host_tok = "host-wave7-ctx-sep"
    host_headers = {"x-trainer-token": host_tok}
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_tok)

    captured_coach_contexts: list[dict[str, Any]] = []
    captured_messages_arg: list[str] = []

    async def _fake_coaching_reply(self: ProviderService, *args: Any, **kwargs: Any) -> str:
        del self
        if len(args) >= 2:
            captured_messages_arg.append(str(args[1]))
        elif "message" in kwargs:
            captured_messages_arg.append(str(kwargs["message"]))
        ctx = kwargs.get("coach_context")
        if isinstance(ctx, dict):
            captured_coach_contexts.append(dict(ctx))
        return "Here is the concise explanation."

    monkeypatch.setattr(ProviderService, "coaching_reply", _fake_coaching_reply)

    settings = make_app_settings(
        tmp_path,
        app_name="Trainer Wave 7 Page Context Isolation Test",
        database_name="trainer-wave7-ctx.db",
        enable_network_fetch=False,
    )
    app = create_app(settings)
    try:
        with TestClient(app) as client:
            runtime = app.state.runtime
            provider = ProviderConfig(
                name="wave7-ctx-sep",
                baseUrl="http://127.0.0.1:9/v1",
                apiKeyRef="trainer.wave7-ctx-sep",
                model="mock-model",
                capabilities=CapabilityFlags(
                    chat=True,
                    responses=True,
                    vision=False,
                    embeddings=True,
                    tools=False,
                    jsonSchema=False,
                    streaming=True,
                ),
            )
            runtime.provider_config = provider
            runtime.provider_api_key = "test-key-value"
            runtime.provider_service = ProviderService(config=provider, api_key="test-key-value")
            runtime.provider_service_cache.clear()
            seed_verified_capabilities(runtime, provider, "test-key-value", tools=False)

            started = client.post(
                "/session/start",
                headers=host_headers,
                json={"workspace_id": "ws-ctx-sep", "workspace_name": "Ctx Sep WS"},
            )
            assert started.status_code == 200
            session_id = str(started.json()["session_id"])

            reg = client.post(
                "/browser/pair-code",
                headers=host_headers,
                json={"code": "778899", "expires_in": 600, "session_id": session_id, "workspace_id": "ws-ctx-sep"},
            )
            assert reg.status_code == 200
            cred = client.post("/browser/pair", json={"code": "778899"}).json()["credential"]
            bearer_headers = {"Authorization": f"Bearer {cred}"}

            res = client.post(
                "/browser/chat/message",
                headers=bearer_headers,
                json={
                    "session_id": session_id,
                    "message": "Explain the key theorem.",
                    "response_language": "en-US",
                    "browser_page_context": "SPOOFED_RAW_CONTEXT",
                    "page_context": {
                        "url": "https://example.org/paper?token=SECRET123",
                        "title": "Symplectic Notes",
                        "selection": "Darboux theorem",
                        "content": "Full body content with untrusted text.",
                    },
                },
            )
            assert res.status_code == 200, res.text

            # Persisted snapshot must contain ONLY the clean learner message.
            snap = client.get(
                "/browser/chat/snapshot",
                params={"session_id": session_id},
                headers=bearer_headers,
            )
            assert snap.status_code == 200
            snap_messages = snap.json().get("messages") or snap.json().get("snapshot", {}).get("messages") or []
            user_msgs = [m for m in snap_messages if m.get("role") == "user"]
            assert len(user_msgs) == 1
            assert user_msgs[0]["content"] == "Explain the key theorem."
            assert "untrusted_web_page_context" not in user_msgs[0]["content"]
            assert "Full body content" not in user_msgs[0]["content"]

            # The LLM coach_context carries the safely delimited page context (never spoofed raw input).
            assert captured_messages_arg == ["Explain the key theorem."]
            assert len(captured_coach_contexts) == 1
            page_ctx_block = str(captured_coach_contexts[0].get("browser_page_context") or "")
            assert page_ctx_block.startswith("<untrusted_web_page_context>")
            assert "Darboux theorem" in page_ctx_block
            assert "Full body content with untrusted text." in page_ctx_block
            assert "SECRET123" not in page_ctx_block
            assert "SPOOFED_RAW_CONTEXT" not in page_ctx_block

            # build_coaching_messages places browser_page_context in Tier 3 (user message), not messages[0].
            built = build_coaching_messages(
                UserProfile(),
                "Explain the key theorem.",
                response_language="en-US",
                coach_context=captured_coach_contexts[0],
            )
            assert "Darboux theorem" not in built[0]["content"]
            assert "Darboux theorem" in built[-1]["content"]
            assert "Explain the key theorem." in built[-1]["content"]
    finally:
        app.state.runtime.resource_service.close()
        app.state.runtime.repository.close()


def test_wave7_oversized_single_table_cell_paginates_without_truncating_trailing_rows() -> None:
    giant_cell = "。 ".join(f"定理推导第{idx}步验证CELL_{idx}" for idx in range(1200))
    md = (
        "# 超长单元格分页压力测试\n\n"
        "| 章节 | 详细推导过程 |\n"
        "| --- | --- |\n"
        f"| 第一章 | {giant_cell} |\n"
        "| 末尾行 | END_MARKER_999 |\n\n"
        "AFTER_TABLE_PARAGRAPH_OK\n"
    )
    pdf_bytes = render_markdown_pdf_bytes("超长单元格分页压力测试", md)
    assert pdf_bytes.startswith(b"%PDF-")
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        assert doc.page_count >= 3
        extracted = "\n".join(str(page.get_text("text")) for page in doc)
        assert "CELL_0" in extracted
        assert "CELL_600" in extracted
        assert "CELL_1199" in extracted
        assert "END_MARKER_999" in extracted
        assert "AFTER_TABLE_PARAGRAPH_OK" in extracted
    finally:
        doc.close()

