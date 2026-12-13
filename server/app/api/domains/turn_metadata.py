"""Consolidated `turn_metadata` domain helpers."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from ...core.models import (
    ChatMessage,
    CoachingState,
    CoachTurnSummary,
    SessionMessageRequest,
    TurnRequest,
    UserProfile,
    WorkbenchSnapshot,
)
from ...core.workspace_plan_chrome import (
    live_plan_update_persist_chrome,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from .._helpers import (
    localized_text,
    normalized_object_mapping,
    prefers_chinese,
)
from ..coach_text_sanitizer import (
    strip_visible_next_step_prefix,
)
from ..runtime import SessionState
from .common import (
    GUIDED_VISIBLE_REPAIR_SCENARIOS,
    PROVIDER_REPLY_STOP_REASONS,
    apply_attachment_delivery_metadata,
    attachment_delivery_line,
    coach_summary_scenarios,
    first_look_recommended_next_from_snapshot,
    fresh_lane_keeps_review_signals,
    live_stage_object_label,
    message_requests_explicit_explanation_or_example,
    request_resource_ids,
    structured_plan_progress_signal,
)
from .guided_focus import build_guided_lane_visible_fallback, text_contaminates_guided_lane
from .plan_status import build_coach_visible_status
from .stream_ops import streaming_checkpoint_provider_scope
from .turn_summary import (
    build_agent_finalize_artifact,
    build_agent_message_parts,
    build_message_support,
    build_next_step_hint,
    merge_agent_finalize_into_coach_turn,
)

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

logger = logging.getLogger(__name__)

def apply_guided_lane_visible_fallback(
    *,
    reply: str,
    scenario: str,
    learner_message: str | None,
    response_language: str | None,
    coach_turn: dict[str, object] | None,
    agent_meta: dict[str, object] | None,
) -> tuple[str, dict[str, object] | None, dict[str, object], bool]:
    normalized = str(scenario or "").strip().lower()
    normalized_agent_meta = dict(agent_meta or {})
    # An explanation or worked-example request needs its answer first.
    if message_requests_explicit_explanation_or_example(learner_message):
        return reply, coach_turn, normalized_agent_meta, False
    if normalized not in GUIDED_VISIBLE_REPAIR_SCENARIOS:
        return reply, coach_turn, normalized_agent_meta, False
    texts_to_check = [
        reply,
        normalized_agent_meta.get("summary"),
        normalized_agent_meta.get("next_step"),
        normalized_agent_meta.get("resume_thread"),
        normalized_agent_meta.get("teaching_note"),
    ]
    if not any(
        text_contaminates_guided_lane(
            value,
            scenario=normalized,
            learner_message=learner_message,
        )
        for value in texts_to_check
    ):
        return reply, coach_turn, normalized_agent_meta, False
    coach_context = (
        normalized_object_mapping(coach_turn.get("coach_context"))
        if isinstance(coach_turn, dict)
        else None
    )
    fallback = build_guided_lane_visible_fallback(
        scenario=normalized,
        response_language=response_language,
        coach_context=coach_context,
    )
    if fallback is None:
        return reply, coach_turn, normalized_agent_meta, False
    normalized_agent_meta["summary"] = fallback["summary"]
    normalized_agent_meta["next_step"] = fallback["next_step"]
    normalized_agent_meta["teaching_note"] = fallback["teaching_note"]
    normalized_agent_meta["resume_thread"] = fallback["resume_thread"]
    normalized_agent_meta["scenario"] = normalized
    normalized_agent_meta["guided_lane_visible_repaired"] = True
    repaired_coach_turn = coach_turn
    if isinstance(coach_turn, dict):
        repaired_coach_turn = merge_agent_finalize_into_coach_turn(
            {
                **coach_turn,
                "scenario": normalized,
            },
            summary=fallback["summary"],
            next_step=fallback["next_step"],
            blocker=normalized_agent_meta.get("blocker"),
            resume_thread=fallback["resume_thread"],
            decision=normalized_agent_meta.get("decision"),
            teaching_note=fallback["teaching_note"],
            confidence=normalized_agent_meta.get("confidence"),
            evidence=normalized_agent_meta.get("evidence"),
        )
    return fallback["reply"], repaired_coach_turn, normalized_agent_meta, True


def apply_guided_training_visible_fallback(
    *,
    coach_turn: dict[str, object],
    fallback: dict[str, str],
) -> tuple[str, dict[str, object], dict[str, object]]:
    repaired_coach_turn = merge_agent_finalize_into_coach_turn(
        coach_turn,
        summary=fallback["summary"],
        next_step=fallback["next_step"],
        blocker=None,
        resume_thread=fallback["resume_thread"],
        decision="training_handoff",
        teaching_note=fallback["teaching_note"],
        confidence=None,
        evidence=None,
    )
    agent_meta = {
        "stop_reason": "local_guided_training",
        "summary": fallback["summary"],
        "next_step": fallback["next_step"],
        "decision": "training_handoff",
        "blocker": None,
        "teaching_note": fallback["teaching_note"],
        "resume_thread": fallback["resume_thread"],
        "confidence": None,
        "evidence": None,
        "tool_events": [],
        "fell_back": False,
        "recovered_stop_reason": None,
        "agentic": False,
        "local_guided_training_fallback": True,
    }
    if repaired_coach_turn is None:
        repaired_coach_turn = coach_turn
    return fallback["reply"], repaired_coach_turn, agent_meta


def build_turn_summary(runtime: TrainerRuntime, 
    *,
    snapshot: WorkbenchSnapshot,
    scenario: str,
    learner_signal: str,
    artifacts: dict[str, object],
    suggested_actions: list[dict[str, object]],
    coach_context: dict[str, object] | None = None,
    response_language: str | None = None,
) -> CoachTurnSummary:
    coaching_state = snapshot.coaching_state or CoachingState()
    evaluation = snapshot.evaluation
    active_stage = None
    if snapshot.plan:
        active_stage = next(
            (
                stage
                for stage in snapshot.plan.stages
                if stage.id == snapshot.plan.current_stage_id or stage.status == "active"
            ),
            snapshot.plan.stages[0] if snapshot.plan.stages else None,
        )
    failing_checks: list[str] = []
    if evaluation:
        failing_checks = [
            check.label
            for check in [*evaluation.static_checks, *evaluation.dynamic_checks, *evaluation.semantic_checks]
            if check.status in {"failed", "warning"}
        ]
    artifact_kinds = [str(kind) for kind in artifacts.keys()]
    suggested_action_types = [str(item.get("action", "")) for item in suggested_actions if item.get("action")]
    active_thread = snapshot.memory.active_thread
    active_thread_scenario = (
        str(active_thread.scenario or "").strip()
        if active_thread is not None
        else ""
    )
    history_mode = (
        str(coach_context.get("history_mode") or "").strip().lower()
        if isinstance(coach_context, dict)
        else ""
    )
    fresh_lane = history_mode == "fresh_lane" or (
        bool(active_thread_scenario)
        and scenario != "general"
        and active_thread_scenario != scenario
    )
    suppress_review_signals = fresh_lane and not fresh_lane_keeps_review_signals(scenario)
    summary_text = coaching_state.summary or snapshot.memory.current_focus
    next_step_text = coaching_state.next_step
    thread_decision = coaching_state.decision or ""
    thread_blocker = coaching_state.blocker or ""
    thread_teaching_note = coaching_state.teaching_note or ""
    thread_confidence = coaching_state.confidence or ""
    thread_evidence: list[str] = []
    if not fresh_lane and active_thread is not None:
        if not thread_decision:
            thread_decision = active_thread.decision
        if not thread_blocker:
            thread_blocker = active_thread.blocker
        if not thread_teaching_note:
            thread_teaching_note = active_thread.teaching_note
        if not thread_confidence:
            thread_confidence = active_thread.confidence
    evidence_sources = [coaching_state.evidence]
    if not fresh_lane and active_thread is not None:
        evidence_sources.append(active_thread.evidence)
    for source in evidence_sources:
        for item in source or []:
            text = str(item or "").strip()
            if text and text not in thread_evidence:
                thread_evidence.append(text)
            if len(thread_evidence) >= 4:
                break
        if len(thread_evidence) >= 4:
            break
    due_review = (
        None
        if suppress_review_signals
        else snapshot.memory.due_reviews[0] if snapshot.memory.due_reviews else None
    )
    teaching_mode = {
        "onboarding": "coach",
        "review": "review",
        "plan": "plan",
        "task": "practice",
        "next_task": "practice",
        "principle": "principle",
        "project_sourcing": "practice",
    }.get(scenario, "coach")
    emotional_tone = {
        "blocked": "supportive",
        "uncertain": "supportive",
        "curious": "challenging",
        "steady": "steady",
    }.get(learner_signal, "steady")
    if snapshot.tone_decision:
        emotional_tone = {
            "steady": "steady",
            "encouraging": "supportive",
            "concise_rescue": "supportive",
            "reflective": "challenging",
        }.get(snapshot.tone_decision.tone, emotional_tone)
    top_teaching_observation = (
        ""
        if fresh_lane
        else snapshot.memory.teaching_observations[0] if snapshot.memory.teaching_observations else ""
    )
    review_note = localized_text(
        (
            f"Review rhythm: after this slice lands, revisit '{due_review.concept}' through one narrow patch."
            if due_review
            else "Review rhythm: finish this slice, verify it, then decide whether to expand."
        ),
        (
            f"\u590d\u76d8\u8282\u594f\uff1a\u8fd9\u4e00\u6b65\u843d\u5730\u540e\uff0c\u518d\u56f4\u7ed5\u300c{due_review.concept}\u300d\u505a\u4e00\u6b21\u5f88\u7a84\u7684 patch \u5f0f\u56de\u770b\u3002"
            if due_review
            else "\u590d\u76d8\u8282\u594f\uff1a\u5148\u5b8c\u6210\u8fd9\u4e00\u5c0f\u6b65\u5e76\u9a8c\u8bc1\uff0c\u518d\u51b3\u5b9a\u662f\u5426\u7ee7\u7eed\u5c55\u5f00\u3002"
        ),
        response_language,
    )
    if scenario == "idea_implementation":
        summary_text = localized_text(
            "Current focus: turn the idea into one thin, verifiable patch before widening scope.",
            "当前聚焦点：先把这个想法收成一个很小、可验证的 patch，再扩大范围。",
            response_language,
        )
    elif scenario == "onboarding":
        summary_text = localized_text(
            "Current focus: first understand your goal, current level, and project situation before choosing the coaching lane.",
            "\u5f53\u524d\u805a\u7126\u70b9\uff1a\u5148\u7406\u89e3\u4f60\u7684\u76ee\u6807\u3001\u5f53\u524d\u6c34\u5e73\u548c project \u5904\u5883\uff0c\u518d\u4e00\u8d77\u5b9a\u6559\u7ec3\u4e3b\u7ebf\u3002",
            response_language,
        )
        first_look_next = first_look_recommended_next_from_snapshot(snapshot)
        next_step_text = first_look_next or localized_text(
            "Clarify the first lane, the current blocker, and the rhythm you want the coach to keep.",
            "\u5148\u660e\u786e\u7b2c\u4e00\u6761\u4e3b\u7ebf\u3001\u5f53\u524d\u5361\u70b9\uff0c\u4ee5\u53ca\u4f60\u5e0c\u671b Coach \u4fdd\u6301\u7684\u8282\u594f\u3002",
            response_language,
        )
    elif scenario == "project_sourcing":
        summary_text = localized_text(
            "Current focus: choose one outside project that is realistic enough to train on immediately.",
            "\u5f53\u524d\u805a\u7126\u70b9\uff1a\u9009\u4e00\u4e2a\u73b0\u5b9e\u53ef\u7528\u3001\u80fd\u7acb\u523b\u62ff\u6765\u8bad\u7ec3\u7684\u5916\u90e8 project \u6765\u6e90\u3002",
            response_language,
        )
        next_step_text = localized_text(
            "Pick the smallest credible source, filter out setup-heavy repos, then ask the coach to extract the first task from it.",
            "\u5148\u6311\u6700\u53ef\u4fe1\u4e14\u6700\u5c0f\u7684\u6765\u6e90\uff0c\u8fc7\u6ee4\u6389\u642d\u5efa\u6210\u672c\u8fc7\u9ad8\u7684 repo\uff0c\u518d\u8ba9 Coach \u4ece\u91cc\u9762\u63d0\u70bc\u7b2c\u4e00\u9053\u4efb\u52a1\u3002",
            response_language,
        )
    first_look_next = first_look_recommended_next_from_snapshot(snapshot)
    live_task_title = (
        str(
            snapshot.current_task.title
            or snapshot.current_task.natural_language_goal
            or ""
        ).strip()
        if snapshot.current_task is not None
        else ""
    )
    if (
        first_look_next
        and not live_task_title
        and scenario in {"onboarding", "general"}
    ):
        next_step_text = first_look_next
    if scenario in {"review", "task", "next_task", "plan"} and not suppress_review_signals:
        summary_text = f"{summary_text} {review_note}".strip()
    if (
        scenario in {"idea_implementation", "project_adaptation", "principle"}
        and not suppress_review_signals
        and (
            due_review is None
            or str(due_review.concept or "").strip().casefold() in " ".join(thread_evidence).casefold()
        )
    ):
        next_step_text = f"{next_step_text} {review_note}".strip()
    next_step_text = strip_visible_next_step_prefix(next_step_text)
    return CoachTurnSummary.model_validate(
        {
            "scenario": scenario if scenario in coach_summary_scenarios else "general",
            "learner_signal": learner_signal,
            "summary": summary_text,
            "next_step": next_step_text,
            "encouragement": coaching_state.encouragement,
            "teaching_mode": teaching_mode,
            "emotional_tone": emotional_tone,
            "review_rhythm": "" if suppress_review_signals else snapshot.memory.review_rhythm,
            "teaching_observation": top_teaching_observation,
            "intervention_strategy": coaching_state.intervention_strategy,
            "teaching_goal": coaching_state.teaching_goal,
            "resume_thread": coaching_state.resume_thread,
            "decision": thread_decision,
            "blocker": thread_blocker,
            "teaching_note": thread_teaching_note,
            "confidence": thread_confidence,
            "evidence": thread_evidence,
            "support_strategy": coaching_state.support_strategy,
            "decision_reason": ""
            if suppress_review_signals
            else snapshot.teaching_decision.reason if snapshot.teaching_decision else "",
            "tone": snapshot.tone_decision.tone if snapshot.tone_decision else "steady",
            "verbosity_bias": snapshot.tone_decision.verbosity_bias if snapshot.tone_decision else "medium",
            "active_stage": live_stage_object_label(
                snapshot.plan,
                snapshot=snapshot,
                stage=active_stage,
            )
            or None,
            "active_task": live_plan_update_persist_chrome(
                plan=snapshot.plan,
                runtime=coach_focus_runtime_from_snapshot(snapshot),
                existing=coach_focus_runtime_from_snapshot(snapshot),
                stage_title=active_stage.title if active_stage else "",
                task_title=snapshot.current_task.title if snapshot.current_task else "",
            )["active_task"]
            or None,
            "due_review_count": 0 if suppress_review_signals else len(snapshot.memory.due_reviews),
            "review_queue_summary": "" if suppress_review_signals else snapshot.review_queue_summary,
            "failing_checks": failing_checks,
            "artifact_kinds": artifact_kinds,
            "suggested_action_types": suggested_action_types,
            "background_mode": "embedded",
        }
    )


def build_assistant_metadata(runtime: TrainerRuntime, 
    request: TurnRequest | SessionMessageRequest,
    artifacts: dict[str, object],
    snapshot: WorkbenchSnapshot,
    summary: str | None = None,
    coach_turn: dict[str, object] | None = None,
    agent_meta: dict[str, object] | None = None,
    attachment_delivery: dict[str, object] | None = None,
) -> dict[str, object]:
    response_language = request.response_language
    metadata: dict[str, object] = {
        "intent": request.intent if isinstance(request, TurnRequest) else "coach",
        "response_language": response_language or ("zh-CN" if prefers_chinese(response_language) else "en-US"),
    }
    if request.active_view:
        metadata["active_view"] = request.active_view
    if request.resource_ids:
        metadata["resource_ids"] = request_resource_ids(request)
    artifact_entries: list[dict[str, object]] = []
    for kind, artifact in artifacts.items():
        if isinstance(artifact, dict):
            title = artifact.get("title") or artifact.get("summary") or kind
            artifact_entry: dict[str, object] = {"kind": kind, "title": str(title)}
            if artifact.get("summary"):
                artifact_entry["summary"] = str(artifact["summary"])
            if artifact.get("content"):
                artifact_entry["content"] = str(artifact["content"])
            if artifact.get("recommended_action"):
                artifact_entry["recommended_action"] = str(artifact["recommended_action"])
            if artifact.get("rationale"):
                artifact_entry["rationale"] = str(artifact["rationale"])
            if artifact.get("focus_area"):
                artifact_entry["focus_area"] = str(artifact["focus_area"])
            if isinstance(artifact.get("verification"), list):
                artifact_entry["verification"] = [str(item) for item in artifact["verification"][:3]]
            if kind == "task":
                constraints = artifact.get("constraints")
                outputs = artifact.get("outputs") or artifact.get("verification_strategy")
                if isinstance(constraints, list):
                    artifact_entry["bullets"] = [str(item) for item in constraints[:3]]
                if isinstance(outputs, list):
                    artifact_entry["summary"] = ", ".join(str(item) for item in outputs[:2])
            elif kind == "plan":
                phases = artifact.get("phases") or artifact.get("stages")
                if isinstance(phases, list):
                    artifact_entry["summary"] = localized_text(
                        f"{len(phases)} stages",
                        "",
                        response_language,
                    )
                    artifact_entry["bullets"] = [
                        str((phase or {}).get("title", "")) for phase in phases[:3] if isinstance(phase, dict)
                    ]
            elif kind == "evaluation":
                summary_text = artifact.get("summary")
                next_step = artifact.get("next_step")
                if summary_text:
                    artifact_entry["summary"] = str(summary_text)
                if next_step:
                    artifact_entry["bullets"] = [str(next_step)]
            elif isinstance(artifact.get("bullets"), list):
                artifact_entry["bullets"] = [str(item) for item in artifact["bullets"][:3]]
            if isinstance(artifact.get("metadata"), dict):
                artifact_entry["metadata"] = artifact["metadata"]
            artifact_entries.append(artifact_entry)
    finalize_coach_turn_summary = (
        coach_turn.get("coach_turn") if isinstance(coach_turn, dict) else None
    )
    agent_finalize_artifact = build_agent_finalize_artifact(
        agent_meta,
        requires_confirmation=bool(
            isinstance(finalize_coach_turn_summary, CoachTurnSummary)
            and finalize_coach_turn_summary.requires_confirmation
        ),
    )
    if agent_finalize_artifact and not any(
        isinstance(entry, dict)
        and entry.get("kind") == "next_step"
        and (
            entry.get("title") == agent_finalize_artifact.get("title")
            or entry.get("summary") == agent_finalize_artifact.get("summary")
        )
        for entry in artifact_entries
    ):
        artifact_entries.append(agent_finalize_artifact)
    if artifact_entries:
        metadata["artifacts"] = artifact_entries
    if summary:
        metadata["context_note"] = summary
    effective_attachment_delivery = (
        attachment_delivery
        if isinstance(attachment_delivery, dict)
        else agent_meta
        if isinstance(agent_meta, dict)
        else None
    )
    apply_attachment_delivery_metadata(metadata, effective_attachment_delivery)
    support = build_message_support(request, coach_turn, effective_attachment_delivery)
    if support:
        metadata["support"] = support
    structured_signal = structured_plan_progress_signal(
        snapshot=snapshot,
        coach_turn=coach_turn,
    )
    verify_method_value = structured_signal.get("verify_method")
    verify_method = (
        [str(item).strip() for item in verify_method_value if str(item).strip()]
        if isinstance(verify_method_value, list)
        else None
    )
    next_step_hint = build_next_step_hint(runtime, 
        snapshot=snapshot,
        response_language=response_language,
        current_step=str(structured_signal.get("current_step") or "").strip(),
        why_now=str(structured_signal.get("why_now") or "").strip(),
        verify_method=verify_method,
        coach_turn=coach_turn,
        agent_meta=agent_meta,
    )
    if next_step_hint:
        metadata["next_step_hint"] = next_step_hint
    coach_visible_status = build_coach_visible_status(agent_meta,
        response_language=response_language,
    )
    agent_parts = build_agent_message_parts(
        agent_meta,
        response_language=response_language,
    )
    if coach_visible_status:
        metadata["coach_visible_status"] = coach_visible_status
        agent_parts = [coach_visible_status, *agent_parts]
    if agent_parts:
        metadata["parts"] = agent_parts
    # How long the agent turn ran, shown beside its tool trail.
    duration_ms = agent_meta.get("duration_ms") if isinstance(agent_meta, dict) else None
    if isinstance(duration_ms, int) and not isinstance(duration_ms, bool) and duration_ms >= 0:
        metadata["duration_ms"] = duration_ms
    reasoning_duration_ms = (
        agent_meta.get("reasoning_duration_ms") if isinstance(agent_meta, dict) else None
    )
    if (
        isinstance(reasoning_duration_ms, int)
        and not isinstance(reasoning_duration_ms, bool)
        and reasoning_duration_ms >= 0
    ):
        metadata["reasoning_duration_ms"] = reasoning_duration_ms
    if isinstance(agent_meta, dict) and agent_meta.get("truncated") is True:
        metadata["truncated"] = True
    if coach_turn:
        coach_context = coach_turn.get("coach_context")
        if isinstance(coach_context, dict):
            external_references = coach_context.get("external_references")
            if isinstance(external_references, list) and external_references:
                composer_intent = coach_context.get("resource_composer_intent")
                analysis = isinstance(composer_intent, dict) and composer_intent.get("mode") == "analyze"
                metadata["external_references"] = external_references[:4 if analysis else 3]
            else:
                resource_fragments = coach_context.get("resource_fragments")
                if isinstance(resource_fragments, list) and resource_fragments:
                    metadata["external_references"] = resource_fragments[:3]
                else:
                    background_references = coach_context.get("background_references")
                    recent_background_findings = coach_context.get("recent_background_findings")
                    if isinstance(background_references, list) and background_references:
                        metadata["external_references"] = background_references[:3]
                    elif isinstance(recent_background_findings, list) and recent_background_findings:
                        metadata["external_references"] = recent_background_findings[:3]
        turn_summary = coach_turn.get("coach_turn")
        coach_turn_metadata: dict[str, object] = {
            "scenario": str(coach_turn.get("scenario", "general")),
            "learner_signal": str(coach_turn.get("learner_signal", "steady")),
        }
        metadata["coach_turn"] = coach_turn_metadata
        if isinstance(turn_summary, CoachTurnSummary):
            coach_turn_metadata["summary"] = turn_summary.summary
            coach_turn_metadata["next_step"] = strip_visible_next_step_prefix(
                turn_summary.next_step
            )
            coach_turn_metadata["review_queue_summary"] = turn_summary.review_queue_summary
            coach_turn_metadata["teaching_mode"] = turn_summary.teaching_mode
            coach_turn_metadata["emotional_tone"] = turn_summary.emotional_tone
            coach_turn_metadata["review_rhythm"] = turn_summary.review_rhythm
            coach_turn_metadata["teaching_observation"] = turn_summary.teaching_observation
            coach_turn_metadata["decision_reason"] = turn_summary.decision_reason
            coach_turn_metadata["decision"] = turn_summary.decision
            coach_turn_metadata["blocker"] = turn_summary.blocker
            coach_turn_metadata["teaching_note"] = turn_summary.teaching_note
            coach_turn_metadata["confidence"] = turn_summary.confidence
            coach_turn_metadata["evidence"] = turn_summary.evidence
            coach_turn_metadata["tone"] = turn_summary.tone
            coach_turn_metadata["verbosity_bias"] = turn_summary.verbosity_bias
        if isinstance(coach_context, dict):
            metadata["coach_focus"] = {
                "current_focus": coach_context.get("current_focus"),
                "review_rhythm": coach_context.get("review_rhythm"),
                "next_step": coach_context.get("next_step"),
                "next_step_hint": next_step_hint or coach_context.get("next_step_hint"),
                "scenario": coach_context.get("scenario"),
                "relationship_stage": coach_context.get("relationship_stage"),
                "user_relationship_maturity": coach_context.get("user_relationship_maturity"),
                "topic_thread_state": coach_context.get("topic_thread_state"),
                "first_turn_priority": coach_context.get("first_turn_priority"),
                "strategy_preference_summary": coach_context.get("strategy_preference_summary"),
                "continuity_summary": coach_context.get("continuity_summary"),
                "recent_teaching_signals": coach_context.get("recent_teaching_signals"),
                "active_stage": coach_context.get("active_stage"),
                "active_task": coach_context.get("active_task"),
                "teaching_observations": coach_context.get("teaching_observations"),
                "recent_wins": coach_context.get("recent_wins"),
                "due_review_count": coach_context.get("due_review_count"),
                "requested_resources": coach_context.get("requested_resources"),
                "requested_resource_count": coach_context.get("requested_resource_count"),
                "coach_defaults": coach_context.get("coach_defaults"),
            }
            if coach_context.get("pressure_blocks_live_object_mint") is True:
                metadata["coach_focus"]["pressure_blocks_live_object_mint"] = True
            if coach_context.get("streak_blocks_live_object_mint") is True:
                metadata["coach_focus"]["streak_blocks_live_object_mint"] = True
            if coach_context.get("closed_loop_return_blocks_task_mint") is True:
                metadata["coach_focus"]["closed_loop_return_blocks_task_mint"] = True
            resume_thread = str(coach_context.get("resume_thread") or "").strip()
            if resume_thread:
                coach_turn_metadata["resume_thread"] = resume_thread
    return metadata


def agent_meta_coaching_state_update(
    agent_meta: dict[str, object] | None,
    *,
    response_scenario: str,
) -> dict[str, object]:
    if not isinstance(agent_meta, dict):
        return {}
    stop_reason = str(agent_meta.get("stop_reason") or "").strip()
    if stop_reason not in {
        "coach_finalize",
        "empty_response",
        "formal_plan_commit_missing",
        *PROVIDER_REPLY_STOP_REASONS,
    }:
        return {}
    update: dict[str, object] = {
        "scenario": response_scenario or "general",
        "updated_at": datetime.now(UTC).isoformat(),
    }
    for target_key, source_keys in {
        "summary": ("summary",),
        "next_step": ("next_step", "nextStep"),
        "resume_thread": ("resume_thread", "resumeThread"),
        "decision": ("decision",),
        "blocker": ("blocker",),
        "teaching_note": ("teaching_note", "teachingNote"),
        "confidence": ("confidence",),
    }.items():
        for source_key in source_keys:
            value = str(agent_meta.get(source_key) or "").strip()
            if value:
                if target_key == "next_step":
                    value = strip_visible_next_step_prefix(value)
                update[target_key] = value
                break
    evidence: list[str] = []
    raw_evidence = agent_meta.get("evidence")
    if isinstance(raw_evidence, list):
        for item in raw_evidence:
            text = str(item or "").strip()
            if text and text not in evidence:
                evidence.append(text)
            if len(evidence) >= 4:
                break
    if evidence:
        update["evidence"] = evidence
    return {key: value for key, value in update.items() if value not in ("", [], None)}


def apply_agent_meta_to_coaching_state(
    snapshot: WorkbenchSnapshot,
    agent_meta: dict[str, object] | None,
    *,
    response_scenario: str,
) -> None:
    update = agent_meta_coaching_state_update(
        agent_meta,
        response_scenario=response_scenario,
    )
    if not update:
        return
    current_state = snapshot.coaching_state or CoachingState()
    snapshot.coaching_state = current_state.model_copy(update=update)


def _resolve_context_tier(
    request: TurnRequest | SessionMessageRequest,
) -> str:
    """Classify a turn as a pure conversational Q&A ("minimal") or "full".

    Having an idle editor tab open in VS Code (current_file with no selection
    and a pure conceptual question that never mentions code/files/workspace)
    must NOT force the 5k-token full archive prompt.
    """
    try:
        if getattr(request, "use_agent_loop", None):
            return "full"
        if getattr(request, "formal_plan_mutation", False):
            return "full"
        if getattr(request, "plan_runtime_recovery", None):
            return "full"
        if getattr(request, "attachments", None):
            return "full"
        if getattr(request, "resource_ids", None) or getattr(
            request, "resource_composer_intent", None
        ):
            return "full"
        if request_resource_ids(request):
            return "full"
        intent = str(getattr(request, "intent", "") or "coach").strip().lower()
        active_view = str(getattr(request, "active_view", "") or "").strip().lower()
        if intent not in {"", "coach"}:
            return "full"
        if active_view and active_view != "coach":
            return "full"
        current_file = getattr(request, "current_file", None)
        snapshot = getattr(request, "workspace_file_snapshot", None)
        if current_file is not None or snapshot:
            cf_dict = (
                current_file.model_dump()
                if current_file is not None and hasattr(current_file, "model_dump")
                else (current_file if isinstance(current_file, dict) else {})
            )
            if str(cf_dict.get("selection_text") or "").strip():
                return "full"
            msg_lower = str(getattr(request, "message", "") or "").casefold()
            cf_path = str(cf_dict.get("path") or "").strip()
            cf_name = Path(cf_path).name.casefold() if cf_path else ""
            if cf_name and cf_name in msg_lower:
                return "full"
            code_anchor_hints = (
                "current file",
                "this file",
                "this function",
                "this repo",
                "this project",
                "workspace",
                "codebase",
                "diagnostic",
                "traceback",
                "error",
                "bug",
                "当前文件",
                "这个文件",
                "这个函数",
                "这段代码",
                "当前项目",
                "这个项目",
                "工作区",
                "代码库",
                "报错",
                "诊断",
            )
            if any(hint in msg_lower for hint in code_anchor_hints):
                return "full"
    except Exception as exc:
        logger.debug("Failed to infer context mode, defaulting to full: %s", exc)
        return "full"
    return "minimal"


def build_user_message_metadata(
    request: TurnRequest | SessionMessageRequest,
    profile: UserProfile | None,
    attachment_delivery: dict[str, object] | None = None,
    *,
    stream_id: str | None = None,
    stream_state: str | None = None,
) -> dict[str, object]:
    current_file = request.current_file
    diagnostics = current_file.diagnostics if current_file else []
    metadata: dict[str, object] = {
        "response_language": request.response_language or ("zh-CN" if prefers_chinese(request.response_language) else "en-US"),
        "answer_mode": request.answer_mode or (profile.answer_policy if profile else "auto"),
    }
    if request.active_view:
        metadata["active_view"] = request.active_view
    if isinstance(request, TurnRequest):
        metadata["intent"] = request.intent
    if current_file:
        metadata["current_file"] = current_file.path
        if current_file.content_strategy:
            metadata["content_strategy"] = current_file.content_strategy
        if current_file.content_line_span:
            metadata["content_line_span"] = current_file.content_line_span
        if current_file.selection_range:
            metadata["selection_range"] = current_file.selection_range
        if diagnostics:
            metadata["diagnostics_count"] = len(diagnostics)
        if current_file.recent_files:
            metadata["recent_files"] = current_file.recent_files[:5]
        if current_file.recent_edited_files:
            metadata["recent_edited_files"] = current_file.recent_edited_files[:5]
        if current_file.related_files:
            metadata["related_files"] = current_file.related_files[:4]
            metadata["related_files_count"] = len(current_file.related_files[:4])
        metadata["context_note"] = (
            f"Attached {current_file.language_id} file context"
            if not prefers_chinese(request.response_language)
            else f"\u5df2\u9644\u5e26 {current_file.language_id} \u6587\u4ef6\u4e0a\u4e0b\u6587"
        )
        # Only surface a visible source footnote when the learner attached
        # an explicit selection/range; idle open tabs stay quiet in UI.
        has_explicit_selection = bool(
            (current_file.selection_range and str(current_file.selection_range).strip())
            or (current_file.selection_text and str(current_file.selection_text).strip())
        )
        if has_explicit_selection:
            file_label = Path(current_file.path).name or current_file.path
            selection_label = (
                f"{file_label}:{current_file.selection_range}"
                if current_file.selection_range
                else file_label
            )
            metadata["source_note"] = (
                f"Attached selection {selection_label}"
                if not prefers_chinese(request.response_language)
                else f"\u5df2\u9644\u5e26\u9009\u533a {selection_label}"
            )
    apply_attachment_delivery_metadata(metadata, attachment_delivery)
    image_previews: list[dict[str, str]] = []
    allowed_preview_mimes = {"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"}
    for attachment in (getattr(request, "attachments", None) or [])[:4]:
        if str(getattr(attachment, "kind", "") or "").strip().lower() != "image":
            continue
        mime_type = str(getattr(attachment, "mime_type", "") or "").strip().lower()
        raw_b64 = str(getattr(attachment, "data_base64", "") or "").strip()
        if mime_type not in allowed_preview_mimes or not raw_b64 or len(raw_b64) > 2_800_000:
            continue
        item_id = str(getattr(attachment, "id", "") or "").strip() or f"img-{len(image_previews) + 1}"
        item_name = str(getattr(attachment, "name", "") or "").strip()
        preview_item: dict[str, str] = {
            "id": item_id,
            "mime_type": mime_type,
            "data_url": f"data:{mime_type};base64,{raw_b64}",
        }
        if item_name:
            preview_item["name"] = item_name
        image_previews.append(preview_item)
    if image_previews:
        metadata["image_previews"] = image_previews
    if stream_id:
        metadata["stream_id"] = stream_id
    if stream_state:
        metadata["stream_state"] = stream_state
    attachment_line = attachment_delivery_line(
        attachment_delivery,
        response_language=request.response_language,
    )
    if attachment_line:
        metadata["support"] = {
            "preview": localized_text(
                "Attached image status",
                "\u56fe\u7247\u9644\u4ef6\u72b6\u6001",
                request.response_language,
            ),
            "lines": [attachment_line],
        }
    return metadata


def prepare_stream_user_message(runtime: TrainerRuntime, 
    *,
    state: SessionState,
    request: TurnRequest | SessionMessageRequest,
    profile: UserProfile | None,
    attachment_delivery: dict[str, object] | None,
    stream_id: str,
) -> tuple[ChatMessage, bool]:
    """Durably record one stream's user turn before provider work starts.

    ``stream_id`` is the retry/idempotency key supplied by the webview. A
    retry of the same stream must reuse its already-persisted user message
    rather than append another copy.
    """

    for message in reversed(state.snapshot.messages):
        if message.role != "user" or not isinstance(message.metadata, dict):
            continue
        if str(message.metadata.get("stream_id") or "").strip() != stream_id:
            continue
        if message.content != request.message:
            raise ValueError("stream_id was already used for a different message.")
        return message, False

    user_message = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="user",
        content=request.message,
        timestamp=datetime.now(UTC),
        metadata=build_user_message_metadata(
            request,
            profile,
            attachment_delivery,
            stream_id=stream_id,
            stream_state="in_progress",
        ),
    )
    state.snapshot.messages.append(user_message)
    state.snapshot.profile = profile
    runtime.memory_service.record_session_message(
        state.session_id,
        f"user: {request.message}",
        workspace_id=state.workspace_id,
    )
    runtime.memory_service.persist_streaming_checkpoint(
        state.workspace_id,
        request_id=stream_id,
        phase="streaming",
        session_id=state.session_id,
        stream_message_id=user_message.id,
        **streaming_checkpoint_provider_scope(state),
    )
    runtime.save_session_state(state.session_id)
    return user_message, True


def finalize_stream_persistence(runtime: TrainerRuntime, 
    *,
    state: SessionState,
    user_message: ChatMessage | None,
    stream_id: str,
    committed: bool,
    assistant_message_ids: set[str],
    stream_state: str,
    stopped_partial_reply: str | None = None,
) -> None:
    """Persist stream lifecycle state without promoting an unfinished reply."""

    if not committed and assistant_message_ids:
        state.snapshot.messages[:] = [
            message
            for message in state.snapshot.messages
            if message.id not in assistant_message_ids
        ]
    if user_message is not None:
        user_message.metadata["stream_state"] = stream_state
        if not committed and isinstance(stopped_partial_reply, str) and stopped_partial_reply.strip():
            user_message.metadata["stopped_partial_reply"] = stopped_partial_reply.strip()[:24_000]
    checkpoint_error: Exception | None = None
    try:
        runtime.memory_service.persist_streaming_checkpoint(
            state.workspace_id,
            request_id=stream_id,
            phase=stream_state,
            session_id=state.session_id,
            stream_message_id=user_message.id if user_message is not None else "",
            stop_reason="" if stream_state == "completed" else stream_state,
            **streaming_checkpoint_provider_scope(state),
        )
    except Exception as exc:  # noqa: BLE001
        checkpoint_error = exc
        logger.warning(
            "Streaming checkpoint persistence failed for session %s (stream_id=%s): %s",
            state.session_id,
            stream_id,
            exc,
        )
    try:
        runtime.save_session_state(state.session_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Session state persistence failed during stream finalization for %s (stream_id=%s): %s",
            state.session_id,
            stream_id,
            exc,
        )
        if checkpoint_error is not None:
            raise checkpoint_error from exc
        raise
    if checkpoint_error is not None:
        raise checkpoint_error
