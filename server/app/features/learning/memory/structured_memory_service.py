"""Structured memory lane: state export/import and dataclass restoration."""

from __future__ import annotations

import inspect
import logging
from dataclasses import asdict, fields, is_dataclass
from typing import Any

from ....core.models import (
    ActiveCardSelectionResult,
    EvidenceItem,
    FlashcardAttempt,
    FlashDeckSnapshot,
    ReviewQueueAction,
    TeachingKnowledgeAsset,
    TrainingCardCandidateSnapshot,
)
from .models import (
    DecisionRecord,
    LearningOutcomeRecord,
    MasteryRecord,
    PreferenceRecord,
    ProgressRecord,
    ReflectionRecord,
    SessionSummary,
    TeachingSignalRecord,
    TeachingStrategyEffectivenessRecord,
    UserFeedbackRecord,
    WeaknessRecord,
    utc_now,
)
from .structured_memory_feedback import StructuredMemoryFeedback
from .structured_memory_support import restore_return_artifact

logger = logging.getLogger(__name__)


class StructuredMemoryService(StructuredMemoryFeedback):

    def export_state(self) -> dict[str, Any]:
        self.sync_active_card_routing()
        return {
            "profile": dict(self._profile),
            "workspace": dict(self._workspace),
            "mastery": [self._serialize_dataclass(item) for item in self._mastery.values()],
            "dependency_mastery": [dict(item) for item in self._dependency_mastery.values()],
            "weaknesses": [self._serialize_dataclass(item) for item in self._weaknesses.values()],
            "reflections": [self._serialize_dataclass(item) for item in self._reflections],
            "preferences": [self._serialize_dataclass(item) for item in self._preferences.values()],
            "decisions": [self._serialize_dataclass(item) for item in self._decisions.values()],
            "progress": [self._serialize_dataclass(item) for item in self._progress.values()],
            "teaching_signals": [self._serialize_dataclass(item) for item in self._teaching_signals.values()],
            "user_feedback": [self._serialize_dataclass(item) for item in self._user_feedback],
            "learning_outcomes": [self._serialize_dataclass(item) for item in self._learning_outcomes.values()],
            "teaching_strategy_effectiveness": [
                self._serialize_dataclass(item) for item in self._teaching_strategy_effectiveness.values()
            ],
            "teaching_assets": [item.model_dump() for item in self._teaching_assets.values()],
            "sessions": [self._serialize_dataclass(item) for item in self._sessions.values()],
            "training_cards": [item.model_dump(mode="json") for item in self._training_cards.values()],
            "card_ledger": [dict(item) for item in self._card_ledger],
            "active_training_card_routing": (
                self._active_training_card_routing.model_dump(mode="json")
                if self._active_training_card_routing
                else None
            ),
            "evidence_items": [item.model_dump(mode="json") for item in self._evidence_items.values()],
            "flash_deck": self._flash_deck.model_dump(mode="json") if self._flash_deck else None,
            "recent_flash_attempts": [item.model_dump(mode="json") for item in self._recent_flash_attempts],
            "review_queue_actions": [item.model_dump(mode="json") for item in self._review_queue_actions],
            "training_event_ledger": [dict(item) for item in self._training_event_ledger],
        }

    @classmethod
    def from_state(cls, payload: dict[str, Any] | None) -> "StructuredMemoryService":
        service = cls()
        if not payload:
            return service

        service._profile = dict(payload.get("profile") or {})
        service._workspace = dict(payload.get("workspace") or {})
        service._mastery = cls._restore_index(
            payload.get("mastery"),
            MasteryRecord,
            key_field="concept",
        )
        dependency_payload = payload.get("dependency_mastery")
        if isinstance(dependency_payload, dict):
            dependency_items = dependency_payload.values()
        else:
            dependency_items = dependency_payload if isinstance(dependency_payload, list) else []
        service._dependency_mastery = {
            str((item.get("dependency_key") or "")).strip().lower(): dict(item)
            for item in dependency_items
            if isinstance(item, dict) and str(item.get("dependency_key") or "").strip()
        }
        service._weaknesses = cls._restore_index(
            payload.get("weaknesses"),
            WeaknessRecord,
            key_field="concept",
        )
        service._reflections = cls._restore_list(payload.get("reflections"), ReflectionRecord)
        service._preferences = cls._restore_index(
            payload.get("preferences"),
            PreferenceRecord,
            key_field="key",
        )
        service._decisions = cls._restore_index(
            payload.get("decisions"),
            DecisionRecord,
            key_field="topic",
        )
        service._progress = cls._restore_index(
            payload.get("progress"),
            ProgressRecord,
            key_field="focus_area",
            fallback_field="lane",
        )
        service._teaching_signals = cls._restore_index(
            payload.get("teaching_signals"),
            TeachingSignalRecord,
            key_field="key",
        )
        service._user_feedback = cls._restore_list(payload.get("user_feedback"), UserFeedbackRecord)
        service._learning_outcomes = cls._restore_index(
            [],
            LearningOutcomeRecord,
            key_field="concept",
            fallback_field="outcome",
        )
        service._learning_outcomes = {}
        for item in cls._restore_list(payload.get("learning_outcomes"), LearningOutcomeRecord):
            key = "::".join(
                [
                    item.concept.strip().lower() or "concept",
                    item.outcome.strip().lower() or "outcome",
                    item.action_type.strip().lower() or "general",
                ]
            )
            service._learning_outcomes[key] = item
        service._teaching_strategy_effectiveness = cls._restore_index(
            payload.get("teaching_strategy_effectiveness"),
            TeachingStrategyEffectivenessRecord,
            key_field="key",
        )
        service._teaching_assets = cls._restore_index(
            payload.get("teaching_assets"),
            TeachingKnowledgeAsset,
            key_field="id",
        )
        service._sessions = cls._restore_index(
            payload.get("sessions"),
            SessionSummary,
            key_field="session_id",
        )
        service._training_cards = cls._restore_index(
            payload.get("training_cards"),
            TrainingCardCandidateSnapshot,
            key_field="card_id",
        )
        service._card_ledger = [
            dict(item) for item in payload.get("card_ledger", []) if isinstance(item, dict)
        ]
        active_training_card_routing = payload.get("active_training_card_routing")
        if isinstance(active_training_card_routing, dict):
            try:
                service._active_training_card_routing = ActiveCardSelectionResult.model_validate(
                    active_training_card_routing
                )
            except Exception as exc:
                logger.debug("Suppressed exception in structured_memory_service: %s", exc)
                service._active_training_card_routing = None
        service._evidence_items = cls._restore_index(
            payload.get("evidence_items"),
            EvidenceItem,
            key_field="id",
        )
        service._evidence_items = restore_return_artifact(service._workspace, service._evidence_items)
        flash_deck_payload = payload.get("flash_deck")
        if isinstance(flash_deck_payload, dict):
            try:
                service._flash_deck = FlashDeckSnapshot.model_validate(flash_deck_payload)
            except Exception as exc:
                logger.debug("Suppressed exception in structured_memory_service: %s", exc)
                service._flash_deck = None
        service._recent_flash_attempts = cls._restore_list(
            payload.get("recent_flash_attempts"),
            FlashcardAttempt,
        )
        service._review_queue_actions = cls._restore_list(
            payload.get("review_queue_actions"),
            ReviewQueueAction,
        )
        service._training_event_ledger = [
            dict(item) for item in payload.get("training_event_ledger", []) if isinstance(item, dict)
        ]
        return service

    @staticmethod
    def _serialize_dataclass(value: Any) -> dict[str, Any]:
        data = asdict(value)
        for key, item in list(data.items()):
            if hasattr(item, "isoformat"):
                data[key] = item.isoformat()
        return data

    @staticmethod
    def _parse_datetime_fields(payload: dict[str, Any], model: type) -> dict[str, Any]:
        annotations = getattr(model, "__annotations__", {})
        normalized = dict(payload)
        for key in list(normalized.keys()):
            value = normalized[key]
            if not isinstance(value, str):
                continue
            annotation = annotations.get(key)
            if annotation is None:
                continue
            annotation_text = str(annotation)
            if "datetime" not in annotation_text:
                continue
            try:
                normalized[key] = utc_now().fromisoformat(value)
            except ValueError:
                continue
        return normalized

    @classmethod
    def _restore_list(cls, payload: Any, model: type) -> list[Any]:
        if not isinstance(payload, list):
            return []
        accepted_fields: set[str] | None = None
        if hasattr(model, "model_fields"):
            accepted_fields = set(model.model_fields.keys())
        elif is_dataclass(model):
            accepted_fields = {field.name for field in fields(model)}
        else:
            try:
                accepted_fields = {
                    name
                    for name, parameter in inspect.signature(model).parameters.items()
                    if name != "self"
                    and parameter.kind
                    in (
                        inspect.Parameter.POSITIONAL_OR_KEYWORD,
                        inspect.Parameter.KEYWORD_ONLY,
                    )
                }
            except (TypeError, ValueError):
                accepted_fields = None
        restored: list[Any] = []
        for item in payload:
            if not isinstance(item, dict):
                continue
            if not item:
                continue
            normalized = cls._parse_datetime_fields(item, model)
            if accepted_fields is not None:
                normalized = {
                    key: value
                    for key, value in normalized.items()
                    if key in accepted_fields
                }
            try:
                restored.append(model(**normalized))
            except Exception as exc:
                logger.debug("Suppressed exception in structured_memory_service: %s", exc)
                continue
        return restored

    @classmethod
    def _restore_index(
        cls,
        payload: Any,
        model: type,
        *,
        key_field: str,
        fallback_field: str | None = None,
    ) -> dict[str, Any]:
        restored: dict[str, Any] = {}
        for item in cls._restore_list(payload, model):
            key = getattr(item, key_field, "") or ""
            if not key and fallback_field:
                key = getattr(item, fallback_field, "") or ""
            if not key:
                continue
            restored[str(key)] = item
        return restored
