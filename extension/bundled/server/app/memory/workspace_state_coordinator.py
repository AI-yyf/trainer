from __future__ import annotations

import logging
from datetime import datetime
from typing import TYPE_CHECKING, Any

from ..core.models import (
    ResourceRecord,
    TeachingKnowledgeAsset,
    UserProfile,
    WorkspaceUnderstandingSnapshot,
)
from ..core.workspace_plan_chrome import (
    ADAPTATION_GUIDE_KEY,
    AFFECT_STATE_KEY,
    COACH_FOCUS_KEY,
    COACH_TURN_KEY,
    COACHING_ADAPTATION_KEY,
    COACHING_FOCUS_KEY,
    CURRENT_TASK_KEY,
    EVALUATION_KEY,
    LEARNER_STATE_KEY,
    NEXT_STEP_HINT_KEY,
    PRINCIPLE_NOTES_KEY,
    PROJECT_SOURCES_KEY,
    STREAMING_CHECKPOINT_KEY,
    TEACHING_DECISION_KEY,
    TONE_DECISION_KEY,
    TRAINING_CHROME_KEY,
)
from ..core.workspace_runtime_checkpoints import (
    apply_training_chrome_scope,
    build_streaming_checkpoint,
    normalize_provider_capability_recovery,
    normalize_streaming_checkpoint,
    recover_streaming_checkpoint_after_restart,
    select_training_chrome_for_scope,
    select_training_record_for_scope,
)
from ..core.workspace_runtime_records import (
    normalize_latest_adaptation_guide,
    normalize_latest_affect_state,
    normalize_latest_coach_focus,
    normalize_latest_coach_turn,
    normalize_latest_coaching_adaptation,
    normalize_latest_current_task,
    normalize_latest_learner_state,
    normalize_latest_next_step_hint,
    normalize_latest_principle_notes,
    normalize_latest_project_sources,
    normalize_latest_teaching_decision,
    normalize_latest_tone_decision,
    select_latest_adaptation_guide,
    select_latest_affect_state,
    select_latest_coach_focus,
    select_latest_coach_turn,
    select_latest_coaching_adaptation,
    select_latest_coaching_focus,
    select_latest_current_task,
    select_latest_evaluation,
    select_latest_learner_state,
    select_latest_next_step_hint,
    select_latest_principle_notes,
    select_latest_project_sources,
    select_latest_teaching_decision,
    select_latest_tone_decision,
    select_provider_capability_for_scope,
    select_streaming_checkpoint_for_scope,
)
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    PROVIDER_CAPABILITY_KEY,
    normalize_plan_runtime_recovery,
    select_plan_runtime_for_scope,
    stamp_workspace_scope,
)
from .models import (
    UserFeedbackRecord,
    WeaknessRecord,
    utc_now,
)
from .proactive_budget import (
    PROACTIVE_BUDGET_KEY,
)
from .proactive_budget import (
    record_proactive_nudge as merge_proactive_nudge,
)
from .review_intervention import (
    REVIEW_INTERVENTION_KEY,
    merge_review_offer,
    merge_review_refusal,
)
from .semantic_helpers import (
    _normalize_source_freshness,
)
from .structured_memory_service import (
    StructuredMemoryService,
)

logger = logging.getLogger(__name__)

_PRESSURE_NORMALIZER_SPECS: tuple[tuple[str, str, Any], ...] = (
    ("current_task", CURRENT_TASK_KEY, normalize_latest_current_task),
    ("affect_state", AFFECT_STATE_KEY, normalize_latest_affect_state),
    ("learner_state", LEARNER_STATE_KEY, normalize_latest_learner_state),
    ("teaching_decision", TEACHING_DECISION_KEY, normalize_latest_teaching_decision),
    ("tone_decision", TONE_DECISION_KEY, normalize_latest_tone_decision),
    ("adaptation_guide", ADAPTATION_GUIDE_KEY, normalize_latest_adaptation_guide),
    ("project_sources", PROJECT_SOURCES_KEY, normalize_latest_project_sources),
    ("principle_notes", PRINCIPLE_NOTES_KEY, normalize_latest_principle_notes),
    ("coach_focus", COACH_FOCUS_KEY, normalize_latest_coach_focus),
    ("coach_turn", COACH_TURN_KEY, normalize_latest_coach_turn),
    ("next_step_hint", NEXT_STEP_HINT_KEY, normalize_latest_next_step_hint),
    ("coaching_adaptation", COACHING_ADAPTATION_KEY, normalize_latest_coaching_adaptation),
)

