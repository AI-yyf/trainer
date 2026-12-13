"""Structured memory lane: user feedback, teaching assets, active thread and snapshots."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    TeachingKnowledgeAsset,
)
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import (
    UserFeedbackRecord,
    utc_now,
)
from .snapshot_derivation import (
    _normalize_text_items,
)
from .structured_memory_preferences import StructuredMemoryPreferences


class StructuredMemoryFeedback(StructuredMemoryPreferences):

    def record_user_feedback(
        self,
        *,
        kind: str,
        message: str,
        focus_area: str = "",
        scenario: str = "",
        training_card_id: str = "",
        plan_id: str = "",
        reply_message_id: str = "",
    ) -> UserFeedbackRecord:
        normalized_kind = kind.strip().lower()
        if reply_message_id:
            for existing in self._user_feedback:
                if existing.reply_message_id == reply_message_id and existing.kind == normalized_kind:
                    return existing
        record = UserFeedbackRecord(
            kind=normalized_kind,
            message=message.strip(),
            focus_area=focus_area.strip(),
            scenario=scenario.strip(),
            training_card_id=training_card_id.strip(),
            plan_id=plan_id.strip(),
            reply_message_id=reply_message_id,
        )
        self._user_feedback.insert(0, record)
        self._user_feedback = self._user_feedback[:24]
        bias = {
            "too_hard": ("lower", "direct", "high", "rebuild", "shrink"),
            "misunderstood": ("lower", "direct", "high", "rebuild", "shrink"),
            "card_unrealistic": ("lower", "guided", "high", "grounded", "shrink"),
            "too_simple": ("raise", "lighter", "low", "transfer", "widen"),
            "resource_incorrect": ("lower", "guided", "high", "grounded", "shrink"),
            "plan_mismatch": ("steady", "guided", "normal", "grounded", "shrink"),
        }
        challenge, hints, urgency, explanation, next_bias = bias.get(
            normalized_kind, ("steady", "guided", "normal", "grounded", "steady")
        )
        if reply_message_id:
            # A request to reshape one explanation is a dated observation,
            # not evidence of mastery, a failure streak, or a standing preference.
            self.remember_teaching_strategy_effectiveness(
                scenario=record.scenario,
                focus_area=record.focus_area,
                challenge_level=challenge,
                hint_depth=hints,
                review_urgency=urgency,
                explanation_mode=explanation,
                next_step_bias=next_bias,
                outcome="user_feedback",
                summary=record.message,
            )
            return record
        self.update_workspace(
            latest_user_feedback_kind=normalized_kind,
            latest_user_feedback=record.message,
            latest_user_feedback_focus=record.focus_area,
            latest_user_feedback_at=record.created_at.isoformat(),
            feedback_next_step_bias=next_bias,
        )
        self.remember_teaching_signal(
            record.focus_area or normalized_kind,
            f"User feedback '{normalized_kind}' requires {next_bias} next step and {hints} support.",
            source_focus=record.focus_area,
            scenario=record.scenario or normalized_kind,
            source="user-feedback",
        )
        self.remember_teaching_strategy_effectiveness(
            scenario=record.scenario or normalized_kind,
            focus_area=record.focus_area,
            challenge_level=challenge,
            hint_depth=hints,
            review_urgency=urgency,
            explanation_mode=explanation,
            next_step_bias=next_bias,
            outcome="user_feedback",
            summary=record.message,
        )
        self.remember_learning_outcome(
            record.focus_area or normalized_kind,
            "repeated_error" if normalized_kind in {"too_hard", "misunderstood", "card_unrealistic", "resource_incorrect"} else "concept_answered_correctly" if normalized_kind == "too_simple" else "evaluation",
            summary=record.message,
            action_type="user_feedback",
            repetition_count=2 if normalized_kind in {"too_hard", "misunderstood"} else 1,
        )
        return record

    def upsert_teaching_asset(self, asset: TeachingKnowledgeAsset) -> TeachingKnowledgeAsset:
        normalized = asset.model_copy(update={"updated_at": utc_now().isoformat()})
        if not normalized.created_at:
            normalized = normalized.model_copy(update={"created_at": utc_now().isoformat()})
        self._teaching_assets[normalized.id] = normalized
        return normalized

    def list_teaching_assets(
        self,
        *,
        scope: str | None = None,
        workspace_id: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        assets = list(self._teaching_assets.values())
        if scope is not None:
            assets = [item for item in assets if item.scope == scope]
        if workspace_id is not None:
            assets = [
                item
                for item in assets
                if item.workspace_id == workspace_id
                or (item.scope == "general" and item.workspace_id == "__global__")
            ]
        return sorted(assets, key=lambda item: (item.updated_at or "", item.usage_count), reverse=True)

    def update_active_thread(
        self,
        *,
        scenario: str,
        focus_area: str,
        summary: str,
        next_step: str,
        blocker: str = "",
        verified_result: str = "",
        decision: str = "",
        teaching_note: str = "",
        confidence: str = "",
        evidence: list[str] | None = None,
        recovery_state: str = "",
    ) -> dict[str, Any]:
        active_thread: dict[str, Any] = {
            "scenario": scenario,
            "focus_area": focus_area,
            "summary": summary,
            "next_step": next_step,
            "blocker": blocker,
            "verified_result": verified_result,
            "updated_at": utc_now().isoformat(),
        }
        if decision:
            active_thread["decision"] = decision
        if teaching_note:
            active_thread["teaching_note"] = teaching_note
        if confidence:
            active_thread["confidence"] = confidence
        if evidence:
            active_thread["evidence"] = _normalize_text_items(evidence, limit=4)
        if recovery_state:
            active_thread["recovery_state"] = recovery_state
        self._workspace["active_thread"] = active_thread
        return dict(active_thread)

    def snapshot(self) -> LaneMemorySnapshot:
        return LaneMemorySnapshot(
            profile=dict(self._profile),
            workspace=dict(self._workspace),
            mastery=sorted(self._mastery.values(), key=lambda item: item.updated_at, reverse=True),
            weaknesses=sorted(
                self._weaknesses.values(),
                key=lambda item: (item.severity, item.updated_at),
                reverse=True,
            ),
            reflections=list(self._reflections),
            preferences=sorted(self._preferences.values(), key=lambda item: item.updated_at, reverse=True),
            decisions=sorted(self._decisions.values(), key=lambda item: item.updated_at, reverse=True),
            progress=sorted(self._progress.values(), key=lambda item: item.updated_at, reverse=True),
            teaching_signals=sorted(
                self._teaching_signals.values(),
                key=lambda item: item.updated_at,
                reverse=True,
            ),
            user_feedback=sorted(self._user_feedback, key=lambda item: item.created_at, reverse=True),
            learning_outcomes=sorted(
                self._learning_outcomes.values(),
                key=lambda item: item.updated_at,
                reverse=True,
            ),
            teaching_strategy_effectiveness=sorted(
                self._teaching_strategy_effectiveness.values(),
                key=lambda item: item.last_updated_at,
                reverse=True,
            ),
            teaching_assets=self.list_teaching_assets(),
            session=max(self._sessions.values(), key=lambda item: item.updated_at, default=None),
        )

    def sync_active_card_routing(self) -> None:
        """Keep the routing snapshot consistent with the canonical card map.

        The routing copy is a projection, not a second source of truth. A
        status transition (especially Return -> implemented) must be visible
        immediately, and persisted profiles written before that rule still
        carry a stale copy.
        """
        routing = self._active_training_card_routing
        if routing is None or not routing.selected_card_id:
            return
        card = self._training_cards.get(routing.selected_card_id)
        if card is None:
            return
        selected = routing.selected_card
        if (
            selected is not None
            and selected.status == card.status
            and selected.learning_phase == card.learning_phase
        ):
            return
        self._active_training_card_routing = routing.model_copy(
            update={"selected_card": card, "selected_card_id": card.card_id}
        )
