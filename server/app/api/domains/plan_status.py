"""Consolidated `plan_status` domain helpers."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from ...core.models import UserProfile, WorkbenchSnapshot
from ...core.workspace_plan_chrome import (
    leftover_coach_turn_chrome_is_not_live,
    live_plan_overlay_fields,
)
from ...core.workspace_runtime_checkpoints import (
    coach_focus_runtime_from_snapshot,
    overlay_plan_runtime_current_stage,
)
from ...core.workspace_runtime_records import plan_runtime_status_from_recovery
from ...core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_plan_is_live_for_fill,
    leftover_formal_training_labels,
)
from ...core.workspace_snapshot_overlay import live_coaching_next_step, live_task_suggested_title
from ...features.learning.pedagogy.context_pressure import (
    normalize_project_complexity,
    preference_equivalent_from_strategy_bias,
    pressure_adapts_without_inventing_live_objects,
)
from ...features.learning.pedagogy.evidence_controls import (
    analyze_learning_evidence,
    pedagogy_evidence_confidence,
    streak_adapts_without_inventing_live_objects,
)
from ...platform.text import localized_text
from ..coach_text_sanitizer import strip_visible_next_step_prefix
from .common import (
    active_plan_stage,
    build_resume_thread_text,
    first_look_recommended_next_from_snapshot,
    localized_actions,
    localized_agent_tool_label,
    structured_plan_progress_signal,
)
from .turn_summary import build_next_step_hint
from .workspace import leftover_runtime_for_workspace

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

logger = logging.getLogger(__name__)

_SCENARIO_ACTION_PRESETS: dict[
    str, tuple[list[str], list[str], tuple[str, str, str]]
] = {
    "debug_loop": (
        [
            "Name the first pause point from current evidence",
            "Ask one clarifying question about the failing path",
            "Stay with diagnosis before generating a plan or task",
        ],
        [
            "先从当前证据里点出第一个停点",
            "先问一个关于失败路径的澄清问题",
            "先诊断，不要生成计划或任务",
        ],
        ("hint", "hint", "hint"),
    ),
    "plan": (
        [
            "Plan today's steps around this stage",
            "Pick the next task from this stage",
            "Adjust the plan around my current pace",
        ],
        [
            "围绕这个阶段规划今天的步骤",
            "从这个阶段里挑下一道任务",
            "按我当前节奏微调计划",
        ],
        ("plan", "next_task", "plan"),
    ),
    "task": (
        [
            "Start the first implementation slice",
            "Explain the principle behind this task",
            "Review my implementation after I try",
        ],
        [
            "先完成第一步实现",
            "解释这题背后的原理",
            "我做完后帮我评审",
        ],
        ("task", "hint", "review"),
    ),
    "next_task": (
        [
            "Start this next task with one thin slice",
            "Review the result after I land it",
            "Pick another next task only if this slice is done",
        ],
        [
            "先用一个最薄的切片启动这道下一题",
            "我落完这一步后继续评审",
            "只有这一步做完了再继续挑下一题",
        ],
        ("task", "review", "next_task"),
    ),
    "idea_implementation": (
        [
            "Plan the first patch around this idea",
            "Start the thinnest implementation task",
            "Review the slice after I land it",
        ],
        [
            "围绕这个想法规划第一版 patch",
            "启动一个最小的实现任务",
            "我做完第一步后继续 review",
        ],
        ("plan", "task", "review"),
    ),
    "project_adaptation": (
        [
            "Plan the first adaptation boundary",
            "Pick the safest first adaptation task",
            "Review the boundary after the patch",
        ],
        [
            "先规划第一层改造边界",
            "先挑最稳妥的第一步改造任务",
            "patch 落下后继续 review 这层边界",
        ],
        ("plan", "task", "review"),
    ),
    "project_sourcing": (
        [
            "Give me the best outside project to start with",
            "Turn that source into my first training task",
            "Explain why this source fits my goal",
        ],
        [
            "先给我最适合开始的外部项目",
            "把这个来源转成我的第一道训练题",
            "解释为什么这个来源适合我的目标",
        ],
        ("hint", "task", "hint"),
    ),
}

_PROVIDER_STOP_REASONS = {
    "invalid_key_or_permission",
    "model_unsupported",
    "model_not_found",
    "malformed_response",
    "rate_limit",
    "upstream_unavailable",
    "timeout",
    "network",
    "unknown",
}

_SIMPLE_TOOL_CATEGORIES = {
    "recall_memory": "memory",
    "record_learning_note": "memory",
    "remember_personal_memory": "memory",
    "inspect_plan": "plan",
    "save_formal_plan": "plan",
    "manage_learning_task": "plan",
    "search_resources": "resources",
    "library_read": "resources",
    "library_write": "resources",
    "library_organize": "resources",
    "save_lecture_note": "resources",
    "library_exec": "resources",
    "web_fetch": "resources",
    "read_workspace_file": "workspace",
    "list_workspace_files": "workspace",
    "project_read": "workspace",
    "run_diagnostics": "diagnostics",
    "generate_training_card": "training",
}

_CATEGORY_DONE_SUMMARIES: dict[frozenset[str], tuple[str, str]] = {
    frozenset({"memory"}): (
        "I re-anchored on your recent learning thread before answering.",
        "回答前我先重新对齐了你最近的学习主线。",
    ),
    frozenset({"plan"}): (
        "I aligned this reply with the current plan before answering.",
        "回答前我先对齐了当前计划。",
    ),
    frozenset({"resources"}): (
        "I checked the relevant resources before answering.",
        "回答前我先核对了相关资料。",
    ),
    frozenset({"workspace"}): (
        "I inspected the current code path before answering.",
        "回答前我先检查了当前代码路径。",
    ),
    frozenset({"training"}): (
        "I prepared the next training move before answering.",
        "回答前我先整理了下一步训练动作。",
    ),
}


def _action_chips(
    response_language: str | None,
    en: list[str],
    zh: list[str],
    types: tuple[str, str, str],
) -> list[dict[str, str]]:
    labels = localized_actions(response_language, en, zh)
    return [{"label": label, "action": kind} for label, kind in zip(labels, types, strict=True)]


def _has_live_task(snapshot: WorkbenchSnapshot | None) -> bool:
    return bool(
        snapshot is not None
        and snapshot.current_task is not None
        and str(snapshot.current_task.title or snapshot.current_task.natural_language_goal or "").strip()
    )


def attach_plan_runtime_status(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    snapshot: WorkbenchSnapshot,
    response_language: str | None,
    profile: UserProfile | None,
    coach_turn: dict[str, object] | None = None,
    agent_meta: dict[str, object] | None = None,
) -> dict[str, object]:
    previous = snapshot.plan_runtime_status if isinstance(snapshot.plan_runtime_status, dict) else {}
    built = build_plan_runtime_status(
        runtime,
        workspace_id=workspace_id,
        snapshot=snapshot,
        response_language=response_language,
        profile=profile,
        coach_turn=coach_turn,
        agent_meta=agent_meta,
    )
    prior_advance = previous.get("verify_plan_advance")
    if isinstance(prior_advance, dict) and prior_advance:
        built["verify_plan_advance"] = dict(prior_advance)
    leftover_plan, leftover_runtime = leftover_runtime_for_workspace(runtime, workspace_id)
    leftover_runtime = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    live_for_attach = bool(leftover_runtime) and leftover_formal_plan_is_live_for_fill(
        plan=snapshot.plan or leftover_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
    )
    if leftover_plan is not None and not live_for_attach:
        built["recovered"] = True
        leftover_id = str(
            getattr(leftover_plan, "id", "") or getattr(leftover_plan, "plan_id", "") or ""
        ).strip()
        status_plan_id = str(built.get("plan_id") or built.get("planId") or "").strip()
        if leftover_id and status_plan_id == leftover_id:
            built["plan_id"] = None
            built.pop("planId", None)
    elif previous.get("recovered") is True and not live_for_attach and snapshot.plan is None:
        built["recovered"] = True
    return built


def coach_suggested_actions(
    runtime: TrainerRuntime,
    response_language: str | None,
    *,
    scenario: str = "general",
    snapshot: WorkbenchSnapshot | None = None,
) -> list[dict[str, str]]:
    leftover_runtime = coach_focus_runtime_from_snapshot(snapshot) if snapshot is not None else {}
    adaptation = (
        snapshot.memory.coaching_adaptation
        if snapshot is not None and snapshot.memory is not None
        else None
    )
    failure_streak = int(getattr(adaptation, "failure_streak", 0) or 0) if adaptation is not None else 0
    success_streak = int(getattr(adaptation, "success_streak", 0) or 0) if adaptation is not None else 0
    live_plan = False
    if snapshot is not None and snapshot.plan is not None:
        if leftover_runtime:
            live_plan = leftover_formal_plan_is_live_for_fill(
                plan=snapshot.plan,
                runtime=leftover_runtime,
                existing=leftover_runtime,
            )
        else:
            live_plan = bool(
                str(getattr(snapshot.plan, "id", "") or getattr(snapshot.plan, "plan_id", "") or "").strip()
                or str(snapshot.plan.current_step or "").strip()
            )
    live_task = _has_live_task(snapshot)
    workspace = (
        snapshot.memory.workspace
        if snapshot is not None and snapshot.memory is not None and isinstance(snapshot.memory.workspace, dict)
        else {}
    )
    chip_workspace_id = str(
        (workspace.get("workspace_id") or workspace.get("workspaceId") or "")
        if isinstance(workspace, dict)
        else ""
    ).strip()
    if not chip_workspace_id and snapshot is not None:
        chip_workspace_id = str(getattr(snapshot, "workspace_id", "") or "").strip()
    live_card = bool(
        chip_workspace_id and runtime.memory_service.live_selected_training_card_id(chip_workspace_id)
    )
    if streak_adapts_without_inventing_live_objects(
        failure_streak=failure_streak,
        success_streak=success_streak,
        live_plan=live_plan,
        live_task=live_task,
        live_card=live_card,
    ):
        if failure_streak >= 2:
            return _action_chips(
                response_language,
                [
                    "Give me a smaller hint for this blocked slice",
                    "Review the failing check before widening",
                    "Stay with repair. Do not generate a plan or task",
                ],
                [
                    "先给这个卡住的切片一个更小的提示",
                    "先评审失败检查，不要扩大范围",
                    "先修好这一步，不要生成计划或任务",
                ],
                ("hint", "review", "hint"),
            )
        return _action_chips(
            response_language,
            [
                "Ask a harder question on this same slice",
                "Name where this should transfer next",
                "Stay awaiting a second workspace before calling it global",
            ],
            [
                "就这一步再问一个更难的问题",
                "先说出下一步该迁移到哪里",
                "先等到第二个工作区，不要当成全局掌握",
            ],
            ("hint", "hint", "hint"),
        )

    time_budget = str(getattr(adaptation, "time_budget", "normal") or "normal") if adaptation else "normal"
    task_urgency = str(getattr(adaptation, "task_urgency", "medium") or "medium") if adaptation else "medium"
    project_complexity = (
        str(getattr(adaptation, "project_complexity", "moderate") or "moderate")
        if adaptation
        else "moderate"
    )
    if workspace.get("project_complexity") and normalize_project_complexity(workspace.get("project_complexity")) == "complex":
        project_complexity = "complex"
    current_ability = str(workspace.get("current_ability") or workspace.get("currentAbility") or "").strip()
    user_preference = str(
        workspace.get("latest_user_feedback_kind") or workspace.get("latestUserFeedbackKind") or ""
    ).strip()
    if not user_preference:
        user_preference = preference_equivalent_from_strategy_bias(
            challenge_level=str(getattr(adaptation, "challenge_level", "") or "") if adaptation else "",
            hint_depth=str(getattr(adaptation, "hint_depth", "") or "") if adaptation else "",
            next_step_bias=str(getattr(adaptation, "next_step_bias", "") or "") if adaptation else "",
            feedback_next_step_bias=str(
                workspace.get("feedback_next_step_bias") or workspace.get("feedbackNextStepBias") or ""
            ),
        )
    outcomes = list(getattr(snapshot.memory, "learning_outcomes", []) or []) if snapshot and snapshot.memory else []
    evidence_signals = analyze_learning_evidence(outcomes)
    if pressure_adapts_without_inventing_live_objects(
        time_budget=time_budget,
        task_urgency=task_urgency,
        project_complexity=project_complexity,
        current_ability=current_ability,
        user_preference=user_preference,
        evidence_confidence=pedagogy_evidence_confidence(
            verified_success=bool(evidence_signals.verified_success),
            success_count=int(evidence_signals.success_count or 0),
            outcomes=outcomes,
        ),
        live_plan=live_plan,
        live_task=live_task,
        live_card=live_card,
    ):
        return _action_chips(
            response_language,
            [
                "Give me a smaller hint for this short session",
                "Stay with one thin slice before widening",
                "Stay with repair. Do not generate a plan, card, or task",
            ],
            [
                "先给这个短会话一个更小的提示",
                "先守住一个薄切片，不要扩大范围",
                "先修好这一步，不要生成计划、卡片或任务",
            ],
            ("hint", "hint", "hint"),
        )

    if scenario == "review":
        has_live_evaluation = bool(
            snapshot is not None
            and snapshot.evaluation is not None
            and str(getattr(snapshot.evaluation, "next_step", "") or getattr(snapshot.evaluation, "summary", "") or "").strip()
        )
        if not has_live_evaluation:
            return _action_chips(
                response_language,
                [
                    "Name the failing path from current evidence",
                    "Ask one clarifying question about the error",
                    "Stay with diagnosis before generating a plan or task",
                ],
                [
                    "先从当前证据里点出失败路径",
                    "先问一个关于这个错误的澄清问题",
                    "先诊断，不要生成计划或任务",
                ],
                ("hint", "hint", "hint"),
            )
        return _action_chips(
            response_language,
            ["Review the top fix first", "Give me a smaller review hint", "Review again after the patch"],
            ["先沿着 review 结果修最关键的问题", "给我更小的 review 提示", "改完后重新 review"],
            ("review", "hint", "retry_review"),
        )

    if scenario == "onboarding" or (
        scenario == "general" and first_look_recommended_next_from_snapshot(snapshot) and not live_task
    ):
        compact_next = first_look_recommended_next_from_snapshot(snapshot)[:72].rstrip()
        if compact_next:
            return _action_chips(
                response_language,
                ["Continue from this first look", "Ask one clarifying question", compact_next],
                ["从这次第一眼判断继续", "先问一个澄清问题", compact_next],
                ("hint", "hint", "hint"),
            )
        return _action_chips(
            response_language,
            [
                "Continue understanding this workspace",
                "Ask one clarifying question",
                "Stay with conversation before generating a plan",
            ],
            ["继续理解这个工作区", "先问一个澄清问题", "先对话，不要生成计划"],
            ("hint", "hint", "hint"),
        )

    if scenario == "principle":
        return _action_chips(
            response_language,
            [
                "Point me to the exact code boundary",
                "Stay with this principle before generating a task",
                "Review whether my patch follows the principle",
            ],
            [
                "把原理落到具体代码边界上",
                "先守住这个原理，不要生成任务",
                "review 我的 patch 有没有真的守住这个原理",
            ],
            ("hint", "hint", "review" if live_task else "hint"),
        )

    preset = _SCENARIO_ACTION_PRESETS.get(scenario)
    if preset is not None:
        return _action_chips(response_language, *preset)

    return _action_chips(
        response_language,
        [
            "Plan the next step around the current focus",
            "Extract one thin practice task from this",
            "Review the current implementation with me",
        ],
        [
            "围绕当前聚焦点规划下一步",
            "从这里提炼一道很薄的训练题",
            "结合当前实现继续评审",
        ],
        ("plan", "task", "review"),
    )


def _tool_category_for(tool_name: str, call_action: str) -> str | None:
    simple = _SIMPLE_TOOL_CATEGORIES.get(tool_name)
    if simple is not None:
        return simple
    if tool_name == "project_verify":
        if call_action == "diagnostics":
            return "diagnostics"
        if call_action in {"verify_practice", "rubric_review", "compare_anchor"}:
            return "training"
        return "workspace"
    if tool_name == "learning_inspect":
        return "plan" if call_action == "plan" else "memory"
    if tool_name == "learning_action":
        if call_action in {"save_formal_plan", "specify_task", "next_task"}:
            return "plan"
        if call_action == "record_note":
            return "memory"
    return None


def build_coach_visible_status(
    agent_meta: dict[str, object] | None,
    *,
    response_language: str | None,
) -> dict[str, object] | None:
    if not isinstance(agent_meta, dict):
        return None

    raw_events = agent_meta.get("tool_events")
    tool_call_names: list[str] = []
    tool_call_pairs: list[tuple[str, str]] = []
    practice_verification_result: dict[str, object] | None = None
    had_failure = False
    if isinstance(raw_events, list):
        for item in raw_events:
            if not isinstance(item, dict):
                continue
            event_type = str(item.get("type") or "").strip()
            if event_type == "tool_call":
                tool_name = str(item.get("name") or "").strip()
                if tool_name and tool_name != "coach_finalize":
                    raw_args = item.get("arguments")
                    call_action = (
                        str(raw_args.get("action") or "").strip().lower()
                        if isinstance(raw_args, dict)
                        else ""
                    )
                    tool_call_names.append(tool_name)
                    tool_call_pairs.append((tool_name, call_action))
                continue
            if event_type != "tool_result":
                continue
            result_payload = item.get("result")
            if item.get("ok") is False or (isinstance(result_payload, dict) and result_payload.get("error")):
                had_failure = True
            tool_name = str(item.get("name") or item.get("tool_name") or "").strip()
            if practice_verification_result is None and isinstance(result_payload, dict) and (
                tool_name == "verify_practice_current_file"
                or (
                    tool_name == "project_verify"
                    and str(result_payload.get("action") or "verify_practice").strip().lower() == "verify_practice"
                    and "passed" in result_payload
                )
            ):
                practice_verification_result = result_payload

    stop_reason = str(agent_meta.get("stop_reason") or "").strip()
    fell_back = bool(agent_meta.get("fell_back"))
    agent_summary = str(agent_meta.get("summary") or "").strip()
    agent_next_step = strip_visible_next_step_prefix(agent_meta.get("next_step") or "")
    agent_decision = str(agent_meta.get("decision") or "").strip()
    agent_blocker = str(agent_meta.get("blocker") or "").strip()
    agent_teaching_note = str(agent_meta.get("teaching_note") or agent_meta.get("teachingNote") or "").strip()
    agent_confidence = str(agent_meta.get("confidence") or "").strip()
    raw_evidence = agent_meta.get("evidence")
    agent_evidence = [str(item).strip() for item in (raw_evidence if isinstance(raw_evidence, list) else []) if str(item).strip()][:4]

    unique_tool_names = list(dict.fromkeys(tool_call_names))
    if stop_reason == "coach_finalize" and not unique_tool_names:
        return None
    if (
        not tool_call_names
        and not fell_back
        and stop_reason not in {"completed", "empty_response", "no_progress", "timeout", "provider_error", "max_steps", *_PROVIDER_STOP_REASONS}
        and not stop_reason.startswith("agent_error")
    ):
        return None

    categories = {cat for name, act in tool_call_pairs if (cat := _tool_category_for(name, act))}

    if stop_reason in {"timeout", "provider_error"} or stop_reason in _PROVIDER_STOP_REASONS or stop_reason.startswith("agent_error"):
        status = "blocked"
        summary = agent_summary or localized_text(
            "A deeper coach check got blocked, so I kept the reply on the safest next step.",
            "这一轮更深一层的教练检查被阻塞了，所以我把回复收在最稳妥的下一步。",
            response_language,
        )
    elif fell_back or had_failure or stop_reason == "max_steps":
        status = "degraded"
        summary = localized_text(
            "A deeper coach check degraded, so I kept the reply on the safest next step.",
            "这一轮更深一层的教练检查有降级，所以我把回复收在最稳妥的下一步。",
            response_language,
        )
    else:
        status = "done"
        if "workspace" in categories and "diagnostics" in categories:
            pair = (
                "I inspected the code path and ran a quick check before answering.",
                "回答前我先检查了代码路径，并跑了一次快速校验。",
            )
        elif (preset := _CATEGORY_DONE_SUMMARIES.get(frozenset(categories))) is not None:
            pair = preset
        elif categories:
            pair = (
                "I checked the relevant context before answering.",
                "回答前我先核对了相关上下文。",
            )
        else:
            pair = (
                "I tightened the coaching context before answering.",
                "回答前我先收紧了这一轮教练上下文。",
            )
        summary = localized_text(pair[0], pair[1], response_language)

    display_kind: str | None = None
    next_step = agent_next_step
    resume_thread: str | None = None
    detail: str | None = None
    if isinstance(practice_verification_result, dict):
        display_kind = "practice_verification"
        passed = bool(practice_verification_result.get("passed"))
        verification_summary = str(practice_verification_result.get("summary") or "").strip()
        verification_next_step = strip_visible_next_step_prefix(practice_verification_result.get("next_step") or "")
        status = "done" if passed else "degraded"
        summary = (
            verification_summary
            or localized_text(
                "The active IDE file matches the supplied practice acceptance signals with no blocking diagnostics.",
                "当前 IDE 文件与提供的练习验收信号一致，没有阻塞性诊断。",
                response_language,
            )
            if passed
            else localized_text(
                "The active IDE file still needs one more signal before this practice can pass.",
                "当前 IDE 文件还差一个信号，才能通过这次练习。",
                response_language,
            )
        )
        detail = verification_summary or (agent_summary if agent_summary and agent_summary != summary else None)
        next_step = verification_next_step or next_step or localized_text(
            "Patch the missing signal, then verify the current file again.",
            "补上缺失的信号，然后重新验证当前文件。",
            response_language,
        )
    elif stop_reason == "completed" and not unique_tool_names:
        status = "done"
        summary = localized_text("I answered directly from the current thread.", "我直接根据当前主线作答。", response_language)
        detail = localized_text("No extra tool lookup was needed.", "不需要额外查工具。", response_language)
    elif stop_reason in _PROVIDER_STOP_REASONS or stop_reason in {"empty_response", "no_progress"}:
        if stop_reason in _PROVIDER_STOP_REASONS:
            status = "blocked"
            summary = agent_summary or localized_text(
                "The provider blocked this coaching turn before it could finish.",
                "provider 在这轮教练对话完成前把它挡住了。",
                response_language,
            )
            detail = agent_blocker or summary
            default_next = localized_text(
                "Fix the provider path, then resend this exact turn.",
                "先修好 provider 链路，再原样重发这一轮。",
                response_language,
            )
        elif stop_reason == "empty_response":
            status = "degraded"
            summary = agent_summary or localized_text(
                "The provider returned an empty visible answer, so I kept the thread on the safest next step.",
                "模型返回了空内容，所以我把这一轮收在最稳妥的下一步。",
                response_language,
            )
            detail = agent_blocker or summary
            default_next = localized_text(
                "Retry the turn and require a visible conclusion.",
                "重新发起这一轮，并要求给出可见结论。",
                response_language,
            )
        else:
            status = "degraded"
            tool_path = ", ".join(unique_tool_names[:3])
            summary = localized_text(
                f"The model repeated the same tool path{f': {tool_path}' if tool_path else ''} without new evidence.",
                f"模型重复了同样的工具路径{f'：{tool_path}' if tool_path else ''}，但没有带来新的证据。",
                response_language,
            )
            detail = (
                agent_summary
                if agent_summary and agent_summary != summary
                else localized_text(
                    "The turn stayed on the same thread so the next step can switch evidence sources.",
                    "这一轮仍停在同一条主线上，所以下一步需要换一个证据来源。",
                    response_language,
                )
            )
            default_next = localized_text(
                f"Try a different evidence source, then decide whether {tool_path or 'this path'} is still the right path.",
                f"先换一个证据来源，再判断 {tool_path or '这条路径'} 是否仍然合适。",
                response_language,
            )
        next_step = next_step or default_next
        resume_thread = build_resume_thread_text(summary, next_step, response_language=response_language)

    if not detail and unique_tool_names:
        tool_labels = [localized_agent_tool_label(name, response_language) for name in unique_tool_names[:4]]
        detail = localized_text(
            f"Used {len(unique_tool_names)} tool step{'s' if len(unique_tool_names) != 1 else ''}: {', '.join(tool_labels)}.",
            f"做了 {len(unique_tool_names)} 个工具步骤：{', '.join(tool_labels)}。",
            response_language,
        )

    status_part: dict[str, object] = {
        "type": "coach_visible_status",
        "status": status,
        "summary": summary,
        "source": (
            "resource_context"
            if agent_meta.get("auto_resource_lookup") is True and agent_meta.get("agentic") is not True
            else "agent_loop"
        ),
    }
    optional_fields = {
        "stopReason": stop_reason,
        "displayKind": display_kind,
        "detail": detail,
        "nextStep": next_step,
        "resumeThread": resume_thread,
        "decision": agent_decision,
        "blocker": agent_blocker,
        "teachingNote": agent_teaching_note,
        "confidence": agent_confidence,
        "evidence": agent_evidence,
    }
    for key, val in optional_fields.items():
        if val:
            status_part[key] = val
    if unique_tool_names:
        status_part["toolNames"] = unique_tool_names[:4]
        status_part["stepCount"] = len(tool_call_names)
    return status_part


def build_plan_runtime_status(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    snapshot: WorkbenchSnapshot,
    response_language: str | None,
    profile: UserProfile | None,
    coach_turn: dict[str, object] | None = None,
    agent_meta: dict[str, object] | None = None,
) -> dict[str, object]:
    active_stage = active_plan_stage(snapshot.plan)
    due_reviews = snapshot.memory.due_reviews[:3]
    workspace = snapshot.memory.workspace if isinstance(snapshot.memory.workspace, dict) else {}
    recovered_status = plan_runtime_status_from_recovery(
        workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
        workspace_id,
    )
    leftover_runtime = recovered_status or coach_focus_runtime_from_snapshot(snapshot)
    chrome_not_live = leftover_coach_turn_chrome_is_not_live(
        runtime=leftover_runtime,
        existing=leftover_runtime,
    )
    next_action = "" if chrome_not_live else live_coaching_next_step(
        plan=snapshot.plan,
        task=snapshot.current_task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        next_step=snapshot.coaching_state.next_step if snapshot.coaching_state else "",
        task_title=str(getattr(snapshot.current_task, "title", "") or "") if snapshot.current_task else "",
    )
    if not next_action and snapshot.current_task and snapshot.current_task.natural_language_goal.strip():
        focus_rt = coach_focus_runtime_from_snapshot(snapshot)
        next_action = live_task_suggested_title(
            plan=snapshot.plan,
            task=snapshot.current_task,
            runtime=focus_rt,
            existing=focus_rt,
            title=snapshot.current_task.natural_language_goal,
            goal=snapshot.current_task.natural_language_goal,
            task_title=snapshot.current_task.title,
        )
    if not next_action and recovered_status is not None and snapshot.plan is not None:
        next_action = str(
            recovered_status.get("current_step") or recovered_status.get("next_after_current") or ""
        ).strip()
    if not next_action and recovered_status is None:
        first_look = (
            snapshot.memory.workspace_understanding.first_look_summary
            if snapshot.memory.workspace_understanding is not None
            else None
        )
        next_action = str(getattr(first_look, "recommended_next_step", "") or "").strip()

    leftover_fields = live_plan_overlay_fields(
        plan=snapshot.plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=str(getattr(snapshot.current_task, "title", "") or "") if snapshot.current_task else "",
    )
    leftover_live = leftover_formal_plan_is_live_for_fill(
        plan=snapshot.plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
    )
    leftover_labels = leftover_formal_training_labels(
        plan=snapshot.plan,
        live_plan=leftover_live,
        live_task=True,
    )
    leftover_verify = (
        {str(item).strip() for item in (snapshot.plan.verify_method or []) if str(item).strip()}
        if snapshot.plan is not None and not leftover_live
        else set()
    )
    leftover_blocked = (
        str(snapshot.plan.blocked_reason or "").strip()
        if snapshot.plan is not None and not leftover_live
        else ""
    )
    current_step = leftover_fields["current_step"]
    why_now = leftover_fields["why_now"]
    verify_method = list(leftover_fields["verify_method"])
    blocked_reason = leftover_fields["blocked_reason"]
    next_after_current = leftover_fields["next_after_current"]
    structured_signal = structured_plan_progress_signal(snapshot=snapshot, coach_turn=coach_turn)
    project_lane = str((coach_turn or {}).get("scenario") or "") in {
        "idea_implementation", "project_adaptation", "project_idea", "project_sourcing",
    }
    if structured_signal and (recovered_status is None or project_lane):
        s_step = str(structured_signal.get("current_step") or "").strip()
        s_why = str(structured_signal.get("why_now") or "").strip()
        s_next = str(structured_signal.get("next_after_current") or "").strip()
        s_blocked = str(structured_signal.get("blocked_reason") or "").strip()
        s_verify = structured_signal.get("verify_method")
        if leftover_live:
            current_step = s_step or current_step
            why_now = s_why or why_now
            if isinstance(s_verify, list):
                verify_method = [str(item).strip() for item in s_verify if str(item).strip()]
            next_after_current = s_next or next_after_current
            if s_blocked:
                blocked_reason = s_blocked
        else:
            if s_step and s_step not in leftover_labels:
                current_step = s_step
            if s_why and s_why not in leftover_labels:
                why_now = s_why
            if isinstance(s_verify, list):
                gated = [
                    str(item).strip()
                    for item in s_verify
                    if str(item).strip()
                    and str(item).strip() not in leftover_labels
                    and str(item).strip() not in leftover_verify
                ]
                if gated:
                    verify_method = gated
            if s_next and s_next not in leftover_labels:
                next_after_current = s_next
            if s_blocked and s_blocked not in leftover_labels and s_blocked != leftover_blocked:
                blocked_reason = s_blocked

    live_stage = overlay_plan_runtime_current_stage(
        plan_stage={
            "id": getattr(active_stage, "id", None),
            "title": getattr(active_stage, "title", None),
            "goal": getattr(active_stage, "goal", None),
            "status": getattr(active_stage, "status", None),
        }
        if active_stage
        else None,
        plan_current_step=str(getattr(snapshot.plan, "current_step", "") or "") if snapshot.plan else "",
        recovered=recovered_status,
    )
    if live_stage is not None:
        live_stage_id = (
            str(live_stage.get("id") or (recovered_status or {}).get("current_stage_id") or "").strip()
            or None
        )
    elif recovered_status is not None and snapshot.plan is not None:
        live_stage_id = None
    elif recovered_status is not None:
        live_stage_id = str(recovered_status.get("current_stage_id") or "").strip() or None
    else:
        live_stage_id = None

    active_thread = snapshot.memory.active_thread
    next_step_hint = build_next_step_hint(
        runtime,
        snapshot=snapshot,
        response_language=response_language,
        current_step=current_step or next_action,
        why_now=why_now,
        verify_method=verify_method,
        coach_turn=coach_turn,
        agent_meta=agent_meta,
    )
    coaching_state = snapshot.coaching_state
    result: dict[str, object] = {
        "current_stage": live_stage,
        "current_main_thread": {
            "scenario": active_thread.scenario,
            "focus_area": active_thread.focus_area,
            "summary": active_thread.summary,
            "next_step": active_thread.next_step,
            "blocker": active_thread.blocker,
            "current_step": current_step,
            "why_now": why_now,
            "verify_method": verify_method,
            "blocked_reason": blocked_reason,
            "next_after_current": next_after_current,
            "verified_result": active_thread.verified_result,
        }
        if active_thread
        else {
            "focus_area": snapshot.memory.current_focus or "",
            "summary": coaching_state.summary if coaching_state else "",
            "next_step": next_action,
            "blocker": blocked_reason,
            "current_step": current_step,
            "why_now": why_now,
            "verify_method": verify_method,
            "blocked_reason": blocked_reason,
            "next_after_current": next_after_current,
        },
        "current_step": current_step,
        "why_now": why_now,
        "verify_method": verify_method,
        "blocked_reason": blocked_reason,
        "next_after_current": next_after_current,
        "plan_id": (
            str((recovered_status or {}).get("plan_id") or (recovered_status or {}).get("planId") or "")
            or (
                str(getattr(snapshot.plan, "id", "") or getattr(snapshot.plan, "plan_id", "") or "")
                if leftover_live
                else ""
            )
            or None
        ),
        "review_points": [
            {
                "concept": item.concept,
                "reason": item.reason,
                "severity": item.severity,
                "due_at": item.due_at,
                "source": item.source,
                "surface_mode": item.surface_mode,
                "task_hint": item.task_hint,
                "focus_area": item.focus_area,
                "linked_context": item.linked_context,
                "interval_days": item.interval_days,
                "mastery_score": item.mastery_score,
            }
            for item in due_reviews
        ],
        "coach_judgment": {
            "summary": "" if chrome_not_live else (coaching_state.summary if coaching_state else ""),
            "teaching_goal": "" if chrome_not_live else (coaching_state.teaching_goal if coaching_state else ""),
            "intervention_strategy": coaching_state.intervention_strategy if coaching_state else "",
            "support_strategy": "" if chrome_not_live else (coaching_state.support_strategy if coaching_state else ""),
            "resume_thread": "" if chrome_not_live else (coaching_state.resume_thread if coaching_state else ""),
        },
        "next_training_action": next_action,
        "next_step_hint": next_step_hint,
        "review_queue_summary": "" if chrome_not_live else snapshot.review_queue_summary,
        "next_review_due": snapshot.next_review_due,
        "recovered": recovered_status is not None,
        "current_stage_id": live_stage_id,
        "resume_state": (
            str(recovered_status.get("resume_state") or "interrupted").strip()
            if recovered_status is not None
            else None
        ),
        "request_id": (
            str(recovered_status.get("request_id") or "").strip() or None
            if recovered_status is not None
            else None
        ),
        "revision": recovered_status.get("revision") if recovered_status is not None else None,
    }
    if isinstance(recovered_status, dict) and isinstance(recovered_status.get("verify_plan_advance"), dict) and recovered_status.get("verify_plan_advance"):
        result["verify_plan_advance"] = dict(recovered_status["verify_plan_advance"])
    return result
