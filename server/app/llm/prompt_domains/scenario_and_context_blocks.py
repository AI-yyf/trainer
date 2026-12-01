from __future__ import annotations

from pathlib import Path
from typing import Any

from ...core.models import UserProfile
from ..library_practice import library_analysis_question, library_practice_requested
from .messages_and_turn_signals import (
    _build_learner_context_block,
    _coerce_due_reviews,
    _coerce_resource_sequence_guidance,
    _coerce_str_list,
    _extract_next_step_hint_text,
    _first_str,
    _first_value,
    _format_due_review_item,
    _function_guidance_prompt_inputs,
    _has_execution_ready_next_step_request,
    _library_analysis_system_prompt,
    _looks_like_first_turn,
    _nested_get,
    build_stable_cognition_layer,
    build_static_coaching_prefix,
    infer_coaching_scenario,
    infer_learner_signal,
)
from .templates_and_system import (
    DEFAULT_COACHING_HISTORY_TOKEN_BUDGET,
    _agent_loop_lane_skill_suffix,
    _append_depth_clauses,
    _attached_material_grounding,
    _budget_coaching_history,
    _build_active_thread_block,
    _build_resource_composer_boundary,
    _coerce_resource_composer_intent,
    _compact_list,
    _compact_text,
    _estimate_coaching_history_tokens,
    _filter_function_guidance_entry_points,
    _first_external_reference_summary,
    _first_learning_outcome_summary,
    _first_project_idea_summary,
    _first_project_source_summary,
    _growth_loop_honesty_block,
    _join_clauses,
    _prioritize_current_request_context,
    _resource_composer_focus,
    _resource_composer_mode,
    _truncate_coaching_history_content,
    active_view_guidance,
    active_view_label,
    first_look_recommended_next_from_context,
)


def _build_context_block(context: dict[str, Any]) -> str:
    scenario = str(context.get("scenario", "idea_implementation"))
    lines: list[str] = []
    active_view = _compact_text(context.get("active_view"), 24)
    if active_view:
        lines.append(
            f"- Input surface: {active_view_label(active_view)}. {active_view_guidance(active_view)}"
        )
    recovery = context.get("plan_runtime_recovery")
    if isinstance(recovery, dict) and recovery.get("recovered") is True:
        recovered_step = _compact_text(recovery.get("current_step"), 120)
        recovered_blocker = _compact_text(recovery.get("blocked_reason"), 140)
        recovered_action = _compact_text(recovery.get("action"), 32)
        recovery_clauses: list[str] = ["Resume recovered plan runtime. Do not invent a formal plan."]
        if recovered_action:
            recovery_clauses.append(f"Action: {recovered_action}.")
        if recovered_step:
            recovery_clauses.append(f"Recovered step: {recovered_step}.")
        if recovered_blocker:
            recovery_clauses.append(f"Recovered blocker: {recovered_blocker}.")
        recovery_line = _join_clauses(*recovery_clauses)
        if recovery_line:
            lines.append(f"- {recovery_line}")

    resource_composer_mode = _resource_composer_mode(context)
    if resource_composer_mode:
        lines.append(f"- Resource task: {_resource_composer_focus(resource_composer_mode)}.")

    current_focus = _compact_text(context.get("current_focus"), 120)
    continuity_summary = _compact_text(context.get("continuity_summary"), 140)
    thread_clauses: list[str] = []
    if current_focus:
        thread_clauses.append(f"Current focus: {current_focus}.")
    if continuity_summary:
        thread_clauses.append(f"Continuity thread: {continuity_summary}.")
    thread_line = _join_clauses(*thread_clauses)
    if thread_line:
        lines.append(f"- {thread_line}")

    teaching_decision = context.get("teaching_decision")
    coaching_bias_clauses: list[str] = []
    if isinstance(teaching_decision, dict):
        _append_depth_clauses(teaching_decision, coaching_bias_clauses)
    coaching_bias_line = _join_clauses(*coaching_bias_clauses)
    if coaching_bias_line:
        lines.append(f"- {coaching_bias_line}")

    summary = _compact_text(context.get("summary"), 140)
    recent_wins = _compact_list(context.get("recent_wins"), 1)
    weak_spots = _compact_list(context.get("weak_spots"), 2)
    recalled_memory_summary = _compact_text(context.get("recalled_memory_summary"), 140)
    memory_evidence = _compact_list(context.get("memory_evidence"), 2)
    memory_clauses: list[str] = []
    if summary:
        memory_clauses.append(f"Recent memory summary: {summary}.")
    if recent_wins:
        memory_clauses.append(f"Recent win to preserve: {recent_wins[0]}.")
    if weak_spots:
        memory_clauses.append(f"Pattern to watch: {'; '.join(weak_spots)}.")
    if recalled_memory_summary:
        memory_clauses.append(f"Useful recalled memory: {recalled_memory_summary}.")
    if memory_evidence:
        memory_clauses.append(f"Continuity evidence: {'; '.join(memory_evidence)}.")
    memory_line = _join_clauses(*memory_clauses)
    if memory_line:
        lines.append(f"- {memory_line}")

    review_rhythm = _compact_text(context.get("review_rhythm"), 120)
    due_reviews = context.get("due_reviews") or []
    next_review_due = _compact_text(context.get("next_review_due"), 72)
    review_queue_summary = _compact_text(context.get("review_queue_summary"), 120)
    pace_signal = _compact_text(context.get("pace_signal"), 48)
    review_clauses: list[str] = []
    if review_rhythm:
        review_clauses.append(f"Review rhythm: {review_rhythm}.")
    if isinstance(due_reviews, list) and due_reviews:
        due_text = "; ".join(_format_due_review_item(item) for item in due_reviews[:2])
        if due_text:
            review_clauses.append(f"Due review points: {due_text}.")
    if review_queue_summary:
        review_clauses.append(f"Review queue: {review_queue_summary}.")
    if next_review_due:
        review_clauses.append(f"Next review due: {next_review_due}.")
    if pace_signal:
        review_clauses.append(f"Pace signal: {pace_signal}.")
    review_line = _join_clauses(*review_clauses)
    if review_line:
        lines.append(f"- {review_line}")

    grounding_clauses: list[str] = []
    requested_resource_summary = _compact_text(context.get("requested_resource_summary"), 120)
    if requested_resource_summary:
        grounding_clauses.append(f"Requested grounding: {requested_resource_summary}.")
    resource_fragments = context.get("resource_fragments")
    if isinstance(resource_fragments, list) and resource_fragments:
        evidence_lines: list[str] = []
        for item in resource_fragments[:4]:
            if not isinstance(item, dict):
                continue
            resource_id = _compact_text(item.get("resource_id") or item.get("id"), 80)
            title = _compact_text(item.get("title") or resource_id or "resource", 100)
            snippet = _compact_text(
                item.get("snippet") or item.get("summary") or item.get("evidence_summary"),
                260,
            )
            if not snippet:
                continue
            label = f"{title} ({resource_id})" if resource_id else title
            evidence_lines.append(f"{label}: {snippet}")
        if evidence_lines:
            grounding_clauses.append(
                "Prepared library evidence: " + " | ".join(evidence_lines)
            )
    else:
        requested_resource_ids = _compact_list(context.get("requested_resource_ids"), 4)
        if requested_resource_ids:
            grounding_clauses.append(
                f"Prepared resource IDs: {', '.join(requested_resource_ids)}. Search them before making claims."
            )
    resource_question_facets = _compact_list(context.get("resource_question_facets"), 4)
    if resource_question_facets:
        grounding_clauses.append(f"Requested resource facets: {'; '.join(resource_question_facets)}.")
    teaching_asset_summary = _compact_text(context.get("teaching_asset_summary"), 120)
    if teaching_asset_summary:
        grounding_clauses.append(f"Preferred teaching asset: {teaching_asset_summary}.")
    background_reference_summary = _compact_text(context.get("background_reference_summary"), 120)
    if background_reference_summary:
        grounding_clauses.append(f"Background research summary: {background_reference_summary}.")
    reference_summary = _first_external_reference_summary(context)
    if reference_summary:
        grounding_clauses.append(f"One useful reference: {reference_summary}.")
    grounding_line = _join_clauses(*grounding_clauses)
    if grounding_line:
        lines.append(f"- {grounding_line}")

    execution_clauses: list[str] = []
    failing_checks = _compact_list(context.get("failing_checks"), 3)
    if failing_checks:
        execution_clauses.append(f"Reduce these failing checks first: {'; '.join(failing_checks)}.")
    next_step_hint = _compact_text(_extract_next_step_hint_text(context.get("next_step_hint")), 110)
    if next_step_hint:
        execution_clauses.append(f"Prior next-step hint: {next_step_hint}.")
    implementation_guide = context.get("implementation_guide")
    if isinstance(implementation_guide, dict):
        current_step = _compact_text(implementation_guide.get("current_step"), 120)
        scope_boundary = _compact_text(implementation_guide.get("scope_boundary"), 120)
        validation = implementation_guide.get("validation_strategy")
        validation_items = _compact_list(validation, 2)
        if current_step:
            execution_clauses.append(f"Implementation anchor: {current_step}.")
        if scope_boundary:
            execution_clauses.append(f"Scope boundary: {scope_boundary}.")
        if validation_items:
            execution_clauses.append(f"Verification anchor: {'; '.join(validation_items)}.")
    project_entry_points = _compact_list(context.get("project_entry_points"), 3)
    if project_entry_points:
        execution_clauses.append(f"Code entry points to name: {'; '.join(project_entry_points)}.")
    project_summary = _compact_text(context.get("project_summary"), 120)
    if project_summary:
        execution_clauses.append(f"Project summary: {project_summary}.")
    function_guidance_starter = context.get("function_guidance_starter")
    if isinstance(function_guidance_starter, dict):
        starter_call_site = _compact_text(function_guidance_starter.get("call_site_path"), 110)
        starter_definition = _compact_text(function_guidance_starter.get("definition_path"), 110)
        starter_boundary = _compact_text(function_guidance_starter.get("boundary_note"), 140)
        starter_instruction = _compact_text(function_guidance_starter.get("coach_instruction"), 140)
        starter_clauses: list[str] = []
        if starter_call_site or starter_definition:
            starter_clauses.append(
                "Trainer sandbox starter: "
                f"begin in {starter_call_site or 'the prepared call site'}"
                + (
                    f", then jump to {starter_definition}."
                    if starter_definition
                    else "."
                )
            )
        if starter_instruction:
            starter_clauses.append(starter_instruction)
        if starter_boundary:
            starter_clauses.append(f"Boundary note: {starter_boundary}.")
        execution_clauses.extend(starter_clauses)
    project_idea_summary = _first_project_idea_summary(context)
    if project_idea_summary:
        execution_clauses.append(f"Project idea worth reusing: {project_idea_summary}.")
    project_source_summary = _first_project_source_summary(context)
    if project_source_summary:
        execution_clauses.append(f"Project source angle: {project_source_summary}.")
    adaptation_guide = context.get("project_adaptation_guide") or context.get("adaptation_guide")
    if isinstance(adaptation_guide, dict):
        first_migration_step = _compact_text(adaptation_guide.get("first_migration_step"), 120)
        if first_migration_step:
            execution_clauses.append(f"Adaptation anchor: {first_migration_step}.")
    principle_notes = context.get("principle_notes") or context.get("principle_note")
    if isinstance(principle_notes, dict):
        current_principle = _compact_text(principle_notes.get("current_principle"), 96)
        apply_now = _compact_text(principle_notes.get("apply_now"), 110)
        why_it_matters = _compact_text(principle_notes.get("why_it_matters"), 110)
        if current_principle:
            execution_clauses.append(f"Principle anchor: {current_principle}.")
        if apply_now:
            execution_clauses.append(f"Apply-now move: {apply_now}.")
        if why_it_matters:
            execution_clauses.append(f"Why it matters: {why_it_matters}.")
    exercise_prompt = context.get("exercise_prompt")
    if isinstance(exercise_prompt, dict):
        prompt = _compact_text(exercise_prompt.get("prompt"), 110)
        success_signal = _compact_text(exercise_prompt.get("success_signal"), 110)
        fallback_step = _compact_text(exercise_prompt.get("fallback_step"), 110)
        if prompt:
            execution_clauses.append(f"Exercise prompt: {prompt}.")
        if success_signal:
            execution_clauses.append(f"Success signal: {success_signal}.")
        if fallback_step:
            execution_clauses.append(f"Fallback step: {fallback_step}.")
    learning_outcome_summary = _first_learning_outcome_summary(context)
    if learning_outcome_summary:
        execution_clauses.append(learning_outcome_summary)
    selection_range = _compact_text(context.get("selection_range"), 48)
    selection_text = _compact_text(context.get("selection_text"), 140)
    diagnostics_count = context.get("diagnostics_count")
    if scenario == "function_guidance" and (selection_text or context.get("file_path")):
        execution_clauses.append(
            "Use the attached current file or selection as the first live function anchor before asking for another call site."
        )
    if scenario == "remote_workspace" and context.get("execution_ready"):
        execution_clauses.append(
            "Teach the remote boundary first, then end with one minimal verification move before asking for more setup detail."
        )
    if selection_range:
        execution_clauses.append(f"Selection attached: {selection_range}.")
    if diagnostics_count:
        execution_clauses.append(f"Diagnostics attached: {diagnostics_count}.")
    execution_line = _join_clauses(*execution_clauses)
    if execution_line:
        lines.append(f"- {execution_line}")

    return "\n".join(lines)


