"""DrillsAndLabsCoordinator part 1/3: __init__, _ensure_stage_progress, _preserve_highest_mastery_stage, _dependency_mastery_snapshots, _build_flash_deck_snapshot, build_flash_deck."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import uuid4

from ....core.models import (
    DependencyMasterySnapshot,
    FlashDeckSnapshot,
    TrainingCardCandidateSnapshot,
)
from ....core.workspace_plan_chrome import localized_memory_text, workspace_language
from .drills_and_labs_flash_layer_prompts import (
    _FLASH_LAYER_LABELS,
    _FLASH_LAYER_PROMPTS,
    _ORDERED_MASTERY_STAGES,
)

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService
    from ....features.learning.memory.structured_memory_service import StructuredMemoryService


class DrillsAndLabsCoordinatorCore:

    """Hosts flash decks, flashcard grading, and review queue actions."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    @staticmethod
    def _ensure_stage_progress(progress: list[str] | None, stage: str) -> list[str]:
        normalized = [item for item in (progress or []) if item in _ORDERED_MASTERY_STAGES]
        if not normalized:
            normalized = ["understood"]
        if stage in _ORDERED_MASTERY_STAGES:
            stage_index = _ORDERED_MASTERY_STAGES.index(stage)
            for candidate in _ORDERED_MASTERY_STAGES:
                if candidate == stage:
                    if candidate not in normalized:
                        normalized.append(candidate)
                    break
                if _ORDERED_MASTERY_STAGES.index(candidate) <= stage_index and candidate not in normalized:
                    normalized.append(candidate)
        return sorted(set(normalized), key=_ORDERED_MASTERY_STAGES.index)

    @staticmethod
    def _preserve_highest_mastery_stage(current: str, requested: str) -> str:
        current_index = _ORDERED_MASTERY_STAGES.index(current) if current in _ORDERED_MASTERY_STAGES else 0
        requested_index = (
            _ORDERED_MASTERY_STAGES.index(requested) if requested in _ORDERED_MASTERY_STAGES else current_index
        )
        return _ORDERED_MASTERY_STAGES[max(current_index, requested_index)]

    def _dependency_mastery_snapshots(
        self,
        structured: StructuredMemoryService,
    ) -> list[DependencyMasterySnapshot]:
        snapshots: list[DependencyMasterySnapshot] = []
        now_iso = self._memory._now().isoformat()
        for key, payload in structured._dependency_mastery.items():
            snapshot_payload = dict(payload)
            snapshot_payload["dependency_key"] = str(snapshot_payload.get("dependency_key") or key)
            snapshot_payload["dependency_name"] = str(snapshot_payload.get("dependency_name") or key)
            snapshot_payload["mastery_stage"] = str(snapshot_payload.get("mastery_stage") or "understood")
            progress = snapshot_payload.get("mastery_stage_progress")
            snapshot_payload["mastery_stage_progress"] = (
                [str(item) for item in progress if str(item).strip()]
                if isinstance(progress, list)
                else ["understood"]
            )
            for list_field in ("apis", "use_cases", "scenarios", "weakest_points", "evidence"):
                snapshot_payload[list_field] = [
                    str(item) for item in (snapshot_payload.get(list_field, []) or []) if str(item).strip()
                ]
            for field in (
                "latest_transfer_blocked_reason",
                "latest_transfer_evidence_id",
                "latest_transfer_evidence_summary",
                "latest_transfer_source_workspace_id",
                "latest_transfer_target_workspace_id",
                "latest_transfer_source_context",
                "latest_transfer_target_context",
            ):
                snapshot_payload[field] = str(snapshot_payload.get(field) or "")
            snapshot_payload["updated_at"] = str(snapshot_payload.get("updated_at") or now_iso)
            snapshots.append(DependencyMasterySnapshot.model_validate(snapshot_payload))
        return sorted(snapshots, key=lambda item: item.updated_at, reverse=True)

    def _build_flash_deck_snapshot(self, structured: StructuredMemoryService) -> FlashDeckSnapshot:
        language = workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return localized_memory_text(en, zh, language)

        cards: list[TrainingCardCandidateSnapshot] = []
        for dependency in self._dependency_mastery_snapshots(structured):
            dependency_key = dependency.dependency_key
            dependency_name = dependency.dependency_name or dependency_key
            summary = dependency.weakest_points[0] if dependency.weakest_points else dependency_name
            layers: list[tuple[str, str]] = [("concept", dependency_name)]
            if dependency.apis:
                layers.append(("api", dependency.apis[0]))
            if dependency.scenarios:
                layers.append(("scenario", dependency_name))
            for index, (layer, target) in enumerate(layers):
                en_lbl, zh_lbl = _FLASH_LAYER_LABELS.get(layer, ("skill", "技能"))
                layer_label = t(en_lbl, zh_lbl)
                q_en, q_zh, a_en, a_zh = _FLASH_LAYER_PROMPTS[layer]
                question = t(q_en, q_zh).format(target=target, dep=dependency_name)
                dep_facts = ", ".join(
                    item.strip()
                    for item in (dependency_name, target, *dependency.apis[:2], *dependency.scenarios[:2])
                    if str(item or "").strip()
                )
                expected_answer = dep_facts or t(a_en, a_zh)
                card = TrainingCardCandidateSnapshot(
                    card_id=f"skill-{dependency_key}-{layer}-{index}",
                    card_type="flash",
                    title=t(
                        f"Flash: {dependency_name} {layer}",
                        f"闪记卡：{dependency_name} {layer_label}",
                    ),
                    status="active",
                    created_from="dependency_mastery",
                    why_now=summary,
                    focus_area=summary,
                    target_skill=dependency_name,
                    knowledge_type="concept" if layer == "concept" else "api_usage",
                    question=question,
                    answer_mode="text",
                    expected_answer=expected_answer,
                    hint_ladder=[
                        t("State the boundary first.", "先把边界说清楚。"),
                        t("Then name the proof.", "再把证据说出来。"),
                    ],
                    common_mistakes=[
                        t("Widening scope before stating the boundary.", "还没说明边界，就先把范围放大了。")
                    ],
                    feedback={
                        "correct": t("Good. The dependency explanation stayed grounded.", "很好，这次对依赖的解释是贴着真实边界的。"),
                        "incorrect": t(
                            "Return to the smallest boundary and explain the meaning before coding.",
                            "先回到最小边界，把含义说清楚，再决定要不要动手写代码。",
                        ),
                    },
                    dependency_key=dependency_key,
                    dependency_layer=layer,
                    question_style="short_answer",
                )
                cards.append(card)
                structured._training_cards[card.card_id] = card

        return FlashDeckSnapshot(
            id=f"flash-{uuid4().hex[:10]}",
            title=t("Dependency mastery flash deck", "dependency mastery 闪记卡组"),
            focus_area=t("dependency mastery", "dependency mastery"),
            cards=cards,
        )

    def build_flash_deck(self, workspace_id: str) -> FlashDeckSnapshot:
        structured = self._memory._structured_for(workspace_id)
        if structured._flash_deck is None:
            structured._flash_deck = self._build_flash_deck_snapshot(structured)
        self._memory._persist_structured(workspace_id)
        return structured._flash_deck
