"""Transfer-skill promotion gate: which workspaces are excluded and which scenes count."""

from __future__ import annotations

from typing import TYPE_CHECKING

from ....core.workspace_plan_chrome import (
    normalize_transfer_concept_key as normalize_transfer_concept_key,
)
from ....core.workspace_plan_chrome import (
    normalize_transfer_skill_state_record as normalize_transfer_skill_state_record,
)
from ....core.workspace_plan_chrome import unique_transfer_scenes as unique_transfer_scenes

if TYPE_CHECKING:
    from .service import MemoryService
    from .structured_memory_service import StructuredMemoryService


class TransferSkillsPromotion:

    """Cross-workspace transfer-skill tracking and global capability promotion."""

    # Implemented by a later link of this split class; declared here so every
    # link type-checks against the same signatures.
    def _refresh_transfer_states_after_exclusion_change(
        self,
        *,
        mode: str,
        changed_ids: list[str],
    ) -> None:
        ...

    _GLOBAL_PROMOTABLE_OUTCOMES = {
        "code_landed",
        "tests_passed",
        "concept_answered_correctly",
    }

    _GLOBAL_FAILURE_OUTCOMES = {
        "repeated_error",
        "task_abandoned",
        "blocked",
    }

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    @staticmethod
    def _verified_concepts_from_structured(structured: StructuredMemoryService) -> set[str]:
        concepts: set[str] = set()
        for item in structured._mastery.values():
            if item.confidence < 0.72 or item.score <= 0:
                continue
            concept = (item.concept or "").strip()
            if concept:
                concepts.add(concept.casefold())
        return concepts

    def exclude_workspaces_from_transfer_promotion(self, workspace_ids: list[str]) -> list[str]:
        excluded: list[str] = []
        for workspace_id in workspace_ids:
            cleaned = workspace_id.strip()
            if not cleaned:
                continue
            self._memory.repository.exclude_workspace_from_transfer_promotion(cleaned)
            excluded.append(cleaned)
        self._refresh_transfer_states_after_exclusion_change(mode="exclude", changed_ids=excluded)
        if excluded:
            current = self._memory.global_memory()
            pruned_profile = {}
            excluded_fold = {item.casefold() for item in excluded}
            for key, cap in current.capability_profile.items():
                kept_ws = [ws for ws in cap.workspace_ids if ws.casefold() not in excluded_fold]
                if len(kept_ws) >= 2:
                    pruned_profile[key] = cap.model_copy(update={"workspace_ids": kept_ws, "scene_count": min(cap.scene_count, len(kept_ws))})
            if pruned_profile != current.capability_profile:
                self._memory.repository.save_global_memory(
                    current.model_copy(update={"capability_profile": pruned_profile})
                )
        return excluded

    def include_workspaces_in_transfer_promotion(self, workspace_ids: list[str]) -> list[str]:
        included: list[str] = []
        for workspace_id in workspace_ids:
            cleaned = workspace_id.strip()
            if not cleaned:
                continue
            self._memory.repository.include_workspace_in_transfer_promotion(cleaned)
            included.append(cleaned)
        self._refresh_transfer_states_after_exclusion_change(mode="include", changed_ids=included)
        return included

    def _transfer_promotion_excluded_ids(self) -> set[str]:
        return {item.casefold() for item in self._memory.repository.list_transfer_promotion_exclusions()}

    def _transfer_promotion_exclusion_history_ids(self) -> set[str]:
        return {item.casefold() for item in self._memory.repository.list_transfer_promotion_exclusion_history()}

    def _workspace_excluded_from_transfer_promotion(
        self,
        workspace_id: str,
        excluded: set[str] | None = None,
    ) -> bool:
        cleaned = workspace_id.strip()
        if not cleaned:
            return False
        blocked = excluded if excluded is not None else self._transfer_promotion_excluded_ids()
        return cleaned.casefold() in blocked

    def _local_verified_scenes_for_concept(self, workspace_id: str, concept: str) -> list[dict[str, str]]:
        cleaned_concept = normalize_transfer_concept_key(concept)
        cleaned_workspace = workspace_id.strip()
        if not cleaned_concept or not cleaned_workspace:
            return []
        structured = self._memory._structured_for(cleaned_workspace)
        scenes: list[dict[str, str]] = []
        raw_scenes = structured._workspace.get("verified_skill_scenes") or []
        if isinstance(raw_scenes, list):
            for item in raw_scenes:
                if not isinstance(item, dict):
                    continue
                if normalize_transfer_concept_key(item.get("concept")) != cleaned_concept:
                    continue
                scene_workspace = str(item.get("workspace_id") or cleaned_workspace).strip() or cleaned_workspace
                if scene_workspace.casefold() != cleaned_workspace.casefold():
                    continue
                scenes.append(
                    {
                        "workspace_id": scene_workspace,
                        "scene_key": str(item.get("scene_key") or "default").strip() or "default",
                    }
                )
        if scenes:
            return unique_transfer_scenes(scenes)
        return []

    def _transfer_concept_for_workspace(self, workspace_id: str) -> str:
        structured = self._memory._structured_for(workspace_id)
        existing = normalize_transfer_skill_state_record(structured._workspace.get("latest_transfer_state"))
        if existing and str(existing.get("concept") or "").strip():
            return str(existing.get("concept") or "").strip()
        raw_scenes = structured._workspace.get("verified_skill_scenes") or []
        if isinstance(raw_scenes, list):
            for item in raw_scenes:
                if not isinstance(item, dict):
                    continue
                concept = str(item.get("concept") or "").strip()
                if concept:
                    return concept
        concepts = sorted(self._verified_concepts_from_structured(structured))
        return concepts[0] if concepts else ""