def _coerce_requested_resources(value: object | None) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    results: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        title = _first_str(item.get("title"), item.get("name"), item.get("id")) or "resource"
        kind = _first_str(item.get("kind")) or "resource"
        summary = _first_str(item.get("summary")) or ""
        source = _first_str(item.get("source")) or ""
        trust_score = _first_str(item.get("trust_score")) or ""
        freshness = _first_str(item.get("freshness")) or ""
        results.append(
            {
                "title": title,
                "kind": kind,
                "summary": summary,
                "source": source,
                "trust_score": trust_score,
                "freshness": freshness,
            }
        )
    return results


def extract_coaching_context(
    message: str | None,
    current_file: dict[str, object] | None = None,
    coach_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    scenario = infer_coaching_scenario(message or "", current_file, coach_context)
    learner_signal = infer_learner_signal(message or "", current_file, coach_context)
    current_focus = _first_str(
        _nested_get(coach_context, "current_focus") if coach_context else None,
        _nested_get(coach_context, "coach_context", "current_focus") if coach_context else None,
        _nested_get(coach_context, "memory", "current_focus") if coach_context else None,
        _nested_get(current_file, "current_focus"),
        _nested_get(current_file, "coach_context", "current_focus"),
        _nested_get(current_file, "memory", "current_focus"),
    )
    recent_wins = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "recent_wins") if coach_context else None,
            _nested_get(coach_context, "coach_context", "recent_wins") if coach_context else None,
            _nested_get(coach_context, "memory", "recent_wins") if coach_context else None,
            _nested_get(current_file, "recent_wins"),
            _nested_get(current_file, "coach_context", "recent_wins"),
            _nested_get(current_file, "memory", "recent_wins"),
        )
    )
    weak_spots = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "weak_spots") if coach_context else None,
            _nested_get(coach_context, "weaknesses") if coach_context else None,
            _nested_get(coach_context, "coach_context", "weak_spots") if coach_context else None,
            _nested_get(coach_context, "memory", "weak_spots") if coach_context else None,
            _nested_get(coach_context, "memory", "weaknesses") if coach_context else None,
            _nested_get(current_file, "weak_spots"),
            _nested_get(current_file, "weaknesses"),
            _nested_get(current_file, "coach_context", "weak_spots"),
            _nested_get(current_file, "memory", "weak_spots"),
            _nested_get(current_file, "memory", "weaknesses"),
        )
    )
    due_reviews = _coerce_due_reviews(
        _first_value(
            _nested_get(coach_context, "due_reviews") if coach_context else None,
            _nested_get(coach_context, "coach_context", "due_reviews") if coach_context else None,
            _nested_get(coach_context, "memory", "due_reviews") if coach_context else None,
            _nested_get(current_file, "due_reviews"),
            _nested_get(current_file, "coach_context", "due_reviews"),
            _nested_get(current_file, "memory", "due_reviews"),
        )
    )
    requested_resources = _coerce_requested_resources(
        _first_value(
            _nested_get(coach_context, "requested_resources") if coach_context else None,
            _nested_get(coach_context, "coach_context", "requested_resources") if coach_context else None,
            _nested_get(current_file, "requested_resources"),
            _nested_get(current_file, "coach_context", "requested_resources"),
        )
    )
    resource_composer_intent = _coerce_resource_composer_intent(
        _first_value(
            _nested_get(coach_context, "resource_composer_intent") if coach_context else None,
            _nested_get(coach_context, "coach_context", "resource_composer_intent")
            if coach_context
            else None,
            _nested_get(current_file, "resource_composer_intent"),
            _nested_get(current_file, "coach_context", "resource_composer_intent"),
        )
    )
    requested_resource_summary = _first_str(
        _nested_get(coach_context, "requested_resource_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "requested_resource_summary") if coach_context else None,
        _nested_get(current_file, "requested_resource_summary"),
        _nested_get(current_file, "coach_context", "requested_resource_summary"),
    )
    resource_sequence_summary = _first_str(
        _nested_get(coach_context, "resource_sequence_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "resource_sequence_summary") if coach_context else None,
        _nested_get(current_file, "resource_sequence_summary"),
        _nested_get(current_file, "coach_context", "resource_sequence_summary"),
    )
    resource_sequence_guidance = _coerce_resource_sequence_guidance(
        _first_value(
            _nested_get(coach_context, "resource_sequence_guidance") if coach_context else None,
            _nested_get(coach_context, "coach_context", "resource_sequence_guidance")
            if coach_context
            else None,
            _nested_get(current_file, "resource_sequence_guidance"),
            _nested_get(current_file, "coach_context", "resource_sequence_guidance"),
        )
    )
    resource_question_facets = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "resource_question_facets") if coach_context else None,
            _nested_get(coach_context, "coach_context", "resource_question_facets")
            if coach_context
            else None,
            _nested_get(current_file, "resource_question_facets"),
            _nested_get(current_file, "coach_context", "resource_question_facets"),
        )
    )
    auto_resource_lookup = bool(
        _first_value(
            _nested_get(coach_context, "auto_resource_lookup") if coach_context else None,
            _nested_get(coach_context, "coach_context", "auto_resource_lookup") if coach_context else None,
            _nested_get(current_file, "auto_resource_lookup"),
            _nested_get(current_file, "coach_context", "auto_resource_lookup"),
        )
    )
    missing_resource_ids = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "missing_resource_ids") if coach_context else None,
            _nested_get(coach_context, "coach_context", "missing_resource_ids") if coach_context else None,
            _nested_get(current_file, "missing_resource_ids"),
            _nested_get(current_file, "coach_context", "missing_resource_ids"),
        )
    )
    teaching_observations = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "teaching_observations") if coach_context else None,
            _nested_get(coach_context, "coach_context", "teaching_observations") if coach_context else None,
            _nested_get(coach_context, "memory", "teaching_observations") if coach_context else None,
            _nested_get(current_file, "teaching_observations"),
            _nested_get(current_file, "coach_context", "teaching_observations"),
            _nested_get(current_file, "memory", "teaching_observations"),
        )
    )
    memory_evidence = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "memory_evidence") if coach_context else None,
            _nested_get(coach_context, "coach_context", "memory_evidence") if coach_context else None,
            _nested_get(current_file, "memory_evidence"),
            _nested_get(current_file, "coach_context", "memory_evidence"),
        )
    )
    teaching_assets = _first_value(
        _nested_get(coach_context, "selected_teaching_assets") if coach_context else None,
        _nested_get(coach_context, "coach_context", "selected_teaching_assets") if coach_context else None,
        _nested_get(coach_context, "teaching_assets") if coach_context else None,
        _nested_get(coach_context, "coach_context", "teaching_assets") if coach_context else None,
        _nested_get(coach_context, "memory", "teaching_assets") if coach_context else None,
        _nested_get(current_file, "selected_teaching_assets"),
        _nested_get(current_file, "coach_context", "selected_teaching_assets"),
        _nested_get(current_file, "teaching_assets"),
        _nested_get(current_file, "coach_context", "teaching_assets"),
    )
    recalled_coaching_memories = _first_value(
        _nested_get(coach_context, "recalled_coaching_memories") if coach_context else None,
        _nested_get(coach_context, "coach_context", "recalled_coaching_memories") if coach_context else None,
        _nested_get(current_file, "recalled_coaching_memories"),
        _nested_get(current_file, "coach_context", "recalled_coaching_memories"),
    )
    teaching_knowledge_catalog = _first_value(
        _nested_get(coach_context, "teaching_knowledge_catalog") if coach_context else None,
        _nested_get(coach_context, "coach_context", "teaching_knowledge_catalog") if coach_context else None,
        _nested_get(coach_context, "memory", "teaching_knowledge_catalog") if coach_context else None,
        _nested_get(current_file, "teaching_knowledge_catalog"),
        _nested_get(current_file, "coach_context", "teaching_knowledge_catalog"),
    )
    coaching_adaptation = _first_value(
        _nested_get(coach_context, "coaching_adaptation") if coach_context else None,
        _nested_get(coach_context, "coach_context", "coaching_adaptation") if coach_context else None,
        _nested_get(coach_context, "memory", "coaching_adaptation") if coach_context else None,
        _nested_get(current_file, "coaching_adaptation"),
        _nested_get(current_file, "coach_context", "coaching_adaptation"),
        _nested_get(current_file, "memory", "coaching_adaptation"),
    )
    review_rhythm = _first_str(
        _nested_get(coach_context, "review_rhythm") if coach_context else None,
        _nested_get(coach_context, "coach_context", "review_rhythm") if coach_context else None,
        _nested_get(coach_context, "memory", "review_rhythm") if coach_context else None,
        _nested_get(current_file, "review_rhythm"),
        _nested_get(current_file, "coach_context", "review_rhythm"),
        _nested_get(current_file, "memory", "review_rhythm"),
    )
    summary = _first_str(
        _nested_get(coach_context, "summary") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "summary") if coach_context else None,
        _nested_get(coach_context, "memory", "recent_summary") if coach_context else None,
        _nested_get(current_file, "summary"),
        _nested_get(current_file, "coaching_state", "summary"),
        _nested_get(current_file, "coach_context", "summary"),
        _nested_get(current_file, "memory", "recent_summary"),
    )
    next_step_hint = _first_str(
        _extract_next_step_hint_text(
            _nested_get(coach_context, "next_step_hint") if coach_context else None,
        ),
        _nested_get(coach_context, "next_step") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "next_step") if coach_context else None,
        _nested_get(coach_context, "coach_context", "next_step") if coach_context else None,
        _extract_next_step_hint_text(
            _nested_get(current_file, "next_step_hint") if current_file else None,
        ),
        _nested_get(current_file, "next_step"),
        _nested_get(current_file, "coaching_state", "next_step"),
        _nested_get(current_file, "coach_context", "next_step"),
    )
    encouragement = _first_str(
        _nested_get(coach_context, "encouragement") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "encouragement") if coach_context else None,
        _nested_get(coach_context, "coach_context", "encouragement") if coach_context else None,
        _nested_get(current_file, "encouragement"),
        _nested_get(current_file, "coaching_state", "encouragement"),
        _nested_get(current_file, "coach_context", "encouragement"),
    )
    active_thread = _first_value(
        _nested_get(coach_context, "active_thread") if coach_context else None,
        _nested_get(coach_context, "coach_context", "active_thread") if coach_context else None,
        _nested_get(current_file, "active_thread"),
        _nested_get(current_file, "coach_context", "active_thread"),
    )
    decision = _first_str(
        _nested_get(coach_context, "decision") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "decision") if coach_context else None,
        _nested_get(coach_context, "coach_context", "decision") if coach_context else None,
        _nested_get(current_file, "decision"),
        _nested_get(current_file, "coaching_state", "decision"),
        _nested_get(current_file, "coach_context", "decision"),
        _nested_get(active_thread, "decision") if isinstance(active_thread, dict) else None,
    )
    blocker = _first_str(
        _nested_get(coach_context, "blocker") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "blocker") if coach_context else None,
        _nested_get(coach_context, "coach_context", "blocker") if coach_context else None,
        _nested_get(current_file, "blocker"),
        _nested_get(current_file, "coaching_state", "blocker"),
        _nested_get(current_file, "coach_context", "blocker"),
        _nested_get(active_thread, "blocker") if isinstance(active_thread, dict) else None,
    )
    teaching_note = _first_str(
        _nested_get(coach_context, "teaching_note") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "teaching_note") if coach_context else None,
        _nested_get(coach_context, "coach_context", "teaching_note") if coach_context else None,
        _nested_get(current_file, "teaching_note"),
        _nested_get(current_file, "coaching_state", "teaching_note"),
        _nested_get(current_file, "coach_context", "teaching_note"),
        _nested_get(active_thread, "teaching_note") if isinstance(active_thread, dict) else None,
    )
    confidence = _first_str(
        _nested_get(coach_context, "confidence") if coach_context else None,
        _nested_get(coach_context, "coaching_state", "confidence") if coach_context else None,
        _nested_get(coach_context, "coach_context", "confidence") if coach_context else None,
        _nested_get(current_file, "confidence"),
        _nested_get(current_file, "coaching_state", "confidence"),
        _nested_get(current_file, "coach_context", "confidence"),
        _nested_get(active_thread, "confidence") if isinstance(active_thread, dict) else None,
    )
    evidence = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "evidence") if coach_context else None,
            _nested_get(coach_context, "coaching_state", "evidence") if coach_context else None,
            _nested_get(coach_context, "coach_context", "evidence") if coach_context else None,
            _nested_get(current_file, "evidence"),
            _nested_get(current_file, "coaching_state", "evidence"),
            _nested_get(current_file, "coach_context", "evidence"),
            _nested_get(active_thread, "evidence") if isinstance(active_thread, dict) else None,
        )
    )
    thread_summary = _first_str(
        _nested_get(coach_context, "thread_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "thread_summary") if coach_context else None,
        _nested_get(current_file, "thread_summary"),
        _nested_get(current_file, "coach_context", "thread_summary"),
        _nested_get(active_thread, "summary") if isinstance(active_thread, dict) else None,
        _nested_get(active_thread, "focus_area") if isinstance(active_thread, dict) else None,
    )
    thread_next_step = _first_str(
        _extract_next_step_hint_text(
            _nested_get(coach_context, "thread_next_step") if coach_context else None,
        ),
        _nested_get(coach_context, "coach_context", "thread_next_step") if coach_context else None,
        _nested_get(current_file, "thread_next_step"),
        _nested_get(current_file, "coach_context", "thread_next_step"),
        _nested_get(active_thread, "next_step") if isinstance(active_thread, dict) else None,
    )
    resume_hint = _first_str(
        _nested_get(coach_context, "resume_thread") if coach_context else None,
        _nested_get(coach_context, "resume_hint") if coach_context else None,
        _nested_get(coach_context, "coach_context", "resume_thread") if coach_context else None,
        _nested_get(coach_context, "coach_context", "resume_hint") if coach_context else None,
        _nested_get(current_file, "resume_thread"),
        _nested_get(current_file, "resume_hint"),
        _nested_get(current_file, "coach_context", "resume_thread"),
        _nested_get(current_file, "coach_context", "resume_hint"),
    )
    if not resume_hint:
        resume_hint_parts: list[str] = []
        if thread_summary:
            resume_hint_parts.append(f"Resume the live thread around {thread_summary}.")
        if thread_next_step:
            resume_hint_parts.append(f"Keep the next move as {thread_next_step}.")
        if blocker:
            resume_hint_parts.append(f"Keep the blocker in view: {blocker}.")
        if isinstance(active_thread, dict):
            verified_result = _compact_text(active_thread.get("verified_result"), 96)
            if verified_result:
                resume_hint_parts.append(f"Build on the verified result: {verified_result}.")
        if decision:
            resume_hint_parts.append(f"Keep the latest finalized decision in view: {decision}.")
        if teaching_note:
            resume_hint_parts.append(f"Carry this teaching note forward: {teaching_note}.")
        if confidence:
            resume_hint_parts.append(f"Coach confidence: {confidence}.")
        if evidence:
            resume_hint_parts.append(f"Evidence to anchor on: {'; '.join(evidence)}.")
        resume_hint = " ".join(resume_hint_parts).strip()
    coach_defaults = _first_value(
        _nested_get(coach_context, "coach_defaults") if coach_context else None,
        _nested_get(coach_context, "coach_context", "coach_defaults") if coach_context else None,
        _nested_get(current_file, "coach_defaults"),
        _nested_get(current_file, "coach_context", "coach_defaults"),
    )
    exercise_prompt = _first_value(
        _nested_get(coach_context, "exercise_prompt") if coach_context else None,
        _nested_get(coach_context, "coach_context", "exercise_prompt") if coach_context else None,
        _nested_get(current_file, "exercise_prompt"),
        _nested_get(current_file, "coach_context", "exercise_prompt"),
    )
    project_sources = _first_value(
        _nested_get(coach_context, "project_sources") if coach_context else None,
        _nested_get(coach_context, "coach_context", "project_sources") if coach_context else None,
        _nested_get(current_file, "project_sources"),
        _nested_get(current_file, "coach_context", "project_sources"),
    )
    background_references = _first_value(
        _nested_get(coach_context, "background_references") if coach_context else None,
        _nested_get(coach_context, "coach_context", "background_references") if coach_context else None,
        _nested_get(current_file, "background_references"),
        _nested_get(current_file, "coach_context", "background_references"),
    )
    recent_background_findings = _first_value(
        _nested_get(coach_context, "recent_background_findings") if coach_context else None,
        _nested_get(coach_context, "coach_context", "recent_background_findings") if coach_context else None,
        _nested_get(current_file, "recent_background_findings"),
        _nested_get(current_file, "coach_context", "recent_background_findings"),
    )
    external_references = _first_value(
        _nested_get(coach_context, "external_references") if coach_context else None,
        _nested_get(coach_context, "coach_context", "external_references") if coach_context else None,
        _nested_get(current_file, "external_references"),
        _nested_get(current_file, "coach_context", "external_references"),
    )
    background_reference_summary = _first_str(
        _nested_get(coach_context, "background_reference_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "background_reference_summary") if coach_context else None,
        _nested_get(current_file, "background_reference_summary"),
        _nested_get(current_file, "coach_context", "background_reference_summary"),
    )
    requested_resource_ids = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "requested_resource_ids") if coach_context else None,
            _nested_get(coach_context, "coach_context", "requested_resource_ids")
            if coach_context
            else None,
            _nested_get(current_file, "requested_resource_ids"),
            _nested_get(current_file, "coach_context", "requested_resource_ids"),
        )
    )
    resource_fragments = _first_value(
        _nested_get(coach_context, "resource_fragments") if coach_context else None,
        _nested_get(coach_context, "coach_context", "resource_fragments") if coach_context else None,
        _nested_get(current_file, "resource_fragments"),
        _nested_get(current_file, "coach_context", "resource_fragments"),
    )
    current_resource_grounding = bool(
        requested_resource_ids or (isinstance(resource_fragments, list) and resource_fragments)
    )
    teaching_decision = _first_value(
        _nested_get(coach_context, "teaching_decision") if coach_context else None,
        _nested_get(coach_context, "coach_context", "teaching_decision") if coach_context else None,
        _nested_get(current_file, "teaching_decision"),
        _nested_get(current_file, "coach_context", "teaching_decision"),
    )
    learner_state = _first_value(
        _nested_get(coach_context, "learner_state") if coach_context else None,
        _nested_get(coach_context, "coach_context", "learner_state") if coach_context else None,
        _nested_get(current_file, "learner_state"),
        _nested_get(current_file, "coach_context", "learner_state"),
    )
    tone_decision = _first_value(
        _nested_get(coach_context, "tone_decision") if coach_context else None,
        _nested_get(coach_context, "coach_context", "tone_decision") if coach_context else None,
        _nested_get(current_file, "tone_decision"),
        _nested_get(current_file, "coach_context", "tone_decision"),
    )
    implementation_guide = _first_value(
        _nested_get(coach_context, "implementation_guide") if coach_context else None,
        _nested_get(coach_context, "coach_context", "implementation_guide") if coach_context else None,
        _nested_get(current_file, "implementation_guide"),
        _nested_get(current_file, "coach_context", "implementation_guide"),
    )
    project_ideas = _first_value(
        _nested_get(coach_context, "project_ideas") if coach_context else None,
        _nested_get(coach_context, "coach_context", "project_ideas") if coach_context else None,
        _nested_get(current_file, "project_ideas"),
        _nested_get(current_file, "coach_context", "project_ideas"),
    )
    adaptation_guide = _first_value(
        _nested_get(coach_context, "project_adaptation_guide") if coach_context else None,
        _nested_get(coach_context, "adaptation_guide") if coach_context else None,
        _nested_get(coach_context, "coach_context", "project_adaptation_guide") if coach_context else None,
        _nested_get(current_file, "project_adaptation_guide"),
        _nested_get(current_file, "adaptation_guide"),
        _nested_get(current_file, "coach_context", "project_adaptation_guide"),
    )
    principle_notes = _first_value(
        _nested_get(coach_context, "principle_notes") if coach_context else None,
        _nested_get(coach_context, "principle_note") if coach_context else None,
        _nested_get(coach_context, "coach_context", "principle_notes") if coach_context else None,
        _nested_get(current_file, "principle_notes"),
        _nested_get(current_file, "principle_note"),
        _nested_get(current_file, "coach_context", "principle_notes"),
    )
    selected_teaching_asset_ids = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "selected_teaching_asset_ids") if coach_context else None,
            _nested_get(coach_context, "teaching_asset_ids") if coach_context else None,
            _nested_get(coach_context, "coach_context", "selected_teaching_asset_ids") if coach_context else None,
            _nested_get(current_file, "selected_teaching_asset_ids"),
            _nested_get(current_file, "coach_context", "selected_teaching_asset_ids"),
        )
    )
    teaching_asset_summary = _first_str(
        _nested_get(coach_context, "teaching_asset_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "teaching_asset_summary") if coach_context else None,
        _nested_get(current_file, "teaching_asset_summary"),
        _nested_get(current_file, "coach_context", "teaching_asset_summary"),
    )
    recalled_memory_summary = _first_str(
        _nested_get(coach_context, "recalled_memory_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "recalled_memory_summary") if coach_context else None,
        _nested_get(current_file, "recalled_memory_summary"),
        _nested_get(current_file, "coach_context", "recalled_memory_summary"),
    )
    failing_checks = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "failing_checks") if coach_context else None,
            _nested_get(coach_context, "coach_context", "failing_checks") if coach_context else None,
            _nested_get(current_file, "failing_checks"),
            _nested_get(current_file, "coach_context", "failing_checks"),
        )
    )
    project_entry_points = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "project_entry_points") if coach_context else None,
            _nested_get(coach_context, "coach_context", "project_entry_points") if coach_context else None,
            _nested_get(current_file, "project_entry_points"),
            _nested_get(current_file, "coach_context", "project_entry_points"),
        )
    )
    project_summary = _first_str(
        _nested_get(coach_context, "project_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "project_summary") if coach_context else None,
        _nested_get(current_file, "project_summary"),
        _nested_get(current_file, "coach_context", "project_summary"),
    )
    function_guidance_starter = _first_value(
        _nested_get(coach_context, "function_guidance_starter") if coach_context else None,
        _nested_get(coach_context, "coach_context", "function_guidance_starter") if coach_context else None,
        _nested_get(current_file, "function_guidance_starter"),
        _nested_get(current_file, "coach_context", "function_guidance_starter"),
    )
    review_queue_summary = _first_str(
        _nested_get(coach_context, "review_queue_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "review_queue_summary") if coach_context else None,
        _nested_get(current_file, "review_queue_summary"),
        _nested_get(current_file, "coach_context", "review_queue_summary"),
    )
    next_review_due = _first_str(
        _nested_get(coach_context, "next_review_due") if coach_context else None,
        _nested_get(coach_context, "coach_context", "next_review_due") if coach_context else None,
        _nested_get(current_file, "next_review_due"),
        _nested_get(current_file, "coach_context", "next_review_due"),
    )
    pace_signal = _first_str(
        _nested_get(coach_context, "pace_signal") if coach_context else None,
        _nested_get(coach_context, "coach_context", "pace_signal") if coach_context else None,
        _nested_get(coach_context, "memory", "pace_signal") if coach_context else None,
        _nested_get(current_file, "pace_signal"),
        _nested_get(current_file, "coach_context", "pace_signal"),
        _nested_get(current_file, "memory", "pace_signal"),
    )
    relationship_stage = _first_str(
        _nested_get(coach_context, "relationship_stage") if coach_context else None,
        _nested_get(coach_context, "coach_context", "relationship_stage") if coach_context else None,
        _nested_get(current_file, "relationship_stage"),
        _nested_get(current_file, "coach_context", "relationship_stage"),
    )
    first_turn_priority = _first_str(
        _nested_get(coach_context, "first_turn_priority") if coach_context else None,
        _nested_get(coach_context, "coach_context", "first_turn_priority") if coach_context else None,
        _nested_get(current_file, "first_turn_priority"),
        _nested_get(current_file, "coach_context", "first_turn_priority"),
    )
    learning_outcomes = _first_value(
        _nested_get(coach_context, "learning_outcomes") if coach_context else None,
        _nested_get(coach_context, "memory", "learning_outcomes") if coach_context else None,
        _nested_get(coach_context, "coach_context", "learning_outcomes") if coach_context else None,
        _nested_get(current_file, "learning_outcomes"),
        _nested_get(current_file, "coach_context", "learning_outcomes"),
        _nested_get(current_file, "memory", "learning_outcomes"),
    )
    recent_teaching_signals = _coerce_str_list(
        _first_value(
            _nested_get(coach_context, "recent_teaching_signals") if coach_context else None,
            _nested_get(coach_context, "coach_context", "recent_teaching_signals") if coach_context else None,
            _nested_get(current_file, "recent_teaching_signals"),
            _nested_get(current_file, "coach_context", "recent_teaching_signals"),
        )
    )
    continuity_summary = _first_str(
        _nested_get(coach_context, "continuity_summary") if coach_context else None,
        _nested_get(coach_context, "coach_context", "continuity_summary") if coach_context else None,
        _nested_get(current_file, "continuity_summary"),
        _nested_get(current_file, "coach_context", "continuity_summary"),
    )
    history_mode = _first_str(
        _nested_get(coach_context, "history_mode") if coach_context else None,
        _nested_get(coach_context, "coach_context", "history_mode") if coach_context else None,
        _nested_get(current_file, "history_mode"),
        _nested_get(current_file, "coach_context", "history_mode"),
    )
    active_view_value = _first_str(
        _nested_get(coach_context, "active_view") if coach_context else None,
        _nested_get(coach_context, "coach_context", "active_view") if coach_context else None,
        _nested_get(current_file, "active_view"),
        _nested_get(current_file, "coach_context", "active_view"),
    )
    active_view = active_view_value.lower() if active_view_value else None

    diagnostics = current_file.get("diagnostics") if current_file else None
    diagnostics_count = len(diagnostics) if isinstance(diagnostics, list) else 0
    return {
        "scenario": scenario,
        "active_view": active_view,
        "learner_signal": learner_signal,
        "execution_ready": _has_execution_ready_next_step_request(message, current_file),
        "current_focus": current_focus,
        "recent_wins": recent_wins,
        "weak_spots": weak_spots,
        "due_reviews": due_reviews,
        "requested_resources": requested_resources,
        "requested_resource_ids": requested_resource_ids,
        "resource_fragments": resource_fragments if isinstance(resource_fragments, list) else [],
        "resource_composer_intent": resource_composer_intent,
        "requested_resource_summary": requested_resource_summary,
        "resource_sequence_summary": resource_sequence_summary,
        "resource_sequence_guidance": resource_sequence_guidance,
        "resource_question_facets": resource_question_facets,
        "auto_resource_lookup": auto_resource_lookup,
        "missing_resource_ids": missing_resource_ids,
        "review_rhythm": review_rhythm,
        "memory_evidence": memory_evidence,
        "teaching_observations": teaching_observations,
        "teaching_assets": teaching_assets if isinstance(teaching_assets, list) else [],
        "recalled_coaching_memories": recalled_coaching_memories
        if isinstance(recalled_coaching_memories, list)
        else [],
        "teaching_knowledge_catalog": teaching_knowledge_catalog
        if isinstance(teaching_knowledge_catalog, dict)
        else {},
        "coaching_adaptation": coaching_adaptation if isinstance(coaching_adaptation, dict) else None,
        "summary": summary,
        "next_step_hint": next_step_hint,
        "thread_summary": thread_summary,
        "thread_next_step": thread_next_step,
        "resume_hint": resume_hint,
        "decision": decision,
        "blocker": blocker,
        "teaching_note": teaching_note,
        "confidence": confidence,
        "evidence": evidence,
        "encouragement": encouragement,
        "active_thread": active_thread,
        "coach_defaults": coach_defaults,
        "teaching_decision": teaching_decision if isinstance(teaching_decision, dict) else None,
        "learner_state": learner_state if isinstance(learner_state, dict) else None,
        "tone_decision": tone_decision if isinstance(tone_decision, dict) else None,
        "implementation_guide": implementation_guide if isinstance(implementation_guide, dict) else None,
        "project_ideas": project_ideas if isinstance(project_ideas, list) else [],
        "adaptation_guide": adaptation_guide if isinstance(adaptation_guide, dict) else None,
        "principle_notes": principle_notes if isinstance(principle_notes, dict) else None,
        "exercise_prompt": exercise_prompt if isinstance(exercise_prompt, dict) else None,
        "selected_teaching_asset_ids": selected_teaching_asset_ids,
        "teaching_asset_summary": teaching_asset_summary,
        "recalled_memory_summary": recalled_memory_summary,
        "failing_checks": failing_checks,
        "project_entry_points": project_entry_points,
        "project_summary": project_summary,
        "function_guidance_starter": function_guidance_starter
        if isinstance(function_guidance_starter, dict)
        else None,
        "review_queue_summary": review_queue_summary,
        "next_review_due": next_review_due,
        "pace_signal": pace_signal,
        "relationship_stage": relationship_stage,
        "first_turn_priority": first_turn_priority,
        "history_mode": history_mode,
        "review_artifact": (
            coach_context.get("review_artifact")
            if isinstance(coach_context, dict)
            and isinstance(coach_context.get("review_artifact"), dict)
            else None
        ),
        "learning_outcomes": learning_outcomes if isinstance(learning_outcomes, list) else [],
        "recent_teaching_signals": recent_teaching_signals,
        "continuity_summary": continuity_summary,
        "project_sources": project_sources if isinstance(project_sources, list) else [],
        "external_references": external_references if isinstance(external_references, list) else [],
        "background_references": background_references if isinstance(background_references, list) else [],
        "recent_background_findings": recent_background_findings
        if isinstance(recent_background_findings, list)
        else [],
        "background_reference_summary": background_reference_summary,
        "current_resource_grounding": current_resource_grounding,
        "diagnostics_count": diagnostics_count,
        "selection_range": current_file.get("selection_range") if current_file else None,
        "selection_text": current_file.get("selection_text") if current_file else None,
        "content_excerpt": current_file.get("content_excerpt") if current_file else None,
        "file_path": current_file.get("path") if current_file else None,
        "language_id": current_file.get("language_id") if current_file else None,
        "plan_runtime_recovery": (
            coach_context.get("plan_runtime_recovery")
            if isinstance(coach_context, dict)
            else None
        ),
        "first_look_recommended_next": first_look_recommended_next_from_context(
            coach_context if isinstance(coach_context, dict) else None
        ),
        "workspace_understanding": (
            coach_context.get("workspace_understanding")
            if isinstance(coach_context, dict)
            else None
        ),
        "active_task": _first_str(
            _nested_get(coach_context, "active_task") if coach_context else None,
            _nested_get(coach_context, "coach_context", "active_task") if coach_context else None,
        ),
    }


#: How many project file names the per-turn context lists before it says "and N more".
PROJECT_FILES_SHOWN_LIMIT = 60


def _snapshot_entry_is_current_file(entry_path: str, current_path: str, root_uri: object) -> bool:
    """Whether a snapshot entry (relative to the workspace root) is the open file.

    The host sends the open file as an absolute path and the snapshot entries relative to the
    workspace root (`root_uri`), so the entry is resolved against that root and compared exactly; a
    bare suffix match would take `pkg/app.py` for `app.py`.
    """
    if not current_path or not entry_path:
        return False
    from urllib.parse import unquote, urlsplit

    raw_entry = entry_path.replace("\\", "/")
    normalized_current = current_path.replace("\\", "/")
    if "://" in normalized_current:
        normalized_current = unquote(urlsplit(normalized_current).path or "")
    if raw_entry == normalized_current:
        return True
    if raw_entry.startswith("/"):
        return False
    entry = raw_entry.removeprefix("./")
    raw_root = str(root_uri or "").strip()
    if not raw_root:
        return False
    if "://" in raw_root:
        parsed = urlsplit(raw_root)
        root = unquote(parsed.path or "")
    else:
        root = raw_root
    root = root.replace("\\", "/").rstrip("/")
    if not root:
        return False
    return f"{root}/{entry}" == normalized_current


def _build_project_files_block(
    coach_context: dict[str, Any] | None,
    current_file: dict[str, object] | None = None,
) -> str:
    """Names, never contents, of the project files the host handed over for this turn.

    The host sends the list on every turn; it used to reach only the `project_read` tool, so the
    model could not know which files exist and every project question began with `list`, then a
    read, then the answer. With the names in front of it a read is needed only for a file it
    actually wants to see. The open file is marked as already in the prompt: the model kept reading
    it again before answering (measured with a real model, 2026-11-28).
    """
    context = coach_context if isinstance(coach_context, dict) else {}
    snapshot = context.get("workspace_file_snapshot")
    if not isinstance(snapshot, dict):
        return ""
    files = snapshot.get("files")
    if not isinstance(files, list):
        return ""
    current_path = str((current_file or {}).get("path") or "").strip().replace("\\", "/")
    names: list[str] = []
    total = 0
    for item in files:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        total += 1
        if len(names) >= PROJECT_FILES_SHOWN_LIMIT:
            continue
        in_prompt = _snapshot_entry_is_current_file(path, current_path, snapshot.get("root_uri"))
        names.append(
            f"{path} — its content (the lines shown above) and its diagnostics are already in your context; "
            "read it again only for lines outside that window"
            if in_prompt
            else path
        )
    if not names:
        return ""
    more = (
        f"\n- … and {total - len(names)} more (`project_read` with action `list` shows them all)"
        if total > len(names)
        else ""
    )
    return (
        "Project files (names only; this list is already in front of you, so do not call `project_read` "
        "with action `list` again — read a file only when you need its content and it is not already in "
        "your context):\n"
        + "\n".join(f"- {name}" for name in names)
        + more
    )


def _resolve_runtime_soul_and_cognition(
    ctx: dict[str, Any],
    *,
    soul_markdown: str | None = None,
    library_root: str | Path | None = None,
) -> tuple[str | None, str | Path | None, dict[str, Any]]:
    """Read SOUL.md + Tier 2 user cognition safely from `ctx['__runtime__']` without mutating `ctx`."""
    resolved_soul = soul_markdown or (
        str(ctx.get("soul_markdown") or "").strip() or None
    )
    resolved_library_root = library_root or ctx.get("library_root") or ctx.get("sandbox_root")
    hydrated_ctx = dict(ctx)
    runtime_obj = ctx.get("__runtime__")
    if runtime_obj is None:
        return resolved_soul, resolved_library_root, hydrated_ctx

    workspace_id = str(ctx.get("workspace_id") or "").strip() or None
    memory_svc = getattr(runtime_obj, "memory_service", None)
    identity_svc = getattr(runtime_obj, "identity_service", None) or getattr(
        memory_svc, "identity_service", None
    )

    if resolved_soul is None:
        # Prefer read-only check on resolved Identity/SOUL.md first, then get_soul(workspace_id).
        if identity_svc is not None:
            resolver = getattr(identity_svc, "resolve_identity_dir", None)
            if callable(resolver):
                try:
                    identity_dir = resolver(workspace_id)
                    if isinstance(identity_dir, (str, Path)):
                        soul_path = Path(identity_dir) / "SOUL.md"
                        if soul_path.is_file():
                            text = soul_path.read_text(encoding="utf-8", errors="replace").strip()
                            if text:
                                resolved_soul = text
                except Exception:
                    pass
        if resolved_soul is None and memory_svc is not None:
            get_soul_fn = getattr(memory_svc, "get_soul", None)
            if callable(get_soul_fn):
                try:
                    candidate_soul = get_soul_fn(workspace_id)
                    if isinstance(candidate_soul, str) and candidate_soul.strip():
                        resolved_soul = candidate_soul.strip()
                except Exception:
                    pass

    if memory_svc is not None:
        if (
            hydrated_ctx.get("global_user_profile") is None
            and hydrated_ctx.get("globalUserProfile") is None
        ):
            gp_fn = getattr(memory_svc, "global_user_profile", None)
            if callable(gp_fn):
                try:
                    gp = gp_fn()
                    if gp is not None and (
                        isinstance(gp, dict)
                        or hasattr(gp, "model_fields")
                        or isinstance(getattr(gp, "long_term_goals", None), list)
                        or isinstance(getattr(gp, "learner_instructions", None), str)
                        or isinstance(getattr(gp, "long_term_goal", None), str)
                    ):
                        hydrated_ctx["global_user_profile"] = gp
                except Exception:
                    pass
        if (
            hydrated_ctx.get("user_relationship_maturity") is None
            and hydrated_ctx.get("userRelationshipMaturity") is None
        ):
            rm_fn = getattr(memory_svc, "user_relationship_maturity", None)
            if callable(rm_fn):
                try:
                    rm = rm_fn()
                    if rm is not None and (
                        isinstance(rm, (str, dict))
                        or isinstance(getattr(rm, "tier", None), str)
                    ):
                        hydrated_ctx["user_relationship_maturity"] = rm
                except Exception:
                    pass
        if (
            hydrated_ctx.get("confirmed_habits") is None
            and hydrated_ctx.get("confirmedHabits") is None
            and hydrated_ctx.get("teaching_insights") is None
            and hydrated_ctx.get("teachingInsights") is None
            and hydrated_ctx.get("confirmed_cognition_items") is None
        ):
            list_fn = getattr(memory_svc, "list_personal_memories", None)
            if callable(list_fn):
                try:
                    items = list_fn(status="active", limit=24)
                    if isinstance(items, list):
                        stable_items = [
                            entry
                            for entry in items
                            if str(getattr(entry, "kind", "") or (entry.get("kind") if isinstance(entry, dict) else "")).strip()
                            in {"cognitive_habit", "teaching_insight"}
                            and (
                                str(getattr(entry, "provenance", "") or (entry.get("provenance") if isinstance(entry, dict) else "")).strip()
                                in {"explicit_user", "verified_outcome"}
                                or float(getattr(entry, "confidence", 0.0) if not isinstance(entry, dict) else entry.get("confidence", 0.0) or 0.0)
                                >= 0.7
                            )
                        ]
                        if stable_items:
                            hydrated_ctx["confirmed_habits"] = stable_items
                except Exception:
                    pass

    return resolved_soul, resolved_library_root, hydrated_ctx


def build_coaching_system_prompt(
    profile: UserProfile,
    response_language: str | None = None,
    answer_mode: str | None = None,
    message: str | None = None,
    current_file: dict[str, object] | None = None,
    coach_context: dict[str, Any] | None = None,
    *,
    agent_loop_enabled: bool = False,
    omit_active_thread_block: bool = False,
    soul_markdown: str | None = None,
    library_root: str | Path | None = None,
) -> str:
    """Build the KV-cache-invariant system prompt (Tier 1 static prefix + Tier 2 stable cognition)."""
    _ = (current_file, omit_active_thread_block)
    if coach_context is not None and _resource_composer_mode(coach_context) == "analyze":
        return _library_analysis_system_prompt(profile, coach_context, response_language, message)

    ctx = coach_context if isinstance(coach_context, dict) else {}
    resolved_soul, resolved_library_root, hydrated_ctx = _resolve_runtime_soul_and_cognition(
        ctx,
        soul_markdown=soul_markdown,
        library_root=library_root,
    )

    minimal_context = ctx.get("context_tier") == "minimal"
    use_minimal_template = minimal_context and not (
        ctx.get("goal_mode") is True
        or ctx.get("completed_training_return_feedback") is True
    )
    # Tier 1: Byte-0 session/turn/profile-invariant static prefix.
    tier1 = build_static_coaching_prefix(
        profile,
        response_language,
        answer_mode,
        minimal_context=minimal_context,
        use_minimal_template=use_minimal_template,
        agent_loop_enabled=agent_loop_enabled,
        soul_markdown=resolved_soul,
        library_root=resolved_library_root,
    )
    # Tier 2: Stable user cognition layer (GlobalUserProfile, learner_instructions,
    # confirmed cognitive habits / teaching insights, relationship maturity).
    tier2 = build_stable_cognition_layer(
        profile,
        answer_mode=answer_mode,
        coach_context=hydrated_ctx,
        minimal_context=minimal_context,
        use_minimal_template=use_minimal_template,
    )
    return f"{tier1}\n\n{tier2}" if tier2 else tier1


def _tier2_dedupe_sets(coach_context: dict[str, Any] | None) -> tuple[set[str], set[str]]:
    seen_ids: set[str] = set()
    seen_texts: set[str] = set()
    if not isinstance(coach_context, dict):
        return seen_ids, seen_texts
    _, _, hydrated = _resolve_runtime_soul_and_cognition(coach_context)
    sources: list[Any] = [
        hydrated.get("confirmed_habits"),
        hydrated.get("confirmedHabits"),
        hydrated.get("teaching_insights"),
        hydrated.get("teachingInsights"),
        hydrated.get("confirmed_cognition_items"),
    ]
    for raw_list in sources:
        if not isinstance(raw_list, list):
            continue
        for entry in raw_list:
            if isinstance(entry, dict):
                eid = str(entry.get("id") or "").strip()
                title = _compact_text(entry.get("title"), 80) or ""
                body = _compact_text(entry.get("content") or entry.get("summary"), 180) or ""
            else:
                raw_id = getattr(entry, "id", "")
                eid = raw_id.strip() if isinstance(raw_id, str) else ""
                title = _compact_text(getattr(entry, "title", None), 80) or ""
                body = _compact_text(
                    getattr(entry, "content", None) or getattr(entry, "summary", None), 180
                ) or ""
            if eid:
                seen_ids.add(eid)
            text = f"{title}: {body}" if (title and body and title not in body) else (body or title)
            if text:
                seen_texts.add(text.casefold())
    return seen_ids, seen_texts


def _format_personal_memory_items_block(
    coach_context: dict[str, Any] | None,
    coaching_context: dict[str, Any],
) -> str:
    """Format FTS5-recalled PersonalMemoryItems for Tier 3 (never duplicated from Tier 1/2)."""
    raw_items: list[Any] = []
    for source in (
        coach_context.get("personal_memory_items") if isinstance(coach_context, dict) else None,
        coach_context.get("recalled_personal_memories") if isinstance(coach_context, dict) else None,
        coaching_context.get("recalled_coaching_memories"),
    ):
        if isinstance(source, list):
            raw_items.extend(source)
    seen_ids, seen = _tier2_dedupe_sets(coach_context)
    lines: list[str] = []
    for entry in raw_items:
        item = entry
        if isinstance(entry, dict) and "item" in entry and "content" not in entry:
            item = entry.get("item")
        elif not isinstance(entry, dict) and hasattr(entry, "item") and not hasattr(entry, "content"):
            item = getattr(entry, "item", None)
        if item is None:
            continue
        if isinstance(item, dict):
            item_id = str(item.get("id") or "").strip()
            kind = _compact_text(item.get("kind") or item.get("category"), 32) or "memory"
            title = _compact_text(item.get("title"), 80) or ""
            body = _compact_text(
                item.get("content") or item.get("summary") or item.get("evidence_summary"),
                180,
            ) or ""
        else:
            raw_id = getattr(item, "id", "")
            item_id = raw_id.strip() if isinstance(raw_id, str) else ""
            kind = _compact_text(getattr(item, "kind", None), 32) or "memory"
            title = _compact_text(getattr(item, "title", None), 80) or ""
            body = _compact_text(
                getattr(item, "content", None) or getattr(item, "evidence_summary", None),
                180,
            ) or ""
        if item_id and item_id in seen_ids:
            continue
        text = f"{title}: {body}" if (title and body and title not in body) else (body or title)
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        if item_id:
            seen_ids.add(item_id)
        seen.add(key)
        lines.append(f"- [{kind}] {text}")
        if len(lines) >= 6:
            break
    if not lines:
        return ""
    return (
        "Relevant personal memory (use naturally only when helpful to this turn; "
        "do not announce or brag about remembering):\n" + "\n".join(lines)
    )


def _format_topic_thread_state_block(
    coach_context: dict[str, Any] | None,
    coaching_context: dict[str, Any],
) -> str:
    """Format current topic/active thread once cleanly for Tier 3."""
    topic_state = (
        (coach_context.get("topic_thread_state") or coach_context.get("topicThreadState"))
        if isinstance(coach_context, dict)
        else None
    )
    if isinstance(topic_state, str) and topic_state.strip():
        state_label = topic_state.strip().lower()
        active_thread = _build_active_thread_block(coaching_context)
        if state_label == "fresh_topic":
            return (
                f"Topic continuity: fresh topic.\n{active_thread}"
                if active_thread
                else "Topic continuity: fresh topic."
            )
        if active_thread:
            return f"Topic continuity ({state_label}) — active thread:\n{active_thread}"
        return f"Topic continuity: {state_label}."
    if topic_state is not None and not isinstance(topic_state, dict):
        parts = []
        topic = _compact_text(getattr(topic_state, "topic", None) or getattr(topic_state, "focus_area", None), 100)
        last_focus = _compact_text(getattr(topic_state, "last_focus", None) or getattr(topic_state, "summary", None), 180)
        if topic:
            parts.append(f"- Topic: {topic}")
        if last_focus:
            parts.append(f"- Focus: {last_focus}")
        if parts:
            return "Active topic thread:\n" + "\n".join(parts)
    if isinstance(topic_state, dict) and topic_state:
        parts: list[str] = []
        topic = _compact_text(topic_state.get("topic") or topic_state.get("focus_area"), 100)
        last_focus = _compact_text(
            topic_state.get("last_focus") or topic_state.get("lastFocus") or topic_state.get("summary"), 180
        )
        open_q = _compact_text(topic_state.get("open_question") or topic_state.get("blocker"), 140)
        next_s = _compact_text(topic_state.get("next_step"), 140)
        if topic:
            parts.append(f"- Topic: {topic}")
        if last_focus:
            parts.append(f"- Focus: {last_focus}")
        if open_q:
            parts.append(f"- Open gap: {open_q}")
        if next_s:
            parts.append(f"- Current next move: {next_s}")
        if parts:
            return "Active topic thread:\n" + "\n".join(parts)
    active_thread = _build_active_thread_block(coaching_context)
    return f"Active thread to resume:\n{active_thread}" if active_thread else ""


def build_turn_dynamic_tail(
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    agent_loop_enabled: bool = False,
) -> str:
    """Tier 3: per-turn dynamic tail appended ONLY to the latest user message."""
    ctx = coach_context if isinstance(coach_context, dict) else {}
    raw_answer_policy = answer_mode or getattr(profile, "answer_policy", "guided")
    minimal_context = ctx.get("context_tier") == "minimal"
    coaching_context = _prioritize_current_request_context(
        extract_coaching_context(message, current_file, coach_context)
    )
    coaching_context = _filter_function_guidance_entry_points(
        coaching_context,
        str(coaching_context.get("scenario") or ""),
    )

    runtime_context_blocks: list[str] = []

    memory_block = _format_personal_memory_items_block(ctx, coaching_context)
    if memory_block:
        runtime_context_blocks.append(memory_block)

    if not minimal_context:
        topic_block = _format_topic_thread_state_block(ctx, coaching_context)
        if topic_block:
            runtime_context_blocks.append(topic_block)

    learner_context_block = _build_learner_context_block(coaching_context)
    if learner_context_block:
        runtime_context_blocks.append(f"Workspace & learning snapshot:\n{learner_context_block}")

    resource_sequence_block = _build_resource_sequence_block(coaching_context)
    if resource_sequence_block:
        runtime_context_blocks.append(f"Prepared library sequence:\n{resource_sequence_block}")

    if not current_file:
        starter_block = _build_function_guidance_starter_block(coaching_context)
        if starter_block:
            runtime_context_blocks.append(f"Trainer sandbox starter:\n{starter_block}")

    raw_coach_defaults = coaching_context.get("coach_defaults")
    coach_defaults = raw_coach_defaults if isinstance(raw_coach_defaults, dict) else {}
    raw_toggles = coach_defaults.get("workspace_memory_toggles")
    workspace_memory_toggles = raw_toggles if isinstance(raw_toggles, dict) else {}

    if current_file:
        file_content = current_file.get("content_excerpt") or current_file.get("content", "")
        file_span = current_file.get("content_line_span")
        file_strategy = current_file.get("content_strategy")
        file_block = (
            f"Current file: `{current_file.get('path', 'unknown')}` "
            f"({current_file.get('language_id', 'unknown')})"
        )
        if file_span:
            file_block += f"\nContext window: lines {file_span}"
        if file_strategy:
            file_block += f"\nContext strategy: {file_strategy}"
        file_block += f"\n```{current_file.get('language_id', '')}\n{file_content}\n```\n---"
        file_context_parts = [file_block]

        selection_text = current_file.get("selection_text")
        selection_range = current_file.get("selection_range")
        if selection_text:
            file_context_parts.append(
                f"\nSelected range: {selection_range or 'unspecified'}\n```\n{selection_text}\n```"
            )

        include_patterns = bool(workspace_memory_toggles.get("patterns", True))
        include_resources = bool(workspace_memory_toggles.get("resources", False))
        diagnostics = current_file.get("diagnostics")
        if include_patterns and isinstance(diagnostics, list) and diagnostics:
            file_context_parts.append(
                "\nRecent diagnostics:\n" + "\n".join(f"- {item}" for item in diagnostics)
            )
        recent_edited = current_file.get("recent_edited_files")
        if include_patterns and isinstance(recent_edited, list) and recent_edited:
            file_context_parts.append(
                "\nRecently edited files:\n" + "\n".join(f"- {item}" for item in recent_edited[:5])
            )
        recent_files = current_file.get("recent_files")
        if include_patterns and isinstance(recent_files, list) and recent_files:
            file_context_parts.append(
                "\nRecently opened files:\n" + "\n".join(f"- {item}" for item in recent_files[:5])
            )
        related_files = current_file.get("related_files")
        if include_resources and isinstance(related_files, list) and related_files:
            related_lines = [
                f"- {item.get('path', 'unknown')} ({item.get('reason', 'related')})"
                + (f" lines {item['line_span']}" if item.get("line_span") else "")
                for item in related_files[:4]
                if isinstance(item, dict)
            ]
            if related_lines:
                file_context_parts.append("\nRelated files:\n" + "\n".join(related_lines))
        runtime_context_blocks.append("".join(file_context_parts))

    project_files_block = _build_project_files_block(coach_context, current_file)
    if project_files_block:
        runtime_context_blocks.append(project_files_block)

    # Deterministic turn_decision boundary flags & task gates
    if ctx.get("closed_book_assessment") is True:
        runtime_context_blocks.append(
            "## Closed-Book Assessment — withhold spoilers\n"
            "The learner is in an active closed-book recall or self-test turn.\n"
            "- Do NOT reveal the complete solution, exact answer key, or fixed implementation of the tested target.\n"
            "- Ask focused recall, output-prediction, or reasoning questions and judge their attempt honestly.\n"
            "- If the learner explicitly asks to see the answer, stop withholding and explain thoroughly."
        )
    elif ctx.get("assessment_revealed_answer") is True:
        runtime_context_blocks.append(
            "## Assessment Exited — Answer Revealed\n"
            "The learner requested the answer during closed-book assessment. End the closed-book test cleanly "
            "and provide the full explanation, derivation, or solution."
        )

    if ctx.get("completed_training_return_feedback") is True:
        runtime_context_blocks.append(
            "Current returned training artifact: Trainer has verified the unchanged current file against server-controlled "
            "evidence for this card. Evaluate the reflection and evidence scope without demanding pasted logs or inventing "
            "unrecorded test counts or plan adoption."
        )

    if ctx.get("goal_mode") is True:
        runtime_context_blocks.append(
            "## Goal Mode — the learner does the work\n"
            "- In the opening turn, restate the target capability briefly and give ONE tiny concrete step or observation.\n"
            "- Wait for their attempt, judge honestly, and never declare the goal complete or accept a self-claim without explanation + variation."
        )

    resource_boundary = _build_resource_composer_boundary(coaching_context)
    if resource_boundary:
        runtime_context_blocks.append(f"## Resource Task Boundary\n{resource_boundary}")

    if not minimal_context:
        if ctx.get("formal_plan_mutation") is True:
            runtime_context_blocks.append(
                "## Formal Plan Turn\n"
                "Explicit request to create or revise the formal learning plan: confirm any missing goal/time/scope first, "
                "fetch external materials only when needed, then commit via `learning_action(action='save_formal_plan', ...)`."
            )
        else:
            recovery = ctx.get("plan_runtime_recovery")
            if isinstance(recovery, dict) and recovery.get("recovered") is True:
                lines = [
                    "## Recovered Plan Runtime",
                    "Resume the recovered current step. Do not call `learning_action(action='save_formal_plan')`.",
                ]
                for key, label in (
                    ("action", "Recovered action"),
                    ("current_step", "Recovered step"),
                    ("blocked_reason", "Recovered blocker"),
                    ("why_now", "Why now"),
                ):
                    val = str(recovery.get(key) or "").strip()
                    if val:
                        lines.append(f"- {label}: {val}")
                runtime_context_blocks.append("\n".join(lines))
        honesty_block = _growth_loop_honesty_block(ctx)
        if honesty_block:
            runtime_context_blocks.append(honesty_block.strip())

    recall = coaching_context.get("review_artifact")
    if isinstance(recall, dict):
        runtime_context_blocks.append(
            "## Current Recall Review\n"
            "Evaluate this recall's own prompt and answer directly without requiring coding checks or inventing test counts.\n"
            f"Prompt: {_compact_text(recall.get('summary'), 600)}\n"
            f"Recall rule: {_compact_text(recall.get('guardrail'), 240)}\n"
            f"Recorded answer: {_compact_text(recall.get('verified_result'), 1000)}"
        )

    raw_diag_hint = ctx.get("diagnostic_weakness_hint")
    if (
        isinstance(raw_diag_hint, dict)
        and str(raw_diag_hint.get("concept") or "").strip()
        and raw_answer_policy != "direct"
    ):
        hint_concept = _compact_text(raw_diag_hint.get("concept"), 80)
        hint_diag = _compact_text(raw_diag_hint.get("diagnostic"), 140)
        runtime_context_blocks.append(
            f"Live IDE diagnostic ({hint_diag}) overlaps previously noted gap `{hint_concept}`; "
            "connect calmly only if helpful for the current question."
        )

    raw_briefs = ctx.get("prepared_briefs")
    if raw_briefs is None and isinstance(ctx.get("coach_context"), dict):
        raw_briefs = ctx["coach_context"].get("prepared_briefs")
    if isinstance(raw_briefs, list) and raw_briefs:
        brief_lines = [
            f"- {_compact_text(b.get('title') or b.get('goal'), 80)}"
            for b in raw_briefs[:3]
            if isinstance(b, dict) and _compact_text(b.get("title") or b.get("goal"), 80)
        ]
        if brief_lines:
            runtime_context_blocks.append("## Prepared Lesson Briefs\n" + "\n".join(brief_lines))

    if agent_loop_enabled:
        lane_suffix = _agent_loop_lane_skill_suffix(message=message, coach_context=ctx).strip()
        if lane_suffix:
            runtime_context_blocks.append(lane_suffix)

    memory_scope = str(coach_defaults.get("memory_scope") or "").strip()
    working_set_mode = str(coach_defaults.get("working_set_mode") or "").strip()
    if memory_scope:
        runtime_context_blocks.append(f"Memory scope: {memory_scope}.")
    if working_set_mode:
        runtime_context_blocks.append(f"Working set mode: {working_set_mode}.")

    if _looks_like_first_turn(coaching_context) and not minimal_context:
        runtime_context_blocks.append(
            "First-turn rule: answer any clear question directly first; ask one short follow-up only if genuinely ambiguous."
        )

    if not runtime_context_blocks:
        return ""
    return (
        "## Runtime Context\n"
        "Use this only as background. The final user message is the learner's actual request: answer it first, "
        "and do not treat these notes as a second request.\n\n"
        + "\n\n".join(runtime_context_blocks)
    )


def _format_requested_resource(item: dict[str, str]) -> str:
    title = item.get("title", "resource")
    kind = item.get("kind", "resource")
    summary = item.get("summary", "")
    source = item.get("source", "")
    trust_score = item.get("trust_score", "")
    freshness = item.get("freshness", "")
    source_part = f" source={source}" if source else ""
    trust_part = f" trust={trust_score}" if trust_score else ""
    freshness_part = f" freshness={freshness}" if freshness else ""
    if summary:
        return f"{title} ({kind}): {summary}{source_part}{trust_part}{freshness_part}"
    return f"{title} ({kind}){source_part}{trust_part}{freshness_part}"


def _build_resource_sequence_block(context: dict[str, Any]) -> str:
    sequences = context.get("resource_sequence_guidance")
    if not isinstance(sequences, list) or not sequences:
        return ""
    lines = [
        "Restate every library step in order before you continue. Preserve the exact library step count unless you explicitly say you are extending it."
    ]
    for item in sequences[:2]:
        if not isinstance(item, dict):
            continue
        title = _compact_text(item.get("title"), 96) or "resource"
        source = _compact_text(item.get("source"), 96)
        step_count = int(item.get("step_count") or 0)
        header = f"- {title}"
        if step_count >= 2:
            header += f" ({step_count} steps)"
        if source:
            header += f" [{source}]"
        lines.append(header)
        raw_steps = item.get("steps")
        if isinstance(raw_steps, list):
            for step in raw_steps[:6]:
                if not isinstance(step, dict):
                    continue
                label = _compact_text(step.get("label"), 32)
                text = _compact_text(step.get("text"), 180)
                if not label or not text:
                    continue
                lines.append(f"  - {label}: {text}")
        boundary_sentinel = _compact_text(item.get("boundary_sentinel"), 120)
        if boundary_sentinel:
            lines.append(f"  - Boundary sentinel: {boundary_sentinel}")
    return "\n".join(lines)


def _build_function_guidance_starter_block(context: dict[str, Any]) -> str:
    starter = context.get("function_guidance_starter")
    if not isinstance(starter, dict):
        return ""
    call_site_path = _compact_text(starter.get("call_site_path"), 120)
    definition_path = _compact_text(starter.get("definition_path"), 120)
    boundary_note = _compact_text(starter.get("boundary_note"), 180)
    coach_instruction = _compact_text(starter.get("coach_instruction"), 180)
    suggested_sequence = _compact_list(starter.get("suggested_sequence"), 4)
    call_site_content = str(starter.get("call_site_content") or "").strip()
    definition_content = str(starter.get("definition_content") or "").strip()
    language_id = _compact_text(starter.get("language_id"), 24) or ""
    lines: list[str] = []
    if boundary_note:
        lines.append(boundary_note)
    if coach_instruction:
        lines.append(coach_instruction)
    if call_site_path:
        lines.append(f"Live call site: `{call_site_path}`")
    if definition_path:
        lines.append(f"Definition file: `{definition_path}`")
    if suggested_sequence:
        lines.append("Suggested reading order:")
        lines.extend(f"- {item}" for item in suggested_sequence)
    if call_site_content:
        lines.append(
            "\n# Live call site\n"
            f"Path: `{call_site_path or 'unknown'}`\n"
            f"```{language_id}\n{call_site_content}\n```"
        )
    if definition_content:
        lines.append(
            "\n# Definition\n"
            f"Path: `{definition_path or 'unknown'}`\n"
            f"```{language_id}\n{definition_content}\n```"
        )
    return "\n".join(lines)


def _append_bounded_coaching_history(
    messages: list[dict[str, Any]],
    history: list[dict[str, str]] | list[dict[str, Any]],
    *,
    history_limit: int,
    history_token_budget: int,
) -> None:
    # Pi-style transcript preservation: keep user/assistant text turns AND
    # atomically paired assistant(tool_calls) -> tool(tool_call_id) groups,
    # dropping only orphan tool entries or stale system messages.
    atomic_groups: list[list[dict[str, Any]]] = []
    idx = 0
    raw_items = list(history)
    while idx < len(raw_items):
        item = raw_items[idx]
        if not isinstance(item, dict):
            idx += 1
            continue
        role = str(item.get("role") or "").strip()
        content = str(item.get("content") or "").strip()
        raw_tool_calls = item.get("tool_calls")
        if role == "assistant" and isinstance(raw_tool_calls, list) and raw_tool_calls:
            call_ids = {
                str(tc.get("id") or "").strip()
                for tc in raw_tool_calls
                if isinstance(tc, dict) and str(tc.get("id") or "").strip()
            }
            paired_tools: list[dict[str, Any]] = []
            lookahead = idx + 1
            while lookahead < len(raw_items):
                nxt = raw_items[lookahead]
                if not isinstance(nxt, dict) or str(nxt.get("role") or "").strip() != "tool":
                    break
                tc_id = str(nxt.get("tool_call_id") or "").strip()
                if tc_id and tc_id in call_ids:
                    paired_tools.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc_id,
                            **({"name": str(nxt["name"])} if nxt.get("name") else {}),
                            "content": _truncate_coaching_history_content(
                                str(nxt.get("content") or ""), token_budget=600
                            ),
                        }
                    )
                lookahead += 1
            returned_ids = {t["tool_call_id"] for t in paired_tools}
            if call_ids and call_ids.issubset(returned_ids):
                assistant_entry: dict[str, Any] = {
                    "role": "assistant",
                    "content": content,
                    "tool_calls": raw_tool_calls,
                }
                atomic_groups.append([assistant_entry, *paired_tools])
                idx = lookahead
                continue
            if content:
                atomic_groups.append([{"role": "assistant", "content": content}])
            idx = lookahead
            continue
        if role in {"user", "assistant"} and content:
            atomic_groups.append([{"role": role, "content": content}])
        idx += 1

    if not atomic_groups:
        return
    has_tool_groups = any(len(g) > 1 for g in atomic_groups)
    if not has_tool_groups:
        flat_history = [g[0] for g in atomic_groups]
        messages.extend(
            _budget_coaching_history(
                flat_history,
                history_limit=max(0, int(history_limit)),
                history_token_budget=max(0, int(history_token_budget)),
            )
        )
        return
    kept_groups: list[list[dict[str, Any]]] = []
    remaining_msgs = max(0, int(history_limit))
    remaining_tokens = max(0, int(history_token_budget))
    for group in reversed(atomic_groups):
        if remaining_msgs <= 0 or remaining_tokens <= 0:
            break
        group_tokens = sum(
            _estimate_coaching_history_tokens(str(m.get("content") or ""))
            for m in group
        )
        if kept_groups and group_tokens > remaining_tokens:
            break
        kept_groups.append(group)
        remaining_msgs -= 1
        remaining_tokens = max(0, remaining_tokens - group_tokens)
    for group in reversed(kept_groups):
        messages.extend(group)


