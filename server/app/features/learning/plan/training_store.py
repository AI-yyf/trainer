"""TrainingPlannerStore — plan generation, sub-plans and concept extraction.

Owns the repository handle, the sub-plan surface and every pure helper the
later layers build on (`_phase_is_complete`, `_pace_label`, `_parse_due_at`).
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import datetime
from uuid import uuid4

from ....core.models import (
    EvidenceItem,
    PlanStage,
    SubPlan,
)
from ....features.learning.memory.models import MasteryRecord, utc_now
from ...repository import TrainerRepository
from .models import (
    LearningPlan,
    PlanPhase,
)
from .subplans import (
    delete_subplan,
    get_subplan,
    list_subplans,
    upsert_subplan,
)
from .text import (
    _ZH_CONCEPT_SPLIT,
    _ZH_FALLBACK_CONCEPTS,
    _ZH_GOAL_CLEAN_PREFIX,
    _ZH_GOAL_CLEAN_SUFFIX,
    PHRASE_HINTS,
    STOPWORDS,
)


class TrainingPlannerStore:
    """Plan generation and sub-plan persistence."""

    def __init__(self, repository: TrainerRepository | None = None) -> None:
        self._repository = repository


    def generate_plan(
        self,
        *,
        goal: str,
        weekly_hours: int,
        teaching_style: str,
        direct_answer_policy: str,
        resources: list[object] | None = None,
    ) -> LearningPlan:
        concepts = self._extract_concepts(goal)
        concept_budget = self._concept_budget(weekly_hours)
        anchor = concepts[0] if concepts else "core implementation"
        practice_anchor = concepts[1] if len(concepts) > 1 else anchor
        integration_anchor = concepts[2] if len(concepts) > 2 else practice_anchor

        stage_blueprint = [
            (
                "Foundation",
                f"Build enough vocabulary and one tiny working slice around {anchor}.",
            ),
            (
                "Practice",
                f"Repeat {practice_anchor} through constrained patches with clear feedback.",
            ),
            (
                "Integration",
                f"Combine {integration_anchor} into a project-shaped change you can still review easily.",
            ),
        ]

        phases: list[PlanPhase] = []
        for index, (title, objective) in enumerate(stage_blueprint):
            phase_concepts = self._phase_concepts(
                concepts=concepts,
                stage_index=index,
                concept_budget=concept_budget,
                fallback=anchor,
            )
            phases.append(
                PlanPhase.create(
                    title=title,
                    objective=objective,
                    concepts=phase_concepts,
                    success_criteria=self._success_criteria_for_phase(
                        title=title,
                        concepts=phase_concepts,
                        weekly_hours=weekly_hours,
                    ),
                )
            )

        return LearningPlan.create(
            title=f"Trainer plan for {goal[:60]}",
            objective=goal,
            weekly_hours=weekly_hours,
            direct_answer_policy=direct_answer_policy,
            teaching_style=teaching_style,
            phases=phases,
            metadata={
                "resource_count": len(resources or []),
                "pace": self._pace_label(weekly_hours, due_review_count=0),
                "current_step": f"Land the first visible slice around {anchor}.",
                "why_now": f"Focus on {anchor} first so the learner can verify one small win before expanding.",
                "verify_method": self._success_criteria_for_phase(
                    title=stage_blueprint[0][0],
                    concepts=phases[0].concepts if phases else [anchor],
                    weekly_hours=weekly_hours,
                ),
                "blocked_reason": "",
                "next_after_current": (
                    f"After {practice_anchor}, connect {integration_anchor} into the existing project boundary."
                    if integration_anchor
                    else "After this slice, review and decide whether to widen scope."
                ),
            },
        )


    def freeze_plan(self, plan: LearningPlan) -> LearningPlan:
        plan.frozen = True
        plan.updated_at = utc_now()
        return plan


    def get_subplans_for_plan(self, plan_id: str) -> list[SubPlan]:
        if self._repository is not None:
            return self._repository.list_subplans(plan_id)
        return list_subplans(plan_id)


    def get_subplan(self, plan_id: str, subplan_id: str) -> SubPlan | None:
        if self._repository is not None:
            return self._repository.get_subplan(plan_id, subplan_id)
        return get_subplan(plan_id, subplan_id)


    def create_subplan(self, plan_id: str, subplan: SubPlan) -> SubPlan:
        created = self._normalize_subplan(plan_id, subplan)
        if self._repository is not None:
            self._repository.save_subplan(plan_id, created)
            return created
        return upsert_subplan(plan_id, created)


    def update_subplan(self, plan_id: str, subplan_id: str, subplan: SubPlan) -> SubPlan | None:
        existing = self.get_subplan(plan_id, subplan_id)
        if existing is None:
            return None
        updated = self._normalize_subplan(plan_id, subplan, subplan_id=subplan_id)
        updated = updated.model_copy(update={"created_at": existing.created_at})
        if self._repository is not None:
            self._repository.save_subplan(plan_id, updated)
            return updated
        return upsert_subplan(plan_id, updated)


    def delete_subplan(self, plan_id: str, subplan_id: str) -> bool:
        if self._repository is not None:
            return self._repository.delete_subplan(plan_id, subplan_id)
        return delete_subplan(plan_id, subplan_id)


    def evaluate_subplan_progress(self, subplan: SubPlan, evidence_items: list[EvidenceItem]) -> SubPlan:
        tokens = self._evidence_tokens(evidence_items)
        matched = sum(1 for stage in subplan.stages if self._stage_matches_evidence(stage, evidence_items, tokens))
        total = len(subplan.stages)
        progress = 100.0 if (total <= 0 and evidence_items) else (round((matched / total) * 100.0, 1) if total > 0 else 0.0)
        status = "completed" if progress >= 100.0 else ("active" if progress > 0.0 else (subplan.status or "draft"))
        return subplan.model_copy(update={"progress_percent": progress, "status": status, "updated_at": utc_now().isoformat()})


    def _normalize_subplan(
        self, plan_id: str, subplan: SubPlan, *, subplan_id: str | None = None, created_at: str | None = None,
    ) -> SubPlan:
        normalized = subplan.model_copy(deep=True)
        normalized.id = (subplan_id or normalized.id or f"subplan-{uuid4().hex[:8]}").strip()
        normalized.parent_plan_id = plan_id
        normalized.title = normalized.title.strip() or "Sub-plan"
        normalized.description = normalized.description.strip()
        normalized.stages = [stage.model_copy(deep=True) for stage in normalized.stages]
        normalized.status = normalized.status or "draft"
        normalized.progress_percent = max(0.0, min(100.0, float(normalized.progress_percent or 0.0)))
        normalized.created_at = created_at or normalized.created_at or utc_now().isoformat()
        normalized.updated_at = utc_now().isoformat()
        return normalized


    def _stage_matches_evidence(
        self, stage: PlanStage, evidence_items: list[EvidenceItem], evidence_tokens: list[str],
    ) -> bool:
        normalized_stage = [self._normalize_text(v) for v in (stage.id, stage.title, stage.goal, *stage.outcomes) if v]
        if not normalized_stage:
            return False
        for ev in evidence_items:
            if ev.target_plan_stage_id and ev.target_plan_stage_id.strip() == stage.id.strip():
                return True
            ev_texts = [self._normalize_text(v) for v in (ev.target_plan_stage_id, ev.summary, ev.outcome, ev.source_card_id, *ev.concepts) if v]
            for st_txt in normalized_stage:
                if any(st_txt == et or st_txt in et or et in st_txt for et in ev_texts):
                    return True
                if any(tok and tok in st_txt for tok in evidence_tokens):
                    return True
        return False


    def _evidence_tokens(self, evidence_items: list[EvidenceItem]) -> list[str]:
        tokens: list[str] = []
        for ev in evidence_items:
            for value in (ev.summary, ev.outcome, ev.source_card_id, ev.target_plan_stage_id, *ev.concepts):
                if (norm := self._normalize_text(value)) and norm not in tokens:
                    tokens.append(norm)
        return tokens


    def _normalize_text(self, value: str) -> str:
        return " ".join(str(value or "").replace("_", " ").replace("-", " ").split()).strip().lower()


    def _extract_concepts(self, goal: str) -> list[str]:
        lowered = goal.lower()
        concepts: list[str] = []

        for phrase in PHRASE_HINTS:
            if phrase in lowered:
                concepts.append(phrase)

        if re.search(r"[\u4e00-\u9fff]", goal):
            cleaned_zh = re.sub(r"\s+", " ", str(goal or "")).strip(" 。.!！?？:：;；")
            previous = None
            while cleaned_zh and cleaned_zh != previous:
                previous = cleaned_zh
                cleaned_zh = _ZH_GOAL_CLEAN_PREFIX.sub("", cleaned_zh)
                cleaned_zh = _ZH_GOAL_CLEAN_SUFFIX.sub("", cleaned_zh).strip()
            for segment in _ZH_CONCEPT_SPLIT.split(cleaned_zh):
                part = _ZH_GOAL_CLEAN_PREFIX.sub("", segment.strip()).strip(" 。.!！?？:：;；")
                part = _ZH_GOAL_CLEAN_SUFFIX.sub("", part).strip()
                if len(part) >= 2 and re.search(r"[\u4e00-\u9fff]", part):
                    concepts.append(part[:28].strip())

        tokens = re.findall(r"[a-zA-Z][a-zA-Z0-9_-]+", lowered)
        filtered_tokens = [token for token in tokens if len(token) > 2 and token not in STOPWORDS]
        counter = Counter(filtered_tokens)
        concepts.extend(token for token, _count in counter.most_common(8))

        deduped: list[str] = []
        for concept in concepts:
            normalized = concept.strip()
            if normalized and normalized not in deduped:
                deduped.append(normalized)

        if deduped:
            return deduped[:6]
        if re.search(r"[\u4e00-\u9fff]", goal):
            return list(_ZH_FALLBACK_CONCEPTS)
        return ["problem framing", "implementation", "verification"]


    def _phase_concepts(
        self,
        *,
        concepts: list[str],
        stage_index: int,
        concept_budget: int,
        fallback: str,
    ) -> list[str]:
        ordered = concepts[stage_index::3] + concepts[:stage_index]
        deduped: list[str] = []
        for concept in ordered:
            if concept not in deduped:
                deduped.append(concept)
        return (deduped[:concept_budget] or [fallback])[: max(1, concept_budget)]


    def _success_criteria_for_phase(
        self,
        *,
        title: str,
        concepts: list[str],
        weekly_hours: int,
    ) -> list[str]:
        lead = concepts[0]
        criteria = [
            f"Implement one visible slice that proves {lead}.",
            "Verify the slice with at least one concrete check.",
        ]
        if weekly_hours >= 5 and len(concepts) > 1:
            criteria.append(f"Connect {concepts[1]} without broadening into a refactor.")
        if title == "Integration":
            criteria.append("Explain why this still fits the current project boundary.")
        return criteria


    def _phase_is_complete(self, phase: PlanPhase | None, mastery: list[MasteryRecord]) -> bool:
        if phase is None or not phase.concepts:
            return False
        mastery_map = {item.concept: item.score for item in mastery}
        tracked = [mastery_map.get(concept, 0.0) for concept in phase.concepts[:2]]
        if not tracked:
            return False
        return min(tracked) >= 0.72


    def _concept_budget(self, weekly_hours: int) -> int:
        if weekly_hours <= 3:
            return 1
        if weekly_hours <= 6:
            return 2
        return 3


    def _pace_label(self, weekly_hours: int, due_review_count: int) -> str:
        if due_review_count >= 3:
            return "gentle"
        if weekly_hours >= 8 and due_review_count == 0:
            return "intensive"
        return "steady"


    def _parse_due_at(self, value: str | None) -> datetime:
        if not value:
            return datetime.min.replace(tzinfo=utc_now().tzinfo)
        try:
            return datetime.fromisoformat(value)
        except ValueError:
            return datetime.min.replace(tzinfo=utc_now().tzinfo)


