"""Browser-chat parity op tables and auxiliary user/plan route registration.

Extracted from ``browser_chat.py`` to keep that module under its file-size ceiling
while preserving strict per-op allowlists and bearer workspace isolation.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

_USER_SKILL_CREATE_FIELDS = (
    "session_id",
    "sessionId",
    "skill",
    "id",
    "title",
    "trigger",
    "description",
    "instructions",
    "prompt",
    "enabled",
    "category",
    "tags",
)

PLAN_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "clear": ("/plan/clear", ("session_id", "reason", "stage_id", "response_language")),
    "update": (
        "/plan/update",
        (
            "plan_id",
            "instructions",
            "freeze",
            "title",
            "frozen",
            "weekly_cadence",
            "formal_plan_mutation",
            "expected_revision",
            "response_language",
            "responseLanguage",
        ),
    ),
    "generate": (
        "/plan/generate",
        (
            "profile",
            "goals",
            "constraints",
            "resource_ids",
            "response_language",
            "responseLanguage",
            "force_regenerate",
        ),
    ),
}

EXTRA_TRAINING_ATTEMPT_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "recover": ("/training/attempt/recover", ("card_id",)),
    "close": ("/training/attempt/close", ("attempt_id",)),
}

EXTRA_TRAINING_CARD_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "card_status": (
        "/training/card-status",
        (
            "card_id",
            "new_status",
            "reason",
            "request_id",
            "idempotency_key",
            "revision",
            "timeout_ms",
            "cancel",
        ),
    ),
    "importance": ("/training/card/importance", ("card_id", "important")),
    "priority": ("/training/card/priority", ("card_id", "priority")),
    "merge": ("/training/cards/merge", ("keep_card_id", "keepCardId", "duplicate_card_ids", "duplicateCardIds")),
    "review_queue": (
        "/training/review-queue/action",
        ("concept", "action", "scope", "focus_area", "task_hint", "note", "batch_limit"),
    ),
    "reflect": (
        "/training/reflect",
        ("card_id", "handoff_id", "reflection", "request_id", "idempotency_key", "revision", "timeout_ms", "cancel"),
    ),
    "handoff_return": (
        "/training/return",
        ("card_id", "handoff_id", "request_id", "idempotency_key", "revision", "timeout_ms", "cancel"),
    ),
    "reset_training": ("/training/reset", ("session_id", "include_reviews", "reason", "response_language")),
    "clear_reviews": ("/training/reviews/clear", ("session_id", "reason", "response_language")),
}


def register_browser_chat_parity_routes(
    router: APIRouter,
    *,
    require_credential: Callable[[Request], Any],
    read_json_object: Callable[[Request], Awaitable[dict[str, Any]]],
    build_payload: Callable[[str, dict[str, Any], tuple[str, ...]], dict[str, Any]],
    safe_path_id: Callable[[str, str], str],
    dispatch_json: Callable[..., Awaitable[JSONResponse]],
    register_action_body: Callable[..., None],
    register_simple_get: Callable[..., None],
    register_memory_id_body: Callable[..., None],
) -> None:
    """Attach plan management, telemetry status, soul GET, and skills list/create routes."""
    del safe_path_id, register_memory_id_body
    register_action_body("/plan", PLAN_OPS, name="browser_chat_plan")
    register_simple_get("/user/soul", "/user/soul", pass_workspace_param=False, name="browser_chat_get_user_soul")
    register_simple_get("/user/skills", "/user/skills", pass_workspace_param=False, name="browser_chat_get_user_skills")
    register_simple_get("/telemetry/status", "/telemetry/status", pass_workspace_param=False, name="browser_chat_telemetry_status")

    @router.post("/user/skills", name="browser_chat_create_user_skill")
    async def browser_chat_create_user_skill(request: Request) -> JSONResponse:
        credential = require_credential(request)
        body = await read_json_object(request)
        payload = build_payload(credential.workspace_id, body, _USER_SKILL_CREATE_FIELDS)
        return await dispatch_json(request, method="POST", path="/user/skills", payload=payload)