def build_coaching_messages(
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    *,
    agent_loop_enabled: bool = False,
    history: list[dict[str, str]] | None = None,
    history_limit: int = 12,
    history_token_budget: int = DEFAULT_COACHING_HISTORY_TOKEN_BUDGET,
) -> list[dict[str, str]]:
    """Build the canonical message list for one coaching turn.

    Parameters
    ----------
    history:
        Prior conversation messages (already in OpenAI canonical shape with
        ``role`` and ``content``). Inserted between the system prompt and the
        current user turn so the model sees the actual back-and-forth; this
        is what makes the coach a long-running thread rather than a series of
        amnesiac one-shots. ``role="system"`` items in ``history`` are
        dropped; the system prompt is always rebuilt fresh from the latest
        coaching context.
    history_limit:
        Keep at most this many of the most recent prior messages. The system
        prompt + current user message are NOT counted in this budget.
    history_token_budget:
        Bound retained history by an approximate token budget. The newest
        question and answer take priority over older turns.
    """
    if coach_context is not None and _resource_composer_mode(coach_context) == "analyze":
        analyze_messages: list[dict[str, Any]] = [
            {"role": "system", "content": _library_analysis_system_prompt(
                profile, coach_context, response_language, message,
            )},
        ]
        analyze_ctx = extract_coaching_context(message, current_file, coach_context)
        analyze_history_mode = str(analyze_ctx.get("history_mode") or "").strip().lower()
        if history and analyze_history_mode != "fresh_lane":
            _append_bounded_coaching_history(
                analyze_messages,
                history,
                history_limit=history_limit,
                history_token_budget=history_token_budget,
            )
        analyze_messages.append({
            "role": "user",
            "content": library_analysis_question(message)
            if library_practice_requested(message, coach_context) else message,
        })
        return analyze_messages
    _, current_file = _function_guidance_prompt_inputs(
        message,
        current_file,
        coach_context,
    )
    system_prompt = build_coaching_system_prompt(
        profile,
        response_language,
        answer_mode,
        message=message,
        current_file=current_file,
        coach_context=coach_context,
        agent_loop_enabled=agent_loop_enabled,
    )
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    extracted_ctx = extract_coaching_context(message, current_file, coach_context)
    history_mode = str(extracted_ctx.get("history_mode") or "").strip().lower()
    explicit_turn_scenario = str((coach_context or {}).get("scenario") or "").strip().lower()
    inferred_turn_scenario = infer_coaching_scenario(
        message or "",
        current_file,
        {"history_mode": "fresh_lane"},
        default="general",
    )
    resolved_scenario = (
        explicit_turn_scenario
        if explicit_turn_scenario not in {"", "general"}
        else inferred_turn_scenario
    )
    active_view_name = str((coach_context or {}).get("active_view") or "").strip().lower()
    suppress_history = history_mode == "fresh_lane" and (
        resolved_scenario not in {"", "general"}
        or active_view_name in {"plan", "resources", "training", "settings"}
    )

    if history and not suppress_history:
        _append_bounded_coaching_history(
            messages,
            history,
            history_limit=history_limit,
            history_token_budget=history_token_budget,
        )

    coaching_context = _prioritize_current_request_context(
        extract_coaching_context(message, current_file, coach_context)
    )
    coaching_context = _filter_function_guidance_entry_points(
        coaching_context,
        str(coaching_context.get("scenario") or ""),
    )
    runtime_context_section = build_turn_dynamic_tail(
        profile=profile,
        message=message,
        current_file=current_file,
        answer_mode=answer_mode,
        coach_context=coach_context,
        agent_loop_enabled=agent_loop_enabled,
    )
    # Tier 3 is appended ONLY onto the latest user message (never into messages[0]),
    # even on single-turn conversations where len(messages) == 1.
    attached_material = _attached_material_grounding(coaching_context, current_file, message)
    user_message = message
    if runtime_context_section:
        user_message = f"{user_message}\n\n{runtime_context_section}"
    if attached_material:
        user_message = (
            f"{user_message}\n\n## Attached material for this request\n"
            "This is the source of truth for the answer; quote or use it before general recall.\n\n"
            f"{attached_material}"
        )
    messages.append({"role": "user", "content": user_message})
    return messages
