"""Stages 6 and 7 of build_memory_snapshot: assemble the snapshot, then cache and return it."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from ....core.models import (
    LearningActivityEntry,
    MemorySnapshot,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
)
from ....core.workspace_snapshot_overlay import live_memory_snapshot_overlay
from ....platform.db_version import sqlite_state_token
from .snapshot_support import _readonly_snapshot_view


def _assemble_snapshot(state: Any, service: Any, workspace_id: str) -> None:
    active_lane_snapshot = state.active_lane_snapshot
    active_thread = state.active_thread
    asset_catalog = state.asset_catalog
    coach_anchor = state.coach_anchor
    current_focus = state.current_focus
    dependency_mastery = state.dependency_mastery
    due_reviews = state.due_reviews
    flash_deck = state.flash_deck
    global_memory = state.global_memory
    global_user_profile = state.global_user_profile
    identity_files = state.identity_files
    learning_outcome_items = state.learning_outcome_items
    lowest_mastery_concepts = state.lowest_mastery_concepts
    pace_signal = state.pace_signal
    personal_memory_items = state.personal_memory_items
    plan = state.plan
    profile = state.profile
    project_profile_override = state.project_profile_override
    recent_summary = state.recent_summary
    recent_wins = state.recent_wins
    recovered = state.recovered
    reflections = state.reflections
    resources = state.resources
    review_rhythm = state.review_rhythm
    structured_service = state.structured_service
    subplans = state.subplans
    teaching_asset_items = state.teaching_asset_items
    teaching_observations = state.teaching_observations
    teaching_strategy_items = state.teaching_strategy_items
    top_weakness = state.top_weakness
    training_card_items = state.training_card_items
    user_feedback_items = state.user_feedback_items
    user_relationship_maturity = state.user_relationship_maturity
    weaknesses = state.weaknesses
    workspace_payload = state.workspace_payload
    workspace_understanding = state.workspace_understanding
    evidence_queue = service.evidence_queue(workspace_id)
    coaching_adaptation = service._adaptation._derive_coaching_adaptation_profile(
        active_lane_snapshot,
        profile=profile,
        plan=plan,
        due_reviews=due_reviews,
        workspace_id=workspace_id,
    )
    if coaching_adaptation is not None:
        gated_adaptation = live_memory_snapshot_overlay(
            plan=plan,
            runtime=recovered,
            existing=recovered,
            coaching_adaptation={
                "summary": coaching_adaptation.summary,
                "evidence": list(coaching_adaptation.evidence),
            },
        )["coaching_adaptation"]
        coaching_adaptation = coaching_adaptation.model_copy(
            update={
                "summary": gated_adaptation.get("summary", ""),
                "evidence": list(gated_adaptation.get("evidence") or []),
            }
        )
    # Read-side guard: a terminal card must never be exposed as the live
    # selection. Existing profiles can still carry a selected_card_id that
    # was skipped/archived before the write-side release landed; clearing it
    # here keeps Training from rendering an unactionable card after restart.
    selected_card_id = str(workspace_payload.get("selected_card_id") or "").strip()
    if selected_card_id:
        selected_card = next(
            (item for item in training_card_items if item.card_id == selected_card_id),
            None,
        )
        if selected_card is None or selected_card.status in {"skipped", "archived"}:
            workspace_payload["selected_card_id"] = ""
            workspace_payload["selected_card_status"] = ""
            workspace_payload["latest_training_next_hop"] = {}
            workspace_payload["live_training_selection"] = {}
            live_handoff = workspace_payload.get("latest_training_handoff")
            if isinstance(live_handoff, dict) and selected_card_id in {
                str(live_handoff.get("card_id") or "").strip(),
                str(live_handoff.get("candidate_id") or "").strip(),
                str(live_handoff.get("target_id") or "").strip(),
            }:
                workspace_payload["latest_training_handoff"] = {}
            if (
                structured_service._active_training_card_routing is not None
                and structured_service._active_training_card_routing.selected_card_id
                == selected_card_id
            ):
                structured_service._active_training_card_routing = None
    structured_service.sync_active_card_routing()
    snapshot = MemorySnapshot(
        profile=profile,
        globalUserProfile=global_user_profile,
        projectProfileOverride=project_profile_override,
        personalMemoryItems=personal_memory_items,
        userRelationshipMaturity=user_relationship_maturity,
        identityFiles=identity_files,
        globalMemory=global_memory,
        active_plan=plan,
        subplans=subplans,
        resources=resources,
        assetCatalog=asset_catalog,
        teaching_assets=teaching_asset_items,
        coaching_adaptation=coaching_adaptation,
        teaching_strategy_effectiveness=teaching_strategy_items,
        learning_outcomes=learning_outcome_items,
        weaknesses=weaknesses,
        reflections=reflections,
        recent_summary=recent_summary,
        current_focus=current_focus,
        coach_anchor=coach_anchor,
        top_weakness=top_weakness,
        lowest_mastery_concepts=lowest_mastery_concepts,
        recent_wins=recent_wins,
        review_rhythm=review_rhythm,
        due_reviews=due_reviews,
        due_review_count=len(due_reviews),
        pace_signal=pace_signal,
        teaching_observations=teaching_observations,
        userFeedback=user_feedback_items,
        workspace=workspace_payload,
        active_thread=active_thread,
        workspace_understanding=workspace_understanding,
        dependency_mastery=dependency_mastery,
        flash_deck=flash_deck,
        recent_flash_attempts=list(structured_service._recent_flash_attempts),
        review_queue_actions=list(structured_service._review_queue_actions),
        training_card_candidates=training_card_items,
        active_training_card_routing=structured_service._active_training_card_routing,
        training_event_ledger=list(structured_service._training_event_ledger),
        evidence_queue=evidence_queue,
    )
    snapshot.teaching_knowledge_catalog = service.teaching_knowledge_catalog(workspace_id, snapshot=snapshot)
    snapshot.memory_evidence = live_memory_snapshot_overlay(
        plan=plan,
        runtime=recovered,
        existing=recovered,
        memory_evidence=service._build_memory_evidence(snapshot, limit=5),
    )["memory_evidence"]
    # The persisted runtime is authoritative over any stale gated chrome.
    state.snapshot = snapshot

def _finalize_snapshot(state: Any, service: Any, workspace_id: str, *, readonly: bool) -> MemorySnapshot:
    ledger = state.ledger
    ledger_generation = state.ledger_generation
    ledger_identity = state.ledger_identity
    snapshot = state.snapshot
    structured_service = state.structured_service
    time_bucket = state.time_bucket
    current_runtime = structured_service._workspace.get(PLAN_RUNTIME_KEY)
    current_step = str((current_runtime or {}).get("current_step") or "").strip()
    if current_step and isinstance(snapshot.workspace, dict):
        current_hop = snapshot.workspace.get("latest_training_next_hop")
        snapshot.workspace["latest_training_next_hop"] = {
            **(current_hop if isinstance(current_hop, dict) else {}),
            "title": current_step,
            "card_title": current_step,
        }
    if ledger is not None:
        snapshot.learning_activity = [
            LearningActivityEntry(
                event_id=event.event_id,
                event_type=event.event_type,
                occurred_at=event.occurred_at,
                **{
                    key: str(event.payload_ref.get(key) or "")
                    for key in (
                        "title",
                        "card_id",
                        "resource_id",
                        "next_due",
                        "trust_level",
                        "result",
                    )
                },
            )
            for event in ledger.recent_learning_activity(workspace_id)
        ]
    service._persist_structured(workspace_id, skip_if_unchanged=True)
    cache_entry: list[Any] = [
        sqlite_state_token(service.repository),
        service._persist_generation,
        ledger_identity,
        ledger_generation,
        time_bucket,
        snapshot,
        None,
    ]
    service._snapshot_cache[workspace_id] = cache_entry
    if readonly:
        return _readonly_snapshot_view(cache_entry)
    return deepcopy(snapshot)
