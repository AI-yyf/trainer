"""Stage 5 of build_memory_snapshot: apply the live overlay and re-project every item list."""

from __future__ import annotations

from typing import Any

from ....core.workspace_runtime_checkpoints import (
    apply_training_chrome_scope,
)
from ....core.workspace_runtime_records import (
    apply_affect_tone_scope,
    apply_coaching_focus_scope,
    apply_current_task_scope,
    apply_evaluation_chrome_scope,
    apply_teaching_artifact_scope,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
)
from ....core.workspace_snapshot_overlay import live_memory_snapshot_overlay


def _apply_snapshot_overlay(state: Any, service: Any, workspace_id: str) -> None:
    active_thread = state.active_thread
    due_reviews = state.due_reviews
    flash_deck = state.flash_deck
    learning_outcome_items = state.learning_outcome_items
    lowest_mastery_concepts = state.lowest_mastery_concepts
    plan = state.plan
    recent_summary = state.recent_summary
    recent_wins = state.recent_wins
    recovered = state.recovered
    reflections = state.reflections
    structured_service = state.structured_service
    teaching_asset_items = state.teaching_asset_items
    teaching_observations = state.teaching_observations
    teaching_strategy_items = state.teaching_strategy_items
    top_weakness = state.top_weakness
    training_card_items = state.training_card_items
    user_feedback_items = state.user_feedback_items
    weaknesses = state.weaknesses
    workspace_payload = state.workspace_payload
    snapshot_overlay = live_memory_snapshot_overlay(
        plan=plan,
        runtime=recovered,
        existing=recovered,
        recent_summary=recent_summary,
        workspace=workspace_payload,
        active_thread=active_thread,
        teaching_observations=teaching_observations,
        user_feedback=user_feedback_items,
        recent_wins=recent_wins,
        weaknesses=weaknesses,
        teaching_strategy_effectiveness=teaching_strategy_items,
        learning_outcomes=learning_outcome_items,
        top_weakness=top_weakness,
        reflections=reflections,
        lowest_mastery_concepts=lowest_mastery_concepts,
        due_reviews=[
            {
                "concept": item.concept,
                "reason": item.reason,
                "focus_area": item.focus_area,
                "task_hint": item.task_hint,
            }
            for item in due_reviews
        ],
        teaching_assets=[
            {
                "title": item.title,
                "summary": item.summary,
                "focus_area": item.focus_area,
                "concept_card": item.concept_card,
                "source_summary": item.source_summary,
            }
            for item in teaching_asset_items
        ],
        training_cards=[
            {
                "title": item.title,
                "why_now": item.why_now,
                "focus_area": item.focus_area,
                "target_skill": item.target_skill,
                "problem_statement": item.problem_statement,
                "question": item.question,
                "scenario": item.scenario,
                "suggested_workspace_action": item.suggested_workspace_action,
                "deliverable": item.deliverable,
                "context": item.context,
                "expected_answer": item.expected_answer,
                "stuck_recovery": item.stuck_recovery,
                "reflection_prompt": item.reflection_prompt,
                "success_signal": item.success_signal,
                "return_with": item.return_with,
                "next_after_completion": item.next_after_completion,
                "learner_deliverables": list(item.learner_deliverables),
                "next_steps": list(item.next_steps),
            }
            for item in training_card_items
        ],
        flash_deck=(
            {
                "title": flash_deck.title,
                "focus_area": flash_deck.focus_area,
                "cards": [
                    {
                        "title": card.title,
                        "why_now": card.why_now,
                        "focus_area": card.focus_area,
                        "target_skill": card.target_skill,
                        "problem_statement": card.problem_statement,
                        "question": card.question,
                        "scenario": card.scenario,
                        "deliverable": card.deliverable,
                        "success_signal": card.success_signal,
                    }
                    for card in flash_deck.cards
                ],
            }
            if flash_deck is not None
            else None
        ),
    )
    recent_summary = snapshot_overlay["recent_summary"]
    workspace_payload = apply_teaching_artifact_scope(
        apply_affect_tone_scope(
            apply_evaluation_chrome_scope(
                apply_coaching_focus_scope(
                    apply_current_task_scope(
                        apply_training_chrome_scope(
                            snapshot_overlay["workspace"],
                            workspace_id,
                        ),
                        workspace_id,
                    ),
                    workspace_id,
                ),
                workspace_id,
            ),
            workspace_id,
        ),
        workspace_id,
    )
    # Keep the recovered runtime step visible after all scope/gating passes,
    # but only while a live card selection still owns it. A skipped/archived
    # selection was already released above; re-adding its runtime step here
    # would resurrect the dead card as a "next hop" in Training.
    current_runtime = structured_service._workspace.get(PLAN_RUNTIME_KEY)
    recovered_step = str(
        (current_runtime or {}).get("current_step")
        or (recovered or {}).get("current_step")
        or ""
    ).strip()
    live_selected_card_id = str(workspace_payload.get("selected_card_id") or "").strip()
    if recovered_step and live_selected_card_id:
        current_hop = workspace_payload.get("latest_training_next_hop")
        if not isinstance(current_hop, dict):
            current_hop = structured_service._workspace.get("latest_training_next_hop")
        workspace_payload["latest_training_next_hop"] = {
            **(current_hop if isinstance(current_hop, dict) else {}),
            "title": recovered_step,
            "card_title": recovered_step,
        }
    teaching_observations = snapshot_overlay["teaching_observations"]
    user_feedback_items = snapshot_overlay["user_feedback"]
    recent_wins = snapshot_overlay["recent_wins"]
    weaknesses = snapshot_overlay["weaknesses"]
    teaching_strategy_items = snapshot_overlay["teaching_strategy_effectiveness"]
    learning_outcome_items = snapshot_overlay["learning_outcomes"]
    top_weakness = snapshot_overlay["top_weakness"]
    reflections = snapshot_overlay["reflections"]
    lowest_mastery_concepts = snapshot_overlay["lowest_mastery_concepts"]
    due_reviews = [
        item.model_copy(
            update={
                "concept": payload.get("concept", item.concept),
                "reason": payload.get("reason", item.reason),
                "focus_area": payload.get("focus_area", item.focus_area),
                "task_hint": payload.get("task_hint", item.task_hint),
            }
        )
        for item, payload in zip(due_reviews, snapshot_overlay["due_reviews"], strict=True)
    ]
    teaching_asset_items = [
        item.model_copy(
            update={
                "title": payload.get("title", item.title),
                "summary": payload.get("summary", item.summary),
                "focus_area": payload.get("focus_area", item.focus_area),
                "concept_card": payload.get("concept_card", item.concept_card),
                "source_summary": payload.get("source_summary", item.source_summary),
            }
        )
        for item, payload in zip(teaching_asset_items, snapshot_overlay["teaching_assets"], strict=True)
    ]
    training_card_items = [
        item.model_copy(
            update={
                "title": payload.get("title", item.title),
                "why_now": payload.get("why_now", item.why_now),
                "focus_area": payload.get("focus_area", item.focus_area),
                "target_skill": payload.get("target_skill", item.target_skill),
                "problem_statement": payload.get("problem_statement", item.problem_statement),
                "question": payload.get("question", item.question),
                "scenario": payload.get("scenario", item.scenario),
                "suggested_workspace_action": payload.get(
                    "suggested_workspace_action",
                    item.suggested_workspace_action,
                ),
                "deliverable": payload.get("deliverable", item.deliverable),
                "context": payload.get("context", item.context),
                "expected_answer": payload.get("expected_answer", item.expected_answer),
                "stuck_recovery": payload.get("stuck_recovery", item.stuck_recovery),
                "reflection_prompt": payload.get("reflection_prompt", item.reflection_prompt),
                "success_signal": payload.get("success_signal", item.success_signal),
                "return_with": payload.get("return_with", item.return_with),
                "next_after_completion": payload.get(
                    "next_after_completion",
                    item.next_after_completion,
                ),
                "learner_deliverables": payload.get(
                    "learner_deliverables",
                    item.learner_deliverables,
                ),
                "next_steps": payload.get("next_steps", item.next_steps),
            }
        )
        for item, payload in zip(training_card_items, snapshot_overlay["training_cards"], strict=True)
    ]
    if flash_deck is not None and snapshot_overlay["flash_deck"]:
        gated_deck = snapshot_overlay["flash_deck"]
        gated_flash_cards = list(gated_deck.get("cards") or [])
        flash_deck = flash_deck.model_copy(
            update={
                "title": gated_deck.get("title", flash_deck.title),
                "focus_area": gated_deck.get("focus_area", flash_deck.focus_area),
                "cards": [
                    card.model_copy(
                        update={
                            "title": payload.get("title", card.title),
                            "why_now": payload.get("why_now", card.why_now),
                            "focus_area": payload.get("focus_area", card.focus_area),
                            "target_skill": payload.get("target_skill", card.target_skill),
                            "problem_statement": payload.get(
                                "problem_statement",
                                card.problem_statement,
                            ),
                            "question": payload.get("question", card.question),
                            "scenario": payload.get("scenario", card.scenario),
                            "deliverable": payload.get("deliverable", card.deliverable),
                            "success_signal": payload.get("success_signal", card.success_signal),
                        }
                    )
                    for card, payload in zip(flash_deck.cards, gated_flash_cards, strict=True)
                ],
            }
        )
    if active_thread is not None and snapshot_overlay["active_thread"]:
        active_thread = active_thread.model_copy(update=snapshot_overlay["active_thread"])
    state.active_thread = active_thread
    state.due_reviews = due_reviews
    state.flash_deck = flash_deck
    state.learning_outcome_items = learning_outcome_items
    state.lowest_mastery_concepts = lowest_mastery_concepts
    state.recent_summary = recent_summary
    state.recent_wins = recent_wins
    state.reflections = reflections
    state.teaching_asset_items = teaching_asset_items
    state.teaching_observations = teaching_observations
    state.teaching_strategy_items = teaching_strategy_items
    state.top_weakness = top_weakness
    state.training_card_items = training_card_items
    state.user_feedback_items = user_feedback_items
    state.weaknesses = weaknesses
    state.workspace_payload = workspace_payload