_LATEST_FACT_SPECS: tuple[tuple[str, tuple[str, ...], Any], ...] = (
    (CURRENT_TASK_KEY, ("latestCurrentTask", "current_task", "currentTask"), select_latest_current_task),
    (COACHING_FOCUS_KEY, ("latestCoachingFocus",), select_latest_coaching_focus),
    (EVALUATION_KEY, ("latestEvaluation",), select_latest_evaluation),
    (LEARNER_STATE_KEY, ("latestLearnerState",), select_latest_learner_state),
    (TEACHING_DECISION_KEY, ("latestTeachingDecision",), select_latest_teaching_decision),
    (AFFECT_STATE_KEY, ("latestAffectState",), select_latest_affect_state),
    (TONE_DECISION_KEY, ("latestToneDecision",), select_latest_tone_decision),
    (ADAPTATION_GUIDE_KEY, ("latestAdaptationGuide",), select_latest_adaptation_guide),
    (PROJECT_SOURCES_KEY, ("latestProjectSources",), select_latest_project_sources),
    (PRINCIPLE_NOTES_KEY, ("latestPrincipleNotes",), select_latest_principle_notes),
    (COACH_FOCUS_KEY, ("latestCoachFocus",), select_latest_coach_focus),
    (COACH_TURN_KEY, ("latestCoachTurn",), select_latest_coach_turn),
    (NEXT_STEP_HINT_KEY, ("latestNextStepHint",), select_latest_next_step_hint),
    (COACHING_ADAPTATION_KEY, ("latestCoachingAdaptation",), select_latest_coaching_adaptation),
)

if TYPE_CHECKING:
    from .service import MemoryService


