"""Fail-closed transferable-skill promotion after multi-scene evidence.

A scene is a distinct project/workspace. Frontend and backend must use the
same gate. One project success is never global mastery. A second card, leftover
object, or extra scene key in the same workspace does not promote. Bare transfer
IDs without evidence do not promote.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from ..core.models import GlobalMemory, GlobalMemoryCapability, GlobalMemoryGrowthRecord
from .models import utc_now

if TYPE_CHECKING:
    from .service import MemoryService
    from .structured_memory_service import StructuredMemoryService

DEFAULT_TRANSFER_SCENE_KEY = "default"
TRANSFER_STATES = frozenset({"project_only", "awaiting_second_scene", "transferable"})
_CONCEPT_SEPARATOR_RE = re.compile(r"[-_/:]+")
_CONCEPT_WHITESPACE_RE = re.compile(r"\s+")


def _text(value: Any) -> str:
    return str(value or "").strip()


def _casefold(value: Any) -> str:
    return _text(value).casefold()


def normalize_transfer_concept_key(value: Any) -> str:
    """Normalize concept identifiers so cross-project matching tolerates separator variants."""
    text = _CONCEPT_SEPARATOR_RE.sub(" ", _casefold(value))
    return _CONCEPT_WHITESPACE_RE.sub(" ", text).strip()


def normalize_transfer_skill_state(value: Any) -> str | None:
    normalized = _casefold(value).replace("-", "_")
    return normalized if normalized in TRANSFER_STATES else None


def resolve_skill_scene_key(
    *,
    transfer_source_workspace_id: str = "",
    transfer_target_workspace_id: str = "",
    transfer_source_context: str = "",
    transfer_target_context: str = "",
    transfer_evidence_summary: str = "",
    scenario: str = "",
) -> str:
    source_workspace = _text(transfer_source_workspace_id)
    target_workspace = _text(transfer_target_workspace_id)
    source_context = _text(transfer_source_context)
    target_context = _text(transfer_target_context)
    evidence = _text(transfer_evidence_summary)
    if source_context and target_context and source_context.casefold() != target_context.casefold() and evidence:
        return f"transfer:{target_context.casefold()}"
    if evidence and source_workspace and target_workspace and source_workspace != target_workspace:
        return f"workspace:{target_workspace.casefold()}"
    return DEFAULT_TRANSFER_SCENE_KEY


def unique_transfer_scenes(scenes: list[dict[str, str]] | None) -> list[dict[str, str]]:
    """Collapse to one scene per workspace. Same leftover object cannot mint a second scene."""

    seen: set[str] = set()
    unique: list[dict[str, str]] = []
    for scene in scenes or []:
        workspace_id = _text(scene.get("workspace_id") or scene.get("workspaceId"))
        scene_key = _text(scene.get("scene_key") or scene.get("sceneKey")) or DEFAULT_TRANSFER_SCENE_KEY
        if not workspace_id:
            continue
        key = workspace_id.casefold()
        if key in seen:
            continue
        seen.add(key)
        unique.append({"workspace_id": workspace_id, "scene_key": scene_key})
    return unique


def unique_transfer_workspace_ids(scenes: list[dict[str, str]] | None) -> list[str]:
    return [item["workspace_id"] for item in unique_transfer_scenes(scenes)]


def resolve_transfer_skill_state(scene_count: int) -> str:
    if scene_count >= 2:
        return "transferable"
    if scene_count == 1:
        return "awaiting_second_scene"
    return "project_only"


def should_promote_transferable_skill(
    *,
    concept: str = "",
    workspace_id: str = "",
    current_scene_key: str = "",
    existing_scenes: list[dict[str, str]] | None = None,
    outcome_success: bool = False,
    transfer_source_workspace_id: str = "",
    transfer_target_workspace_id: str = "",
    transfer_source_context: str = "",
    transfer_target_context: str = "",
    transfer_evidence_summary: str = "",
    scenario: str = "",
) -> bool:
    if not outcome_success:
        return False
    cleaned_concept = _text(concept)
    cleaned_workspace = _text(workspace_id)
    if not cleaned_concept or not cleaned_workspace:
        return False
    current = {
        "workspace_id": cleaned_workspace,
        "scene_key": _text(current_scene_key)
        or resolve_skill_scene_key(
            transfer_source_workspace_id=transfer_source_workspace_id,
            transfer_target_workspace_id=transfer_target_workspace_id,
            transfer_source_context=transfer_source_context,
            transfer_target_context=transfer_target_context,
            transfer_evidence_summary=transfer_evidence_summary,
            scenario=scenario,
        ),
    }
    return len(unique_transfer_workspace_ids([*(existing_scenes or []), current])) >= 2


def describe_transfer_skill_state(
    state: str,
    concept: str = "",
    language: str | None = None,
) -> dict[str, str]:
    zh = (language or "").strip() == "zh-CN"
    named = _text(concept)
    if state == "transferable":
        return {
            "label": "可迁移" if zh else "Transferable",
            "why": (
                f"「{named}」已在多个场景得到验证。"
                if named and zh
                else f'"{named}" has evidence in more than one scene.'
                if named
                else "这项能力已在多个场景得到验证。"
                if zh
                else "This skill has evidence in more than one scene."
            ),
            "next": (
                "安排复习，或在新挑战里再应用一次。"
                if zh
                else "Schedule a review, or apply it in a new challenge."
            ),
        }
    if state == "awaiting_second_scene":
        return {
            "label": "仍属当前项目" if zh else "Project-scoped",
            "why": (
                f"「{named}」目前只在这个项目里验证过。"
                if named and zh
                else f'"{named}" is verified in this project only.'
                if named
                else "这次成功只停在当前项目。"
                if zh
                else "This success stays in the current project."
            ),
            "next": (
                "再到另一个工作区验证，才能记为可迁移能力。"
                if zh
                else "Confirm it in another workspace before treating it as transferable."
            ),
        }
    return {
        "label": "项目内证据" if zh else "Project evidence",
        "why": "这条证据留在当前项目。" if zh else "This evidence stays in the current project.",
        "next": (
            "继续在这里做；全局迁移需要第二个场景。"
            if zh
            else "Keep working here; global transfer needs a second scene."
        ),
    }


def build_transfer_skill_state_record(
    *,
    concept: str,
    scenes: list[dict[str, str]],
    language: str | None = None,
) -> dict[str, Any]:
    unique = unique_transfer_scenes(scenes)
    state = resolve_transfer_skill_state(len(unique_transfer_workspace_ids(unique)))
    copy = describe_transfer_skill_state(state, concept, language)
    return {
        "concept": _text(concept),
        "state": state,
        "scene_count": len(unique),
        "workspace_ids": list(dict.fromkeys(item["workspace_id"] for item in unique)),
        "scene_keys": list(dict.fromkeys(item["scene_key"] for item in unique)),
        "why": copy["why"],
        "next": copy["next"],
    }


def normalize_transfer_skill_state_record(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    state = normalize_transfer_skill_state(value.get("state"))
    concept = _text(value.get("concept"))
    if not state or not concept:
        return None
    scene_count = value.get("scene_count", value.get("sceneCount"))
    workspace_ids = value.get("workspace_ids", value.get("workspaceIds"))
    scene_keys = value.get("scene_keys", value.get("sceneKeys"))
    return {
        "concept": concept,
        "state": state,
        "scene_count": int(scene_count) if isinstance(scene_count, int) and scene_count >= 0 else 0,
        "workspace_ids": [item for item in workspace_ids if str(item).strip()]
        if isinstance(workspace_ids, list)
        else [],
        "scene_keys": [item for item in scene_keys if str(item).strip()] if isinstance(scene_keys, list) else [],
        "why": _text(value.get("why")),
        "next": _text(value.get("next")),
    }


def apply_transfer_skill_to_coach_orientation(
    orientation: dict[str, Any],
    transfer: dict[str, Any] | None,
) -> dict[str, Any]:
    if not transfer or _text(orientation.get("state")) != "ready":
        return orientation
    why = _text(transfer.get("why"))
    nxt = _text(transfer.get("next"))
    state = _text(transfer.get("state"))
    object_kind = _text(orientation.get("object_kind") or orientation.get("objectKind"))
    advanced_key = "advanced_where" if "advanced_where" in orientation else "advancedWhere"
    next_key = "next_step" if "next_step" in orientation else "nextStep"
    existing_advanced = _text(orientation.get(advanced_key))
    advanced = " · ".join(part for part in (existing_advanced, why) if part)
    updated = dict(orientation)
    if state == "transferable" and object_kind in {"conversation", "plan"}:
        updated[next_key] = nxt or updated.get(next_key)
        updated[advanced_key] = advanced
        return updated
    if state in {"awaiting_second_scene", "transferable"}:
        updated[advanced_key] = advanced
    return updated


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

