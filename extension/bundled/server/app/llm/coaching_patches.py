"""Small execution-side helpers retained after retiring post-LLM body rewriting."""

from __future__ import annotations

import re
from typing import Any

from .coaching_replies import (
    _agentic_practice_verification_context_active,
    _claims_verified_practice_completion,
    _current_file_practice_verification_result,
    _strip_internal_coach_meta,
)
from .coaching_scaffold import _practice_verification_arguments


def _practice_verification_requested_or_claimed(*, message: str, content: str) -> bool:
    if _claims_verified_practice_completion(content):
        return True
    lowered = message.lower()
    return any(
        phrase in lowered
        for phrase in (
            "can i mark",
            "mark it",
            "mark this",
            "verify",
            "verification",
            "passed",
            "complete",
            "done",
            "review my practice",
            "验证",
            "核验",
            "验收",
            "通过",
            "完成",
            "评估我的练习",
            "评审我的练习",
            "检查我的训练",
        )
    )


async def _maybe_auto_verify_practice_current_file(
    *,
    registry: Any,
    context: Any,
    tool_events: list[dict[str, Any]],
    message: str,
    content: str,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    if isinstance(coach_context, dict) and coach_context.get("completed_training_return_feedback") is True:
        return []
    if _current_file_practice_verification_result(tool_events) is not None:
        return []
    if not _agentic_practice_verification_context_active(
        message=message,
        current_file=current_file,
        coach_context=coach_context,
    ):
        return []
    if not _practice_verification_requested_or_claimed(message=message, content=content):
        return []
    if not isinstance(current_file, dict):
        return []
    file_content = current_file.get("content") or current_file.get("content_excerpt") or ""
    if not str(file_content).strip():
        return []
    arguments = _practice_verification_arguments(
        current_file=current_file,
        coach_context=coach_context,
    )
    if not arguments.get("acceptance_criteria") and not arguments.get("expected_symbols"):
        return []

    tool_id = "auto_project_verify_practice"
    verify_args = {"action": "verify_practice", **arguments}
    tool_call = {
        "type": "tool_call",
        "id": tool_id,
        "name": "project_verify",
        "arguments": verify_args,
        "step": "auto",
        "auto": True,
    }
    tool_result = await registry.invoke(context, "project_verify", verify_args)
    return [
        tool_call,
        {
            "type": "tool_result",
            "id": tool_id,
            "name": "project_verify",
            "ok": bool(tool_result.get("ok")) if isinstance(tool_result, dict) else False,
            "result": tool_result,
            "step": "auto",
            "auto": True,
        },
    ]


def _normalize_visible_resume_thread_text(text: str, *, chinese: bool) -> str:
    normalized = _strip_internal_coach_meta(text).strip()
    if not normalized:
        return ""
    if chinese:
        normalized = re.sub(r"(下一步[:：]\s*){2,}", "下一步：", normalized)
        return normalized.strip()
    normalized = re.sub(r"(?i)(Next step:\s*){2,}", "Next step: ", normalized)
    return normalized.strip()
