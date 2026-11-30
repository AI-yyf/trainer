"""Model replies reach the learner as written.

Trainer used to inspect every coaching reply with language heuristics: marker
words such as "编码", "问号" or "question marks" beside a run of question marks,
or a Latin token next to CJK text. A match replaced the reply with a local
recovery scaffold and recorded a ``language_corruption`` failure, so a coach
explaining a mojibake bug — or simply writing "VS Code 远程工作区" the way
Chinese prose does — was discarded. A connection test also echoed the learner's
message back to audit the gateway, and a paraphrased echo failed the provider.

These tests pin the removal: no reply inspection, no echo probe, no override.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.models import ProviderConfig, UserProfile
from app.llm.provider_service import ProviderService
from tests.client_fixtures import build_client

MOJIBAKE_EXPLANATION = (
    "这是典型的编码问题：文件是 GBK 编码，你却按 UTF-8 解码，中文就变成了一串问号"
    "（输出里看到 `????` 就是这个信号，也就是常说的乱码）。"
    "修复时先用 `open(path, encoding='gbk')` 读入，再统一写成 UTF-8。"
)


def _config(**overrides: Any) -> ProviderConfig:
    fields: dict[str, Any] = {
        "name": "mixed-script-provider",
        "baseUrl": "https://api.example.com/v1",
        "apiKeyRef": "trainer.default",
        "model": "example-model",
    }
    fields.update(overrides)
    return ProviderConfig(**fields)


def _profile() -> UserProfile:
    return UserProfile(
        long_term_goal="学会排查 Python 文件读写问题",
        weekly_hours=4,
        teaching_style="guided",
        answer_policy="guided",
    )


def test_language_heuristics_are_no_longer_part_of_the_runtime() -> None:
    import app.llm.provider.text as provider_text

    for removed in (
        "_looks_like_input_corruption_reply",
        "_mixed_script_reply_corruption_detail",
        "_unexpected_cjk_corruption_fragments",
        "_wrong_language_cjk_reply_detail",
        "_wrong_language_zh_reply_detail",
        "_strip_short_cyrillic_noise",
    ):
        assert not hasattr(provider_text, removed), removed
    for removed in (
        "detect_language_corruption",
        "has_recent_language_integrity_success",
        "mark_language_integrity_success",
        "language_corruption_reply",
    ):
        assert not hasattr(ProviderService, removed), removed
    assert importlib.util.find_spec("app.llm.provider.language_probes") is None


@pytest.mark.asyncio
async def test_coaching_reply_that_explains_mojibake_is_delivered_verbatim() -> None:
    service = ProviderService(config=_config(), api_key="sk-test-key")
    mock_choice = MagicMock()
    mock_choice.message.content = MOJIBAKE_EXPLANATION
    mock_response = MagicMock()
    mock_response.choices = [mock_choice]
    with patch.object(service, "_get_client") as mock_get_client:
        mock_client = AsyncMock()
        mock_client.chat.completions.create = AsyncMock(return_value=mock_response)
        mock_get_client.return_value = mock_client

        reply = await service.coaching_reply(
            _profile(),
            "为什么读出来的中文都是问号？",
            response_language="zh-CN",
        )
        failure = service.consume_last_reply_failure()

    assert failure is None
    assert reply == MOJIBAKE_EXPLANATION
    assert "????" in reply
    assert "编码" in reply


def test_session_message_route_delivers_mixed_script_reply(tmp_path: Path) -> None:
    workspace_id = "workspace-mixed-script-passthrough"
    mixed_reply = (
        "先看 VS Code remote workspace 的边界： distinctions между host 和 client "
        "决定了哪一侧执行命令。下一步先确认 `remote.SSH.useLocalServer` 的值。"
    )

    with (
        build_client(tmp_path) as client,
        patch.object(
            ProviderService,
            "coaching_reply",
            new=AsyncMock(return_value=mixed_reply),
        ),
    ):
        started = client.post(
            "/session/start",
            json={
                "workspace_id": workspace_id,
                "workspace_name": "Mixed script",
                "profile": {
                    "long_term_goal": "Learn VS Code remote",
                    "weekly_hours": 4,
                    "teaching_style": "guided",
                    "answer_policy": "guided",
                },
            },
        )
        assert started.status_code == 200, started.text
        response = client.post(
            "/session/message",
            json={
                "session_id": started.json()["session_id"],
                "workspace_id": workspace_id,
                "message": "请解释 VS Code remote workspace 的边界在哪里。",
                "response_language": "zh-CN",
                "use_agent_loop": False,
            },
        )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["reply"]["content"] == mixed_reply
    assert "distinctions между" in payload["reply"]["content"]
    meta = payload.get("agent") or payload.get("agent_meta") or {}
    assert str(meta.get("stop_reason") or "") not in {
        "language_corruption",
        "language_corruption_recovered",
    }


def test_connection_test_makes_no_echo_request_for_a_chinese_learner() -> None:
    service = ProviderService()
    fake_client = MagicMock()

    def completion_side_effect(*, messages: list[dict[str, str]], **_: object):
        last_user = messages[-1]["content"]
        mock_choice = MagicMock()
        # The model rewords the probe instead of echoing it, and its answer
        # mentions question marks while explaining itself.
        if "Reply with exactly: pong" in last_user:
            mock_choice.message.content = "pong"
        else:
            mock_choice.message.content = "provider 已就绪（中文里问号不会变成 ????）。"
        mock_response = MagicMock()
        mock_response.choices = [mock_choice]
        return mock_response

    fake_client.chat.completions.create.side_effect = completion_side_effect

    with patch.object(service, "_get_sync_openai_class", return_value=MagicMock(return_value=fake_client)):
        result = service.test(_config(), "sk-test", response_language="zh-CN")

    assert result.ok is True
    assert result.error_category is None
    sent = [
        (
            str(kwargs["messages"][0]["content"]),
            str(kwargs["messages"][-1]["content"]),
        )
        for _, kwargs in fake_client.chat.completions.create.call_args_list
        if isinstance(kwargs.get("messages"), list) and kwargs["messages"]
    ]
    assert sent
    assert all("Repeat exactly" not in prompt for _, prompt in sent)
    assert all("Return exactly the requested text" not in system for system, _ in sent)


class _NativeResponse:
    status_code = 200
    text = "{}"

    def __init__(self, visible: str) -> None:
        self._visible = visible

    def json(self) -> dict[str, object]:
        content: list[dict[str, str]] = []
        if not self._visible:
            content.append({"type": "thinking", "thinking": "still reasoning"})
        else:
            content.append({"type": "text", "text": self._visible})
        return {"content": content}


def _native_client(responses: list[_NativeResponse]) -> tuple[MagicMock, MagicMock]:
    mock_client = MagicMock()
    mock_client.post.side_effect = responses
    mock_cm = MagicMock()
    mock_cm.__enter__.return_value = mock_client
    mock_cm.__exit__.return_value = False
    return mock_client, mock_cm


NATIVE_CONFIG = _config(
    name="native-anthropic",
    baseUrl="http://gateway.test",
    apiKeyRef="trainer.default",
    model="example-model",
    protocol="anthropic_messages",
)


def test_native_probe_that_stays_silent_reports_an_empty_reply_after_one_retry() -> None:
    service = ProviderService()
    mock_client, mock_cm = _native_client([_NativeResponse(""), _NativeResponse(""), _NativeResponse("")])

    with patch("app.llm.provider_service.httpx.Client", return_value=mock_cm):
        result = service.test(NATIVE_CONFIG, "sk-test", response_language="zh-CN")

    assert result.ok is False
    assert result.provider_reachable is True
    assert mock_client.post.call_count == 3


def test_native_retry_failure_does_not_hide_the_empty_reply() -> None:
    service = ProviderService()
    mock_client, mock_cm = _native_client([_NativeResponse(""), _NativeResponse("")])
    mock_client.post.side_effect = [_NativeResponse(""), _NativeResponse(""), RuntimeError("retry transport closed")]

    with patch("app.llm.provider_service.httpx.Client", return_value=mock_cm):
        result = service.test(NATIVE_CONFIG, "sk-test", response_language="zh-CN")

    assert result.ok is False
    assert result.provider_reachable is True
