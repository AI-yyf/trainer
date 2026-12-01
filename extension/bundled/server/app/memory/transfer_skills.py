"""Fail-closed transferable-skill promotion after multi-scene evidence.

A scene is a distinct project/workspace. Frontend and backend must use the
same gate. One project success is never global mastery. A second card, leftover
object, or extra scene key in the same workspace does not promote. Bare transfer
IDs without evidence do not promote.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.models import GlobalMemory, GlobalMemoryCapability, GlobalMemoryGrowthRecord
from ..core.workspace_plan_chrome import (
    DEFAULT_TRANSFER_SCENE_KEY as DEFAULT_TRANSFER_SCENE_KEY,
)
from ..core.workspace_plan_chrome import (
    TRANSFER_STATES as TRANSFER_STATES,
)
from ..core.workspace_plan_chrome import (
    _text as _text,
)
from ..core.workspace_plan_chrome import (
    apply_transfer_skill_to_coach_orientation as apply_transfer_skill_to_coach_orientation,
)
from ..core.workspace_plan_chrome import (
    build_transfer_skill_state_record as build_transfer_skill_state_record,
)
from ..core.workspace_plan_chrome import (
    describe_transfer_skill_state as describe_transfer_skill_state,
)
from ..core.workspace_plan_chrome import (
    normalize_transfer_concept_key as normalize_transfer_concept_key,
)
from ..core.workspace_plan_chrome import (
    normalize_transfer_skill_state as normalize_transfer_skill_state,
)
from ..core.workspace_plan_chrome import (
    normalize_transfer_skill_state_record as normalize_transfer_skill_state_record,
)
from ..core.workspace_plan_chrome import (
    resolve_skill_scene_key as resolve_skill_scene_key,
)
from ..core.workspace_plan_chrome import (
    resolve_transfer_skill_state as resolve_transfer_skill_state,
)
from ..core.workspace_plan_chrome import (
    should_promote_transferable_skill as should_promote_transferable_skill,
)
from ..core.workspace_plan_chrome import (
    unique_transfer_scenes as unique_transfer_scenes,
)
from ..core.workspace_plan_chrome import (
    unique_transfer_workspace_ids as unique_transfer_workspace_ids,
)
from .models import utc_now

if TYPE_CHECKING:
    from .service import MemoryService
    from .structured_memory_service import StructuredMemoryService


class TransferSkillsCoordinator:
    """Cross-workspace transfer-skill tracking and global capability promotion."""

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


    def _refresh_workspace_transfer_state(
        self,
        workspace_id: str,
        *,
        local_only: bool,
    ) -> None:
        concept = self._transfer_concept_for_workspace(workspace_id)
        if not concept:
            return
        scenes = (
            self._local_verified_scenes_for_concept(workspace_id, concept)
            if local_only
            else self._verified_scenes_for_concept(concept)
        )
        language = str(self._memory._structured_for(workspace_id)._workspace.get("response_language") or "")
        record = build_transfer_skill_state_record(concept=concept, scenes=scenes, language=language)
        self._memory._structured_for(workspace_id).update_workspace(latest_transfer_state=record)
        self._memory._persist_structured(workspace_id)


    def _refresh_transfer_states_after_exclusion_change(
        self,
        *,
        mode: str,
        changed_ids: list[str],
    ) -> None:
        changed = {item.strip() for item in changed_ids if item.strip()}
        if mode == "include":
            for workspace_id in changed:
                self._refresh_workspace_transfer_state(workspace_id, local_only=True)
            return
        seen: set[str] = set()
        for workspace_id, _structured in self._memory._iter_structured_workspaces():
            cleaned = workspace_id.strip()
            if not cleaned or cleaned.casefold() in seen:
                continue
            seen.add(cleaned.casefold())
            self._refresh_workspace_transfer_state(
                cleaned,
                local_only=cleaned.casefold() in {item.casefold() for item in changed}
                or self._workspace_excluded_from_transfer_promotion(cleaned),
            )


    def _record_verified_skill_scene(
        self,
        *,
        workspace_id: str,
        concept: str,
        scene_key: str,
    ) -> None:
        cleaned_concept = concept.strip()
        normalized_concept = normalize_transfer_concept_key(cleaned_concept)
        cleaned_workspace = workspace_id.strip()
        cleaned_scene = (scene_key or "").strip() or "default"
        if not normalized_concept or not cleaned_workspace:
            return
        structured = self._memory._structured_for(cleaned_workspace)
        scenes = list(structured._workspace.get("verified_skill_scenes") or [])
        already = any(
            normalize_transfer_concept_key(item.get("concept")) == normalized_concept
            and str(item.get("workspace_id") or "").strip() == cleaned_workspace
            and str(item.get("scene_key") or "default").strip() == cleaned_scene
            for item in scenes
            if isinstance(item, dict)
        )
        if already:
            return
        scenes.append(
            {
                "concept": cleaned_concept,
                "workspace_id": cleaned_workspace,
                "scene_key": cleaned_scene,
                "verified_at": utc_now().isoformat(),
            }
        )
        structured.update_workspace(verified_skill_scenes=scenes)


    def _verified_scenes_for_concept(self, concept: str) -> list[dict[str, str]]:
        cleaned = normalize_transfer_concept_key(concept)
        if not cleaned:
            return []
        scenes: list[dict[str, str]] = []
        excluded = self._transfer_promotion_excluded_ids()
        for workspace_id, structured in self._memory._iter_structured_workspaces():
            if self._workspace_excluded_from_transfer_promotion(workspace_id, excluded):
                continue
            raw_scenes = structured._workspace.get("verified_skill_scenes") or []
            if isinstance(raw_scenes, list):
                for item in raw_scenes:
                    if not isinstance(item, dict):
                        continue
                    if normalize_transfer_concept_key(item.get("concept")) != cleaned:
                        continue
                    scene_workspace = str(item.get("workspace_id") or workspace_id).strip()
                    if self._workspace_excluded_from_transfer_promotion(scene_workspace, excluded):
                        continue
                    scenes.append(
                        {
                            "workspace_id": scene_workspace,
                            "scene_key": str(item.get("scene_key") or "default").strip() or "default",
                        }
                    )
        return unique_transfer_scenes(scenes)


    def _should_promote_verified_outcome_to_global(
        self,
        *,
        concepts: list[str],
        workspace_id: str,
        transfer_source_workspace_id: str | None = None,
        transfer_target_workspace_id: str | None = None,
        transfer_source_context: str | None = None,
        transfer_target_context: str | None = None,
        transfer_evidence_summary: str | None = None,
        scenario: str | None = None,
    ) -> bool:
        for concept in concepts:
            if not concept.strip():
                continue
            scene_key = resolve_skill_scene_key(
                transfer_source_workspace_id=transfer_source_workspace_id or "",
                transfer_target_workspace_id=transfer_target_workspace_id or "",
                transfer_source_context=transfer_source_context or "",
                transfer_target_context=transfer_target_context or "",
                transfer_evidence_summary=transfer_evidence_summary or "",
                scenario=scenario or "",
            )
            if should_promote_transferable_skill(
                concept=concept,
                workspace_id=workspace_id,
                current_scene_key=scene_key,
                existing_scenes=self._verified_scenes_for_concept(concept),
                outcome_success=True,
                transfer_source_workspace_id=transfer_source_workspace_id or "",
                transfer_target_workspace_id=transfer_target_workspace_id or "",
                transfer_source_context=transfer_source_context or "",
                transfer_target_context=transfer_target_context or "",
                transfer_evidence_summary=transfer_evidence_summary or "",
                scenario=scenario or "",
            ):
                return True
        return False


    def _persist_transfer_skill_state(
        self,
        *,
        workspace_id: str,
        concept: str,
        language: str | None = None,
        schedule_review: bool = False,
    ) -> dict[str, Any]:
        scenes = self._verified_scenes_for_concept(concept)
        record = build_transfer_skill_state_record(concept=concept, scenes=scenes, language=language)
        review: dict[str, Any] | None = None
        if schedule_review and record["state"] == "transferable":
            review = {
                "concept": concept,
                "reason": record["next"],
                "source": "plan",
                "severity": "medium",
                "linked_context": "transfer",
                "focus_area": concept,
                "task_hint": record["why"],
            }
        workspace_ids = [item for item in record["workspace_ids"] if item]
        if workspace_id not in workspace_ids:
            workspace_ids.append(workspace_id)
        excluded = self._transfer_promotion_excluded_ids()
        historically_excluded = self._transfer_promotion_exclusion_history_ids()
        for target_id in workspace_ids:
            if target_id != workspace_id and (
                self._workspace_excluded_from_transfer_promotion(target_id, excluded)
                or target_id.casefold() in historically_excluded
            ):
                continue
            structured = self._memory._structured_for(target_id)
            payload: dict[str, Any] = {"latest_transfer_state": record}
            if review is not None:
                payload["latest_transfer_review"] = review
            if target_id == workspace_id:
                payload["latest_learning_followup"] = record["next"]
            structured.update_workspace(**payload)
            if target_id != workspace_id:
                self._memory._persist_structured(target_id)
        return record


    def _record_global_verified_outcome(
        self,
        concepts: list[str],
        outcome: str,
        *,
        workspace_id: str = "",
        scene_count: int = 0,
    ) -> None:
        if (outcome or "").strip() in self._GLOBAL_FAILURE_OUTCOMES:
            return
        normalized_concepts = list(dict.fromkeys(item.strip() for item in concepts if item and item.strip()))
        if not normalized_concepts:
            return
        current = self._memory.global_memory()
        recorded_at = utc_now().isoformat()
        capability_profile = dict(current.capability_profile)
        for concept in normalized_concepts:
            key = concept.casefold()
            existing = capability_profile.get(key)
            workspace_ids = list(existing.workspace_ids) if existing else []
            if workspace_id and workspace_id not in workspace_ids:
                workspace_ids.append(workspace_id)
            capability_profile[key] = GlobalMemoryCapability(
                concept=concept,
                verifiedCount=(existing.verified_count if existing else 0) + 1,
                lastOutcome=outcome,
                lastVerifiedAt=recorded_at,
                workspaceIds=workspace_ids,
                sceneCount=max(
                    existing.scene_count if existing else 0,
                    scene_count,
                    len(workspace_ids),
                ),
            )
        growth_history = [
            *current.growth_history,
            GlobalMemoryGrowthRecord(
                outcome=outcome,
                concepts=normalized_concepts,
                verifiedAt=recorded_at,
            ),
        ][-100:]
        self._memory.repository.save_global_memory(
            GlobalMemory(
                ownerId=current.owner_id,
                preferences=current.preferences,
                longTermGoals=current.long_term_goals,
                capabilityProfile=capability_profile,
                growthHistory=growth_history,
                createdAt=current.created_at,
                updatedAt=recorded_at,
            )
        )

