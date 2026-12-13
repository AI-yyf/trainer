"""Authoritative Coach what/why/next orientation.

Frontend and backend must call the same priority rules. Do not invent
readiness from default capability flags or empty conversation theater.
"""

from __future__ import annotations

from typing import Any

from ....core.models import WorkbenchSnapshot
from ....core.workspace_live_identity import (
    formal_plan_is_live_runtime_identity,
    live_training_card_title,
)
from ....core.workspace_plan_chrome import (
    live_plan_blocked_reason,
    live_plan_refresh_step_why,
)
from ....core.workspace_runtime_checkpoints import (
    coach_focus_runtime_from_snapshot,
    is_interrupted_streaming_checkpoint,
    select_training_chrome_for_scope,
    training_record_matches_workspace,
)
from ....core.workspace_scope_runtime import leftover_formal_training_labels
from ....features.learning.memory.transfer_skills import (
    apply_transfer_skill_to_coach_orientation,
    normalize_transfer_skill_state_record,
)

OBJECTS = frozenset({"provider", "workspace", "conversation", "plan", "training"})
STATES = frozenset({"needs_setup", "waiting", "working", "blocked", "ready", "interrupted"})
ACTIONS = frozenset(
    {"open_settings", "open_plan", "open_training", "compose", "wait", "retry", "resume_checkpoint"}
)


def _text(value: Any) -> str:
    return str(value or "").strip()


def _is_zh(language: str | None) -> bool:
    return (language or "").strip() == "zh-CN"


def _phase(value: Any) -> str:
    return _text(value).lower().replace("-", "_")


def _understanding_for_scope(understanding: Any, workspace_id: str) -> Any:
    if understanding is None:
        return None
    stamp = ""
    if isinstance(understanding, dict):
        stamp = _text(understanding.get("workspace_id") or understanding.get("workspaceId"))
    else:
        stamp = _text(getattr(understanding, "workspace_id", "") or getattr(understanding, "workspaceId", ""))
    if workspace_id and stamp and stamp != workspace_id:
        return None
    return understanding


def _first_look_orientation_facts(understanding: Any) -> tuple[str, str]:
    if understanding is None:
        return "", ""
    if isinstance(understanding, dict):
        first = understanding.get("first_look_summary") or understanding.get("firstLookSummary")
    else:
        first = getattr(understanding, "first_look_summary", None)
    if first is None:
        return "", ""
    if isinstance(first, dict):
        nxt = _text(first.get("recommended_next_step") or first.get("recommendedNextStep"))
        why = _text(first.get("why_this_guess") or first.get("whyThisGuess"))
        return nxt, why
    return (
        _text(getattr(first, "recommended_next_step", "")),
        _text(getattr(first, "why_this_guess", "")),
    )


