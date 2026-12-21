"""Consolidated `common` domain helpers."""

from __future__ import annotations

import json
import logging
import os
import posixpath
import re
from pathlib import Path
from typing import TYPE_CHECKING, Sequence

from fastapi import HTTPException

from ...core.models import (
    CoachArtifact,
    CoachTurnSummary,
    LearningPlan,
    PlanStage,
    ResourceRecord,
    ReviewQueueItem,
    SessionMessageRequest,
    TaskSpec,
    TurnRequest,
    WorkbenchSnapshot,
)
from ...core.workspace_plan_chrome import (
    live_coach_focus_area,
    live_plan_refresh_step_why,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ...core.workspace_scope_runtime import (
    live_coach_stage_label,
)
from ...llm.provider_service import (
    ProviderService,
)
from ...platform.text import (
    localized_text,
    looks_like_mojibake_text,
    normalized_object_mapping,
    prefers_chinese,
)
from ..coach_text_sanitizer import (
    normalize_visible_coach_text,
    strip_visible_next_step_prefix,
)

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime
    from .state import DomainState

logger = logging.getLogger(__name__)

coach_summary_scenarios = {
    "general",
    "onboarding",
    "idea_implementation",
    "project_idea",
    "project_idea_mining",
    "project_adaptation",
    "project_sourcing",
    "principle",
    "principle_explanation",
    "remote_workspace",
    "debug_loop",
    "function_guidance",
    "review",
    "review_reflection",
    "plan",
    "task",
    "next_task",
}

GENERIC_FOCUS_LABELS = {
    "",
    "implementation",
    "current lane",
    "current focus",
    "current task",
    "current stage",
    "current thread",
    "active thread",
    "coach",
    "coaching",
    "task",
    "plan",
    "review",
    "evaluation",
    "practice",
    "training",
    "general",
    "coach-turn",
    "ok",
    "okay",
    "alright",
    "sure",
    "yes",
    "yeah",
    "yep",
    "yup",
    "go",
    "go ahead",
    "continue",
    "next",
    "please",
    "thanks",
    "thank you",
    "好",
    "好的",
    "好嘞",
    "好呀",
    "好啦",
    "好嘛",
    "好滴",
    "嗯",
    "嗯嗯",
    "嗯呐",
    "行",
    "行吧",
    "可以",
    "成",
    "中",
    "妥",
    "继续",
    "接着来",
    "来吧",
    "开始吧",
    "下一步",
    "麻烦了",
    "谢谢",
    "多谢",
}

GENERIC_FOCUS_DISPLAY_LABELS = {
    "implementation": ("implementation slice", "实现切片"),
    "vs code remote workspace": ("VS Code remote workspace", "VS Code 远程工作区"),
    "vs code debug loop": ("VS Code debug loop", "VS Code 调试闭环"),
    "function contract": ("function contract reading", "函数契约判断"),
    "remote workspace boundary": ("remote workspace boundary", "远程工作区边界"),
    "the smallest trustworthy debug loop": ("the smallest trustworthy debug loop", "最小可信的 debug loop"),
    "function contract and call-site reading": (
        "function contract and call-site reading",
        "函数契约与 call site 判断",
    ),
}

GUIDED_LANE_SCENARIOS = {
    "remote_workspace",
    "debug_loop",
    "function_guidance",
    "project_adaptation",
}

GUIDED_VISIBLE_REPAIR_SCENARIOS = {
    "remote_workspace",
    "debug_loop",
    "function_guidance",
}

_GUIDED_LANE_CONTINUATION_PATTERN = re.compile(
    r"""(?i)^continue\s+['"].+?['"]\s+and do not open a new lane before this next move lands:"""
)

PROVIDER_REPLY_STOP_REASONS = {
    "invalid_key_or_permission",
    "model_unsupported",
    "model_not_found",
    "malformed_response",
    "truncated_or_empty",
    "rate_limit",
    "upstream_unavailable",
    "timeout",
    "network",
    "unknown",
}

DETERMINISTIC_LANE_SCENARIOS = {
    "remote_workspace",
    "debug_loop",
    "function_guidance",
    "project_adaptation",
}

NON_LEARNING_RECOVERY_STOP_REASONS = {
    *PROVIDER_REPLY_STOP_REASONS,
    "empty_response",
    "formal_plan_commit_missing",
    "max_steps",
    "no_progress",
    "provider_error",
}

GUIDED_SEQUENCE_SCENARIOS = {"remote_workspace", "debug_loop", "function_guidance"}

_STREAM_STATUS_PHASES = {
    "agent_loop",
    "preparing_context",
    "requesting_model",
    "model_reasoning",
    "tool_intent",
    "intent",
    "pending",
    "executing",
    "succeeded",
    "failed",
    "acked",
    "cancelled",
}

GROUNDING_DECISION_CACHE_KEY = "_grounding_decision"
GROUNDING_MEMORY_PROVENANCE_CACHE_KEY = "_grounding_memory_provenance"
GROUNDING_EVALUATED_NEXT_STEP_CACHE_KEY = "_grounding_evaluated_next_step"

GUIDED_SCENARIO_TRAINING_PACKS = {
    "remote_workspace",
    "debug_loop",
    "function_guidance",
}

def normalize_focus_candidate(value: object) -> str:
    normalized = re.sub(r"\s+", " ", str(value or "")).strip()
    return normalized.strip(
        " \t\r\n\"'`\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\uFF08\uFF09()[]{}<>:\uFF1A\uFF0C\u3002\uFF01\uFF1F\uFF1B;\u3001,."
    )


def display_focus_label(value: object, response_language: str | None) -> str:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return ""
    localized = GENERIC_FOCUS_DISPLAY_LABELS.get(cleaned.lower())
    if localized is None:
        return cleaned
    return localized_text(localized[0], localized[1], response_language)


def request_resource_ids(request: TurnRequest | SessionMessageRequest) -> list[str]:
    # Composer IDs describe a Resources search scope, not attached materials.
    return list(request.resource_ids)


def fresh_lane_keeps_review_signals(scenario: str | None) -> bool:
    return str(scenario or "").strip().lower() in {
        "next_task",
        "review",
        "review_reflection",
    }


def first_look_recommended_next_from_snapshot(snapshot: WorkbenchSnapshot | None) -> str:
    if snapshot is None or snapshot.memory is None:
        return ""
    understanding = snapshot.memory.workspace_understanding
    if understanding is None or understanding.first_look_summary is None:
        return ""
    return str(understanding.first_look_summary.recommended_next_step or "").strip()


def resource_trust_state(resource: ResourceRecord) -> str:
    return resource.trust_state


def message_requests_concept_first(message: str | None) -> bool:
    lowered = str(message or "").strip().lower()
    if not lowered:
        return False
    return any(
        marker in lowered
        for marker in (
            "why does",
            "how does",
            "explain",
            "mechanism",
            "principle",
            "concept",
            "difference",
            "what is the idea",
            "原理",
            "机制",
            "解释",
            "概念",
            "区别",
            "为什么",
            "先讲",
        )
    )


def message_requests_challenging_style(message: str | None) -> bool:
    lowered = str(message or "").strip().lower()
    if not lowered:
        return False
    return any(
        marker in lowered
        for marker in (
            "challenge me",
            "quiz me",
            "test me",
            "let me try first",
            "don't tell me yet",
            "hold back the answer",
            "让我先试",
            "先别告诉我",
            "先不要告诉我",
            "考考我",
            "挑战我",
            "先让我想",
        )
    )


def message_requests_explicit_explanation_or_example(message: str | None) -> bool:
    """Give a concise answer unless the learner explicitly asks to withhold it."""
    lowered = str(message or "").strip().lower()
    if not lowered or message_requests_challenging_style(message):
        return False
    example_markers = (
        "example",
        "worked example",
        "show an example",
        "give an example",
        "示例",
        "举例",
        "例子",
    )
    return message_requests_concept_first(message) or any(
        marker in lowered for marker in example_markers
    )


def normalize_current_file_payload(current_file: object | None) -> dict[str, object] | None:
    if current_file is None:
        return None
    if isinstance(current_file, dict):
        return current_file
    model_dump = getattr(current_file, "model_dump", None)
    if callable(model_dump):
        dumped = model_dump()
        return dumped if isinstance(dumped, dict) else None
    legacy_dict = getattr(current_file, "dict", None)
    if callable(legacy_dict):
        dumped = legacy_dict()
        return dumped if isinstance(dumped, dict) else None
    return None


def current_file_fact_value(
    current_file: dict[str, object],
    snake_case: str,
    camel_case: str,
) -> object:
    value = current_file.get(snake_case)
    return value if value is not None else current_file.get(camel_case)


def is_training_placeholder_or_uri(value: str) -> bool:
    lowered = value.casefold()
    if any(marker in value for marker in ("<", ">", "{{", "}}", "${")):
        return True
    if re.match(r"^[a-z][a-z0-9+.-]*://", value, flags=re.IGNORECASE):
        return True
    if re.match(r"^[a-z][a-z0-9+.-]*:", value, flags=re.IGNORECASE) and not re.match(
        r"^[a-z]:[\\/]", value, flags=re.IGNORECASE
    ):
        return True
    return any(token in lowered for token in ("[redacted", "placeholder", "live call site"))


def normalize_training_path(value: object) -> str:
    raw = str(value or "").strip().replace("\\", "/")
    if not raw or len(raw) > 480 or "\x00" in raw or is_training_placeholder_or_uri(raw):
        return ""
    normalized = posixpath.normpath(raw)
    if normalized in {"", ".", "/"} or normalized.startswith("../") or normalized == "..":
        return ""
    return normalized.rstrip("/")


def is_absolute_training_path(value: str) -> bool:
    return value.startswith("/") or value.startswith("//") or bool(
        re.match(r"^[a-z]:/", value, flags=re.IGNORECASE)
    )


def relative_training_file_path(value: object, workspace_root: object) -> str:
    path = normalize_training_path(value)
    if not path:
        return ""
    if not is_absolute_training_path(path):
        return path

    root = normalize_training_path(workspace_root)
    if not root or not is_absolute_training_path(root):
        return ""
    is_posix_abs = (
        path.startswith("/")
        and root.startswith("/")
        and not (path.startswith("//") or root.startswith("//"))
    )
    is_windows_native_abs = os.name == "nt" and bool(
        re.match(r"^[a-z]:/", path, flags=re.IGNORECASE)
        and re.match(r"^[a-z]:/", root, flags=re.IGNORECASE)
    )
    if is_posix_abs or is_windows_native_abs:
        try:
            relative = Path(path).resolve().relative_to(Path(root).resolve())
        except (OSError, RuntimeError, ValueError):
            return ""
        return relative.as_posix() if relative.parts else ""
    comparison_path = path.casefold() if re.match(r"^[a-z]:/", path, flags=re.IGNORECASE) else path
    comparison_root = root.casefold() if re.match(r"^[a-z]:/", root, flags=re.IGNORECASE) else root
    if comparison_path == comparison_root:
        return ""
    prefix = f"{comparison_root}/"
    if not comparison_path.startswith(prefix):
        return ""
    return path[len(root) + 1 :]


def redact_training_fact_text(value: object, limit: int, *, collapse: bool = False) -> str:
    text = str(value or "").replace("\x00", "").strip()
    if not text:
        return ""
    text = text[: max(limit * 4, 1024)]
    text = re.sub(
        r"(?i)\bbearer\s+[a-z0-9._~+/=-]{8,}",
        "Bearer [redacted]",
        text,
    )
    text = re.sub(
        r"(?i)(\b(?:api[_-]?key|access[_-]?token|auth(?:orization)?|password|"
        r"secret|client[_-]?secret|private[_-]?key)\b\s*(?:=|:)\s*)(?:['\"]?)[^\s,'\"`]+",
        r"\1[redacted]",
        text,
    )
    text = re.sub(
        r"(?i)\b(?:sk|rk|ghp|github_pat|xoxb|akia)[-_a-z0-9]{8,}\b",
        "[redacted token]",
        text,
    )
    text = re.sub(r"(?i)[a-z][a-z0-9+.-]*://[^\s'\"`]+", "[redacted URI]", text)
    text = re.sub(
        r"(?<![\w.-])(?:[a-z]:[\\/][^\s'\"`]+|/"
        r"(?:users|home|workspaces|tmp|var|etc|private|mnt)[^\s'\"`]*)",
        "[redacted path]",
        text,
        flags=re.IGNORECASE,
    )
    text = re.sub(r"<[^>\n]{1,200}>", "[redacted placeholder]", text)
    text = re.sub(r"\{\{[^}\n]{1,200}\}\}", "[redacted placeholder]", text)
    if collapse:
        text = " ".join(text.split())
    return text[:limit].rstrip()


def summarize_review_queue(
    due_reviews: list[ReviewQueueItem],
    response_language: str | None,
) -> str:
    if not due_reviews:
        return localized_text(
            "No immediate review item is due yet.",
            "暂时还没有必须立刻回看的复习项。",
            response_language,
        )
    if len(due_reviews) == 1:
        return localized_text(
            "One follow-up review is ready or due soon.",
            "有 1 个后续复习点已经就绪或即将到期。",
            response_language,
        )
    return localized_text(
        f"{len(due_reviews)} follow-up reviews are ready or due soon.",
        f"有 {len(due_reviews)} 个后续复习点已经就绪或即将到期。",
        response_language,
    )


def active_plan_stage(plan: LearningPlan | None) -> PlanStage | None:
    if plan is None:
        return None
    return next(
        (
            stage
            for stage in plan.stages
            if stage.id == plan.current_stage_id or stage.status == "active"
        ),
        plan.stages[0] if plan.stages else None,
    )


def structured_plan_progress_signal(
    *,
    snapshot: WorkbenchSnapshot,
    coach_turn: dict[str, object] | None,
) -> dict[str, object]:
    if snapshot.plan is None:
        return {}

    current_step = ""
    why_now = ""
    verify_method: list[str] = []
    blocked_reason = ""
    next_after_current = ""

    raw_coach_context = coach_turn.get("coach_context") if isinstance(coach_turn, dict) else None
    coach_context = normalized_object_mapping(raw_coach_context) or {}
    active_thread = normalized_object_mapping(coach_context.get("active_thread")) or {}
    turn_summary = coach_turn.get("coach_turn") if isinstance(coach_turn, dict) else None
    artifacts = coach_turn.get("artifacts") if isinstance(coach_turn, dict) else None

    if snapshot.project_adaptation_guide and snapshot.project_adaptation_guide.first_migration_step:
        guide = snapshot.project_adaptation_guide
        current_step = guide.first_migration_step
        why_now = guide.target_outcome or str(coach_context.get("summary") or "").strip()
        verify_method = [item for item in guide.validation_checkpoints[:3] if item]
        next_after_current = (
            guide.migration_sequence[0]
            if guide.migration_sequence
            else snapshot.plan.next_after_current
        )
    elif snapshot.project_sources:
        top_source = snapshot.project_sources[0]
        current_step = normalize_visible_coach_text(top_source.first_task) or top_source.first_task
        why_now = normalize_visible_coach_text(
            top_source.fit_reason or top_source.training_value or top_source.repo_hint
        ) or (top_source.fit_reason or top_source.training_value or top_source.repo_hint)
        verify_method = [
            normalize_visible_coach_text(item) or item
            for item in [top_source.first_filter, top_source.caution]
            if item
        ][:2]
        next_after_current = snapshot.plan.next_after_current
    elif snapshot.project_ideas:
        top_idea = snapshot.project_ideas[0]
        current_step = top_idea.first_step or ""
        why_now = top_idea.why_now or top_idea.summary
        verify_method = [item for item in top_idea.acceptance_signals[:3] if item]
        next_after_current = snapshot.plan.next_after_current
    elif snapshot.implementation_guide:
        guide = snapshot.implementation_guide
        current_step = guide.current_step or ""
        why_now = guide.mvp_definition or guide.idea_summary or guide.teaching_goal
        verify_method = [item for item in guide.validation_strategy[:3] if item]
        next_after_current = (
            guide.next_steps[0]
            if guide.next_steps
            else guide.fallback_step
            if guide.fallback_step
            else snapshot.plan.next_after_current
        )
        blocked_reason = guide.fallback_step or ""
    elif snapshot.principle_notes and snapshot.principle_notes.apply_now:
        principle = snapshot.principle_notes
        current_step = principle.apply_now
        why_now = principle.why_it_matters or principle.current_principle
        verify_method = [item for item in principle.related_checks[:3] if item]
        next_after_current = (
            principle.transfer_targets[0]
            if principle.transfer_targets
            else snapshot.plan.next_after_current
        )

    if isinstance(coach_context, dict):
        if not current_step:
            current_step = str(coach_context.get("next_step") or "").strip()
        if not why_now:
            why_now = str(coach_context.get("summary") or "").strip()
        blocked_reason = (
            str(active_thread.get("blocker") or blocked_reason).strip()
            if isinstance(active_thread, dict)
            else blocked_reason
        )

    exercise_prompt = snapshot.exercise_prompt if isinstance(snapshot.exercise_prompt, dict) else None
    if exercise_prompt:
        verify_candidates = [
            str(exercise_prompt.get("success_signal") or "").strip(),
            *[
                str(item).strip()
                for item in exercise_prompt.get("constraints", [])
                if str(item).strip()
            ][:2],
        ]
        verify_method = [item for item in [*verify_method, *verify_candidates] if item]
        if not blocked_reason:
            blocked_reason = str(exercise_prompt.get("fallback_step") or "").strip()

    if isinstance(turn_summary, CoachTurnSummary):
        if not current_step:
            current_step = turn_summary.next_step.strip()
        if not why_now:
            why_now = turn_summary.summary.strip()

    if isinstance(artifacts, dict):
        plan_artifact = (
            artifacts.get("plan_update")
            or artifacts.get("idea_implementation")
            or artifacts.get("project_adaptation")
            or artifacts.get("project_idea")
            or artifacts.get("project_source")
            or artifacts.get("principle")
        )
        if isinstance(plan_artifact, dict):
            verification = plan_artifact.get("verification")
            if isinstance(verification, list) and verification:
                verify_method = [
                    str(item).strip()
                    for item in [*verify_method, *verification]
                    if str(item).strip()
                ]
            if not why_now:
                why_now = str(plan_artifact.get("rationale") or "").strip()
            if not next_after_current:
                next_after_current = str(plan_artifact.get("teaser") or "").strip()

    verify_method = list(dict.fromkeys(item for item in verify_method if item))
    refresh_runtime = coach_focus_runtime_from_snapshot(snapshot)
    refresh = live_plan_refresh_step_why(
        plan=snapshot.plan,
        runtime=refresh_runtime,
        existing=refresh_runtime,
        current_step=current_step,
        why_now=why_now,
        next_after_current=next_after_current,
        stage_title=getattr(active_plan_stage(snapshot.plan), "title", "") if snapshot.plan else "",
        task_title=snapshot.current_task.title if snapshot.current_task else "",
        stage_goal=getattr(active_plan_stage(snapshot.plan), "goal", "") if snapshot.plan else "",
    )
    payload = {
        "current_step": refresh["current_step"],
        "why_now": refresh["why_now"],
        "verify_method": verify_method,
        "blocked_reason": blocked_reason,
        "next_after_current": refresh["next_after_current"],
    }
    return {key: value for key, value in payload.items() if value}


def infer_action_type(label: str) -> str:
    lowered = label.lower()
    if "plan" in lowered or "\u8ba1\u5212" in label:
        return "plan"
    if "next task" in lowered or "\u4e0b\u4e00\u9898" in label:
        return "next_task"
    if "review" in lowered or "\u8bc4\u5ba1" in label or "fix" in lowered or "\u4fee\u590d" in label:
        return "retry_review" if "again" in lowered or "\u91cd\u65b0" in label else "review"
    if "task" in lowered or "\u4efb\u52a1" in label or "practice" in lowered or "\u8bad\u7ec3\u9898" in label:
        return "task"
    return "hint"


def teaching_strategy_context_from_snapshot(snapshot: WorkbenchSnapshot) -> dict[str, str] | None:
    adaptation = snapshot.memory.coaching_adaptation if snapshot.memory else None
    if adaptation is None:
        return None
    return {
        "challenge_level": adaptation.challenge_level,
        "hint_depth": adaptation.hint_depth,
        "review_urgency": adaptation.review_urgency,
        "explanation_mode": adaptation.explanation_mode,
        "next_step_bias": adaptation.next_step_bias,
    }


def action_defaults(
    action: str,
    response_language: str | None,
    *,
    scenario: str | None = None,
    focus_area: str | None = None,
) -> dict[str, str | None]:
    if action == "plan":
        return {
            "artifact_kind": "plan_update",
            "rationale": localized_text(
                "Use this when the next move needs sequencing around the current focus, not more explanation.",
                "\u5f53\u4f60\u73b0\u5728\u66f4\u9700\u8981\u56f4\u7ed5\u5f53\u524d\u805a\u7126\u70b9\u6392\u987a\u5e8f\uff0c\u800c\u4e0d\u662f\u7ee7\u7eed\u89e3\u91ca\u65f6\uff0c\u7528\u8fd9\u4e2a\u3002",
                response_language,
            ),
            "prompt": localized_text(
                "Break this into a tighter plan around the current stage and the next visible slice.",
                "\u56f4\u7ed5\u5f53\u524d\u9636\u6bb5\u548c\u4e0b\u4e00\u4e2a\u53ef\u89c1\u5207\u7247\uff0c\u628a\u8fd9\u4ef6\u4e8b\u62c6\u6210\u66f4\u7d27\u7684\u8ba1\u5212\u3002",
                response_language,
            ),
            "focus_area": focus_area,
        }
    if action == "next_task":
        return {
            "artifact_kind": "next_step",
            "rationale": localized_text(
                "Use this when you want the coach to pick the next thin implementation slice for the current lane.",
                "当你想围绕当前主线直接得到下一小步的实现练习时，用这个。",
                response_language,
            ),
            "prompt": localized_text(
                "Choose the next thin task from my current project, current focus, and weak spots.",
                "\u7ed3\u5408\u6211\u5f53\u524d\u7684 project\u3001\u5f53\u524d\u805a\u7126\u70b9\u548c\u8584\u5f31\u70b9\uff0c\u7ed9\u6211\u4e0b\u4e00\u9053\u6700\u8584\u7684\u8bad\u7ec3\u9898\u3002",
                response_language,
            ),
            "focus_area": focus_area,
        }
    if action == "retry_review":
        return {
            "artifact_kind": "review",
            "rationale": localized_text(
                "Use this after you land a patch and want the next review loop to stay priority-ordered.",
                "\u5f53\u4f60\u5df2\u7ecf\u843d\u4e0b\u4e00\u7248 patch\uff0c\u60f3\u8ba9\u4e0b\u4e00\u8f6e review \u7ee7\u7eed\u4fdd\u6301\u4f18\u5148\u7ea7\u987a\u5e8f\u65f6\uff0c\u7528\u8fd9\u4e2a\u3002",
                response_language,
            ),
            "prompt": localized_text(
                "Review again after the latest patch and show the next highest-leverage remaining issue.",
                "\u57fa\u4e8e\u6700\u65b0\u7684 patch \u91cd\u65b0 review\uff0c\u5e76\u6307\u51fa\u4e0b\u4e00\u4e2a\u6700\u5173\u952e\u7684\u5269\u4f59\u95ee\u9898\u3002",
                response_language,
            ),
            "focus_area": focus_area,
        }
    if action == "review":
        return {
            "artifact_kind": "review",
            "rationale": localized_text(
                "Use this when code or diagnostics need a coach-led, priority-ordered fix path.",
                "\u5f53 code \u6216 diagnostics \u9700\u8981\u4e00\u6761\u7531 Coach \u4e3b\u5bfc\u3001\u6309\u4f18\u5148\u7ea7\u6392\u5e8f\u7684\u4fee\u590d\u8def\u5f84\u65f6\uff0c\u7528\u8fd9\u4e2a\u3002",
                response_language,
            ),
            "prompt": localized_text(
                "Review the current implementation and name the first fix before widening scope.",
                "review \u5f53\u524d\u5b9e\u73b0\uff0c\u5e76\u5728\u6269\u5927\u8303\u56f4\u524d\u5148\u70b9\u51fa\u7b2c\u4e00\u4e2a\u4f18\u5148\u4fee\u590d\u70b9\u3002",
                response_language,
            ),
            "focus_area": focus_area,
        }
    if action == "task":
        artifact_kind = (
            "project_idea"
            if scenario == "project_idea"
            else "project_source"
            if scenario == "project_sourcing"
            else "task"
        )
        return {
            "artifact_kind": artifact_kind,
            "rationale": localized_text(
                "Use this when you want to turn the current focus into one thin exercise instead of broad discussion.",
                "\u5f53\u4f60\u60f3\u628a\u5f53\u524d\u805a\u7126\u70b9\u6536\u675f\u6210\u4e00\u9053\u5f88\u8584\u7684\u8bad\u7ec3\u9898\uff0c\u800c\u4e0d\u662f\u7ee7\u7eed\u6cdb\u8c08\u65f6\uff0c\u7528\u8fd9\u4e2a\u3002",
                response_language,
            ),
            "prompt": localized_text(
                "Turn this into one focused implementation exercise with clear verification and a tight review loop.",
                "\u628a\u8fd9\u91cc\u6536\u675f\u6210\u4e00\u9053\u805a\u7126\u7684\u5b9e\u73b0\u9898\uff0c\u5e76\u7ed9\u51fa\u6e05\u695a\u7684\u9a8c\u8bc1\u65b9\u5f0f\u548c\u7d27\u51d1\u7684 review loop\u3002",
                response_language,
            ),
            "focus_area": focus_area,
        }
    if action == "hint" and scenario == "onboarding":
        return {
            "artifact_kind": "idea_implementation",
            "rationale": localized_text(
                "Stay with conversation and the first-look next. Do not generate a plan, card, or task yet.",
                "先顺着对话和第一眼判断的下一步走，先不要生成计划、卡片或任务。",
                response_language,
            ),
            "prompt": localized_text(
                "Continue from the first-look next. Do not generate a plan, card, or task.",
                "顺着第一眼判断的下一步继续。不要生成计划、卡片或任务。",
                response_language,
            ),
            "focus_area": focus_area,
        }
    return {
        "artifact_kind": "principle" if scenario == "principle" else "idea_implementation",
        "rationale": localized_text(
            "Use this when you want a smaller coaching nudge tied to the exact code boundary, not a full branch of work.",
            "\u5f53\u4f60\u53ea\u9700\u8981\u4e00\u4e2a\u8d34\u7740\u5177\u4f53 code \u8fb9\u754c\u7684\u5c0f\u63d0\u793a\uff0c\u800c\u4e0d\u662f\u65b0\u5f00\u4e00\u6761\u4efb\u52a1\u5206\u652f\u65f6\uff0c\u7528\u8fd9\u4e2a\u3002",
            response_language,
        ),
        "prompt": localized_text(
            "Give me a smaller hint grounded in the current code, current focus, and goal.",
            "\u7ed3\u5408\u5f53\u524d code\u3001\u5f53\u524d\u805a\u7126\u70b9\u548c\u76ee\u6807\uff0c\u7ed9\u6211\u4e00\u4e2a\u66f4\u5c0f\u7684\u63d0\u793a\u3002",
            response_language,
        ),
        "focus_area": focus_area,
    }


def structured_suggested_actions(domain: DomainState, 
    labels: Sequence[str | dict[str, str]],
    *,
    response_language: str | None = None,
    scenario: str | None = None,
    focus_area: str | None = None,
) -> list[dict[str, object]]:
    actions: list[dict[str, object]] = []
    for label_item in labels:
        if isinstance(label_item, dict):
            label = str(label_item.get("label", "")).strip()
            explicit_action = str(label_item.get("action", "")).strip() or None
        else:
            label = str(label_item).strip()
            explicit_action = None
        if not label:
            continue
        action_id = domain.next_action_id()
        action = explicit_action or infer_action_type(label)
        defaults = action_defaults(
            action,
            response_language,
            scenario=scenario,
            focus_area=focus_area,
        )
        actions.append(
            {
                "id": f"suggested-{action_id}",
                "label": label,
                "action": action,
                "rationale": defaults["rationale"],
                "artifact_kind": defaults["artifact_kind"],
                "prompt": defaults["prompt"],
                "focus_area": defaults["focus_area"],
            }
        )
    return actions


def stateful_focus_area(
    task: TaskSpec | None,
    plan: LearningPlan | None,
    evaluation=None,
    *,
    snapshot: WorkbenchSnapshot | None = None,
    runtime: dict[str, object] | None = None,
) -> str | None:
    resolved_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
    focus = live_coach_focus_area(
        plan=plan,
        task=task,
        evaluation=evaluation,
        runtime=resolved_runtime,
        existing=resolved_runtime,
    )
    return focus or None


def live_stage_object_label(
    plan: LearningPlan | None,
    *,
    snapshot: WorkbenchSnapshot | None = None,
    runtime: dict[str, object] | None = None,
    stage: PlanStage | None = None,
) -> str:
    resolved_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
    return live_coach_stage_label(
        plan=plan,
        runtime=resolved_runtime,
        existing=resolved_runtime,
        stage_title=str(getattr(stage, "title", "") or "") if stage is not None else "",
    )


def artifact_payload(
    *,
    kind: str,
    title: str,
    summary: str,
    content: str | None = None,
    bullets: list[str] | None = None,
    teaser: str | None = None,
    recommended_action: str | None = None,
    rationale: str | None = None,
    focus_area: str | None = None,
    verification: list[str] | None = None,
    metadata: dict[str, object] | None = None,
) -> dict[str, object]:
    return CoachArtifact.model_validate(
        {
            "kind": kind,
            "title": title,
            "summary": summary,
            "content": content,
            "bullets": [item for item in bullets or [] if item],
            "teaser": teaser,
            "recommended_action": recommended_action,
            "rationale": rationale,
            "focus_area": focus_area,
            "verification": [item for item in verification or [] if item],
            "metadata": metadata or {},
        }
    ).model_dump()


def render_artifact_content(
    *,
    title: str,
    summary: str,
    bullets: list[str] | None = None,
    verification: list[str] | None = None,
    rationale: str | None = None,
    metadata: dict[str, object] | None = None,
    response_language: str | None = None,
    extras: list[str] | None = None,
) -> str:
    bullet_lines = [f"- {item}" for item in (bullets or []) if item]
    verification_lines = [f"- {item}" for item in (verification or []) if item]
    sections: list[str] = [f"## {title}", summary]

    if bullet_lines:
        sections.extend(
            [
                "",
                localized_text("### Action path", "### \u63a8\u8fdb\u8def\u5f84", response_language),
                *bullet_lines,
            ]
        )

    if verification_lines:
        sections.extend(
            [
                "",
                localized_text("### Verify", "### \u9a8c\u8bc1\u65b9\u5f0f", response_language),
                *verification_lines,
            ]
        )

    if rationale:
        sections.extend(
            [
                "",
                localized_text("### Why this matters", "### \u4e3a\u4ec0\u4e48\u8fd9\u6837\u63a8\u8fdb", response_language),
                rationale,
            ]
        )

    coach_focus = metadata.get("coach_focus") if isinstance(metadata, dict) else None
    if isinstance(coach_focus, dict):
        current_focus = coach_focus.get("current_focus")
        next_step = coach_focus.get("next_step")
        review_rhythm = coach_focus.get("review_rhythm")
        focus_rows = [
            (
                localized_text("Current focus", "\u5f53\u524d\u805a\u7126\u70b9", response_language),
                current_focus,
            ),
            (
                localized_text("Next step", "\u4e0b\u4e00\u6b65", response_language),
                next_step,
            ),
            (
                localized_text("Review rhythm", "\u590d\u76d8\u8282\u594f", response_language),
                review_rhythm,
            ),
        ]
        focus_rows = [(label, value) for label, value in focus_rows if isinstance(value, str) and value]
        if focus_rows:
            sections.extend(
                [
                    "",
                    localized_text("### Coach focus", "### \u6559\u7ec3\u89c6\u89d2", response_language),
                    f"| {localized_text('Field', '\u5b57\u6bb5', response_language)} | {localized_text('Detail', '\u5185\u5bb9', response_language)} |",
                    "| --- | --- |",
                    *[f"| {label} | {value} |" for label, value in focus_rows],
                ]
            )

    background_mode = metadata.get("background_mode") if isinstance(metadata, dict) else None
    due_at = metadata.get("due_at") if isinstance(metadata, dict) else None
    if background_mode == "embedded" or due_at:
        notes: list[str] = []
        if background_mode == "embedded":
            notes.append(
                localized_text(
                    "Background research stays embedded in this coaching turn.",
                    "\u540e\u53f0 research \u4fdd\u6301\u5d4c\u5165\u5728\u5f53\u524d\u6559\u7ec3\u56de\u5408\u91cc\u3002",
                    response_language,
                )
            )
        if isinstance(due_at, str) and due_at:
            notes.append(
                localized_text(
                    f"Follow-up review due: {due_at}",
                    f"\u540e\u7eed\u590d\u4e60\u5230\u671f\u65f6\u95f4\uff1a{due_at}",
                    response_language,
                )
            )
        if notes:
            sections.extend(
                [
                    "",
                    localized_text("### Notes", "### \u5907\u6ce8", response_language),
                    *[f"- {note}" for note in notes],
                ]
            )

    if extras:
        sections.extend(["", *[extra for extra in extras if extra]])

    return "\n".join(section for section in sections if section is not None).strip()


def exercise_lines(
    exercise_prompt: dict[str, object] | None,
    response_language: str | None,
) -> list[str]:
    if not isinstance(exercise_prompt, dict):
        return []
    prompt = str(exercise_prompt.get("prompt", "") or "").strip()
    success_signal = str(exercise_prompt.get("success_signal", "") or "").strip()
    fallback_step = str(exercise_prompt.get("fallback_step", "") or "").strip()
    raw_constraints = exercise_prompt.get("constraints", [])
    constraints = [
        str(item).strip()
        for item in raw_constraints
        if str(item).strip()
    ] if isinstance(raw_constraints, list) else []
    lines: list[str] = []
    if prompt:
        lines.append(
            localized_text("### Try it now", "### \u73b0\u5728\u8bd5\u7740\u505a", response_language)
        )
        lines.append(prompt)
    if success_signal:
        lines.extend(
            [
                "",
                localized_text("### Success signal", "### \u6210\u529f\u4fe1\u53f7", response_language),
                f"- {success_signal}",
            ]
        )
    if fallback_step:
        lines.extend(
            [
                "",
                localized_text("### If this still feels too big", "### \u5982\u679c\u8fd8\u662f\u592a\u5927", response_language),
                fallback_step,
            ]
        )
    if constraints:
        lines.extend(
            [
                "",
                localized_text("### Keep these boundaries", "### \u5148\u5b88\u4f4f\u8fd9\u4e9b\u8fb9\u754c", response_language),
                *[f"- {item}" for item in constraints[:3]],
            ]
        )
    return lines


def summarize_support_categories(
    categories: list[str],
    response_language: str | None,
) -> str | None:
    normalized = [item.strip() for item in categories if item and item.strip()]
    if not normalized:
        return None
    if prefers_chinese(response_language):
        if len(normalized) == 1:
            return f"\u53c2\u8003\u4e86{normalized[0]}"
        return f"\u53c2\u8003\u4e86{'\u3001'.join(normalized[:-1])}\u548c{normalized[-1]}"
    if len(normalized) == 1:
        return f"Used {normalized[0]}"
    if len(normalized) == 2:
        return f"Used {normalized[0]} and {normalized[1]}"
    return f"Used {', '.join(normalized[:-1])}, and {normalized[-1]}"


def describe_request_attachment_delivery(
    request: TurnRequest | SessionMessageRequest,
    coaching_service: ProviderService,
    *,
    use_agent_loop: bool,
) -> dict[str, object]:
    attachments_payload = [attachment.model_dump() for attachment in request.attachments]
    return coaching_service.describe_attachment_delivery(
        attachments=attachments_payload,
        protocol=getattr(coaching_service._config, "protocol", None) if coaching_service._config else None,
        use_agent_loop=use_agent_loop,
    )


def normalize_attachment_delivery_payload(
    value: dict[str, object] | None,
) -> dict[str, object] | None:
    if not isinstance(value, dict):
        return None
    attachments_present = bool(value.get("attachments_present"))
    raw_image_count = value.get("image_attachment_count")
    image_attachment_count = raw_image_count if isinstance(raw_image_count, int) else 0
    attachments_delivered_to_model = bool(value.get("attachments_delivered_to_model"))
    attachments_delivery_path = str(value.get("attachments_delivery_path") or "").strip() or "not_sent"
    attachments_delivery_reason = str(value.get("attachments_delivery_reason") or "").strip()
    if not attachments_present or image_attachment_count <= 0:
        return None
    return {
        "attachments_present": attachments_present,
        "image_attachment_count": image_attachment_count,
        "attachments_delivered_to_model": attachments_delivered_to_model,
        "attachments_delivery_path": attachments_delivery_path,
        "attachments_delivery_reason": attachments_delivery_reason,
    }


def apply_attachment_delivery_metadata(
    metadata: dict[str, object],
    attachment_delivery: dict[str, object] | None,
) -> None:
    normalized = normalize_attachment_delivery_payload(attachment_delivery)
    if not normalized:
        return
    metadata.update(normalized)


def attachment_delivery_line(
    attachment_delivery: dict[str, object] | None,
    *,
    response_language: str | None,
) -> str | None:
    normalized = normalize_attachment_delivery_payload(attachment_delivery)
    if not normalized:
        return None
    raw_image_attachment_count = normalized.get("image_attachment_count")
    image_attachment_count = (
        raw_image_attachment_count
        if isinstance(raw_image_attachment_count, int)
        else 0
    )
    if image_attachment_count <= 0:
        return None
    attachments_delivered_to_model = bool(normalized.get("attachments_delivered_to_model"))
    attachments_delivery_reason = str(normalized.get("attachments_delivery_reason") or "").strip()
    count_label = localized_text(
        f"{image_attachment_count} image attachment{'s' if image_attachment_count != 1 else ''}",
        f"{image_attachment_count} \u5f20\u56fe\u7247\u9644\u4ef6",
        response_language,
    )
    if attachments_delivered_to_model:
        return localized_text(
            f"{count_label} reached the model as image input.",
            f"{count_label} \u5df2\u4f5c\u4e3a\u56fe\u50cf\u8f93\u5165\u53d1\u9001\u7ed9\u6a21\u578b\u3002",
            response_language,
        )
    reason_suffix = localized_text(
        "The current coach turn could not send images to the model.",
        "\u5f53\u524d\u8fd9\u8f6e\u6559\u7ec3\u5bf9\u8bdd\u8fd8\u4e0d\u80fd\u628a\u56fe\u7247\u53d1\u9001\u7ed9\u6a21\u578b\u3002",
        response_language,
    )
    if attachments_delivery_reason == "agent_loop_disabled":
        reason_suffix = localized_text(
            "This turn stayed on the plain reply path, so images were not forwarded to the model.",
            "\u672c\u8f6e\u4f7f\u7528\u4e86\u666e\u901a\u56de\u590d\u901a\u9053\uff0c\u56e0\u6b64\u56fe\u7247\u672a\u80fd\u8f6c\u53d1\u7ed9\u6a21\u578b\u3002",
            response_language,
        )
    elif attachments_delivery_reason == "vision_not_available":
        reason_suffix = localized_text(
            "The current provider turn is not vision-ready, so images were not forwarded to the model.",
            "\u5f53\u524d\u6a21\u578b\u8fde\u63a5\u5c1a\u672a\u5c31\u7eea\u56fe\u50cf\u8f93\u5165\u80fd\u529b\uff0c\u56e0\u6b64\u56fe\u7247\u672a\u80fd\u8f6c\u53d1\u7ed9\u6a21\u578b\u3002",
            response_language,
        )
    elif attachments_delivery_reason == "tools_not_available":
        reason_suffix = localized_text(
            "This provider turn was not running on the tool-enabled coach path, so images were not forwarded to the model.",
            "\u5f53\u524d\u6a21\u578b\u8fde\u63a5\u672a\u542f\u7528\u53ef\u8f6c\u53d1\u56fe\u7247\u7684\u6559\u7ec3\u901a\u9053\uff0c\u56e0\u6b64\u56fe\u7247\u672a\u80fd\u8f6c\u53d1\u7ed9\u6a21\u578b\u3002",
            response_language,
        )
    elif attachments_delivery_reason == "non_image_attachments_not_supported":
        reason_suffix = localized_text(
            "Attached files are not forwarded to the model in this coach turn yet.",
            "\u5f53\u524d\u8fd9\u8f6e\u6559\u7ec3\u5bf9\u8bdd\u8fd8\u4e0d\u4f1a\u628a\u6587\u4ef6\u9644\u4ef6\u76f4\u63a5\u53d1\u9001\u7ed9\u6a21\u578b\u3002",
            response_language,
        )
    return localized_text(
        f"{count_label} did not reach the model. {reason_suffix}",
        f"{count_label} \u6ca1\u6709\u9001\u8fbe\u6a21\u578b\u3002{reason_suffix}",
        response_language,
    )


def normalize_agent_tool_arguments(value: object) -> dict[str, object]:
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return {"_raw_arguments": raw}
        if isinstance(parsed, dict):
            return parsed
        return {"_raw_arguments": parsed}
    if value is None:
        return {}
    return {"_raw_arguments": value}


def localized_agent_tool_label(
    tool_name: str,
    response_language: str | None,
) -> str:
    labels = {
        "project_read": ("project inspection", "代码检视"),
        "project_verify": ("project verification", "练习与诊断核验"),
        "library_read": ("library search", "资料库检索"),
        "library_write": ("library update", "资料库更新"),
        "library_organize": ("library organization", "资料库整理"),
        "save_lecture_note": ("lecture note save", "讲稿保存"),
        "library_exec": ("library script", "资料库批处理"),
        "web_fetch": ("web research", "联网检索"),
        "learning_inspect": ("learning state check", "学习档案核对"),
        "learning_action": ("learning state update", "学习动作执行"),
        "save_formal_plan": ("formal plan save", "正式计划保存"),
        "remember_personal_memory": ("personal memory update", "个人记忆更新"),
        "manage_learning_task": ("learning management", "学习管理"),
        "invoke_skill": ("skill run", "教学技能调用"),
        "generate_image": ("diagram generation", "教学配图生成"),
        "search_resources": ("resource search", "资料搜索"),
        "read_workspace_file": ("file read", "代码读取"),
        "list_workspace_files": ("file listing", "文件浏览"),
        "recall_memory": ("memory recall", "记忆回看"),
        "record_learning_note": ("note save", "学习记录"),
        "inspect_plan": ("plan check", "计划核对"),
        "generate_training_card": ("training card", "训练卡生成"),
        "run_diagnostics": ("diagnostics", "诊断检查"),
        "coach_finalize": ("wrap-up", "收束"),
    }
    english, chinese = labels.get(tool_name, (tool_name.replace("_", " ").strip() or tool_name, tool_name))
    return localized_text(english, chinese, response_language)


def unique_text_items(values: list[str] | None, *, limit: int = 3) -> list[str]:
    items: list[str] = []
    for raw_value in values or []:
        normalized = str(raw_value or "").strip()
        if not normalized or normalized in items:
            continue
        items.append(normalized)
        if len(items) >= limit:
            break
    return items


def coach_turn_summary_text(
    turn_summary: CoachTurnSummary | dict[str, object] | None,
    field: str,
) -> str:
    if isinstance(turn_summary, CoachTurnSummary):
        return str(getattr(turn_summary, field, "") or "").strip()
    if isinstance(turn_summary, dict):
        return str(turn_summary.get(field) or "").strip()
    return ""


def build_resume_thread_text(
    summary_text: str,
    next_step_text: str,
    *,
    response_language: str | None,
) -> str:
    summary_text = str(summary_text or "").strip()
    next_step_text = strip_visible_next_step_prefix(next_step_text)
    if not summary_text and not next_step_text:
        return ""
    if summary_text and summary_text[-1] not in ".!?\u3002\uff01\uff1f":
        summary_text = f"{summary_text}."
    if summary_text and next_step_text:
        return localized_text(
            f"Resume the live thread around {summary_text} Next: {next_step_text}",
            f"\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u7ee7\u7eed\uff1a{summary_text} \u4e0b\u4e00\u6b65\uff1a{next_step_text}",
            response_language,
        )
    if summary_text:
        return localized_text(
            f"Resume the live thread around {summary_text}",
            f"\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u7ee7\u7eed\uff1a{summary_text}",
            response_language,
        )
    return localized_text(
        f"Resume the live thread. Next: {next_step_text}",
        f"\u7ee7\u7eed\u5f53\u524d\u4e3b\u7ebf\u3002\u4e0b\u4e00\u6b65\uff1a{next_step_text}",
        response_language,
    )


def save_plan_or_conflict(runtime: TrainerRuntime, 
    workspace_id: str,
    plan: LearningPlan,
    *,
    expected_revision: int,
) -> int:
    """Optimistic-lock plan persistence: 409 with the current revision
    when another writer moved the plan between this request's read and
    write (design §9)."""
    from ...features.learning.training.plan_revision import PlanRevisionConflict, save_plan_checked

    try:
        saved = save_plan_checked(
            runtime.repository,
            workspace_id,
            plan,
            expected_revision=expected_revision,
        )
    except PlanRevisionConflict as conflict:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "plan_revision_conflict",
                "plan_id": plan.id,
                "expected_revision": conflict.expected_revision,
                "current_revision": conflict.actual_revision,
            },
        ) from conflict
    return saved["revision"]


def head_plan_revision(runtime: TrainerRuntime, workspace_id: str, plan_id: str) -> int:
    return runtime.repository.get_plan_revision(workspace_id, plan_id)


def localized_actions(
    response_language: str | None,
    english: list[str],
    chinese: list[str],
) -> list[str]:
    if not prefers_chinese(response_language):
        return english
    resolved: list[str] = []
    for index, label in enumerate(chinese):
        fallback = english[index] if index < len(english) else ""
        visible_label = fallback if not label or looks_like_mojibake_text(label) else label
        if visible_label:
            resolved.append(visible_label)
    return resolved
