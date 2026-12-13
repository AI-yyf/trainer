"""card_router helpers: CardRouterService."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.models import (
    ActiveCardSelectionResult,
    BlockedCandidateDetail,
    TrainingCardCandidateSnapshot,
)
from ....features.learning.pedagogy.material_recommendation import (
    routing_from_learner_state,
)
from .card_router_compute_factors import (
    _compute_factors,
    _top_factor_labels,
    _weighted_score,
)
from .card_router_scoring import (
    _has_content,
    _infer_blockers,
    _is_pending_practice_card,
    _live_routed_card_title,
    _live_routed_why_now,
    _localized_text,
    _practice_first_score_adjustment,
    _prefer_same_topic_practice_candidate,
    _recency_sort_value,
)

if TYPE_CHECKING:
    from ....core.event_ledger import EventLedgerService


class CardRouterService:
    """Selects the ONE active training card from a pool of candidates.

    The algorithm is deterministic and testable:
    1. Compute blockers for each candidate.
    2. Compute weighted score factors for each unblocked candidate.
    3. Rank by weighted score (ties broken by recovery_priority, then card_id).
    4. Return the top candidate with full explainability.
    """

    def __init__(self, event_ledger: EventLedgerService | None = None) -> None:
        self._event_ledger = event_ledger

    def select_active_card(
        self,
        candidates: list[TrainingCardCandidateSnapshot],
        learner_state: dict[str, Any],
        plan_state: dict[str, Any],
        *,
        workspace_id: str = "",
        pure_conversation_mode: bool = False,
        fallback_action: str = "",
        next_after_completion: str = "",
        response_language: str | None = None,
    ) -> ActiveCardSelectionResult:
        """Select the best active card from *candidates*.

        Parameters
        ----------
        candidates:
            List of card candidate snapshots to evaluate.
        learner_state:
            Dict with learner context: weaknesses, recent_errors, difficulty_preference,
            needs_rescue, active_blockers, etc.
        plan_state:
            Dict with plan context: active_stage_id, active_stage_skills,
            active_project_id, etc.
        pure_conversation_mode:
            When True, skip active card selection entirely.
        fallback_action:
            Override for the fallback action message.
        next_after_completion:
            Override for the next-after-completion message.
        response_language:
            Learner language for the routing default templates (zh gets the zh
            catalog; other locales fall back to English).

        Returns
        -------
        ActiveCardSelectionResult with full explainability.
        """
        # Step 1: Pure conversation mode — no active card
        if pure_conversation_mode:
            return self._empty_result(
                candidates=candidates,
                learner_state=learner_state,
                plan_state=plan_state,
                pure_conversation_mode=True,
                fallback_action=fallback_action,
                next_after_completion=next_after_completion,
                response_language=response_language,
            )

        # Step 2: Identify blocked candidates
        blocked_details: list[BlockedCandidateDetail] = []
        blocked_ids: set[str] = set()

        for card in candidates:
            card_id = card.card_id or ""
            reasons = _infer_blockers(card, response_language)
            if reasons:
                blocked_ids.add(card_id)
                blocked_details.append(BlockedCandidateDetail(
                    card_id=card_id,
                    card_type=card.card_type,
                    title=card.title or "(untitled)",
                    reasons=reasons,
                ))

        # Step 3: Score eligible candidates
        eligible_practice_anchors = [
            card
            for card in candidates
            if (card.card_id or "") not in blocked_ids and _is_pending_practice_card(card)
        ]
        eligible: list[dict[str, Any]] = []
        for card in candidates:
            card_id = card.card_id or ""
            if card_id in blocked_ids:
                continue
            factors = _compute_factors(card, learner_state, plan_state)
            score = round(
                _weighted_score(factors)
                + _practice_first_score_adjustment(card, eligible_practice_anchors),
                1,
            )
            eligible.append({
                "card": card,
                "card_id": card_id,
                "score": score,
                "factors": factors,
            })

        # Step 4: Sort — score desc, then recovery_priority desc, then card_id asc
        eligible.sort(
            key=lambda e: (
                -e["score"],
                -e["factors"].recovery_priority,
                -_recency_sort_value(e["card"]),
                e["card_id"],
            )
        )

        if not eligible:
            return self._empty_result(
                candidates=candidates,
                learner_state=learner_state,
                plan_state=plan_state,
                pure_conversation_mode=False,
                fallback_action=fallback_action,
                next_after_completion=next_after_completion,
                blocked_details=blocked_details,
                response_language=response_language,
            )

        # Step 5: Select the top candidate
        selected = _prefer_same_topic_practice_candidate(eligible) or eligible[0]
        selected_card = selected["card"]
        selected_score = selected["score"]
        selected_factors = selected["factors"]
        ordered_eligible = [selected, *[entry for entry in eligible if entry is not selected]]

        # Build why_this_card
        top_labels = _top_factor_labels(selected_factors, response_language=response_language)
        routing = routing_from_learner_state(learner_state, response_language)
        live_title = _live_routed_card_title(plan_state, selected_card.title or "")
        gated_why_now = _live_routed_why_now(plan_state, selected_card.why_now or "")
        why_this_card = (
            gated_why_now
            or _localized_text(
                f"{live_title or 'Selected card'} is active because "
                f"{', '.join(top_labels)} are the strongest signals.",
                f"{live_title or '当前卡片'}成为当前卡片，因为{'、'.join(top_labels)}是最强的信号。",
                response_language,
            )
        )
        if not gated_why_now and routing.rank_reason and routing.rank_reason not in why_this_card:
            why_this_card = f"{why_this_card} {routing.rank_reason}".strip()

        # Build why_not_others
        why_not_others: list[str] = []
        for entry in ordered_eligible[1:4]:
            gap = round(selected_score - entry["score"], 1)
            other_title = _live_routed_card_title(plan_state, entry["card"].title or "") or "(untitled)"
            other_strongest = _top_factor_labels(entry["factors"], 1, response_language)
            strong_label = other_strongest[0] if other_strongest else "score"
            why_not_others.append(
                _localized_text(
                    f"{other_title} scored {gap} point(s) lower; "
                    f"strongest signal was {strong_label}.",
                    f"{other_title} 低 {gap} 分；最强信号是{strong_label}。",
                    response_language,
                )
            )
        for blocked in blocked_details[:4]:
            reason = blocked.reasons[0] if blocked.reasons else "blocked"
            blocked_title = _live_routed_card_title(plan_state, blocked.title) or "(untitled)"
            why_not_others.append(
                _localized_text(
                    f"{blocked_title} was blocked: {reason}.",
                    f"{blocked_title} 被阻塞：{reason}。",
                    response_language,
                )
            )

        default_fallback = _localized_text(
            "If this card stalls, return to coach chat with the exact "
            "blocker and verification output.",
            "如果这张卡卡住了，请带着确切的阻塞点和验证输出回到 Coach 对话。",
            response_language,
        )
        default_next = _localized_text(
            "Record the attempt, update evidence, then route the next "
            "practice or flash card.",
            "记录这次尝试，更新证据，然后路由下一张练习卡或闪卡。",
            response_language,
        )
        selected_next_after_completion = (
            selected_card.next_after_completion.strip()
            if _has_content(selected_card.next_after_completion)
            else ""
        )

        result = ActiveCardSelectionResult(
            selected_card=selected_card,
            selected_card_id=selected["card_id"] or None,
            selection_score=selected_score,
            score_factors=selected_factors,
            why_this_card=why_this_card,
            why_not_others=why_not_others,
            blocked_candidates=blocked_details,
            fallback_action=fallback_action or default_fallback,
            next_after_completion=selected_next_after_completion
            or next_after_completion
            or routing.next_step
            or default_next,
            candidate_count=len(candidates),
            eligible_count=len(eligible),
        )

        # §13.21 Record active card selection event
        if self._event_ledger is not None:
            resolved_workspace = str(
                workspace_id
                or plan_state.get("workspace_id")
                or plan_state.get("project_id")
                or plan_state.get("active_project_id")
                or learner_state.get("workspace_id")
                or getattr(selected_card, "project_id", "")
                or ""
            ).strip()
            self._event_ledger.record_event(
                "active_card_selected",
                actor="system",
                scope="card",
                project_id=resolved_workspace,
                workspace_id=resolved_workspace,
                source_chain=["card_router"],
                payload_ref={
                    "card_id": selected["card_id"],
                    "selected_card_id": selected["card_id"],
                    "selection_score": selected_score,
                    "candidate_count": len(candidates),
                    "eligible_count": len(eligible),
                    "blocked_count": len(blocked_details),
                },
                before_state_ref={},
                after_state_ref={
                    "selected_card_id": selected["card_id"],
                    "score": selected_score,
                },
                reversibility="reversible",
                audit_note=f"Active card selected: {selected['card_id']} with score {selected_score}",
            )

        return result

    def _empty_result(
        self,
        candidates: list[TrainingCardCandidateSnapshot],
        learner_state: dict[str, Any],
        plan_state: dict[str, Any],
        *,
        pure_conversation_mode: bool = False,
        fallback_action: str = "",
        next_after_completion: str = "",
        blocked_details: list[BlockedCandidateDetail] | None = None,
        response_language: str | None = None,
    ) -> ActiveCardSelectionResult:
        """Build an empty result when no eligible card can be selected."""
        blocked = blocked_details or []
        why = (
            _localized_text(
                "Training is paused because the user is in pure conversation mode.",
                "训练已暂停，因为用户处于纯对话模式。",
                response_language,
            )
            if pure_conversation_mode
            else _localized_text(
                "No eligible training card can be activated yet.",
                "尚无可激活的有效训练卡片。",
                response_language,
            )
        )
        why_not = [
            _localized_text(
                f"{_live_routed_card_title(plan_state, b.title) or '(untitled)'}: {b.reasons[0]}",
                f"{_live_routed_card_title(plan_state, b.title) or '(untitled)'}：{b.reasons[0]}",
                response_language,
            )
            for b in blocked
        ]
        return ActiveCardSelectionResult(
            selected_card_id=None,
            selection_score=0.0,
            why_this_card=why,
            why_not_others=why_not,
            blocked_candidates=blocked,
            fallback_action=fallback_action or _localized_text(
                "Stay in coach chat and clarify the next training card.",
                "留在 Coach 对话中，明确下一张训练卡片。",
                response_language,
            ),
            next_after_completion=next_after_completion or _localized_text(
                "Create an eligible practice or flash card before advancing mastery.",
                "先创建一张有效的练习卡或闪卡，再推进掌握度。",
                response_language,
            ),
            candidate_count=len(candidates),
            eligible_count=0,
        )