def normalize_coach_orientation(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    object_kind = _text(value.get("object_kind") or value.get("objectKind"))
    state = _text(value.get("state"))
    action = _text(value.get("primary_action") or value.get("primaryAction"))
    object_label = _text(value.get("object_label") or value.get("objectLabel"))
    why = _text(value.get("why"))
    next_step = _text(value.get("next_step") or value.get("nextStep"))
    if object_kind not in OBJECTS or state not in STATES or action not in ACTIONS:
        return None
    if not object_label or not why or not next_step:
        return None
    revision = value.get("revision")
    return {
        "object_kind": object_kind,
        "object_label": object_label,
        "state": state,
        "why": why,
        "primary_action": action,
        "primary_action_label": _text(value.get("primary_action_label") or value.get("primaryActionLabel")),
        "next_step": next_step,
        "advanced_where": _text(value.get("advanced_where") or value.get("advancedWhere")),
        "source": "snapshot",
        "revision": int(revision) if isinstance(revision, int) and revision > 0 else 1,
    }


def derive_coach_orientation(
    *,
    sidecar_status: str = "",
    has_provider_model: bool = False,
    provider_send_blocked: bool = False,
    provider_block_reason: str = "",
    workspace_blocked: bool = False,
    workspace_block_reason: str = "",
    streaming: bool = False,
    checkpoint_recovery: bool = False,
    conversation_count: int = 0,
    plan_blocked_reason: str = "",
    plan_current_step: str = "",
    plan_why_now: str = "",
    active_thread_focus: str = "",
    training_reliability_phase: str = "",
    training_learning_phase: str = "",
    training_handoff_status: str = "",
    selected_card_title: str = "",
    language: str | None = None,
    transfer_state: dict[str, Any] | None = None,
    first_look_next: str = "",
    first_look_why: str = "",
) -> dict[str, Any]:
    zh = _is_zh(language)
    sidecar = _phase(sidecar_status)
    card_title = _text(selected_card_title)
    reliability_phase = _phase(training_reliability_phase)
    learning_phase = _phase(training_learning_phase)
    handoff_status = _phase(training_handoff_status)
    plan_blocked = _text(plan_blocked_reason)
    plan_step = _text(plan_current_step)
    plan_why = _text(plan_why_now)
    thread_focus = _text(active_thread_focus)
    first_look_next = _text(first_look_next)
    first_look_why = _text(first_look_why)
    leftover_training_not_live_for_bound_plan = bool(plan_step) and not card_title

    def record(
        object_kind: str,
        object_label_pair: tuple[str, str] | str,
        state: str,
        why_pair: tuple[str, str] | str,
        primary_action: str,
        action_label_pair: tuple[str, str],
        next_pair: tuple[str, str] | str,
        where_pair: tuple[str, str],
    ) -> dict[str, Any]:
        def pick(v: tuple[str, str] | str) -> str:
            return v[1 if zh else 0] if isinstance(v, tuple) else v

        payload = {
            "object_kind": object_kind,
            "object_label": pick(object_label_pair),
            "state": state,
            "why": pick(why_pair),
            "primary_action": primary_action,
            "primary_action_label": pick(action_label_pair),
            "next_step": pick(next_pair),
            "advanced_where": pick(where_pair),
            "source": "snapshot",
            "revision": 1,
        }
        return apply_transfer_skill_to_coach_orientation(payload, transfer_state)

    if sidecar == "error":
        return record("workspace", ("Runtime", "运行时"), "blocked", ("The sidecar is not available.", "Sidecar 当前不可用。"), "open_settings", ("Open Settings", "查看设置"), ("Restore the sidecar, then continue.", "先恢复 sidecar，再继续对话。"), ("Settings · runtime", "设置 · 运行状态"))
    if sidecar in {"starting", "unknown"}:
        return record("workspace", ("Runtime", "运行时"), "waiting", ("The sidecar is still starting or unconfirmed.", "Sidecar 还在启动或状态未确认。"), "wait", ("Wait", "等待就绪"), ("Wait until runtime is ready before sending.", "等运行时就绪后再发送。"), ("Settings · runtime", "设置 · 运行状态"))
    if not has_provider_model or provider_send_blocked:
        return record("provider", ("Provider", "模型连接"), "needs_setup", provider_block_reason or ("No usable model connection is available." if not zh else "还没有可用的模型连接。"), "open_settings", ("Open Settings", "去设置"), ("Save and test a provider first.", "先保存并测试 provider。"), ("Settings · provider", "设置 · Provider"))
    if workspace_blocked:
        return record("workspace", ("Workspace", "当前工作区"), "blocked", workspace_block_reason or ("This workspace cannot start a coaching turn yet." if not zh else "当前工作区还不能开始教练回合。"), "open_settings", ("Open Settings", "查看工作区"), ("Resolve the workspace restriction first.", "先处理工作区限制。"), ("Settings · workspace", "设置 · 工作区"))
    if checkpoint_recovery:
        return record("conversation", ("This turn", "本轮对话"), "interrupted", ("This turn was interrupted, and progress was saved.", "这一轮已中断，但进度已保存。"), "resume_checkpoint", ("Resume", "恢复进度"), ("Resume the saved progress, or review the record.", "从已保存进度继续，或查看记录。"), ("Coach · checkpoint", "对话 · checkpoint"))
    if streaming:
        return record("conversation", thread_focus or ("This turn" if not zh else "本轮对话"), "working", ("The coach is working on this turn.", "教练正在处理这一轮。"), "wait", ("Wait", "等待回复"), ("Wait for this turn to finish before the next move.", "等这轮结束后再决定下一步。"), ("Conversation", "对话流"))
    card_label = card_title or ("Current training card" if not zh else "当前训练卡")
    if not leftover_training_not_live_for_bound_plan and reliability_phase in {"intent", "pending", "executing"}:
        return record("training", card_label, "waiting", ("The training step is waiting for sidecar acknowledgement.", "训练步骤还在等待 sidecar 确认。"), "wait", ("Wait", "等待确认"), ("Wait for the snapshot. Do not submit again yet.", "先等快照回来，不要重复提交。"), ("Training · save status", "训练 · 保存状态"))
    if not leftover_training_not_live_for_bound_plan and reliability_phase in {"failed", "cancelled"}:
        return record("training", card_label, "blocked", ("This training save was not accepted by the snapshot.", "这次训练保存还没有被权威快照确认。"), "retry", ("Retry in Training", "去训练重试"), ("Return to Training and submit again.", "回到训练再提交一次。"), ("Training · save status", "训练 · 保存状态"))
    if not leftover_training_not_live_for_bound_plan and (handoff_status == "ready_to_return" or learning_phase == "return"):
        return record("training", card_label, "ready", ("Verification and reflection are on the card; return is still due.", "验证和复盘已在卡上，还差回流转正。"), "open_training", ("Complete return", "去完成回落"), ("Complete Return in Training.", "在训练里完成 Return。"), ("Training · return", "训练 · 回落"))
    if not leftover_training_not_live_for_bound_plan and (learning_phase == "reflect" or handoff_status == "needs_reflection"):
        return record("training", card_label, "ready", ("Trusted verification is in; reflection is still missing.", "可信验证已在，还差一条复盘。"), "open_training", ("Open Training", "去复盘"), ("Write what this evidence proves.", "先写下这条证据说明了什么。"), ("Training · reflect", "训练 · 复盘"))
    if not leftover_training_not_live_for_bound_plan and (learning_phase == "verify" or handoff_status == "needs_verification"):
        return record("training", card_label, "waiting", ("This card is still waiting for trusted verification.", "这张卡还在等可信验证。"), "open_training", ("Open Training", "去验证"), ("Verify the current result, then reflect.", "先验证当前结果，再复盘。"), ("Training · verify", "训练 · 验证"))
    if plan_blocked:
        return record("plan", plan_step or thread_focus or ("Current plan" if not zh else "当前计划"), "blocked", plan_blocked, "open_plan", ("Open Plan", "查看计划"), ("Clear this blocker first.", "先处理这个 blocker。"), ("Plan · evidence and blockers", "计划 · 证据与阻碍"))
    if not leftover_training_not_live_for_bound_plan and learning_phase in {"try", "learn"}:
        is_learn = learning_phase == "learn"
        return record("training", card_label, "ready", ("The current object is this card's learn step.", "当前对象是这张训练卡的学习步骤。") if is_learn else ("The current object is this card's try step.", "当前对象是这张训练卡的尝试步骤。"), "open_training", ("Open Training", "打开训练"), ("Read the task, then start.", "先看清任务，再开始做。") if is_learn else ("Make the smallest change, then verify.", "做最小改动，然后验证。"), ("Training · current card", "训练 · 当前卡"))
    if plan_step:
        return record("plan", plan_step, "ready", plan_why or ("This is the current thread." if not zh else "这是当前主线。"), "open_plan", ("Open Plan", "打开计划"), ("Continue on this object, or check Plan.", "围绕这个对象继续，或先核对计划。"), ("Plan · current step", "计划 · 当前步骤"))
    if first_look_next:
        return record("conversation", ("This project", "当前项目"), "ready", first_look_why or ("This is the first-look next for this workspace." if not zh else "这是对这个工作区的第一眼判断。"), "compose", ("Start", "开始说"), first_look_next, ("Coach · first look", "对话 · 第一眼"))
    if thread_focus:
        return record("conversation", thread_focus, "ready", ("This is the current thread.", "这是当前主线。"), "compose", ("Continue", "继续说"), ("Continue on this object, or check Plan.", "围绕这个对象继续，或先核对计划。"), ("Coach; details in Plan", "对话；细节在计划"))
    if conversation_count == 0:
        return record("conversation", ("Coach conversation", "教练对话"), "ready", ("There is no current turn yet.", "还没有当前回合。"), "compose", ("Start", "开始说"), ("Say what you want to learn or do next.", "在下方输入你现在想学或想做的事。"), ("Plan / Training appear after there is an object", "计划 / 训练会在有对象后出现"))
    return record("conversation", ("This conversation", "本轮对话"), "ready", ("The current object is this coaching conversation.", "当前对象是这场教练对话。"), "compose", ("Continue", "继续说"), ("Ask the next question, or return a result to Plan / Training.", "接着问，或把结果带回计划 / 训练。"), ("Plan / Training", "计划 / 训练"))


def build_coach_orientation_from_snapshot(
    snapshot: WorkbenchSnapshot,
    *,
    response_language: str | None = None,
) -> dict[str, Any]:
    workspace = snapshot.memory.workspace if isinstance(snapshot.memory.workspace, dict) else {}
    workspace_id = _text(workspace.get("workspace_id") or workspace.get("workspaceId"))
    reliability = workspace.get("latest_training_reliability")
    reliability_record = reliability if isinstance(reliability, dict) else {}
    raw_handoff = workspace.get("latest_training_handoff")
    handoff = raw_handoff if training_record_matches_workspace(raw_handoff, workspace_id) else None
    handoff_record = handoff if isinstance(handoff, dict) else {}
    chrome_source = workspace.get("latest_training_chrome") or {
        "workspace_id": handoff_record.get("workspace_id") or handoff_record.get("workspaceId"),
        "selected_card_title": workspace.get("selected_card_title"),
        "card_title": handoff_record.get("card_title") or handoff_record.get("cardTitle"),
    }
    scoped_chrome = (
        select_training_chrome_for_scope(chrome_source, workspace_id)
        if workspace_id
        else None
    )
    if workspace_id and not training_record_matches_workspace(chrome_source, workspace_id):
        scoped_chrome = None
        handoff_record = {}
    provider = snapshot.provider
    has_provider_model = bool(provider and _text(provider.model) and _text(provider.base_url))
    active_thread = snapshot.memory.active_thread
    if workspace_id and active_thread is not None and not training_record_matches_workspace(
        {
            "workspace_id": _text(
                getattr(active_thread, "workspace_id", "")
                or getattr(active_thread, "workspaceId", "")
            ),
        },
        workspace_id,
    ):
        active_thread = None
    plan = snapshot.plan
    if workspace_id and plan is not None and not training_record_matches_workspace(
        {
            "workspace_id": _text(
                getattr(plan, "workspace_id", "") or getattr(plan, "workspaceId", "")
            ),
        },
        workspace_id,
    ):
        plan = None
    leftover_runtime = coach_focus_runtime_from_snapshot(snapshot)
    leftover_task = snapshot.current_task
    if workspace_id and leftover_task is not None and not training_record_matches_workspace(
        {
            "workspace_id": _text(
                getattr(leftover_task, "workspace_id", "")
                or getattr(leftover_task, "workspaceId", "")
                or (getattr(leftover_task, "metadata", None) or {}).get("workspace_id")
                or (getattr(leftover_task, "metadata", None) or {}).get("workspaceId")
            ),
        },
        workspace_id,
    ):
        leftover_task = None
    leftover_task_title = _text(
        getattr(leftover_task, "title", "") if leftover_task is not None else ""
    )
    leftover_refresh = live_plan_refresh_step_why(
        plan=plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        current_step=_text(getattr(plan, "current_step", "")),
        why_now=_text(getattr(plan, "why_now", "")),
        next_after_current=_text(getattr(plan, "next_after_current", "")),
        task_title=leftover_task_title,
    )
    runtime_status = snapshot.plan_runtime_status if isinstance(snapshot.plan_runtime_status, dict) else {}
    recovered_runtime = runtime_status.get("recovered") is True
    understanding = _understanding_for_scope(
        getattr(snapshot.memory, "workspace_understanding", None),
        workspace_id,
    )
    if understanding is None:
        understanding = _understanding_for_scope(workspace.get("workspace_understanding"), workspace_id)
    first_look_next, first_look_why = _first_look_orientation_facts(understanding)
    leftover_live = formal_plan_is_live_runtime_identity(
        plan=plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        current_step=leftover_refresh["current_step"],
    )
    recovered_step = leftover_refresh["current_step"]
    # A frozen leftover plan that is no longer the live identity stays out of plan
    # orientation; only a live plan or an unfrozen plan adopts the recovered step.
    plan_frozen = bool(getattr(plan, "frozen", False)) if plan is not None else False
    plan_orientation_live = leftover_live or not plan_frozen
    thread_focus = _text(getattr(active_thread, "focus_area", "") if active_thread else "")
    if not leftover_live and recovered_step and not thread_focus:
        thread_focus = recovered_step
    leftover_labels = leftover_formal_training_labels(
        plan=plan,
        task_title=leftover_task_title,
        live_plan=leftover_live and bool(leftover_refresh["current_step"]),
        live_task=False,
    )
    if first_look_next and first_look_next in leftover_labels:
        first_look_next = ""
        first_look_why = ""
    return derive_coach_orientation(
        sidecar_status=snapshot.sidecar_status,
        has_provider_model=has_provider_model,
        conversation_count=len(snapshot.messages),
        plan_blocked_reason=live_plan_blocked_reason(
            plan=plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            blocked_reason=_text(getattr(plan, "blocked_reason", ""))
            or (_text(runtime_status.get("blocked_reason")) if recovered_runtime else ""),
        ),
        plan_current_step=recovered_step if plan_orientation_live else "",
        plan_why_now=leftover_refresh["why_now"] if plan_orientation_live else "",
        active_thread_focus=thread_focus,
        training_reliability_phase=_text(reliability_record.get("phase")),
        training_learning_phase=_text(
            handoff_record.get("learning_phase") or workspace.get("latest_training_learning_phase")
        ),
        training_handoff_status=_text(handoff_record.get("handoff_status") or handoff_record.get("status")),
        selected_card_title=live_training_card_title(
            plan=plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            task_title=leftover_task_title,
            card_title=_text(
                (scoped_chrome or {}).get("selected_card_title")
                or (
                    workspace.get("selected_card_title")
                    if not workspace_id or training_record_matches_workspace(chrome_source, workspace_id)
                    else ""
                )
                or handoff_record.get("card_title")
            ),
        ),
        language=response_language,
        transfer_state=normalize_transfer_skill_state_record(workspace.get("latest_transfer_state")),
        checkpoint_recovery=is_interrupted_streaming_checkpoint(workspace.get("latest_streaming_checkpoint")),
        first_look_next=first_look_next,
        first_look_why=first_look_why,
    )
