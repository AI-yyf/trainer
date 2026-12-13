"""handoff_return helpers: _PHASE_RANK, _build_handoff_and_next_hop_payloads."""

from __future__ import annotations

from typing import Any

from .handoff import (
    ProjectHandoff,
    TrainingPhase,
)

_PHASE_RANK = {
    TrainingPhase.LEARN: 0,
    TrainingPhase.TRY: 1,
    TrainingPhase.VERIFY: 2,
    TrainingPhase.REFLECT: 3,
    TrainingPhase.RETURN: 4,
}


def _build_handoff_and_next_hop_payloads(
    *,
    card_id: str,
    card_type: str,
    card_title: str,
    scenario_pack: str,
    handoff: ProjectHandoff,
    handoff_payload: dict[str, Any],
    continue_in: str,
    accepted_into: str,
    handoff_status: str,
    next_hop_status: str,
    summary: str,
    why_now: str,
    blocked_by: str,
    verification_steps: list[str],
    success_signal: str,
    return_with: str,
    next_after_completion: str,
    fallback_action: str,
    return_mode: str,
    return_summary: str,
    judged_at: str,
    source_chain: list[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build synchronized ``latest_training_handoff`` and ``latest_training_next_hop`` records."""
    handoff_state: dict[str, Any] = {
        "candidate_id": card_id,
        "candidate_type": "practice_candidate",
        "target_kind": "training_card",
        "target_id": card_id,
        "continue_in": continue_in,
        "accepted_into": accepted_into,
        "handoff_status": handoff_status,
        "handoff_summary": summary,
        "blocked_by": blocked_by,
        "coach_only": False,
        "card_type": card_type,
        "card_title": card_title,
        "scenario_pack": scenario_pack,
        "verification_steps": verification_steps,
        "success_signal": success_signal,
        "return_with": return_with,
        "next_after_completion": next_after_completion,
        "fallback_action": fallback_action,
        "return_mode": return_mode,
        "return_summary": return_summary,
        "judged_at": judged_at,
        "source_chain": source_chain,
    }
    handoff_state.update(handoff_payload)
    handoff_state["card_title"] = card_title
    handoff_state["handoff_status"] = handoff_status
    next_hop: dict[str, Any] = {
        "candidate_id": card_id,
        "candidate_type": "practice_candidate",
        "title": card_title,
        "summary": summary,
        "why_now": why_now,
        "project_scope": "current_project",
        "continue_in": continue_in,
        "target_kind": "training_card",
        "target_id": card_id,
        "accepted_into": accepted_into,
        "status": next_hop_status,
        "status_reason": return_summary,
        "blocked_by": blocked_by,
        "handoff_status": handoff_status,
        "handoff_summary": summary,
        "coach_only": False,
        "card_type": card_type,
        "card_title": card_title,
        "scenario_pack": scenario_pack,
        "return_mode": return_mode,
        "return_summary": return_summary,
        "judged_at": judged_at,
        "next_after_completion": next_after_completion,
        "fallback_action": fallback_action,
        "source_chain": source_chain,
        "handoff_id": handoff.handoff_id,
        "verification_state": handoff.verification_state,
        "return_state": handoff.return_state,
        "learning_phase": handoff.phase.value,
        "resume_token": handoff.resume_token,
        "completion_claim": handoff.handoff_content.completion_claim,
        "resume_action": handoff.handoff_content.resume_action,
    }
    return handoff_state, next_hop