class WorkspaceStateCoordinator:
    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def record_teaching_asset(
        self,
        workspace_id: str | None,
        asset: TeachingKnowledgeAsset,
    ) -> TeachingKnowledgeAsset:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        return self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset)


    def record_teaching_assets_from_resource(
        self,
        workspace_id: str | None,
        resource: ResourceRecord,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        saved_assets: list[TeachingKnowledgeAsset] = []
        if not resource.knowledge_fragments:
            return []
        blocking_quality_flags = {
            "duplicate",
            "source_conflict",
            "fetch_failed",
            "blocked_source",
            "network_disabled",
            "placeholder",
            "no_content",
        }
        if any(flag in blocking_quality_flags for flag in resource.quality_flags):
            return []
        if resource.trust_score < 0.35:
            return []
        fragments = [
            fragment
            for fragment in resource.knowledge_fragments[:3]
            if isinstance(fragment, dict) and str(fragment.get("snippet", "")).strip()
        ]
        if not fragments:
            return []
        focus_area = resource.name.strip() or resource.kind
        for index, fragment in enumerate(fragments):
            snippet = str(fragment.get("snippet", "")).strip()
            source = str(fragment.get("source", resource.canonical_source or resource.source)).strip()
            trust_score = float(fragment.get("trust_score", resource.trust_score) or resource.trust_score)
            kind = "concept_card" if index == 0 else "explanation_recipe" if index == 1 else "common_pitfall"
            asset = TeachingKnowledgeAsset(
                kind=kind,
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{resource.name} · {kind.replace('_', ' ')}",
                summary=snippet,
                concept_card=snippet if kind == "concept_card" else "",
                explanation_recipe=snippet if kind == "explanation_recipe" else "",
                common_pitfall=snippet if kind == "common_pitfall" else "",
                why_it_matters=str(fragment.get("why_it_matters", "") or "").strip(),
                example=snippet,
                origin="resource",
                source_key=f"resource::{resource.id}::{kind}::{index}",
                source_ids=[resource.id],
                source_fragments=[source],
                evidence_snippets=[
                    snippet,
                    str(fragment.get("summary", "") or "").strip(),
                    str(fragment.get("why_it_matters", "") or "").strip(),
                ],
                retrieval_hints=[
                    focus_area,
                    resource.kind,
                    *resource.tags[:2],
                ],
                source_summary=str(fragment.get("summary", "") or snippet).strip(),
                source_quality_flags=[
                    str(flag).strip()
                    for flag in fragment.get("quality_flags", resource.quality_flags)
                    if str(flag).strip()
                ],
                source_freshness=_normalize_source_freshness(
                    fragment.get("freshness", resource.freshness) or resource.freshness
                ),
                source_retrieved_at=(
                    str(fragment.get("fetched_at", resource.fetched_at)).strip()
                    if fragment.get("fetched_at", resource.fetched_at)
                    else None
                ),
                tags=[resource.kind, *(resource.tags[:2])],
                focus_area=focus_area,
                scenario="resource_ingest",
                trust_score=trust_score,
            )
            saved_assets.append(self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset))
        return saved_assets


    def record_teaching_assets_from_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        saved_assets: list[TeachingKnowledgeAsset] = []
        for index, opportunity in enumerate(understanding.training_opportunities[:2]):
            title = opportunity.strip()
            if not title:
                continue
            asset = TeachingKnowledgeAsset(
                kind="exercise_seed",
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{title} · exercise seed",
                summary=title,
                exercise_seed=title,
                explanation_recipe=title,
                why_it_matters=understanding.repo_summary or understanding.resource_brief,
                example=understanding.entry_points[index] if index < len(understanding.entry_points) else "",
                anti_pattern=understanding.risk_zones[index] if index < len(understanding.risk_zones) else "",
                focus_area=title,
                scenario="workspace_understanding",
                origin="workspace_understanding",
                source_key=f"understanding::{resolved_workspace_id}::{index}::{title.lower()}",
                source_ids=[],
                source_fragments=list(understanding.entry_points[:2]),
                evidence_snippets=[
                    title,
                    understanding.repo_summary,
                    understanding.resource_brief,
                ],
                retrieval_hints=[
                    title,
                    "workspace",
                    *understanding.entry_points[:2],
                ],
                source_summary=understanding.repo_summary or understanding.resource_brief or title,
                tags=["workspace", "training-opportunity"],
                trust_score=0.65,
            )
            saved_assets.append(self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset))
        for index, risk in enumerate(understanding.risk_zones[:1]):
            title = risk.strip()
            if not title:
                continue
            asset = TeachingKnowledgeAsset(
                kind="common_pitfall",
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{title} · pitfall",
                summary=title,
                common_pitfall=title,
                explanation_recipe=understanding.resource_brief or understanding.repo_summary,
                why_it_matters=understanding.resource_brief or understanding.repo_summary,
                focus_area=title,
                scenario="workspace_risk",
                origin="workspace_understanding",
                source_key=f"risk::{resolved_workspace_id}::{index}::{title.lower()}",
                source_ids=[],
                source_fragments=list(understanding.risk_zones[:2]),
                evidence_snippets=[
                    title,
                    understanding.resource_brief,
                ],
                retrieval_hints=[
                    title,
                    "workspace-risk",
                    *understanding.entry_points[:2],
                ],
                source_summary=understanding.resource_brief or understanding.repo_summary or title,
                tags=["workspace", "pitfall"],
                trust_score=0.62,
            )
            saved_assets.append(self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset))
        return saved_assets


    def record_teaching_assets_from_reflection(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        cleaned_focus = (focus_area or "").strip()
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_review_note = (review_note or "").strip()
        if not (cleaned_focus or cleaned_summary or cleaned_next_step or cleaned_review_note):
            return []
        title_anchor = cleaned_focus or scenario or "coach-reflection"
        assets: list[TeachingKnowledgeAsset] = []
        scope = "general" if scenario in {"principle", "review"} and not cleaned_focus else "project"
        if cleaned_summary:
            assets.append(
                TeachingKnowledgeAsset(
                    kind="concept_card",
                    scope=scope,
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · reflection",
                    summary=cleaned_summary,
                    concept_card=cleaned_summary,
                    explanation_recipe=cleaned_next_step or cleaned_summary,
                    why_it_matters=cleaned_review_note or cleaned_next_step or cleaned_summary,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="reflection",
                    source_key=f"reflection::{resolved_workspace_id}::{scenario}::{cleaned_focus or title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_next_step, cleaned_review_note] if cleaned_review_note else [cleaned_next_step],
                    evidence_snippets=[cleaned_summary, cleaned_next_step, cleaned_review_note],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, "reflection"],
                    source_summary=cleaned_review_note or cleaned_next_step or cleaned_summary,
                    tags=["reflection", scenario],
                    trust_score=0.55,
                )
            )
        if cleaned_review_note:
            assets.append(
                TeachingKnowledgeAsset(
                    kind="common_pitfall",
                    scope="project",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · pitfall",
                    summary=cleaned_review_note,
                    common_pitfall=cleaned_review_note,
                    explanation_recipe=cleaned_next_step or cleaned_summary,
                    why_it_matters=cleaned_summary or cleaned_next_step or cleaned_review_note,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="reflection",
                    source_key=f"reflection-pitfall::{resolved_workspace_id}::{scenario}::{cleaned_focus or title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_review_note],
                    evidence_snippets=[cleaned_review_note, cleaned_summary, cleaned_next_step],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, "pitfall"],
                    source_summary=cleaned_review_note,
                    tags=["reflection", "pitfall"],
                    trust_score=0.6,
                )
            )
        return [self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset) for asset in assets]


    def record_teaching_assets_from_learning_outcome(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        outcome: str,
        summary: str,
        next_step: str,
        checks: list[str] | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        cleaned_focus = (focus_area or "").strip()
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_verified = (verified_result or "").strip()
        cleaned_blocker = (blocked_reason or "").strip()
        normalized_outcome = outcome.strip().lower()
        title_anchor = cleaned_focus or scenario or normalized_outcome or "learning-outcome"
        assets: list[TeachingKnowledgeAsset] = []
        success_outcomes = {"code_landed", "tests_passed", "concept_answered_correctly"}

        if normalized_outcome in success_outcomes and (cleaned_verified or cleaned_summary):
            assets.append(
                TeachingKnowledgeAsset(
                    kind="implementation_pattern",
                    scope="project",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · verified pattern",
                    summary=cleaned_verified or cleaned_summary,
                    implementation_pattern=cleaned_verified or cleaned_summary,
                    explanation_recipe=cleaned_next_step or cleaned_verified or cleaned_summary,
                    why_it_matters=(
                        "This pattern already produced a verified result and should be reused before widening scope."
                    ),
                    example="; ".join(item.strip() for item in (checks or []) if item and item.strip()) or cleaned_verified,
                    anti_pattern=cleaned_blocker,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="learning_outcome",
                    source_key=f"learning-pattern::{resolved_workspace_id}::{scenario}::{title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_summary, cleaned_next_step] if cleaned_next_step else [cleaned_summary],
                    evidence_snippets=[
                        cleaned_verified or cleaned_summary,
                        "; ".join(item.strip() for item in (checks or []) if item and item.strip()),
                        cleaned_blocker,
                    ],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, normalized_outcome, "verified-pattern"],
                    source_summary=cleaned_verified or cleaned_summary,
                    tags=["learning-outcome", "verified-pattern", scenario or normalized_outcome],
                    trust_score=0.74 if cleaned_verified else 0.68,
                )
            )

        if normalized_outcome == "concept_answered_correctly" and (cleaned_summary or cleaned_next_step):
            assets.append(
                TeachingKnowledgeAsset(
                    kind="explanation_recipe",
                    scope="personal",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · explanation recipe",
                    summary=cleaned_summary or cleaned_next_step,
                    explanation_recipe=cleaned_summary or cleaned_next_step,
                    why_it_matters="This explanation worked well enough for the learner to explain the concept back.",
                    example=cleaned_next_step or cleaned_summary,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="learning_outcome",
                    source_key=f"learning-explanation::{resolved_workspace_id}::{scenario}::{title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_summary, cleaned_next_step] if cleaned_next_step else [cleaned_summary],
                    evidence_snippets=[cleaned_summary, cleaned_next_step],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, normalized_outcome, "explanation"],
                    source_summary=cleaned_summary or cleaned_next_step,
                    tags=["learning-outcome", "explanation", scenario or normalized_outcome],
                    trust_score=0.7,
                )
            )

        return [self._memory._catalog._save_teaching_asset(resolved_workspace_id, asset) for asset in assets]


    def profile(self, workspace_id: str) -> UserProfile | None:
        personal_service = getattr(self, "personal_memory_service", None)
        if personal_service is not None:
            return personal_service.effective_user_profile(workspace_id)
        return self._memory.repository.get_profile(workspace_id)


    def weaknesses(self, workspace_id: str) -> list[str]:
        return list(self._memory.snapshot(workspace_id, readonly=True).weaknesses)


    def weakness_records(self, workspace_id: str) -> list[WeaknessRecord]:
        return list(self._memory._structured_for(workspace_id)._weaknesses.values())


    def reviews(self, workspace_id: str) -> list[str]:
        snapshot = self._memory.snapshot(workspace_id, readonly=True)
        if snapshot.due_reviews:
            return [
                f"{item.concept}: {item.reason}"
                + (f" (due {item.due_at})" if item.due_at else "")
                for item in snapshot.due_reviews[:4]
            ]
        return list(snapshot.reflections) if snapshot.reflections else [
            "Spec adherence before code style",
            "Boundary conditions before convenience helpers",
            "Reflection recorded after each pass",
        ]


    def save_workspace_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        structured.update_workspace(
            workspace_id=resolved_workspace_id,
            workspace_understanding=understanding.model_dump(),
        )
        self.record_teaching_assets_from_understanding(resolved_workspace_id, understanding)
        self._memory._persist_structured(resolved_workspace_id)


    def record_profile(self, workspace_id: str, profile: UserProfile) -> None:
        self._memory.repository.save_profile(workspace_id, profile)
        self._memory._structured_for(workspace_id).update_profile(**profile.model_dump())
        personal_service = getattr(self, "personal_memory_service", None)
        if personal_service is not None:
            current_global = personal_service.get_profile()
            merged_goals = list(
                dict.fromkeys(
                    [
                        goal
                        for goal in [
                            profile.long_term_goal,
                            *profile.long_term_goals,
                            *current_global.long_term_goals,
                        ]
                        if str(goal or "").strip()
                    ]
                )
            )
            merged_libraries = list(
                dict.fromkeys(
                    [
                        lib
                        for lib in [*current_global.preferred_libraries, *profile.preferred_libraries]
                        if str(lib or "").strip()
                    ]
                )
            )
            personal_service.update_profile(
                workspace_id=workspace_id,
                background=profile.background or current_global.background,
                long_term_goals=merged_goals,
                weekly_hours=profile.weekly_hours,
                teaching_style=profile.teaching_style,
                answer_policy=profile.answer_policy,
                preferred_libraries=merged_libraries,
            )
            if profile.target_project:
                personal_service.update_project_override(
                    workspace_id,
                    target_project=profile.target_project,
                    long_term_goal=profile.long_term_goal,
                )
        self._memory._persist_structured(workspace_id)


    def structured_for_workspace(self, workspace_id: str) -> StructuredMemoryService:
        return self._memory._structured_for(workspace_id)


    def record_user_feedback(self, *, workspace_id: str, **feedback: Any) -> UserFeedbackRecord:
        record = self._memory._structured_for(workspace_id).record_user_feedback(**feedback)
        self._memory._persist_structured(workspace_id)
        return record


    def update_workspace_state(self, workspace_id: str, **workspace_patch: Any) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        updated = structured.update_workspace(**workspace_patch)
        self._memory._persist_structured(workspace_id)
        return updated


    def mark_workspace_active(self, workspace_id: str, *, now: datetime | None = None) -> None:
        structured = self._memory._structured_for(workspace_id)
        structured.update_workspace(last_active_at=(now or utc_now()).isoformat())
        self._memory._persist_structured(workspace_id)


    def record_review_offer(
        self,
        workspace_id: str,
        *,
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_review_offer(
            structured._workspace.get(REVIEW_INTERVENTION_KEY),
            now=moment,
            session_id=session_id,
        )
        structured.update_workspace(
            review_intervention=state,
            last_active_at=moment.isoformat(),
        )
        self._memory._persist_structured(workspace_id)


    def record_proactive_nudge(
        self,
        workspace_id: str,
        *,
        kind: str,
        dedup_key: str,
        session_id: str = "",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_proactive_nudge(
            structured._workspace.get(PROACTIVE_BUDGET_KEY),
            now=moment,
            kind=kind,
            dedup_key=dedup_key,
            session_id=session_id,
        )
        structured.update_workspace(
            **{
                PROACTIVE_BUDGET_KEY: state,
                "last_active_at": moment.isoformat(),
            }
        )
        self._memory._persist_structured(workspace_id)
        return state


    def record_review_refusal(
        self,
        workspace_id: str,
        *,
        reason: str = "decline",
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_review_refusal(
            structured._workspace.get(REVIEW_INTERVENTION_KEY),
            now=moment,
            reason=reason,
            session_id=session_id,
        )
        structured.update_workspace(
            review_intervention=state,
            last_active_at=moment.isoformat(),
        )
        self._memory._persist_structured(workspace_id)


    def persist_turn_context_pressure(
        self,
        workspace_id: str,
        *,
        current_task: Any = None,
        affect_state: Any = None,
        learner_state: Any = None,
        teaching_decision: Any = None,
        tone_decision: Any = None,
        adaptation_guide: Any = None,
        project_sources: Any = None,
        principle_notes: Any = None,
        coach_focus: Any = None,
        coach_turn: Any = None,
        next_step_hint: Any = None,
        coaching_adaptation: Any = None,
    ) -> dict[str, Any]:
        """Persist the turn's current task, affect, and teaching chrome onto workspace latest_* facts."""
        inputs = {
            "current_task": current_task,
            "affect_state": affect_state,
            "learner_state": learner_state,
            "teaching_decision": teaching_decision,
            "tone_decision": tone_decision,
            "adaptation_guide": adaptation_guide,
            "project_sources": project_sources,
            "principle_notes": principle_notes,
            "coach_focus": coach_focus,
            "coach_turn": coach_turn,
            "next_step_hint": next_step_hint,
            "coaching_adaptation": coaching_adaptation,
        }
        patch: dict[str, Any] = {}
        for arg_name, storage_key, normalizer in _PRESSURE_NORMALIZER_SPECS:
            record = normalizer(inputs[arg_name], workspace_id, adopt_scope=True)
            if record is not None:
                patch[storage_key] = record
        if AFFECT_STATE_KEY in patch:
            patch["task_urgency"] = patch[AFFECT_STATE_KEY].get("urgency_level") or "medium"
        if not patch:
            return dict(self._memory._structured_for(workspace_id)._workspace)
        return self.update_workspace_state(workspace_id, **patch)


    def persist_provider_capability_recovery(
        self,
        workspace_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        stamped = {
            **payload,
            "workspace_id": workspace_id,
            "provider_profile_id": (
                payload.get("provider_profile_id")
                or payload.get("providerProfileId")
                or payload.get("profile_id")
                or payload.get("profileId")
                or ""
            ),
        }
        record = normalize_provider_capability_recovery(stamped)
        if record is None:
            return None
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        existing = normalize_provider_capability_recovery(
            self._memory._structured_for(workspace_id)._workspace.get(PROVIDER_CAPABILITY_KEY)
        )
        if existing:
            record["revision"] = int(existing.get("revision") or 0) + 1
        self.update_workspace_state(workspace_id, **{PROVIDER_CAPABILITY_KEY: record})
        return record


    def persist_streaming_checkpoint(
        self,
        workspace_id: str,
        *,
        request_id: str,
        phase: str,
        checkpoint_id: str = "",
        session_id: str = "",
        stream_message_id: str = "",
        stop_reason: str = "",
        error: str = "",
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        record = build_streaming_checkpoint(
            request_id=request_id,
            phase=phase,
            existing=structured._workspace.get(STREAMING_CHECKPOINT_KEY)
            if isinstance(structured._workspace.get(STREAMING_CHECKPOINT_KEY), dict)
            else None,
            checkpoint_id=checkpoint_id,
            session_id=session_id,
            stream_message_id=stream_message_id,
            stop_reason=stop_reason,
            error=error,
            workspace_id=workspace_id,
            provider_profile_id=provider_profile_id,
            provider_name=provider_name,
            base_url=base_url,
            model=model,
        )
        if record is None:
            return None
        structured.update_workspace(**{STREAMING_CHECKPOINT_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record


    def recover_workspace_facts(self, workspace_id: str) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        streaming = recover_streaming_checkpoint_after_restart(
            structured._workspace.get(STREAMING_CHECKPOINT_KEY)
        )
        if streaming and streaming != structured._workspace.get(STREAMING_CHECKPOINT_KEY):
            structured.update_workspace(**{STREAMING_CHECKPOINT_KEY: streaming})
            self._memory._persist_structured(workspace_id)
        workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
        chrome = apply_training_chrome_scope(workspace, workspace_id)
        return {
            PLAN_RUNTIME_KEY: stamp_workspace_scope(
                normalize_plan_runtime_recovery(workspace.get(PLAN_RUNTIME_KEY)),
                workspace_id,
            ),
            PROVIDER_CAPABILITY_KEY: stamp_workspace_scope(
                normalize_provider_capability_recovery(
                    workspace.get(PROVIDER_CAPABILITY_KEY)
                ),
                workspace_id,
            ),
            STREAMING_CHECKPOINT_KEY: stamp_workspace_scope(
                normalize_streaming_checkpoint(
                    workspace.get(STREAMING_CHECKPOINT_KEY)
                ),
                workspace_id,
            ),
            TRAINING_CHROME_KEY: chrome.get(TRAINING_CHROME_KEY),
            "latest_training_handoff": chrome.get("latest_training_handoff"),
            "latest_training_next_hop": chrome.get("latest_training_next_hop"),
            "selected_card_title": chrome.get("selected_card_title") or "",
            **{
                key: selector(
                    next(
                        (workspace.get(name) for name in (key, *aliases) if workspace.get(name)),
                        None,
                    ),
                    workspace_id,
                )
                for key, aliases, selector in _LATEST_FACT_SPECS
            },
        }


    def recover_workspace_facts_for_scope(
        self,
        workspace_id: str,
        *,
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any]:
        recovered = self.recover_workspace_facts(workspace_id)
        training_chrome = select_training_chrome_for_scope(
            recovered.get(TRAINING_CHROME_KEY),
            workspace_id,
        )
        return {
            PLAN_RUNTIME_KEY: select_plan_runtime_for_scope(
                recovered.get(PLAN_RUNTIME_KEY),
                workspace_id,
            ),
            PROVIDER_CAPABILITY_KEY: select_provider_capability_for_scope(
                recovered.get(PROVIDER_CAPABILITY_KEY),
                workspace_id=workspace_id,
                provider_profile_id=provider_profile_id,
                provider_name=provider_name,
                base_url=base_url,
                model=model,
            ),
            STREAMING_CHECKPOINT_KEY: select_streaming_checkpoint_for_scope(
                recovered.get(STREAMING_CHECKPOINT_KEY),
                workspace_id=workspace_id,
                provider_profile_id=provider_profile_id,
                provider_name=provider_name,
                base_url=base_url,
                model=model,
            ),
            TRAINING_CHROME_KEY: training_chrome,
            "latest_training_handoff": select_training_record_for_scope(
                recovered.get("latest_training_handoff"),
                workspace_id,
            ),
            "latest_training_next_hop": select_training_record_for_scope(
                recovered.get("latest_training_next_hop"),
                workspace_id,
            ),
            "selected_card_title": (training_chrome or {}).get("selected_card_title") or "",
            **{
                key: selector(recovered.get(key), workspace_id)
                for key, _aliases, selector in _LATEST_FACT_SPECS
            },
        }

