"""Consolidated `turn_summary` domain helpers."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from ...core.models import (
    CoachingState,
    CoachTurnSummary,
    LearningPlan,
    SessionMessageRequest,
    TaskSpec,
    TurnRequest,
    WorkbenchSnapshot,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ...core.workspace_scope_runtime import (
    leftover_formal_plan_is_live_for_fill,
    live_coach_stage_label,
)
from ...core.workspace_snapshot_overlay import (
    live_plan_update_heading,
    live_task_heading,
    live_task_label,
    live_task_suggested_reason,
    live_task_suggested_title,
)
from ...features.workspace.classifier import (
    is_code_like_current_file,
)
from ...llm.provider_service import ProviderService
from ...llm.resource_message_parts import build_resource_display_parts
from ...platform.text import (
    localized_text,
    normalized_object_mapping,
)
from ..coach_language_alignment import (
    ensure_coach_turn_payload,
    language_aligned_context_list,
    language_aligned_context_text,
)
from ..coach_text_sanitizer import (
    strip_visible_next_step_prefix,
)
from .common import (
    PROVIDER_REPLY_STOP_REASONS,
    active_plan_stage,
    attachment_delivery_line,
    build_resume_thread_text,
    coach_turn_summary_text,
    fresh_lane_keeps_review_signals,
    normalize_agent_tool_arguments,
    normalize_current_file_payload,
    summarize_support_categories,
    unique_text_items,
)
from .guided_focus import guided_focus_display_value, should_preserve_active_thread_for_scenario

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

logger = logging.getLogger(__name__)

def consume_provider_reply_failure_override(
    *,
    coaching_service: ProviderService,
    snapshot: WorkbenchSnapshot,
    coach_turn: dict[str, object],
    message: str | None,
    response_language: str | None,
    workspace_id: str | None = None,
) -> tuple[str, dict[str, object], dict[str, object]] | None:
    failure = coaching_service.consume_last_reply_failure()
    if not isinstance(failure, dict):
        return None
    category = str(failure.get("error_category") or "").strip() or "unknown"
    if category not in PROVIDER_REPLY_STOP_REASONS:
        return None
    detail = str(failure.get("detail") or "").strip()
    summary = coaching_service.provider_failure_summary(category, response_language)
    next_step = coaching_service.provider_failure_next_step(category, response_language)
    blocker = summary
    teaching_note = localized_text(
        "Keep the current plan and thread intact; unblock the provider path first, then resume from the same next step.",
        "\u5148\u4fdd\u6301\u5f53\u524d\u8ba1\u5212\u548c thread \u4e0d\u53d8\uff0c\u5148\u628a provider \u94fe\u8def\u4fee\u901a\uff0c\u518d\u4ece\u540c\u4e00\u4e2a\u4e0b\u4e00\u6b65\u7ee7\u7eed\u3002",
        response_language,
    )
    resume_thread = build_resume_thread_text(
        summary,
        next_step,
        response_language=response_language,
    )
    if snapshot.coaching_state:
        snapshot.coaching_state = snapshot.coaching_state.model_copy(
            update={
                "summary": summary,
                "next_step": next_step,
                "resume_thread": resume_thread,
            }
        )
    provider_failure_meta: dict[str, object] = {
        "summary": summary,
        "next_step": next_step,
        "blocker": blocker,
        "teaching_note": teaching_note,
        "resume_thread": resume_thread,
        "stop_reason": category,
        "error_category": category,
        "detail": detail,
        "retryable": bool(failure.get("retryable")),
        "status_code": failure.get("status_code"),
        "provider_reachable": failure.get("provider_reachable"),
        "model_supported": failure.get("model_supported"),
        "fell_back": True,
    }
    return (
        coaching_service.provider_failure_reply(
            category,
            detail or None,
            response_language,
        ),
        ensure_coach_turn_payload(
            merge_agent_finalize_into_coach_turn(
                coach_turn,
                summary=summary,
                next_step=next_step,
                blocker=blocker,
                resume_thread=resume_thread,
                teaching_note=teaching_note,
            ),
            coach_turn,
        ),
        provider_failure_meta,
    )


def build_empty_response_visible_reply(
    *,
    summary: object,
    next_step: object,
    response_language: str | None,
) -> str:
    summary_text = str(summary or "").strip() or localized_text(
        "The provider returned an empty visible answer, so this turn cannot be treated as complete.",
        "\u0070\u0072\u006f\u0076\u0069\u0064\u0065\u0072 \u8fd4\u56de\u4e86\u7a7a\u7684\u53ef\u89c1\u56de\u7b54\uff0c\u6240\u4ee5\u8fd9\u8f6e\u4e0d\u80fd\u7b97\u5b8c\u6210\u3002",
        response_language,
    )
    next_step_text = str(next_step or "").strip() or localized_text(
        "Retry the turn and require one visible, verifiable conclusion.",
        "\u91cd\u8bd5\u8fd9\u4e00\u8f6e\uff0c\u5e76\u8981\u6c42\u8fd4\u56de\u4e00\u4e2a\u53ef\u89c1\u3001\u53ef\u9a8c\u8bc1\u7684\u7ed3\u8bba\u3002",
        response_language,
    )
    return localized_text(
        (
            f"{summary_text}\n\n"
            "The provider returned an empty visible answer, so Trainer kept this turn "
            "recoverable instead of pretending the model completed it.\n\n"
            f"Next step: {next_step_text}"
        ),
        (
            f"{summary_text}\n\n"
            "\u0070\u0072\u006f\u0076\u0069\u0064\u0065\u0072 \u8fd4\u56de\u4e86\u7a7a\u7684\u53ef\u89c1\u56de\u7b54\uff0c\u6240\u4ee5 Trainer "
            "\u4f1a\u628a\u8fd9\u4e00\u8f6e\u4fdd\u6301\u4e3a\u53ef\u6062\u590d\u72b6\u6001\uff0c\u800c\u4e0d\u662f\u5047\u88c5 model "
            "\u5df2\u7ecf\u5b8c\u6210\u3002\n\n"
            f"\u4e0b\u4e00\u6b65\uff1a{next_step_text}"
        ),
        response_language,
    )


def consume_provider_empty_reply_override(
    *,
    coaching_service: ProviderService,
    snapshot: WorkbenchSnapshot,
    coach_turn: dict[str, object],
    response_language: str | None,
    assistant_content: str,
) -> tuple[str, dict[str, object], dict[str, object]] | None:
    override = coaching_service.consume_last_reply_override()
    if not isinstance(override, dict):
        return None
    stop_reason = str(override.get("stop_reason") or "").strip()
    if stop_reason != "empty_response":
        return None
    summary = str(override.get("summary") or "").strip() or localized_text(
        "The provider returned an empty visible answer, so I kept the same coaching thread moving locally.",
        "provider \u8fd4\u56de\u4e86\u7a7a\u7684\u53ef\u89c1\u7b54\u6848\uff0c\u6240\u4ee5\u6211\u5148\u5728\u672c\u5730\u628a\u540c\u4e00\u6761\u6559\u7ec3 thread \u63a5\u7eed\u4e0b\u53bb\u3002",
        response_language,
    )
    next_step = str(override.get("next_step") or "").strip() or localized_text(
        "Retry the same turn and require one visible conclusion.",
        "\u91cd\u8bd5\u540c\u4e00\u8f6e\uff0c\u5e76\u8981\u6c42\u7ed9\u51fa\u4e00\u4e2a\u53ef\u89c1\u7ed3\u8bba\u3002",
        response_language,
    )
    blocker = str(override.get("blocker") or "").strip() or summary
    teaching_note = str(override.get("teaching_note") or "").strip() or localized_text(
        "Keep the same learning lane and ask for one visible, verifiable conclusion on the next turn.",
        "\u7ee7\u7eed\u7559\u5728\u540c\u4e00\u6761\u5b66\u4e60\u4e3b\u7ebf\u91cc\uff0c\u4e0b\u4e00\u8f6e\u53ea\u8981\u6c42\u4e00\u4e2a\u53ef\u89c1\u3001\u53ef\u9a8c\u8bc1\u7684\u7ed3\u8bba\u3002",
        response_language,
    )
    resume_thread = str(override.get("resume_thread") or "").strip() or build_resume_thread_text(
        summary,
        next_step,
        response_language=response_language,
    )
    if snapshot.coaching_state:
        snapshot.coaching_state = snapshot.coaching_state.model_copy(
            update={
                "summary": summary,
                "next_step": next_step,
                "resume_thread": resume_thread,
            }
        )
    visible_reply = localized_text(
        f"{summary}\n\nThe provider returned an empty visible answer, so Trainer kept this turn recoverable instead of pretending the model completed it.\n\nNext step: {next_step}",
        f"{summary}\n\nprovider 返回了空的可见答案，所以 Trainer 先把这一轮保持为可恢复状态，而不是假装 model 已经完成。\n\n下一步：{next_step}",
        response_language,
    )
    visible_reply = build_empty_response_visible_reply(
        summary=summary,
        next_step=next_step,
        response_language=response_language,
    )
    empty_response_meta: dict[str, object] = {
        "summary": summary,
        "next_step": next_step,
        "blocker": blocker,
        "teaching_note": teaching_note,
        "resume_thread": resume_thread,
        "stop_reason": "empty_response",
        "fell_back": True,
    }
    return (
        visible_reply,
        ensure_coach_turn_payload(
            merge_agent_finalize_into_coach_turn(
                coach_turn,
                summary=summary,
                next_step=next_step,
                blocker=blocker,
                resume_thread=resume_thread,
                teaching_note=teaching_note,
            ),
            coach_turn,
        ),
        empty_response_meta,
    )


def coach_artifact_title(
    scenario: str,
    response_language: str | None,
    *,
    task: TaskSpec | None = None,
    plan: LearningPlan | None = None,
    evaluation_summary: str | None = None,
    snapshot: WorkbenchSnapshot | None = None,
    runtime: dict[str, object] | None = None,
) -> str:
    if scenario == "idea_implementation":
        return localized_text(
            "Implementation path",
            "实现路径",
            response_language,
        )
    if scenario == "onboarding":
        return localized_text(
            "Coach intake",
            "\u6559\u7ec3\u521d\u6b21\u4e86\u89e3",
            response_language,
        )
    if scenario == "project_idea":
        return localized_text(
            "Training opportunity",
            "训练机会",
            response_language,
        )
    if scenario == "project_adaptation":
        return localized_text(
            "Adaptation boundary",
            "\u6539\u9020\u8fb9\u754c",
            response_language,
        )
    if scenario == "project_sourcing":
        return localized_text(
            "Source recommendation",
            "\u9879\u76ee\u6765\u6e90\u5efa\u8bae",
            response_language,
        )
    if scenario == "principle":
        return localized_text(
            "Principle to hold onto",
            "\u6838\u5fc3\u539f\u7406",
            response_language,
        )
    if scenario == "review":
        return localized_text(
            "Review focus",
            "评审重点",
            response_language,
        )
    if scenario == "plan":
        return live_plan_update_heading(
            plan=plan,
            runtime=runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot),
            existing=runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot),
            fallback=localized_text("Plan update", "\u8ba1\u5212\u66f4\u65b0", response_language),
        )
    if scenario in {"task", "next_task"}:
        leftover_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
        return live_task_heading(
            plan=plan,
            task=task,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            task_title=task.title if task else "",
            fallback=localized_text("Practice task", "训练任务", response_language),
        )
    return localized_text("Coach note", "\u6559\u7ec3\u63d0\u793a", response_language)


def coach_focus_bundle(
    runtime: TrainerRuntime,
    *,
    memory,
    response_language: str | None,
    scenario: str,
    coaching_state: CoachingState | None,
    message: str | None = None,
    task: TaskSpec | None = None,
    plan: LearningPlan | None = None,
    grounding_context: dict[str, object] | None = None,
    snapshot: WorkbenchSnapshot | None = None,
) -> dict[str, object]:
    from .continuity import resolve_coach_focus_and_continuity

    shared = resolve_coach_focus_and_continuity(
        runtime,
        memory=memory,
        response_language=response_language,
        scenario=scenario,
        coaching_state=coaching_state,
        message=message,
        task=task,
        plan=plan,
        grounding_context=grounding_context,
        snapshot=snapshot,
    )
    stage_focus = shared["stage_focus"]
    task_focus = shared["task_focus"]
    fresh_lane = bool(shared["fresh_lane"])
    suppress_review_signals = bool(shared["suppress_review_signals"])
    lane_focus = str(shared["lane_focus"] or "")
    relationship_stage = str(shared["relationship_stage"])
    first_turn_priority = str(shared["first_turn_priority"] or "")
    strategy_preference_summary = str(shared["strategy_preference_summary"] or "")
    maturity_tier = str(shared["maturity_tier"])
    topic_thread_state = str(shared["topic_thread_state"])

    recent_teaching_signals: list[str] = []
    workspace = getattr(memory, "workspace", {}) or {}
    if not fresh_lane:
        for candidate in (
            workspace.get("latest_turn_teaching_signal") if isinstance(workspace, dict) else None,
            memory.teaching_observations[0] if getattr(memory, "teaching_observations", []) else None,
        ):
            normalized = str(candidate or "").strip()
            if normalized and normalized not in recent_teaching_signals:
                recent_teaching_signals.append(normalized)
    current_focus = memory.current_focus
    review_rhythm = memory.review_rhythm
    if (
        not review_rhythm
        and scenario in {"next_task", "review", "review_reflection"}
        and memory.due_reviews
    ):
        due_concept = str(memory.due_reviews[0].concept or "current review").strip()
        review_rhythm = localized_text(
            f"Review '{due_concept}' before opening another lane.",
            f"先回看「{due_concept}」，再开启新的主线。",
            response_language,
        )
    teaching_observations = list(memory.teaching_observations[:3])
    recent_wins = list(memory.recent_wins[:2])
    if fresh_lane:
        current_focus = lane_focus or current_focus
        if suppress_review_signals:
            review_rhythm = ""
        teaching_observations = []
        recent_wins = []
    elif not current_focus and coaching_state:
        current_focus = coaching_state.summary
    visible_current_focus = guided_focus_display_value(
        current_focus,
        scenario=scenario,
        response_language=response_language,
    )
    visible_review_rhythm = (
        language_aligned_context_text(review_rhythm, response_language) or str(review_rhythm or "").strip()
    )
    visible_next_step = strip_visible_next_step_prefix(
        language_aligned_context_text(
            coaching_state.next_step if coaching_state else "",
            response_language,
        )
        or (coaching_state.next_step if coaching_state else "")
    )
    visible_strategy_preference_summary = language_aligned_context_text(
        strategy_preference_summary,
        response_language,
    ) or strategy_preference_summary
    return {
        "current_focus": visible_current_focus,
        "review_rhythm": visible_review_rhythm,
        "next_step": visible_next_step,
        "active_stage": stage_focus,
        "active_task": task_focus,
        "scenario": scenario,
        "relationship_stage": relationship_stage,
        "user_relationship_maturity": maturity_tier,
        "topic_thread_state": topic_thread_state,
        "first_turn_priority": first_turn_priority,
        "strategy_preference_summary": visible_strategy_preference_summary,
        "teaching_observations": language_aligned_context_list(
            teaching_observations,
            response_language,
        ),
        "recent_wins": language_aligned_context_list(
            recent_wins,
            response_language,
        ),
        "recent_teaching_signals": language_aligned_context_list(
            recent_teaching_signals[:2],
            response_language,
        ),
        "due_review_count": len(memory.due_reviews),
        "language": response_language or "en-US",
    }


def build_message_support(
    request: TurnRequest | SessionMessageRequest,
    coach_turn: dict[str, object] | None = None,
    attachment_delivery: dict[str, object] | None = None,
) -> dict[str, object] | None:
    response_language = request.response_language
    current_file = request.current_file
    coach_context = (
        normalized_object_mapping(coach_turn.get("coach_context"))
        if isinstance(coach_turn, dict)
        else None
    ) or {}
    coach_scenario = str(coach_turn.get("scenario") or "").strip() if isinstance(coach_turn, dict) else ""
    if coach_scenario == "function_guidance" and not is_code_like_current_file(
        normalize_current_file_payload(current_file)
    ):
        current_file = None
    categories: list[str] = []
    lines: list[str] = []

    def push_category(value: str) -> None:
        normalized = value.strip()
        if normalized and normalized not in categories:
            categories.append(normalized)

    def push_line(value: str | None) -> None:
        normalized = str(value or "").strip()
        if normalized and normalized not in lines:
            lines.append(normalized)

    if current_file:
        current_file_name = str(current_file.path or "").replace("\\", "/").rsplit("/", 1)[-1]
        if current_file_name:
            push_category(localized_text("the current file", "\u5f53\u524d\u6587\u4ef6", response_language))
            push_line(
                localized_text(
                    f"Current file: {current_file_name}",
                    f"\u5f53\u524d\u6587\u4ef6\uff1a{current_file_name}",
                    response_language,
                )
            )
        if current_file.selection_range:
            push_category(localized_text("the current selection", "\u5f53\u524d\u9009\u533a", response_language))
            push_line(
                localized_text(
                    f"Selection: {current_file.selection_range}",
                    f"\u9009\u533a\uff1a{current_file.selection_range}",
                    response_language,
                )
            )
        diagnostics = current_file.diagnostics or []
        if diagnostics:
            push_category(localized_text("recent diagnostics", "\u6700\u8fd1\u8bca\u65ad", response_language))
            push_line(
                localized_text(
                    f"Diagnostics: {len(diagnostics)} item(s)",
                    f"\u8bca\u65ad\uff1a{len(diagnostics)} \u9879",
                    response_language,
                )
            )
        related_files = current_file.related_files or []
        related_names: list[str] = []
        for item in related_files[:3]:
            path_value = item.get("path")
            normalized = str(path_value or "").replace("\\", "/").rsplit("/", 1)[-1]
            if normalized:
                related_names.append(normalized)
        if related_names:
            push_category(localized_text("related files", "\u76f8\u5173\u6587\u4ef6", response_language))
            push_line(
                localized_text(
                    f"Related files: {', '.join(related_names)}",
                    f"\u76f8\u5173\u6587\u4ef6\uff1a{'\u3001'.join(related_names)}",
                    response_language,
                )
            )

    requested_resources = coach_context.get("requested_resources")
    if isinstance(requested_resources, list) and requested_resources:
        resource_titles: list[str] = []
        for item in requested_resources[:3]:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or item.get("name") or item.get("id") or "").strip()
            if title:
                resource_titles.append(title)
        if resource_titles:
            push_category(localized_text("attached resources", "\u9644\u5e26\u8d44\u6599", response_language))
            push_line(
                localized_text(
                    f"Attached resources: {', '.join(resource_titles)}",
                    f"\u9644\u5e26\u8d44\u6599\uff1a{'\u3001'.join(resource_titles)}",
                    response_language,
                )
            )
    external_references = coach_context.get("external_references")
    if not isinstance(external_references, list) or not external_references:
        external_references = coach_context.get("resource_fragments")
    if isinstance(external_references, list) and external_references:
        first_reference = external_references[0]
        if isinstance(first_reference, dict):
            snippet = str(first_reference.get("snippet") or "").strip()
            source = str(first_reference.get("source") or "").strip()
            trust = first_reference.get("trust_score")
            if snippet:
                push_category(localized_text("external grounding", "\u5916\u90e8\u53c2\u8003", response_language))
                suffix = ""
                if source:
                    suffix = localized_text(
                        f" (source: {source})",
                        f"\uff08\u6765\u6e90\uff1a{source}\uff09",
                        response_language,
                    )
                if trust is not None:
                    suffix += localized_text(
                        f" [trust {trust}]",
                        "",
                        response_language,
                    )
                push_line(
                    localized_text(
                        f"Referenced material: {snippet}{suffix}",
                        f"\u53c2\u8003\u8d44\u6599\uff1a{snippet}{suffix}",
                        response_language,
                    )
                )

    memory_parts: list[str] = []
    current_focus = str(coach_context.get("current_focus") or "").strip()
    if current_focus:
        memory_parts.append(
            localized_text(
                f"focus on {current_focus[:72]}",
                f"\u6cbf\u7740\u5f53\u524d\u805a\u7126\u70b9\u7ee7\u7eed\uff1a{current_focus[:48]}",
                response_language,
            )
        )
    review_rhythm = str(coach_context.get("review_rhythm") or "").strip()
    if review_rhythm:
        memory_parts.append(
            localized_text(
                f"review rhythm: {review_rhythm[:72]}",
                f"\u590d\u4e60\u8282\u594f\uff1a{review_rhythm[:48]}",
                response_language,
            )
        )
    due_review_count = coach_context.get("due_review_count")
    if isinstance(due_review_count, int) and due_review_count > 0:
        memory_parts.append(
            localized_text(
                f"{due_review_count} due review item(s)",
                f"{due_review_count} \u9879\u5f85\u590d\u4e60",
                response_language,
            )
        )
    if memory_parts:
        push_category(localized_text("long-term memory", "长期记忆", response_language))
        push_line(
            localized_text(
                f"Memory kept in view: {'; '.join(memory_parts)}",
                f"\u8fd9\u6b21\u4e5f\u5e26\u4e0a\u4e86\u957f\u671f\u8bb0\u5fc6\uff1a{'\uff1b'.join(memory_parts)}",
                response_language,
            )
        )

    attachment_line = attachment_delivery_line(
        attachment_delivery,
        response_language=response_language,
    )
    if attachment_line:
        push_category(localized_text("attached images", "\u56fe\u7247\u9644\u4ef6", response_language))
        push_line(attachment_line)

    preview = summarize_support_categories(categories, response_language)
    if not preview and not lines:
        return None
    return {
        "preview": preview or localized_text("Used supporting context", "\u53c2\u8003\u4e86\u8865\u5145\u4e0a\u4e0b\u6587", response_language),
        "lines": lines[:6],
    }


def build_next_step_hint(runtime: TrainerRuntime, 
    *,
    snapshot: WorkbenchSnapshot,
    response_language: str | None,
    current_step: str = "",
    why_now: str = "",
    verify_method: list[str] | None = None,
    coach_turn: dict[str, object] | None = None,
    agent_meta: dict[str, object] | None = None,
) -> dict[str, object] | None:
    raw_coach_context = coach_turn.get("coach_context") if isinstance(coach_turn, dict) else None
    coach_context = normalized_object_mapping(raw_coach_context) or {}
    raw_turn_summary = coach_turn.get("coach_turn") if isinstance(coach_turn, dict) else None
    turn_summary: CoachTurnSummary | dict[str, object] | None = (
        raw_turn_summary
        if isinstance(raw_turn_summary, CoachTurnSummary)
        else normalized_object_mapping(raw_turn_summary)
    )
    active_stage = active_plan_stage(snapshot.plan)
    active_thread = snapshot.memory.active_thread
    coaching_state = snapshot.coaching_state
    resolved_scenario = (
        coach_turn_summary_text(turn_summary, "scenario")
        or str(getattr(coaching_state, "scenario", "") or "").strip()
        or "general"
    )
    preserve_active_thread = should_preserve_active_thread_for_scenario(
        resolved_scenario,
        active_thread,
    )
    if not preserve_active_thread:
        active_thread = None
    active_thread_focus = str(getattr(active_thread, "focus_area", "") or "").strip()
    active_thread_summary = str(getattr(active_thread, "summary", "") or "").strip()
    active_thread_next_step = str(getattr(active_thread, "next_step", "") or "").strip()
    evaluation = snapshot.evaluation
    task = snapshot.current_task
    implementation_guide = snapshot.implementation_guide
    review_item = snapshot.memory.due_reviews[0] if snapshot.memory.due_reviews else None
    verify_items = unique_text_items(verify_method)
    leftover_runtime = coach_focus_runtime_from_snapshot(snapshot)
    if (
        not verify_items
        and snapshot.plan
        and leftover_formal_plan_is_live_for_fill(
            plan=snapshot.plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
        )
    ):
        verify_items = unique_text_items(list(snapshot.plan.verify_method))
    if not verify_items and task:
        verify_items = unique_text_items(list(task.verification_strategy))

    title = str(current_step or "").strip()
    reason = str(why_now or "").strip()
    agent_next_step = str(agent_meta.get("next_step") or "").strip() if isinstance(agent_meta, dict) else ""
    agent_summary = str(agent_meta.get("summary") or "").strip() if isinstance(agent_meta, dict) else ""
    turn_next_step = coach_turn_summary_text(turn_summary, "next_step")
    turn_summary_value = coach_turn_summary_text(turn_summary, "summary")
    action = "task"
    source = "plan"
    continue_in = "plan"
    # Leftover plan_runtime current_step without a formal plan is pressure-only.
    # Do not mint a plan/task next-step hint from it (tight budget / urgency must not invent a live task).
    if title and snapshot.plan is None:
        title = ""

    if agent_next_step:
        title = agent_next_step
        source = "agent_loop"
        continue_in = "coach"
        if not reason:
            reason = agent_summary
    elif title:
        if evaluation and title == evaluation.next_step.strip():
            source = "evaluation"
            action = "review"
            continue_in = "coach"
        elif implementation_guide and title == implementation_guide.current_step.strip():
            source = "implementation_guide"
        elif active_thread_next_step and title == active_thread_next_step:
            source = "active_thread"
            continue_in = "coach"
            if active_thread_summary and active_thread_summary != title:
                reason = active_thread_summary
        elif coaching_state and title == coaching_state.next_step.strip():
            source = "coaching_state"
            continue_in = "coach"
        elif turn_next_step and title == turn_next_step:
            source = "coach_turn"
            continue_in = "coach"
        elif task and title in {task.natural_language_goal.strip(), task.title.strip()}:
            source = "task"
    elif turn_next_step:
        title = turn_next_step
        source = "coach_turn"
        continue_in = "coach"
        reason = reason or turn_summary_value
    elif active_thread_next_step:
        title = active_thread_next_step
        source = "active_thread"
        continue_in = "coach"
        reason = reason or active_thread_summary
    elif coaching_state and coaching_state.next_step.strip():
        title = coaching_state.next_step.strip()
        source = "coaching_state"
        continue_in = "coach"
        reason = reason or coaching_state.summary.strip()
    elif evaluation and evaluation.next_step.strip():
        title = evaluation.next_step.strip()
        source = "evaluation"
        action = "review"
        continue_in = "coach"
        reason = reason or evaluation.summary.strip()
    elif task and task.natural_language_goal.strip():
        title = task.natural_language_goal.strip()
        source = "task"
        leftover_runtime = coach_focus_runtime_from_snapshot(snapshot)
        reason = live_task_suggested_reason(
            plan=snapshot.plan,
            task=task,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            reason=reason,
            task_title=task.title,
        )
    elif review_item:
        review_concept = str(getattr(review_item, "concept", "") or "").strip()
        review_reason = str(getattr(review_item, "reason", "") or "").strip()
        review_hint = str(getattr(review_item, "task_hint", "") or "").strip()
        if review_concept:
            title = localized_text(
                f"Revisit {review_concept} before widening scope.",
                "",
                response_language,
            )
        else:
            title = localized_text(
                "Run one quick review pass before widening scope.",
                "",
                response_language,
            )
        source = "review"
        action = "review"
        continue_in = "training"
        reason = reason or review_reason
        if review_hint:
            verify_items = unique_text_items([*verify_items, review_hint])

    leftover_runtime = coach_focus_runtime_from_snapshot(snapshot)
    title = live_task_suggested_title(
        plan=snapshot.plan,
        task=task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        title=title.strip(),
        goal=task.natural_language_goal if task else "",
        task_title=task.title if task else "",
    )
    # Orphaned runtime current_step (no formal plan) must not become a
    # plan/task-shaped next-step hint under pressure / urgency.
    if snapshot.plan is None and title:
        orphaned_step = str(
            leftover_runtime.get("current_step")
            or leftover_runtime.get("currentStep")
            or ""
        ).strip() if isinstance(leftover_runtime, dict) else ""
        if orphaned_step and title == orphaned_step:
            return None
    if not title:
        return None

    reason = live_task_suggested_reason(
        plan=snapshot.plan,
        task=task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        reason=reason,
        task_title=task.title if task else "",
    )
    live_task_focus = live_task_label(
        plan=snapshot.plan,
        task=task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=task.title if task else "",
    )
    live_stage_focus = live_coach_stage_label(
        plan=snapshot.plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        stage_title=str(getattr(active_stage, "title", "") or "").strip() if active_stage else "",
    )

    focus_area = ""
    for candidate in (
        active_thread_focus,
        str(coach_context.get("current_focus") or "").strip(),
        snapshot.memory.current_focus,
        live_task_focus,
        live_stage_focus,
    ):
        normalized = str(candidate or "").strip()
        if normalized:
            focus_area = normalized
            break

    if title == active_thread_next_step and active_thread_summary and active_thread_summary != title:
        reason = active_thread_summary

    summary_candidates = [
        reason,
        agent_summary if agent_summary != title else "",
        turn_summary_value if turn_summary_value != title else "",
        active_thread_summary if active_thread_summary != title else "",
        str(coaching_state.summary or "").strip()
        if coaching_state and coaching_state.summary.strip() != title
        else "",
        str(evaluation.summary or "").strip()
        if evaluation and evaluation.summary.strip() != title and source == "evaluation"
        else "",
    ]
    summary_text = next((item for item in summary_candidates if item), "")
    if not summary_text and verify_items:
        summary_text = localized_text(
            f"Keep this slice narrow and verify it with: {verify_items[0]}",
            f"先把这一小步做稳，再用这条验证它：{verify_items[0]}",
            response_language,
        )
    elif not summary_text and focus_area:
        summary_text = localized_text(
            f"Stay on {focus_area} until this step is verified.",
            f"\u5148\u6cbf\u7740\u300c{focus_area}\u300d\u8fd9\u6761\u4e3b\u7ebf\u63a8\u8fdb\uff0c\u9a8c\u8bc1\u901a\u8fc7\u540e\u518d\u6269\u5c55\u3002",
            response_language,
        )
    elif not summary_text:
        summary_text = localized_text(
            "Keep this next move small enough to verify before widening scope.",
            "",
            response_language,
        )

    prompt = localized_text(
        f'Guide me through "{title}" and keep it to this one small step.',
        f'\u8bf7\u56f4\u7ed5\u300c{title}\u300d\u7ee7\u7eed\u6307\u5bfc\u6211\uff0c\u5148\u53ea\u505a\u8fd9\u4e00\u5c0f\u6b65\u3002',
        response_language,
    )
    if action == "review":
        prompt = localized_text(
            f"Review my result against {title} once I try it.",
            f"\u6211\u5c1d\u8bd5\u5b8c\u300c{title}\u300d\u540e\uff0c\u8bf7\u5e2e\u6211\u505a\u4e00\u8f6e\u590d\u76d8\u3002",
            response_language,
        )

    hint_payload: dict[str, object] = {
        "title": title,
        "recommended_action": action,
        "source": source,
        "continue_in": continue_in,
    }
    if summary_text and summary_text != title:
        hint_payload["summary"] = summary_text
    if focus_area:
        hint_payload["focus_area"] = focus_area
    if prompt:
        hint_payload["prompt"] = prompt
    if verify_items:
        hint_payload["verification"] = verify_items[:3]
    resume_thread = str(coach_context.get("resume_thread") or "").strip()
    if not resume_thread and agent_next_step:
        coach_context_summary = str(coach_context.get("summary") or "").strip()
        resume_thread = build_resume_thread_text(
            coach_context_summary or summary_text or agent_summary or title,
            title,
            response_language=response_language,
        )
    if resume_thread:
        hint_payload["resume_thread"] = resume_thread
    return hint_payload


_MAX_PERSISTED_REASONING_CHARS = 64_000
_MAX_PERSISTED_SEGMENT_CHARS = 10_000


def _build_reasoning_message_part(agent_meta: dict[str, object]) -> dict[str, object] | None:
    raw_reasoning = agent_meta.get("reasoning_text")
    if not isinstance(raw_reasoning, str) or not raw_reasoning.strip():
        raw_reasoning = agent_meta.get("_reasoning_text")
    if not isinstance(raw_reasoning, str):
        return None
    cleaned = raw_reasoning.strip()
    if not cleaned:
        return None
    capped = cleaned[:_MAX_PERSISTED_REASONING_CHARS]
    first_line = next((line.strip() for line in capped.splitlines() if line.strip()), "")
    summary = first_line[:160] + ("…" if len(first_line) > 160 else "")
    part: dict[str, object] = {
        "type": "reasoning",
        "text": capped,
        "summary": summary or capped[:160],
    }
    raw_duration = agent_meta.get("reasoning_duration_ms")
    if isinstance(raw_duration, int) and not isinstance(raw_duration, bool) and raw_duration >= 0:
        part["duration_ms"] = raw_duration
    raw_segments = agent_meta.get("reasoning_segments")
    if isinstance(raw_segments, list):
        normalized_segments: list[dict[str, object]] = []
        for seg in raw_segments:
            if not isinstance(seg, dict):
                continue
            seg_text = str(seg.get("text") or "").strip()
            raw_step = seg.get("step")
            if not seg_text or not isinstance(raw_step, int) or isinstance(raw_step, bool):
                continue
            entry: dict[str, object] = {
                "step": raw_step,
                "text": seg_text[:_MAX_PERSISTED_SEGMENT_CHARS],
            }
            seg_dur = seg.get("duration_ms")
            if isinstance(seg_dur, int) and not isinstance(seg_dur, bool) and seg_dur >= 0:
                entry["duration_ms"] = seg_dur
            normalized_segments.append(entry)
        if normalized_segments:
            part["segments"] = normalized_segments
    return part


def build_agent_message_parts(
    agent_meta: dict[str, object] | None,
    *,
    response_language: str | None,
) -> list[dict[str, object]]:
    if not isinstance(agent_meta, dict):
        return []
    parts: list[dict[str, object]] = []
    reasoning_part = _build_reasoning_message_part(agent_meta)
    if reasoning_part is not None:
        parts.append(reasoning_part)
    raw_notes = agent_meta.get("process_notes")
    if isinstance(raw_notes, list):
        for note in raw_notes:
            if not isinstance(note, dict):
                continue
            note_text = str(note.get("text") or "").strip()[:320]
            if not note_text:
                continue
            raw_note_step = note.get("step")
            note_part: dict[str, object] = {
                "type": "process_note",
                "text": note_text,
            }
            if isinstance(raw_note_step, int) and not isinstance(raw_note_step, bool):
                note_part["step"] = raw_note_step
            parts.append(note_part)
    raw_events = agent_meta.get("tool_events")
    if not isinstance(raw_events, list) or not raw_events:
        return parts

    for index, item in enumerate(raw_events, start=1):
        if not isinstance(item, dict):
            continue
        event_type = str(item.get("type") or "").strip()
        call_id = str(
            item.get("id")
            or item.get("call_id")
            or item.get("tool_call_id")
            or item.get("name")
            or f"tool-{index}"
        )
        step = item.get("step") if isinstance(item.get("step"), int) else None
        if event_type == "tool_call":
            parts.append(
                {
                    "type": "tool_call",
                    "id": call_id,
                    "name": str(item.get("name") or "tool"),
                    "status": "called",
                    "args": normalize_agent_tool_arguments(item.get("arguments")),
                    "step": step,
                }
            )
            continue
        if event_type == "tool_result":
            result_payload = item.get("result")
            tool_name = str(item.get("name") or item.get("tool_name") or "").strip()
            error_text: str | None = None
            if isinstance(result_payload, dict) and result_payload.get("error"):
                error_text = str(result_payload["error"])
            elif item.get("ok") is False:
                error_text = localized_text(
                    "Tool execution failed.",
                    "",
                    response_language,
                )
            part: dict[str, object] = {
                "type": "tool_result",
                "callId": call_id,
                "result": result_payload,
                "step": step,
            }
            raw_dur = item.get("duration_ms")
            if isinstance(raw_dur, int) and not isinstance(raw_dur, bool) and raw_dur >= 0:
                part["duration_ms"] = raw_dur
            if tool_name:
                part["name"] = tool_name
            is_practice_verify = (
                isinstance(result_payload, dict)
                and (
                    tool_name == "verify_practice_current_file"
                    or (
                        tool_name == "project_verify"
                        and str(result_payload.get("action") or "verify_practice").strip().lower()
                        == "verify_practice"
                        and "passed" in result_payload
                    )
                )
            )
            if is_practice_verify and isinstance(result_payload, dict):
                part["displayKind"] = "practice_verification"
                if result_payload.get("status"):
                    part["status"] = str(result_payload["status"])
                if "passed" in result_payload:
                    part["passed"] = bool(result_payload.get("passed"))
                if result_payload.get("path"):
                    part["path"] = str(result_payload["path"])
                if result_payload.get("summary"):
                    part["summary"] = str(result_payload["summary"])
                next_step_value = result_payload.get("next_step") or result_payload.get("nextStep")
                if next_step_value:
                    part["nextStep"] = str(next_step_value)
            if error_text:
                part["error"] = error_text
            parts.append(part)
    # Successful library/web reads become visible passage + citation parts.
    # Failed or empty results produce nothing, so the transcript can never
    # show a citation the tool did not return.
    parts.extend(
        build_resource_display_parts(
            raw_events,
            response_language=response_language,
        )
    )
    return parts


def build_agent_finalize_artifact(
    agent_meta: dict[str, object] | None,
    *,
    requires_confirmation: bool = False,
) -> dict[str, object] | None:
    if not isinstance(agent_meta, dict):
        return None
    next_step_text = str(agent_meta.get("next_step") or "").strip()
    summary_text = str(agent_meta.get("summary") or "").strip()
    decision_text = str(agent_meta.get("decision") or "").strip()
    blocker_text = str(agent_meta.get("blocker") or "").strip()
    teaching_note_text = str(
        agent_meta.get("teaching_note") or agent_meta.get("teachingNote") or ""
    ).strip()
    resume_thread_text = str(
        agent_meta.get("resume_thread") or agent_meta.get("resumeThread") or ""
    ).strip()
    confidence_text = str(agent_meta.get("confidence") or "").strip()
    evidence_items: list[str] = []
    raw_evidence = agent_meta.get("evidence")
    if isinstance(raw_evidence, list):
        for item in raw_evidence:
            text = str(item).strip()
            if text:
                evidence_items.append(text)
            if len(evidence_items) >= 3:
                break
    if not next_step_text:
        return None
    artifact_entry: dict[str, object] = {
        "kind": "next_step",
        "title": next_step_text,
        "recommended_action": "task",
    }
    if summary_text and summary_text != next_step_text:
        artifact_entry["summary"] = summary_text
    metadata: dict[str, object] = {}
    if decision_text:
        metadata["decision"] = decision_text
    if blocker_text:
        metadata["blocker"] = blocker_text
    if teaching_note_text:
        metadata["teaching_note"] = teaching_note_text
    if resume_thread_text:
        metadata["resume_thread"] = resume_thread_text
    if confidence_text:
        metadata["confidence"] = confidence_text
    if evidence_items:
        metadata["evidence"] = evidence_items
        artifact_entry["verification"] = evidence_items
    # Grounding downgrade carrier (§2.5⑤): the webview renders the next-step
    # card as "confirm before acting" from this metadata; the turn's
    # downgraded flag and the agent_meta stamp both light it up.
    require_confirmation = bool(requires_confirmation) or bool(
        agent_meta.get("next_step_requires_confirmation")
        or agent_meta.get("nextStepRequiresConfirmation")
    )
    if require_confirmation:
        metadata["next_step_requires_confirmation"] = True
    grounding_outcome_text = str(agent_meta.get("grounding_outcome") or "").strip()
    if grounding_outcome_text:
        metadata["grounding_outcome"] = grounding_outcome_text
    if metadata:
        artifact_entry["metadata"] = metadata
    return artifact_entry


def merge_agent_finalize_into_coach_turn(
    coach_turn_data: dict[str, object] | None,
    *,
    summary: object = None,
    next_step: object = None,
    blocker: object = None,
    resume_thread: object = None,
    decision: object = None,
    teaching_note: object = None,
    confidence: object = None,
    evidence: object = None,
) -> dict[str, object] | None:
    if not isinstance(coach_turn_data, dict):
        return coach_turn_data

    normalized_summary = str(summary or "").strip()
    normalized_next_step = strip_visible_next_step_prefix(next_step)
    normalized_blocker = str(blocker or "").strip()
    normalized_resume_thread = str(resume_thread or "").strip()
    normalized_decision = str(decision or "").strip()
    normalized_teaching_note = str(teaching_note or "").strip()
    normalized_confidence = str(confidence or "").strip()
    normalized_evidence: list[str] = []
    if isinstance(evidence, list):
        for item in evidence:
            text = str(item or "").strip()
            if text and text not in normalized_evidence:
                normalized_evidence.append(text)
            if len(normalized_evidence) >= 4:
                break
    if not any(
        (
            normalized_summary,
            normalized_next_step,
            normalized_blocker,
            normalized_resume_thread,
            normalized_decision,
            normalized_teaching_note,
            normalized_confidence,
            normalized_evidence,
        )
    ):
        return coach_turn_data

    merged = dict(coach_turn_data)
    context_payload = normalized_object_mapping(merged.get("coach_context")) or {}
    fresh_lane = str(context_payload.get("history_mode") or "").strip().lower() == "fresh_lane"
    active_thread = (
        {} if fresh_lane else normalized_object_mapping(context_payload.get("active_thread")) or {}
    )

    scenario = (
        str(merged.get("scenario") or "").strip()
        or str(context_payload.get("scenario") or "").strip()
        or str(active_thread.get("scenario") or "").strip()
    )
    focus_area = (
        str(active_thread.get("focus_area") or "").strip()
        or str(context_payload.get("coach_anchor") or "").strip()
        or str(context_payload.get("current_focus") or "").strip()
        or str(context_payload.get("active_task") or "").strip()
        or str(context_payload.get("active_stage") or "").strip()
    )
    if scenario:
        active_thread["scenario"] = scenario
    if focus_area:
        active_thread["focus_area"] = focus_area
    suppress_review_signals = fresh_lane and not fresh_lane_keeps_review_signals(scenario)
    if fresh_lane:
        for stale_key in ("decision", "blocker", "teaching_note", "confidence", "resume_thread", "evidence"):
            context_payload.pop(stale_key, None)
    if suppress_review_signals:
        context_payload["review_rhythm"] = ""
        context_payload["review_queue_summary"] = ""
        context_payload["due_reviews"] = []
        context_payload["due_review_count"] = 0
    if normalized_summary:
        active_thread["summary"] = normalized_summary
        context_payload["summary"] = normalized_summary
    if normalized_next_step:
        active_thread["next_step"] = normalized_next_step
        context_payload["next_step"] = normalized_next_step
    if normalized_blocker:
        active_thread["blocker"] = normalized_blocker
        context_payload["blocker"] = normalized_blocker
    if normalized_resume_thread:
        context_payload["resume_thread"] = normalized_resume_thread
    if normalized_decision:
        active_thread["decision"] = normalized_decision
        context_payload["decision"] = normalized_decision
    if normalized_teaching_note:
        active_thread["teaching_note"] = normalized_teaching_note
        context_payload["teaching_note"] = normalized_teaching_note
    if normalized_confidence:
        active_thread["confidence"] = normalized_confidence
        context_payload["confidence"] = normalized_confidence
    if normalized_evidence:
        active_thread["evidence"] = normalized_evidence
        context_payload["evidence"] = normalized_evidence
    if active_thread:
        context_payload["active_thread"] = active_thread
    if context_payload:
        merged["coach_context"] = context_payload

    turn_summary = merged.get("coach_turn")
    if isinstance(turn_summary, CoachTurnSummary):
        summary_update: dict[str, object] = {}
        if fresh_lane:
            summary_update.update(
                {
                    "teaching_observation": "",
                    "resume_thread": "",
                    "decision": "",
                    "blocker": "",
                    "teaching_note": "",
                    "confidence": "",
                    "evidence": [],
                    "decision_reason": "",
                }
            )
        if suppress_review_signals:
            summary_update.update(
                {
                    "review_rhythm": "",
                    "due_review_count": 0,
                    "review_queue_summary": "",
                }
            )
        if normalized_summary:
            summary_update["summary"] = normalized_summary
        if normalized_next_step:
            summary_update["next_step"] = normalized_next_step
        if normalized_resume_thread:
            summary_update["resume_thread"] = normalized_resume_thread
        if normalized_decision:
            summary_update["decision"] = normalized_decision
        if normalized_blocker:
            summary_update["blocker"] = normalized_blocker
        if normalized_teaching_note:
            summary_update["teaching_note"] = normalized_teaching_note
        if normalized_confidence:
            summary_update["confidence"] = normalized_confidence
        if normalized_evidence:
            summary_update["evidence"] = normalized_evidence
        if summary_update:
            merged["coach_turn"] = turn_summary.model_copy(update=summary_update)

    return merged
