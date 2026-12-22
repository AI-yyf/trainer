"""Agentic loop execution, stream emission, and fallback recovery (Mixin-free)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ...core.models import UserProfile
from ..agent_loop_replies import clip_before_trainer_image_ref as _clip_before_trainer_image_ref
from ..agent_tool_context import _build_agent_tool_context_extra
from ..coaching_recovery import (
    _agentic_resume_thread_text,
    _build_provider_error_recovery_override,
    _build_timeout_recovery_override,
    _prefers_chinese,
)
from ..coaching_replies import (
    _agent_loop_max_steps,
    _agent_result_visible_text,
    _agentic_completion_continuity,
    _agentic_fallback_continuity,
    _agentic_has_grounded_resource_evidence,
    _agentic_practice_completion_guard,
    _maybe_auto_verify_practice_current_file,
    _normalize_visible_resume_thread_text,
    _sanitize_agentic_continuity_text,
    _stream_holdback_chars,
    _streamable_visible_prefix,
    _strip_internal_coach_meta,
)
from ..harness import build_latest_token_usage, estimate_tokens
from ..learner_code_guard import (
    LearnerCode,
    is_closed_book_turn,
    learner_code_note,
    streamable_learner_reply,
)
from ..prompts import (
    build_coaching_messages as _real_build_coaching_messages,
)
from ..prompts import (
    extract_coaching_context,
)
from .errors import ContextBudgetExhaustedError
from .redaction import redact_provider_error
from .runtime_shared import _looks_like_tools_unsupported_error, logger, provider_service_attr
from .service_support import agent_tool_events as _agent_tool_events
from .service_support import (
    agentic_recoverable_grounded_stop_reason as _agentic_recoverable_grounded_stop_reason,
)
from .service_support import optional_text as _optional_text
from .service_support import (
    timeout_recovery_should_replace_content as _timeout_recovery_should_replace_content,
)
from .text import _visible_model_text


@dataclass
class _PreparedAgenticTurn:
    profile: UserProfile
    attachment_delivery: dict[str, Any]
    messages: list[dict[str, Any]]
    runtime_obj: Any
    workspace_id: str
    session_id: str
    selected_skills: list[Any]
    provider_obj: Any
    registry: Any
    context: Any
    loop: Any


def _append_tail_user_context(messages: list[dict[str, Any]], block: str) -> list[dict[str, Any]]:
    """Attach per-turn skill guidance onto the latest user message without touching messages[0]."""
    cleaned = str(block or "").strip()
    if not cleaned:
        return messages
    updated = [dict(item) for item in messages]
    for index in range(len(updated) - 1, -1, -1):
        if str(updated[index].get("role") or "") != "user":
            continue
        content = updated[index].get("content")
        if isinstance(content, list):
            updated[index] = {**updated[index], "content": [*content, {"type": "text", "text": f"\n\n{cleaned}"}]}
        else:
            existing = str(content or "")
            updated[index] = {**updated[index], "content": f"{existing}\n\n{cleaned}" if existing else cleaned}
        return updated
    return [*updated, {"role": "user", "content": cleaned}]


def _attach_runtime_skill_guidance(
    messages: list[dict[str, Any]],
    *,
    runtime_obj: Any,
    message: str,
    workspace_id: str,
    profile: UserProfile | None,
    coach_context: dict[str, Any] | None,
) -> tuple[list[dict[str, Any]], list[Any]]:
    skill_guidance = ""
    selected_skills: list[Any] = []
    try:
        from ...features.providers.skills.runtime import (
            build_skill_guidance_block,
            extract_custom_skills,
            runtime_skill_registry,
            select_active_skills,
        )

        skill_registry = runtime_skill_registry(runtime_obj)
        custom_skills_ctx = extract_custom_skills(profile=profile, coach_context=coach_context) or None
        if skill_registry is not None and str(message or "").strip():
            selected_skills = select_active_skills(
                skill_registry, str(message), workspace_id=workspace_id, custom_skills=custom_skills_ctx,
            )
            skill_guidance = build_skill_guidance_block(selected_skills, workspace_id=workspace_id, response_language=str((coach_context or {}).get("response_language") or ""))
    except Exception:
        logger.warning("skill_guidance_selection_failed", exc_info=True)
        selected_skills = []
    return _append_tail_user_context(messages, skill_guidance), selected_skills


def build_agentic_token_usage(
    messages: list[dict[str, Any]],
    final_text: str,
    tool_events: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    return {
        "estimate": "chars/4",
        "prompt_tokens_estimate": estimate_tokens(messages),
        "reply_tokens_estimate": estimate_tokens([{"role": "assistant", "content": final_text}]),
        "tool_call_count": len(tool_events or []),
    }


def record_selected_skill_usage(
    runtime_obj: Any,
    workspace_id: str,
    session_id: str | None,
    selected_skills: list[Any],
    *,
    stop_reason: str,
    final_content: str,
    tool_events: list[dict[str, Any]],
) -> None:
    if not selected_skills:
        return
    try:
        from ...features.providers.skills.runtime import record_skill_usage

        record_skill_usage(
            runtime_obj, workspace_id, session_id or "", selected_skills,
            stop_reason=stop_reason, final_content=final_content, tool_events=tool_events,
        )
    except Exception:
        logger.warning("skill_usage_record_failed", exc_info=True)


def step_to_dict(step: Any) -> dict[str, Any]:
    return {
        "index": getattr(step, "index", -1),
        "assistant_content": getattr(step, "assistant_content", ""),
        "tool_calls": list(getattr(step, "tool_calls", []) or []),
        "tool_results": list(getattr(step, "tool_results", []) or []),
        "stop_reason": getattr(step, "stop_reason", None),
    }


def agent_provider_failure_result(
    service: Any,
    provider: object,
    *,
    response_language: str | None,
    attachment_delivery: dict[str, Any],
    steps: list[dict[str, Any]],
    tool_events: list[dict[str, Any]],
) -> dict[str, Any] | None:
    failure = getattr(provider, "last_failure", None)
    if not isinstance(failure, dict):
        return None
    category = str(failure.get("error_category") or "").strip()
    if not category:
        return None
    summary = service.provider_failure_summary(category, response_language)
    next_step = service.provider_failure_next_step(category, response_language)
    content = service.provider_failure_reply(category, None, response_language)
    if category in {"network", "timeout", "upstream_unavailable", "unknown"}:
        service.reset_transport_client()
    service._last_reply_failure.set({**failure, "detail": "", "error": summary})
    return {
        "content": content, "summary": summary, "next_step": next_step,
        "resume_thread": _agentic_resume_thread_text(summary, next_step, response_language=response_language),
        "stop_reason": category, "steps": steps, "tool_events": tool_events, "evidence": [],
        "fell_back": True, "retryable": bool(failure.get("retryable")), "recoverable": True, **attachment_delivery,
    }


def build_agent_provider_with_budget(
    service: Any,
    *,
    attachments: list[dict[str, Any]] | None,
    protocol: str | None,
    max_tokens: int,
    messages: list[dict[str, Any]],
):
    for kwargs in (
        {"attachments": attachments, "protocol": protocol, "max_tokens": max_tokens, "messages": messages},
        {"attachments": attachments, "protocol": protocol, "messages": messages},
        {"attachments": attachments, "protocol": protocol},
    ):
        try:
            return service.build_agent_provider(**kwargs)
        except TypeError as error:
            if "unexpected keyword argument" not in str(error):
                raise
    return service.build_agent_provider(attachments=attachments, protocol=protocol)


async def _prepare_agentic_turn(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None,
    response_language: str | None,
    answer_mode: str | None,
    coach_context: dict[str, Any] | None,
    attachments: list[dict[str, Any]] | None,
    protocol: str | None,
    max_steps: int | None,
    history: list[dict[str, str]] | None,
) -> _PreparedAgenticTurn | dict[str, Any]:
    service.clear_last_reply_state()
    initial_delivery = service.describe_attachment_delivery(
        attachments=attachments, protocol=protocol, use_agent_loop=True,
    )
    from ...features.workspace.pdf_visual import resolve_agentic_pdf_vision

    vision_enabled, provider_attachments, attachment_delivery = resolve_agentic_pdf_vision(
        service, current_file=current_file, message=message, coach_context=coach_context,
        attachments=attachments, protocol=protocol, initial_delivery=initial_delivery,
    )
    if not service.has_usable_credential():
        return {
            "content": service._missing_api_key_reply(response_language), "steps": [], "summary": None,
            "next_step": None, "stop_reason": "missing_api_key", "tool_events": [], "fell_back": True, **attachment_delivery,
        }
    resolved_profile = profile or UserProfile()
    from ..agent_loop import CoachAgentLoop
    from ..tools import ToolContext, build_default_tool_registry

    supports_tools_fn = getattr(service, "supports_executable_tools", None)
    cap_truth = getattr(service, "_capability_truth", None)
    tools_truth = str(cap_truth.get("tools") or "").strip().lower() if isinstance(cap_truth, dict) else ""
    tools_supported: bool | None = (
        False
        if tools_truth in {"unsupported", "disabled"}
        or (callable(supports_tools_fn) and not supports_tools_fn() and bool(attachment_delivery.get("attachments_delivered_to_model")))
        else (True if callable(supports_tools_fn) and supports_tools_fn() else None)
    )
    history_limit, history_token_budget = service._smart_coaching_history_budget()
    tool_context_extra = _build_agent_tool_context_extra(
        coach_context=coach_context,
        attachment_delivery=attachment_delivery,
        answer_mode=answer_mode or resolved_profile.answer_policy,
        current_file=current_file,
        provider_config=service._config,
        learner_message=message,
        has_prior_turns=bool(history),
        tools_supported=tools_supported,
    )
    tool_context_extra["vision_enabled"] = vision_enabled
    msg_builder = provider_service_attr("build_coaching_messages", _real_build_coaching_messages)
    messages = msg_builder(
        resolved_profile, message, current_file,
        response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
        agent_loop_enabled=tool_context_extra.get("allowed_tool_names") != [],
        history=history, history_limit=history_limit, history_token_budget=history_token_budget,
    )
    try:
        messages, max_tokens = service._prepare_context_budget(
            messages,
            requested_max_tokens=service._coaching_requested_output_tokens(
                message, coach_context, agent_loop_enabled=True,
            ),
            prefer_configured_output=True,
        )
    except ContextBudgetExhaustedError:
        return service._context_budget_agentic_result(
            response_language=response_language, attachment_delivery=attachment_delivery,
        )
    provider_obj, _ = service._build_agent_provider_with_budget(
        attachments=provider_attachments, protocol=protocol, max_tokens=max_tokens, messages=messages,
    )
    runtime_obj = (coach_context or {}).get("__runtime__") if coach_context else None
    workspace_id = str((coach_context or {}).get("workspace_id") or "workspace-default")
    session_id = str((coach_context or {}).get("session_id") or "")
    messages, selected_skills = _attach_runtime_skill_guidance(
        messages, runtime_obj=runtime_obj, message=str(message or ""),
        workspace_id=workspace_id, profile=resolved_profile, coach_context=coach_context,
    )
    registry = build_default_tool_registry()
    context = ToolContext(
        runtime=runtime_obj, workspace_id=workspace_id, session_id=session_id or None,
        profile=resolved_profile, response_language=response_language, extra=tool_context_extra,
    )
    loop = CoachAgentLoop(
        provider=provider_obj,
        registry=registry,
        context=context,
        max_steps=_agent_loop_max_steps(coach_context, max_steps),
        **service._agent_loop_timeout_kwargs(),
    )
    return _PreparedAgenticTurn(
        profile=resolved_profile,
        attachment_delivery=attachment_delivery,
        messages=messages,
        runtime_obj=runtime_obj,
        workspace_id=workspace_id,
        session_id=session_id,
        selected_skills=selected_skills,
        provider_obj=provider_obj,
        registry=registry,
        context=context,
        loop=loop,
    )


async def _try_plain_llm_recovery(
    service: Any,
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None,
    response_language: str | None,
    answer_mode: str | None,
    coach_context: dict[str, Any] | None,
    history: list[dict[str, str]] | None,
    rejected_stops: set[str],
    swallow_errors: bool = False,
) -> str | None:
    service.clear_last_reply_state()
    try:
        plain_reply = await service._llm_reply(
            profile, message, current_file, response_language, answer_mode,
            coach_context=coach_context, history=history,
        )
    except Exception as exc:
        if not swallow_errors:
            raise
        logger.debug("Suppressed exception in agentic_execution: %s", exc)
        return None
    plain_failure = service.consume_last_reply_failure()
    plain_override = service.consume_last_reply_override()
    plain_stop = str(plain_override.get("stop_reason") or "").strip() if isinstance(plain_override, dict) else ""
    if plain_reply.strip() and plain_failure is None and plain_stop not in rejected_stops:
        return plain_reply
    return None


def _sanitize_continuity_fields(
    *,
    message: str,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
    response_language: str | None,
    summary: Any,
    next_step: Any,
    resume_thread: Any,
) -> tuple[str | None, str | None, str | None]:
    context = extract_coaching_context(message, current_file, coach_context)
    scenario = str(context.get("scenario") or "").strip()
    history_mode = str(context.get("history_mode") or "").strip().lower()
    chinese = _prefers_chinese(response_language)

    def _clean(raw: Any, kind: str) -> str | None:
        text = str(raw or "")
        if not text.strip():
            return raw if isinstance(raw, str) else None
        return _sanitize_agentic_continuity_text(
            text, scenario=scenario, learner_message=message, chinese=chinese,
            history_mode=history_mode, field_kind=kind,
            response_language=response_language, coach_context=context, current_file=current_file,
        )

    before_s = str(summary or "").strip()
    before_n = str(next_step or "").strip()
    out_s = _clean(summary, "summary")
    out_n = _clean(next_step, "next_step")
    s_changed = str(out_s or "").strip() != before_s
    n_changed = str(out_n or "").strip() != before_n
    out_rt: str | None = str(resume_thread or "") if resume_thread else None
    if not str(out_rt or "").strip() or s_changed or n_changed:
        out_rt = _agentic_resume_thread_text(out_s, out_n, response_language=response_language)
    if str(out_rt or "").strip():
        cleaned_rt = _clean(out_rt, "resume_thread") or ""
        out_rt = _normalize_visible_resume_thread_text(cleaned_rt, chinese=chinese) if (s_changed or n_changed) else cleaned_rt
    return out_s, out_n, out_rt


def _resolve_generated_images(content: str, runtime_obj: Any, generated_image_ids: list[Any]) -> str:
    if not generated_image_ids and "trainer-image://" not in content:
        return content
    from ..image_generation import resolve_generated_images_in_text

    return resolve_generated_images_in_text(content, runtime_obj, generated_image_ids)


def _downgrade_plain_attachment_delivery(
    delivery: dict[str, Any], *, reason: str = "agent_loop_disabled"
) -> dict[str, Any]:
    if not delivery.get("attachments_delivered_to_model"):
        return delivery
    return {**delivery, "attachments_delivered_to_model": False, "attachments_delivery_path": "not_sent", "attachments_delivery_reason": reason}


async def run_coaching_reply_agentic(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    attachments: list[dict[str, Any]] | None = None,
    protocol: str | None = None,
    max_steps: int | None = None,
    history: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    prepared = await _prepare_agentic_turn(
        service, profile, message, current_file, response_language, answer_mode,
        coach_context, attachments, protocol, max_steps, history,
    )
    if isinstance(prepared, dict):
        return prepared
    delivery = prepared.attachment_delivery
    resolved_profile = prepared.profile
    try:
        result = await prepared.loop.run(prepared.messages)
    except ContextBudgetExhaustedError:
        return service._context_budget_agentic_result(response_language=response_language, attachment_delivery=delivery)
    except Exception as exc:
        logger.warning("Agentic reply failed (%s); falling back to plain LLM reply", exc.__class__.__name__)
        fallback = await service._llm_reply(
            resolved_profile, message, current_file, response_language, answer_mode,
            coach_context=coach_context, history=history,
        )
        fb_s, fb_n = _agentic_fallback_continuity(
            message, current_file=current_file, coach_context=coach_context, response_language=response_language,
        )
        return {
            "content": fallback, "steps": [], "summary": fb_s, "next_step": fb_n,
            "stop_reason": f"agent_error: {exc.__class__.__name__}",
            "resume_thread": _agentic_resume_thread_text(fb_s, fb_n, response_language=response_language),
            "tool_events": [], "fell_back": True, **_downgrade_plain_attachment_delivery(delivery),
        }

    record_selected_skill_usage(
        prepared.runtime_obj, prepared.workspace_id, prepared.session_id, prepared.selected_skills,
        stop_reason=str(getattr(result, "stop_reason", "") or ""),
        final_content=str(getattr(result, "final_content", "") or ""),
        tool_events=[
            dict(ev)
            for step in getattr(result, "steps", []) or []
            for ev in getattr(step, "tool_results", []) or []
            if isinstance(ev, dict)
        ],
    )
    if service._agent_provider_context_budget_exhausted(prepared.provider_obj):
        return service._context_budget_agentic_result(response_language=response_language, attachment_delivery=delivery)
    if result.stop_reason == "provider_error":
        if (failure := agent_provider_failure_result(
            service, prepared.provider_obj, response_language=response_language, attachment_delivery=delivery,
            steps=[step_to_dict(s) for s in result.steps], tool_events=_agent_tool_events(result),
        )) is not None:
            return failure

    fell_back = False
    recovered_stop_reason: str | None = None
    tool_events = _agent_tool_events(result)
    grounded = _agentic_has_grounded_resource_evidence(tool_events)
    final_text = _agent_result_visible_text(result)
    plain_kwargs: dict[str, Any] = {
        "profile": resolved_profile, "message": message, "current_file": current_file,
        "response_language": response_language, "answer_mode": answer_mode,
        "coach_context": coach_context, "history": history,
    }
    if not final_text.strip() and result.stop_reason == "empty_response":
        if getattr(result, "reasoning_text", None) and hasattr(service, "_note_hidden_reasoning"):
            service._note_hidden_reasoning(getattr(service, "_config", None))
        if not tool_events and (plain := await _try_plain_llm_recovery(service, **plain_kwargs, rejected_stops={"empty_response"})):
            final_text, result.stop_reason, result.summary, result.next_step, result.resume_thread = plain, "completed", None, None, None
            delivery = _downgrade_plain_attachment_delivery(delivery)
        if not final_text.strip():
            final_text = service._visible_empty_reply_guidance(
                profile=resolved_profile, message=message, current_file=current_file,
                response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
            )
            if final_text.strip():
                recovered_stop_reason, result.stop_reason = "empty_response", "completed"
    rec_grounded = _agentic_recoverable_grounded_stop_reason(result.stop_reason) if grounded else ""
    if rec_grounded and (plain := await _try_plain_llm_recovery(
        service, **plain_kwargs, rejected_stops={"empty_response", "max_steps", "no_progress"}
    )):
        final_text, result.stop_reason, result.summary, result.next_step, result.resume_thread = plain, "completed", None, None, None
        recovered_stop_reason, fell_back, delivery = rec_grounded, True, _downgrade_plain_attachment_delivery(delivery)
    if str(result.stop_reason or "").strip() == "timeout":
        if isinstance(tr := _build_timeout_recovery_override(
            message, current_file=current_file, coach_context=coach_context, response_language=response_language
        ), dict):
            result.summary = _optional_text(tr.get("summary")) or result.summary
            result.next_step = _optional_text(tr.get("next_step")) or result.next_step
            result.teaching_note = _optional_text(tr.get("teaching_note")) or result.teaching_note
            result.resume_thread = _optional_text(tr.get("resume_thread")) or _agentic_resume_thread_text(
                result.summary, result.next_step, response_language=response_language,
            )
            if (t_reply := str(tr.get("reply") or "").strip()) and _timeout_recovery_should_replace_content(final_text):
                final_text = t_reply
            fell_back = True
    if str(result.stop_reason or "").strip() == "provider_error":
        if not tool_events and _looks_like_tools_unsupported_error(getattr(result, "error", None)):
            if plain := await _try_plain_llm_recovery(
                service, **plain_kwargs, rejected_stops={"empty_response", "provider_error"}, swallow_errors=True
            ):
                final_text, result.stop_reason, result.summary, result.next_step, result.resume_thread, fell_back = (
                    plain, "completed", None, None, None, True
                )
                delivery = _downgrade_plain_attachment_delivery(delivery, reason="tools_not_available")
        if str(result.stop_reason or "").strip() == "provider_error":
            pr = _build_provider_error_recovery_override(
                message, current_file=current_file, coach_context=coach_context,
                response_language=response_language, error_detail=getattr(result, "error", None),
            )
            result.summary = _optional_text(pr.get("summary")) or result.summary
            result.next_step = _optional_text(pr.get("next_step")) or result.next_step
            result.teaching_note = _optional_text(pr.get("teaching_note")) or result.teaching_note
            result.resume_thread = _optional_text(pr.get("resume_thread")) or _agentic_resume_thread_text(
                result.summary, result.next_step, response_language=response_language,
            )
            if p_reply := str(pr.get("reply") or "").strip():
                final_text = p_reply
            fell_back = True
    if not final_text.strip() and result.stop_reason == "coach_finalize":
        if plain := await _try_plain_llm_recovery(
            service, **plain_kwargs, rejected_stops={"empty_response"}, swallow_errors=True
        ):
            final_text, result.stop_reason, delivery = plain, "completed", _downgrade_plain_attachment_delivery(delivery)
    if not final_text.strip():
        final_text = service._visible_empty_reply_guidance(
            profile=resolved_profile, message=message, current_file=current_file,
            response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
        )
    final_text = service._sanitize_agentic_visible_reply(
        final_text, profile=resolved_profile, message=message, current_file=current_file,
        response_language=response_language, answer_mode=answer_mode, coach_context=coach_context, tool_events=tool_events,
    )
    tool_events.extend(
        await _maybe_auto_verify_practice_current_file(
            registry=prepared.registry, context=prepared.context, tool_events=tool_events,
            message=message, content=final_text, current_file=current_file, coach_context=coach_context,
        )
    )
    if (guard := _agentic_practice_completion_guard(
        content=final_text, tool_events=tool_events, message=message,
        current_file=current_file, coach_context=coach_context, response_language=response_language,
    )) is not None:
        final_text, result.summary, result.next_step, result.stop_reason = (
            guard["content"], guard["summary"], guard["next_step"], guard["stop_reason"],
        )
    else:
        summary, next_step = _agentic_completion_continuity(
            message, current_file=current_file, coach_context=coach_context,
            response_language=response_language, content=final_text,
        )
        if not str(result.summary or "").strip():
            result.summary = summary
        if not str(result.next_step or "").strip():
            result.next_step = next_step
    result.summary, result.next_step, result.resume_thread = _sanitize_continuity_fields(
        message=message, current_file=current_file, coach_context=coach_context, response_language=response_language,
        summary=result.summary, next_step=result.next_step, resume_thread=getattr(result, "resume_thread", None),
    )
    final_text = _resolve_generated_images(
        final_text, prepared.runtime_obj, list(prepared.context.extra.get("generated_image_ids") or []),
    )
    resolved_model = service._resolve_model() if hasattr(service, "_resolve_model") else ""
    raw_real_usage = (
        getattr(result, "latest_step_usage", None)
        or getattr(result, "usage", None)
        or prepared.context.extra.get("_latest_step_provider_usage")
        or prepared.context.extra.get("_last_provider_usage")
    )
    latest_token_usage = build_latest_token_usage(raw_real_usage, model=resolved_model)
    if latest_token_usage is not None and hasattr(service, "_record_last_reply_usage"):
        service._record_last_reply_usage(latest_token_usage, model=resolved_model)
    token_usage = build_agentic_token_usage(prepared.messages, final_text, tool_events)
    if latest_token_usage is not None:
        token_usage = {
            **token_usage,
            "prompt_tokens": latest_token_usage["prompt_tokens"],
            "completion_tokens": latest_token_usage["completion_tokens"],
            "cached_tokens": latest_token_usage["cached_tokens"],
            "total_tokens": latest_token_usage["total_tokens"],
        }
    return {
        "content": final_text,
        "steps": [step_to_dict(s) for s in result.steps],
        "summary": result.summary,
        "next_step": result.next_step,
        "stop_reason": result.stop_reason,
        "decision": getattr(result, "decision", None),
        "blocker": getattr(result, "blocker", None),
        "teaching_note": getattr(result, "teaching_note", None),
        "resume_thread": getattr(result, "resume_thread", None),
        "confidence": getattr(result, "confidence", None),
        "evidence": getattr(result, "evidence", None),
        "tool_events": tool_events,
        "fell_back": fell_back,
        "recovered_stop_reason": recovered_stop_reason,
        "token_usage": token_usage,
        **({"latest_token_usage": latest_token_usage} if latest_token_usage is not None else {}),
        **({"reasoning_text": result.reasoning_text} if getattr(result, "reasoning_text", None) else {}),
        **(
            {"reasoning_duration_ms": result.reasoning_duration_ms}
            if isinstance(getattr(result, "reasoning_duration_ms", None), int)
            else {}
        ),
        **delivery,
    }


async def recover_agentic_stream_final_event(
    service: Any,
    event: dict[str, Any],
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None,
    response_language: str | None,
    answer_mode: str | None,
    coach_context: dict[str, Any] | None,
    history: list[dict[str, str]] | None,
    tool_events: list[dict[str, Any]],
) -> dict[str, Any]:
    final_event = dict(event)
    content = _strip_internal_coach_meta(str(final_event.get("content") or ""))
    final_event["content"] = content
    stop_reason = str(final_event.get("stop_reason") or "").strip()
    grounded = _agentic_has_grounded_resource_evidence(tool_events)
    rec_grounded = _agentic_recoverable_grounded_stop_reason(stop_reason) if grounded else ""
    needs_empty = not content.strip() and stop_reason == "empty_response"
    needs_finalize = not content.strip() and stop_reason == "coach_finalize"

    if stop_reason == "timeout":
        if isinstance(tr := _build_timeout_recovery_override(
            message, current_file=current_file, coach_context=coach_context, response_language=response_language,
        ), dict):
            rc = str(tr.get("reply") or "").strip()
            final_event["content"] = rc if rc and _timeout_recovery_should_replace_content(content) else content
            for key in ("summary", "next_step", "teaching_note", "resume_thread"):
                final_event[key] = tr.get(key)
            final_event["fell_back"] = True
        return final_event
    if stop_reason == "provider_error":
        pr = _build_provider_error_recovery_override(
            message, current_file=current_file, coach_context=coach_context,
            response_language=response_language, error_detail=str(final_event.get("error") or "").strip() or None,
        )
        final_event["content"] = str(pr.get("reply") or content).strip()
        for key in ("summary", "next_step", "teaching_note", "resume_thread"):
            final_event[key] = pr.get(key)
        final_event["fell_back"] = True
        return final_event
    if not (needs_empty or needs_finalize or rec_grounded) or (needs_empty and tool_events):
        return final_event

    if plain := await _try_plain_llm_recovery(
        service, profile=profile, message=message, current_file=current_file,
        response_language=response_language, answer_mode=answer_mode,
        coach_context=coach_context, history=history,
        rejected_stops={"empty_response", "max_steps", "no_progress"},
    ):
        final_event.update({"content": plain, "stop_reason": "completed", "summary": None, "next_step": None, "resume_thread": None})
        if rec_grounded:
            final_event["recovered_stop_reason"] = rec_grounded
            final_event["fell_back"] = True
    return final_event


def visible_agentic_final_event(
    service: Any,
    event: dict[str, Any],
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None,
    response_language: str | None,
    answer_mode: str | None,
    coach_context: dict[str, Any] | None,
    tool_events: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    final_event = dict(event)
    content = service._sanitize_agentic_visible_reply(
        str(final_event.get("content") or ""),
        profile=profile, message=message, current_file=current_file,
        response_language=response_language, answer_mode=answer_mode,
        coach_context=coach_context, tool_events=tool_events,
    )
    final_event["content"] = content
    for key in ("summary", "next_step"):
        if str(final_event.get(key) or "").strip():
            final_event[key] = _strip_internal_coach_meta(str(final_event[key]))
    if str(final_event.get("resume_thread") or "").strip():
        final_event["resume_thread"] = _visible_model_text(str(final_event["resume_thread"]))
    if (guard := _agentic_practice_completion_guard(
        content=content, tool_events=tool_events or [], message=message,
        current_file=current_file, coach_context=coach_context, response_language=response_language,
    )) is not None:
        final_event.update(guard)
        if rt := _agentic_resume_thread_text(final_event.get("summary"), final_event.get("next_step"), response_language=response_language):
            final_event["resume_thread"] = rt
        return final_event

    summary, next_step = _agentic_completion_continuity(
        message, current_file=current_file, coach_context=coach_context,
        response_language=response_language, content=content,
    )
    if not str(final_event.get("summary") or "").strip():
        final_event["summary"] = _strip_internal_coach_meta(summary)
    if not str(final_event.get("next_step") or "").strip():
        final_event["next_step"] = _strip_internal_coach_meta(next_step)
    final_event["summary"], final_event["next_step"], final_event["resume_thread"] = _sanitize_continuity_fields(
        message=message, current_file=current_file, coach_context=coach_context, response_language=response_language,
        summary=final_event.get("summary"), next_step=final_event.get("next_step"), resume_thread=final_event.get("resume_thread"),
    )
    if not content.strip():
        summary_text = str(final_event.get("summary") or "").strip()
        final_event["content"] = summary_text or service._visible_empty_reply_guidance(
            profile=profile, message=message, current_file=current_file,
            response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
        )
    return final_event


async def run_coaching_reply_agentic_stream(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    attachments: list[dict[str, Any]] | None = None,
    protocol: str | None = None,
    max_steps: int | None = None,
    history: list[dict[str, str]] | None = None,
):
    prepared = await _prepare_agentic_turn(
        service, profile, message, current_file, response_language, answer_mode,
        coach_context, attachments, protocol, max_steps, history,
    )
    if isinstance(prepared, dict):
        yield {
            "type": "final",
            **{k: v for k, v in prepared.items() if k not in {"steps", "tool_events"}},
            **({"fell_back": False} if prepared.get("stop_reason") == "context_budget_exhausted" else {}),
        }
        return
    delivery = prepared.attachment_delivery
    resolved_profile = prepared.profile
    try:
        native_stream_available = prepared.provider_obj.call_stream is not None
        if not native_stream_available:
            detail = "The configured provider does not expose native streaming; Trainer cannot continue this streaming action."
            summary = service.provider_failure_summary("streaming_unavailable", response_language)
            next_step = service.provider_failure_next_step("streaming_unavailable", response_language)
            yield {"type": "error", "detail": detail, "category": "streaming_unavailable", "recoverable": True, "terminal": True, "degraded": False}
            yield {
                "type": "final",
                "content": service.provider_failure_reply("streaming_unavailable", detail, response_language),
                "summary": summary,
                "next_step": next_step,
                "resume_thread": _agentic_resume_thread_text(summary, next_step, response_language=response_language),
                "stop_reason": "streaming_unavailable",
                "fell_back": False,
                "recoverable": True,
                **delivery,
            }
            return

        buffered_text, streamed_visible_text = "", ""
        tool_events: list[dict[str, Any]] = []
        holdback_chars = _stream_holdback_chars(response_language)
        closed_book_active = is_closed_book_turn(coach_context if isinstance(coach_context, dict) else None)
        learner = (
            LearnerCode.for_turn(current_file=current_file, message=message)
            if closed_book_active else LearnerCode(names=frozenset(), sources=())
        )
        code_note = learner_code_note(chinese=_prefers_chinese(response_language))

        def guardable(buffered: str) -> str:
            visible = _streamable_visible_prefix(buffered)
            return streamable_learner_reply(visible, learner, note=code_note) if closed_book_active else visible

        def safe_direct_reply_prefix() -> str:
            if not native_stream_available or (isinstance(coach_context, dict) and bool(coach_context.get("exercise_prompt"))):
                return ""
            visible = _clip_before_trainer_image_ref(guardable(buffered_text))
            if not visible or len(visible) <= holdback_chars:
                return ""
            available = visible if holdback_chars <= 0 else visible[:-holdback_chars]
            return available[len(streamed_visible_text) :] if available.startswith(streamed_visible_text) else ""

        pending_tool_error: dict[str, Any] | None = None
        async for event in prepared.loop.run_stream(prepared.messages):
            if service._agent_provider_context_budget_exhausted(prepared.provider_obj):
                yield {"type": "final", **service._context_budget_agentic_result(response_language=response_language, attachment_delivery=delivery)}
                return
            event_type = str(event.get("type") or "")
            if event_type == "step":
                if (
                    event.get("continuation") is not True
                    and buffered_text
                    and not buffered_text.endswith("\n\n")
                ):
                    stripped = buffered_text.rstrip()
                    if len(stripped) >= len(streamed_visible_text):
                        buffered_text = stripped + "\n\n"
                    else:
                        buffered_text += "\n" if buffered_text.endswith("\n") else "\n\n"
                yield event
                continue
            if (
                event_type == "reasoning_delta"
                or (event_type == "provider_activity" and event.get("phase") == "model_reasoning")
            ) and hasattr(service, "_note_hidden_reasoning"):
                service._note_hidden_reasoning(getattr(service, "_config", None))
            if event_type in {"tool_call", "tool_result"}:
                tool_events.append(dict(event))
            if event_type == "process_note":
                if event.get("promoted_from_text") is True:
                    buffered_text = ""
                    streamed_visible_text = ""
                yield event
                continue
            if event_type == "text":
                buffered_text += str(event.get("delta") or "")
                if event.get("safe_to_stream") is True:
                    visible = _clip_before_trainer_image_ref(guardable(buffered_text))
                    if visible and visible.startswith(streamed_visible_text):
                        if safe_delta := visible[len(streamed_visible_text) :]:
                            streamed_visible_text = visible
                            yield {"type": "text", "delta": safe_delta, "safe_to_stream": True}
                elif safe_delta := safe_direct_reply_prefix():
                    streamed_visible_text += safe_delta
                    yield {"type": "text", "delta": safe_delta, "safe_to_stream": True}
                continue
            if event_type == "final":
                record_selected_skill_usage(
                    prepared.runtime_obj, prepared.workspace_id, prepared.session_id, prepared.selected_skills,
                    stop_reason=str(event.get("stop_reason") or ""), final_content=str(event.get("content") or ""), tool_events=tool_events,
                )
                if event.get("stop_reason") == "provider_error":
                    if (
                        not tool_events and not streamed_visible_text
                        and (pending_tool_error is not None or _looks_like_tools_unsupported_error(event.get("error") or event.get("detail")))
                    ):
                        service.clear_last_reply_state()
                        plain_chunks: list[str] = []
                        try:
                            async for chunk in service.coaching_reply_stream(
                                resolved_profile, message, current_file,
                                response_language=response_language, answer_mode=answer_mode,
                                coach_context=coach_context, history=history,
                            ):
                                if chunk:
                                    plain_chunks.append(chunk)
                                    streamed_visible_text += chunk
                                    yield {"type": "text", "delta": chunk, "safe_to_stream": True}
                        except Exception as exc:
                            logger.debug("Suppressed exception in agentic_execution: %s", exc)
                            plain_chunks = []
                        plain_failure = service.consume_last_reply_failure()
                        if (plain_text := "".join(plain_chunks).strip()) and plain_failure is None:
                            plain_usage = service.peek_last_reply_usage() if hasattr(service, "peek_last_reply_usage") else None
                            plain_reasoning = service.peek_last_reply_reasoning() if hasattr(service, "peek_last_reply_reasoning") else None
                            yield {
                                "type": "final", "content": plain_text, "summary": None, "next_step": None,
                                "stop_reason": "completed", "fell_back": True,
                                **({"latest_token_usage": plain_usage} if isinstance(plain_usage, dict) else {}),
                                **({"reasoning_text": plain_reasoning["text"]} if isinstance(plain_reasoning, dict) and plain_reasoning.get("text") else {}),
                                **({"reasoning_duration_ms": plain_reasoning["duration_ms"]} if isinstance(plain_reasoning, dict) and isinstance(plain_reasoning.get("duration_ms"), int) else {}),
                                **_downgrade_plain_attachment_delivery(delivery, reason="tools_not_available"),
                            }
                            return
                    if pending_tool_error is not None:
                        yield pending_tool_error
                        pending_tool_error = None
                    if (tf := agent_provider_failure_result(
                        service, prepared.provider_obj, response_language=response_language,
                        attachment_delivery=delivery, steps=[], tool_events=tool_events,
                    )) is not None:
                        yield {"type": "final", **tf}
                        return
                final_content_str = str(event.get("content") or "")
                if not final_content_str.strip():
                    event = {**event, "content": buffered_text}
                elif (
                    streamed_visible_text
                    and buffered_text.startswith(streamed_visible_text)
                    and not final_content_str.startswith(streamed_visible_text)
                    and final_content_str.strip() in buffered_text
                ):
                    event = {**event, "content": buffered_text}
                if event.get("reasoning_text") and hasattr(service, "_note_hidden_reasoning"):
                    service._note_hidden_reasoning(getattr(service, "_config", None))
                event = await service._recover_agentic_stream_final_event(
                    event, profile=resolved_profile, message=message, current_file=current_file,
                    response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
                    history=history, tool_events=tool_events,
                )
                for auto_event in await _maybe_auto_verify_practice_current_file(
                    registry=prepared.registry, context=prepared.context, tool_events=tool_events,
                    message=message, content=str(event.get("content") or ""), current_file=current_file, coach_context=coach_context,
                ):
                    tool_events.append(auto_event)
                    yield auto_event
                event = service._visible_agentic_final_event(
                    event, profile=resolved_profile, message=message, current_file=current_file,
                    response_language=response_language, answer_mode=answer_mode, coach_context=coach_context, tool_events=tool_events,
                )
                resolved_content = _resolve_generated_images(
                    str(event.get("content") or ""), prepared.runtime_obj,
                    list(prepared.context.extra.get("generated_image_ids") or []),
                )
                resolved_model = service._resolve_model() if hasattr(service, "_resolve_model") else ""
                raw_real_usage = (
                    event.get("latest_step_usage")
                    or event.get("usage")
                    or prepared.context.extra.get("_latest_step_provider_usage")
                    or prepared.context.extra.get("_last_provider_usage")
                )
                latest_token_usage = build_latest_token_usage(raw_real_usage, model=resolved_model)
                if latest_token_usage is not None and hasattr(service, "_record_last_reply_usage"):
                    service._record_last_reply_usage(latest_token_usage, model=resolved_model)
                token_usage = build_agentic_token_usage(prepared.messages, resolved_content, tool_events)
                if latest_token_usage is not None:
                    token_usage = {
                        **token_usage,
                        "prompt_tokens": latest_token_usage["prompt_tokens"],
                        "completion_tokens": latest_token_usage["completion_tokens"],
                        "cached_tokens": latest_token_usage["cached_tokens"],
                        "total_tokens": latest_token_usage["total_tokens"],
                    }
                event = {
                    **event,
                    "content": resolved_content,
                    "visible_finalized": True,
                    "token_usage": token_usage,
                    **({"latest_token_usage": latest_token_usage} if latest_token_usage is not None else {}),
                }
            elif event_type == "error":
                raw_error_detail = event.get("detail")
                event = {**event, "recoverable": event.get("recoverable", True), "terminal": event.get("terminal", False), "degraded": event.get("degraded", True)}
                if (tf := agent_provider_failure_result(
                    service, prepared.provider_obj, response_language=response_language,
                    attachment_delivery=delivery, steps=[], tool_events=tool_events,
                )) is not None:
                    event = {"type": "error", "detail": tf["content"], "category": tf["stop_reason"], "retryable": tf["retryable"], "recoverable": True, "terminal": False, "degraded": True}
                if not tool_events and not streamed_visible_text and (
                    _looks_like_tools_unsupported_error(raw_error_detail)
                    or _looks_like_tools_unsupported_error(event.get("detail"))
                ):
                    pending_tool_error = dict(event)
                    continue
            yield event
    except ContextBudgetExhaustedError:
        yield {
            "type": "final", "content": service._context_budget_status_reply(response_language),
            "summary": None, "next_step": None, "stop_reason": "context_budget_exhausted", "fell_back": False, **delivery,
        }
    except Exception as exc:
        logger.warning("Agentic stream failed (%s); falling back to error scaffold", exc.__class__.__name__)
        fb_s, fb_n = _agentic_fallback_continuity(
            message, current_file=current_file, coach_context=coach_context, response_language=response_language,
        )
        yield {
            "type": "error", "detail": redact_provider_error(exc, api_key=service._api_key),
            "category": exc.__class__.__name__, "recoverable": True, "terminal": False, "degraded": True,
        }
        yield {
            "type": "final",
            "content": service._error_reply(exc, response_language=response_language),
            "summary": fb_s,
            "next_step": fb_n,
            "resume_thread": _agentic_resume_thread_text(fb_s, fb_n, response_language=response_language),
            "stop_reason": "agent_error",
            **delivery,
        }
