"""Phase 4 regression tests: platform unifications, vertical slices, v1 router, guardrails."""

from __future__ import annotations

import asyncio
import subprocess
from pathlib import Path
from threading import Lock
from typing import Any, cast

import pytest
from fastapi import APIRouter

from app.core.subject_taxonomy import classify_learning_subject
from app.features.learning.training.card_identity import training_card_is_live_for_verify
from app.features.learning.training.skill_evidence import (
    persist_skill_projection,
    resolve_workspace_projection_scope,
)
from app.features.v1_router import build_v1_router, iter_router_http_routes
from app.platform.singleflight import (
    claim_session_request_singleflight,
    fail_session_request_singleflight,
    publish_session_request_singleflight,
)
from app.platform.text import (
    localized_text,
    looks_like_mojibake_text,
    normalized_object_mapping,
    prefers_chinese,
    supported_response_language,
)


def test_platform_text_canonical_helpers() -> None:
    assert prefers_chinese("zh-CN") is True
    assert prefers_chinese("en-US") is False
    assert localized_text("Hello", "你好", "zh-CN") == "你好"
    assert localized_text("Hello", "你好", "en-US") == "Hello"
    assert looks_like_mojibake_text("正常中文句子") is False
    assert looks_like_mojibake_text("bad\ufffdtext") is True
    assert looks_like_mojibake_text("锟斤拷") is True
    assert supported_response_language("ja-JP") == "ja-JP"
    assert supported_response_language("xx-YY") is None
    assert normalized_object_mapping({"a": 1, 2: "skip"}) == {"a": 1}
    assert normalized_object_mapping(["nope"]) is None


def test_platform_singleflight_claim_publish_and_fail() -> None:
    async def _run() -> None:
        completed: dict[tuple[str, str, str], dict[str, object]] = {}
        inflight: dict[tuple[str, str, str], asyncio.Future[Any]] = {}
        guard = Lock()
        key = ("ws", "turn", "req-1")

        kind, payload, fut = claim_session_request_singleflight(
            key, completed=completed, inflight=inflight, guard=guard
        )
        assert kind == "owner" and payload is None and fut is not None

        wait_kind, _, wait_fut = claim_session_request_singleflight(
            key, completed=completed, inflight=inflight, guard=guard
        )
        assert wait_kind == "wait" and wait_fut is fut

        publish_session_request_singleflight(
            key, {"ok": True}, completed=completed, inflight=inflight, guard=guard
        )
        assert await fut == {"ok": True}

        cached_kind, cached_payload, _ = claim_session_request_singleflight(
            key, completed=completed, inflight=inflight, guard=guard
        )
        assert cached_kind == "cached" and cached_payload == {"ok": True}

        fail_key = ("ws", "turn", "req-2")
        _, _, fail_fut = claim_session_request_singleflight(
            fail_key, completed=completed, inflight=inflight, guard=guard
        )
        assert fail_fut is not None
        fail_session_request_singleflight(
            fail_key, RuntimeError("boom"), inflight=inflight, guard=guard
        )
        with pytest.raises(RuntimeError, match="boom"):
            await fail_fut

    asyncio.run(_run())


def test_moved_core_and_training_vertical_slice_symbols() -> None:
    assert classify_learning_subject("git rebase conflict").family == "code"
    assert classify_learning_subject("薛定谔波函数推导").family != "code"
    assert callable(persist_skill_projection)
    assert callable(resolve_workspace_projection_scope)
    assert callable(training_card_is_live_for_verify)


def test_build_v1_router_rejects_empty_sub_router_and_mounts_59_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    router = build_v1_router(cast(Any, object()))
    http_routes = iter_router_http_routes(router)
    assert len(http_routes) == 59

    monkeypatch.setattr(
        "app.features.v1_router.build_verify_v1_router",
        lambda _rt: APIRouter(prefix="/v1/empty"),
    )
    with pytest.raises(RuntimeError, match="Empty /v1/ feature router rejected"):
        build_v1_router(cast(Any, object()))


def test_verify_architecture_guardrails_script_passes() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    proc = subprocess.run(
        ["node", "scripts/verify-architecture-guardrails.mjs"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"{proc.stdout}\n{proc.stderr}"
