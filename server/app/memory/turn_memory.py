"""Turn, reflection, coach-settings, feedback, provenance, and workspace recovery state."""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from ..core.models import (
    ChatMessage,
    CoachDefaults,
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
    normalize_latest_coaching_focus,
    normalize_latest_current_task,
    normalize_latest_evaluation,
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
from ..llm.turn_grounding import (
    FACT_PROVENANCES,
    MEMORY_PROVENANCE_CONFLICTED_CLAIMS,
    MEMORY_PROVENANCE_FIELDS,
    MEMORY_PROVENANCE_GROUNDING_OUTCOME,
    OUTCOME_CORRECTED,
    OUTCOME_GROUNDED,
    PROVENANCE_LEARNER_PROVIDED,
    PROVENANCE_LOCAL_FALLBACK,
    PROVENANCE_MODEL_CLAIM,
    PROVENANCE_TOOL_VERIFIED,
    sanitize_memory_anchor,
)
from .models import UserFeedbackRecord, WeaknessRecord, utc_now
from .proactive_review import (
    PROACTIVE_BUDGET_KEY,
    REVIEW_INTERVENTION_KEY,
    merge_review_offer,
    merge_review_refusal,
)
from .proactive_review import (
    record_proactive_nudge as merge_proactive_nudge,
)
from .snapshot_derivation import _normalize_text_items
from .structured_memory_service import StructuredMemoryService

logger = logging.getLogger(__name__)

ExplanationFeedback = Literal["too_hard", "too_simple"]

_BACKED_PROVENANCES = frozenset({PROVENANCE_TOOL_VERIFIED, PROVENANCE_LEARNER_PROVIDED})
_COACH_DEFAULT_PREF_FIELDS = (
    "memory_scope",
    "working_set_mode",
    "review_cadence",
    "review_reminder_mode",
)

_NOTE_EXPLICIT_REJECTED = (
    r"\b(?:do not|don't|dont|not now|no)\b.{0,48}\b(?:learning\s+)?notes?\b",
    r"(?:\u4e0d\u8981|\u4e0d\u9700\u8981|\u5148\u4e0d\u8981|\u6682\u65f6\u4e0d\u8981).{0,36}(?:\u5b66\u4e60\u7b14\u8bb0|\u5b66\u4e60\u8bb0\u5f55|\u7b14\u8bb0)",
)
_NOTE_EXPLANATION_PREFIXES = (
    "what is",
    "what are",
    "how does",
    "explain",
    "\u4ec0\u4e48\u662f",
    "\u600e\u4e48\u7528",
    "\u5982\u4f55\u4f7f\u7528",
    "\u4ecb\u7ecd",
)
_NOTE_NOUNS = (
    "learning note",
    "learning notes",
    "coach note",
    "teaching note",
    "\u5b66\u4e60\u7b14\u8bb0",
    "\u5b66\u4e60\u8bb0\u5f55",
)
_NOTE_EXPLICIT_EN = (
    r"\b(?:record|save|write\s+down|capture)\s+(?:this\s+as\s+)?(?:a|an|one)?\s*(?:learning|coach|teaching|lecture)?\s*notes?\b",
    r"\bremember\s+this\s+as\s+a\s+(?:learning\s+)?note\b",
    r"\bsave\s+(?:this|that|it|the\s+lecture|the\s+explanation)\s+(?:as\s+a\s+(?:learning|lecture)?\s*note|to\s+(?:my\s+)?(?:library|resources))\b",
)
_NOTE_EXPLICIT_ZH = (
    "\u8bb0\u4e0b\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u8bb0\u5f55\u4e00\u6761\u5b66\u4e60\u8bb0\u5f55",
    "\u4fdd\u5b58\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u5e2e\u6211\u8bb0\u4e00\u6761\u7b14\u8bb0",
    "\u8bb0\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u6574\u7406\u6210\u7b14\u8bb0",
    "\u6574\u7406\u6210\u8bb2\u7a3f",
    "\u5b58\u8fdb\u8d44\u6599\u5e93",
    "\u5b58\u5165\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u5230\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u4e3a\u8bb2\u7a3f",
    "\u4fdd\u5b58\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u5230\u8d44\u6599\u5e93",
)
_LECTURE_SAVE_REJECTED = (
    r"\b(?:do not|don't|dont|not now|no)\b.{0,48}\b(?:save|store|write)\b.{0,32}\b(?:note|lecture|library|resources?)\b",
    r"\b(?:no\s+guardes|ne\s+sauvegarde\s+pas|nicht\s+speichern|não\s+salve)\b",
    r"(?:保存しない|저장하지\s*마)",
    r"(?:\u4e0d\u8981|\u4e0d\u9700\u8981|\u5148\u4e0d\u8981|\u6682\u65f6\u4e0d\u8981).{0,36}(?:\u5b58\u8fdb|\u5b58\u5165|\u4fdd\u5b58|\u6c89\u6dc0|\u7b14\u8bb0|\u8bb2\u7a3f|\u8d44\u6599\u5e93)",
)
_LECTURE_SAVE_MULTILINGUAL = (
    r"\b(?:save|store|export|turn)\s+(?:this|that|it|the\s+lecture|the\s+explanation|above)\b.{0,48}\b(?:library|resources?|markdown|\.md|lecture\s+note)\b",
    r"\b(?:save|create|write)\s+(?:a|an|this)?\s*(?:lecture|study)\s+note\b",
    r"\b(?:guardar|guarda|almacenar)\b.{0,36}\b(?:nota|apunte|recursos|biblioteca|markdown|\.md)\b",
    r"\b(?:enregistrer|enregistre|sauvegarder|sauvegarde)\b.{0,36}\b(?:note|fiche|ressources|bibliothèque|markdown|\.md)\b",
    r"\b(?:speichern|speichere|ablegen)\b.{0,36}\b(?:notiz|mitschrift|ressourcen|bibliothek|markdown|\.md)\b",
    r"\b(?:notiz|mitschrift|markdown)\b.{0,24}\b(?:speichern|ablegen)\b",
    r"(?:ノート|講義メモ|資料|マークダウン|markdown|\.md).{0,16}(?:保存|残し|まとめ)",
    r"(?:노트|강의\s*메모|자료실|마크다운|markdown|\.md).{0,16}(?:저장|정리)",
    r"\b(?:salvar|salve|guardar)\b.{0,36}\b(?:nota|anotação|recursos|biblioteca|markdown|\.md)\b",
    r"(?:保存|存成|存为|存进|存入|存到|整理成|沉淀为|沉淀到|写成).{0,16}(?:资料库|笔记|讲稿|markdown|\.md)",
)
_LECTURE_SAVE_PHRASES = (
    "\u6574\u7406\u6210\u7b14\u8bb0",
    "\u6574\u7406\u6210\u8bb2\u7a3f",
    "\u5b58\u8fdb\u8d44\u6599\u5e93",
    "\u5b58\u5165\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u5230\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u4e3a\u8bb2\u7a3f",
    "\u4fdd\u5b58\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u5230\u8d44\u6599\u5e93",
    "\u5b58\u6210\u7b14\u8bb0",
    "\u5b58\u6210\u8bb2\u7a3f",
    "备课简报",
    "生成备课",
    "做一份备课",
    "帮我备课",
    "自主备课",
    "生成讲稿",
    "准备讲稿",
    "写成讲稿",
    "prepare a lesson",
    "lesson plan",
    "teaching brief",
    "lecture note",
)

_HARD_FEEDBACK = re.compile(
    r"^(?:你(?:这次|刚才|上次)?(?:的)?(?:讲解|解释|回答)(?:得)?|"
    r"(?:这个|这次|刚才的)(?:讲解|解释|回答))\s*(?:太|有点太)(?:复杂|难懂|抽象|晦涩)"
    r"|^(?:(?:your|that|the previous|this)\s+(?:explanation|answer)\s+(?:was|is|felt)\s+"
    r"|you explained (?:it|that)\s+)(?:a (?:bit|little)\s+)?too\s+"
    r"(?:complicated|complex|abstract|technical|hard to (?:understand|follow))\b",
    re.IGNORECASE,
)
_EASY_FEEDBACK = re.compile(
    r"^(?:你(?:这次|刚才|上次)?(?:的)?(?:讲解|解释|回答)(?:得)?|"
    r"(?:这个|这次|刚才的)(?:讲解|解释|回答))\s*(?:太|有点太)(?:简单|浅显|基础)"
    r"|^(?:your|that|the previous|this)\s+(?:explanation|answer)\s+(?:was|is|felt)\s+"
    r"(?:a (?:bit|little)\s+)?too\s+(?:simple|basic|shallow)\b",
    re.IGNORECASE,
)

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


def message_requests_explicit_learning_note(message: str | None) -> bool:
    """Return True only when the learner explicitly asks to record a learning note."""
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered or any(re.search(pattern, lowered) for pattern in _NOTE_EXPLICIT_REJECTED):
        return False
    if any(noun in lowered for noun in _NOTE_NOUNS) and lowered.startswith(_NOTE_EXPLANATION_PREFIXES):
        return False
    if any(re.search(pattern, lowered) for pattern in _NOTE_EXPLICIT_EN):
        return True
    return any(phrase in lowered for phrase in _NOTE_EXPLICIT_ZH)


def message_requests_lecture_note_save(message: str | None) -> bool:
    """Return True when the learner explicitly asks to save a lecture/note into Resources."""
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered or any(re.search(pattern, lowered) for pattern in _LECTURE_SAVE_REJECTED):
        return False
    if any(re.search(pattern, lowered) for pattern in _LECTURE_SAVE_MULTILINGUAL):
        return True
    return any(phrase in lowered for phrase in _LECTURE_SAVE_PHRASES)


def _feedback_destination_scope(active_view: object) -> str:
    return "resources" if str(active_view or "").strip().lower() == "resources" else "coach"


def explanation_feedback(
    messages: Sequence[ChatMessage],
    *,
    message: str,
    active_view: str | None,
) -> tuple[ExplanationFeedback, str] | None:
    """Return the feedback kind and the reply it refers to, in the same conversation."""
    if not messages or messages[-1].role != "user" or messages[-1].content != message:
        return None
    stripped = message.strip()
    if _HARD_FEEDBACK.search(stripped):
        feedback: ExplanationFeedback = "too_hard"
    elif _EASY_FEEDBACK.search(stripped):
        feedback = "too_simple"
    else:
        return None

    scope = _feedback_destination_scope(active_view)
    reply_id = ""
    for entry in reversed(messages[:-1]):
        if _feedback_destination_scope(entry.metadata.get("active_view")) != scope or not entry.content.strip():
            continue
        if entry.role == "assistant" and not reply_id:
            if entry.metadata.get("intent") != "coach" or entry.metadata.get("stream_state") in {
                "interrupted",
                "failed",
                "in_progress",
            }:
                return None
            reply_id = entry.id
        elif entry.role == "user":
            return (feedback, reply_id) if reply_id else None
    return None


@dataclass(frozen=True)
class _MemoryProvenanceAdmission:
    """Resolved DESIGN.md §2.7 admission for one ``record_turn_reflection``."""

    requested: bool
    outcome: str
    provenance: dict[str, str]
    conflicted_claims: tuple[str, ...]

    def next_step_admitted(self) -> bool:
        if not self.requested:
            return True
        if self.outcome:
            return self.outcome in {OUTCOME_GROUNDED, OUTCOME_CORRECTED}
        return self.provenance.get("next_step", PROVENANCE_MODEL_CLAIM) != PROVENANCE_LOCAL_FALLBACK

    def focus_backing(self) -> str | None:
        if not self.requested:
            return None
        return self.provenance.get("focus", PROVENANCE_MODEL_CLAIM)

    def summary_verification_trusted(self) -> bool:
        if not self.requested:
            return True
        return self.provenance.get("summary", PROVENANCE_MODEL_CLAIM) in _BACKED_PROVENANCES


def _resolve_memory_provenance_admission(
    raw: Mapping[str, str] | None,
) -> _MemoryProvenanceAdmission:
    """Normalize the mapping built by ``memory_provenance_summary`` (§2.6)."""
    if raw is None:
        return _MemoryProvenanceAdmission(False, "", {}, ())
    provenance: dict[str, str] = {}
    outcome = ""
    conflicted: list[str] = []
    for key, value in raw.items():
        text = str(value or "").strip()
        if key == MEMORY_PROVENANCE_GROUNDING_OUTCOME:
            outcome = text
        elif key == MEMORY_PROVENANCE_CONFLICTED_CLAIMS:
            conflicted = [part.strip() for part in text.splitlines() if part.strip()]
        elif key in MEMORY_PROVENANCE_FIELDS:
            provenance[key] = text if text in FACT_PROVENANCES else PROVENANCE_MODEL_CLAIM
    return _MemoryProvenanceAdmission(True, outcome, provenance, tuple(conflicted))


def _strip_conflicted_claim_texts(text: str | None, claims: tuple[str, ...]) -> str:
    cleaned = str(text or "")
    for claim in claims:
        if claim:
            cleaned = cleaned.replace(claim, "")
    return cleaned.strip()


@dataclass(frozen=True)
class _AdmittedReflectionFields:
    focus_area: str | None
    summary: str
    next_step: str
    review_note: str | None
    decision: str | None
    teaching_note: str | None
    evidence: list[str] | None


def _admit_reflection_fields(
    admission: _MemoryProvenanceAdmission,
    *,
    focus_area: str | None,
    summary: str,
    next_step: str,
    review_note: str | None,
    decision: str | None,
    teaching_note: str | None,
    evidence: list[str] | None,
) -> _AdmittedReflectionFields:
    """Apply DESIGN.md §2.7 admission to one reflection's fields."""
    claims = admission.conflicted_claims
    admitted_focus = (
        None
        if admission.requested and admission.focus_backing() == PROVENANCE_LOCAL_FALLBACK
        else focus_area
    )
    admitted_evidence = (
        [stripped for item in evidence if (stripped := _strip_conflicted_claim_texts(item, claims))]
        if evidence is not None
        else None
    )
    return _AdmittedReflectionFields(
        focus_area=admitted_focus,
        summary=_strip_conflicted_claim_texts(summary, claims),
        next_step=next_step if admission.next_step_admitted() else "",
        review_note=_strip_conflicted_claim_texts(review_note, claims) or None,
        decision=_strip_conflicted_claim_texts(decision, claims) or None,
        teaching_note=_strip_conflicted_claim_texts(teaching_note, claims) or None,
        evidence=admitted_evidence,
    )


class TurnMemoryCoordinator:
    """Handles workspace recovery facts, turn/reflection persistence, and coach settings."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def profile(self, workspace_id: str) -> UserProfile | None:
        personal_service = getattr(self._memory, "personal_memory_service", None)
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
        self._memory.record_teaching_assets_from_understanding(resolved_workspace_id, understanding)
        self._memory._persist_structured(resolved_workspace_id)

    def record_profile(self, workspace_id: str, profile: UserProfile) -> None:
        self._memory.repository.save_profile(workspace_id, profile)
        self._memory._structured_for(workspace_id).update_profile(**profile.model_dump())
        personal_service = getattr(self._memory, "personal_memory_service", None)
        if personal_service is not None:
            current_global = personal_service.get_profile()
            merged_goals = list(
                dict.fromkeys(
                    goal
                    for goal in [profile.long_term_goal, *profile.long_term_goals, *current_global.long_term_goals]
                    if str(goal or "").strip()
                )
            )
            merged_libraries = list(
                dict.fromkeys(
                    lib
                    for lib in [*current_global.preferred_libraries, *profile.preferred_libraries]
                    if str(lib or "").strip()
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
        structured.update_workspace(review_intervention=state, last_active_at=moment.isoformat())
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
        structured.update_workspace(**{PROACTIVE_BUDGET_KEY: state, "last_active_at": moment.isoformat()})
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
        structured.update_workspace(review_intervention=state, last_active_at=moment.isoformat())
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
            existing=(
                structured._workspace.get(STREAMING_CHECKPOINT_KEY)
                if isinstance(structured._workspace.get(STREAMING_CHECKPOINT_KEY), dict)
                else None
            ),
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
                normalize_provider_capability_recovery(workspace.get(PROVIDER_CAPABILITY_KEY)),
                workspace_id,
            ),
            STREAMING_CHECKPOINT_KEY: stamp_workspace_scope(
                normalize_streaming_checkpoint(workspace.get(STREAMING_CHECKPOINT_KEY)),
                workspace_id,
            ),
            TRAINING_CHROME_KEY: chrome.get(TRAINING_CHROME_KEY),
            "latest_training_handoff": chrome.get("latest_training_handoff"),
            "latest_training_next_hop": chrome.get("latest_training_next_hop"),
            "selected_card_title": chrome.get("selected_card_title") or "",
            **{
                key: selector(
                    next((workspace.get(name) for name in (key, *aliases) if workspace.get(name)), None),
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

    def record_session_message(
        self,
        session_id: str,
        message: str,
        workspace_id: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        self._memory._structured_for(resolved_workspace_id).append_session_message(session_id, message)
        self._memory._persist_structured(resolved_workspace_id)

    def record_recoverable_turn(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        blocker: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        answer_mode: str | None = None,
        response_language: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        stop_reason: str = "",
    ) -> None:
        """Keep a failed turn resumable without turning it into learning evidence."""
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_blocker = str(blocker or "").strip()
        cleaned_decision = str(decision or "").strip()
        cleaned_teaching_note = str(teaching_note or "").strip()
        cleaned_confidence = str(confidence or "").strip()
        cleaned_evidence = _normalize_text_items(evidence, limit=4)
        cleaned_focus = sanitize_memory_anchor(
            str(focus_area or "").strip(),
            str(user_message or "").strip(),
        )

        recovery = {
            "scenario": scenario,
            "focus_area": cleaned_focus,
            "summary": cleaned_summary,
            "next_step": cleaned_next_step,
            "blocker": cleaned_blocker,
            "stop_reason": stop_reason.strip(),
            "updated_at": utc_now().isoformat(),
        }
        workspace_patch: dict[str, Any] = {"latest_recovery": recovery}
        if answer_mode:
            workspace_patch["answer_mode"] = answer_mode.strip()
        if response_language:
            workspace_patch["response_language"] = response_language.strip()
        if coach_defaults:
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        structured.update_workspace(**workspace_patch)
        structured.update_active_thread(
            scenario=scenario,
            focus_area=cleaned_focus,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            blocker=cleaned_blocker,
            decision=cleaned_decision,
            teaching_note=cleaned_teaching_note,
            confidence=cleaned_confidence,
            evidence=cleaned_evidence,
            recovery_state="provider_or_local",
        )
        if session_id:
            structured.update_session_thread(
                session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                next_step=cleaned_next_step,
                blocker=cleaned_blocker,
                teaching_signal=cleaned_teaching_note or cleaned_blocker,
                decision=cleaned_decision,
                teaching_note=cleaned_teaching_note,
                confidence=cleaned_confidence,
                evidence=cleaned_evidence,
            )
        self._memory._persist_structured(resolved_workspace_id)

    def _stamp_coach_provenance(
        self,
        workspace_id: str,
        structured: StructuredMemoryService,
        admission: _MemoryProvenanceAdmission,
    ) -> None:
        if not admission.requested:
            return
        structured.update_workspace(
            latest_coach_provenance=dict(admission.provenance),
            latest_coach_grounding_outcome=admission.outcome,
        )

    def record_turn_memory(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        answer_mode: str | None = None,
        response_language: str | None = None,
        review_note: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        teaching_goal: str | None = None,
        exercise_prompt: dict[str, Any] | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        admission = _resolve_memory_provenance_admission(memory_provenance)
        admitted = _admit_reflection_fields(
            admission,
            focus_area=focus_area,
            summary=summary,
            next_step=next_step,
            review_note=review_note,
            decision=decision,
            teaching_note=teaching_note,
            evidence=evidence,
        )
        cleaned_summary = admitted.summary.strip()
        cleaned_next_step = admitted.next_step.strip()
        cleaned_focus = sanitize_memory_anchor(
            (admitted.focus_area or "").strip(),
            (user_message or "").strip(),
        )
        normalized_answer_mode = (answer_mode or "").strip()
        normalized_response_language = (response_language or "").strip()
        normalized_teaching_goal = (teaching_goal or "").strip()
        normalized_decision = (admitted.decision or "").strip()
        normalized_teaching_note = (admitted.teaching_note or "").strip()
        normalized_confidence = (confidence or "").strip()
        normalized_evidence = _normalize_text_items(admitted.evidence, limit=4)

        if answer_mode:
            structured.remember_preference("answer_mode", answer_mode, source="coach-turn")
        if response_language:
            structured.remember_preference("response_language", response_language, source="coach-turn")
        if cleaned_focus:
            structured.remember_preference("focus_area", cleaned_focus, source="coach-turn")
            structured.remember_preference("last_focus_area", cleaned_focus, source="coach-turn")
        if normalized_teaching_goal:
            structured.remember_preference("latest_teaching_goal", normalized_teaching_goal, source="coach-turn")
        if normalized_decision:
            structured.remember_preference("latest_turn_decision", normalized_decision, source="coach-turn")
        if normalized_teaching_note:
            structured.remember_preference("latest_turn_teaching_note", normalized_teaching_note, source="coach-turn")
        if normalized_confidence:
            structured.remember_preference("latest_turn_confidence", normalized_confidence, source="coach-turn")
        if normalized_evidence:
            structured.remember_preference("latest_turn_evidence", " | ".join(normalized_evidence), source="coach-turn")
        if coach_defaults is not None:
            coach_defaults_dumped = coach_defaults.model_dump(exclude_unset=True)
            for key in _COACH_DEFAULT_PREF_FIELDS:
                if key in coach_defaults_dumped:
                    structured.remember_preference(key, getattr(coach_defaults, key), source="coach-defaults")

        blocker_text = (admitted.review_note or "").strip()
        existing_active_thread = structured.snapshot().workspace.get("active_thread")
        existing_verified_result = (
            str(existing_active_thread.get("verified_result") or "").strip()
            if isinstance(existing_active_thread, dict)
            else ""
        )
        verified_result = ""
        if (
            cleaned_summary
            and admission.summary_verification_trusted()
            and ("verified" in cleaned_summary.lower() or "通过" in cleaned_summary or "完成" in cleaned_summary)
        ):
            verified_result = cleaned_summary
        elif existing_verified_result and cleaned_focus:
            existing_focus = (
                str(existing_active_thread.get("focus_area") or "").strip()
                if isinstance(existing_active_thread, dict)
                else ""
            )
            if not existing_focus or existing_focus == cleaned_focus:
                verified_result = existing_verified_result

        teaching_signal = (
            normalized_teaching_note
            or normalized_teaching_goal
            or normalized_decision
            or blocker_text
            or cleaned_next_step
            or cleaned_summary
        ).strip()
        continuity_note = " | ".join(
            part
            for part in (cleaned_focus, cleaned_next_step, normalized_decision or blocker_text or normalized_teaching_goal)
            if part
        ).strip()
        workspace_patch: dict[str, Any] = {
            "workspace_id": resolved_workspace_id,
            "latest_turn_scenario": scenario,
            "latest_turn_summary": cleaned_summary,
            "latest_turn_next_step": cleaned_next_step,
            "latest_turn_focus_area": cleaned_focus,
            "latest_turn_verified_result": verified_result,
            "latest_turn_blocker": blocker_text,
            "latest_turn_teaching_signal": teaching_signal,
            "latest_turn_continuity_note": continuity_note,
            "latest_turn_decision": normalized_decision,
            "latest_turn_teaching_note": normalized_teaching_note,
            "latest_turn_confidence": normalized_confidence,
            "latest_turn_evidence": normalized_evidence,
        }
        if normalized_answer_mode:
            workspace_patch["answer_mode"] = normalized_answer_mode
        if response_language:
            workspace_patch["response_language"] = response_language
        if normalized_teaching_goal:
            workspace_patch["latest_turn_teaching_goal"] = normalized_teaching_goal
        if isinstance(exercise_prompt, dict) and exercise_prompt:
            workspace_patch["exercise_prompt"] = dict(exercise_prompt)
        if coach_defaults:
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        structured.update_workspace(**workspace_patch)
        structured.update_active_thread(
            scenario=scenario,
            focus_area=cleaned_focus,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            blocker=blocker_text,
            verified_result=verified_result,
            decision=normalized_decision,
            teaching_note=normalized_teaching_note,
            confidence=normalized_confidence,
            evidence=normalized_evidence,
        )
        if session_id:
            structured.update_session_thread(
                session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                next_step=cleaned_next_step,
                blocker=blocker_text,
                verified_result=verified_result,
                teaching_signal=teaching_signal,
                decision=normalized_decision,
                teaching_note=normalized_teaching_note,
                confidence=normalized_confidence,
                evidence=normalized_evidence,
            )
        topic = cleaned_focus or scenario or "coach-turn"
        toggles = (
            coach_defaults.workspace_memory_toggles.model_dump()
            if coach_defaults
            else {"decisions": True, "patterns": True, "resources": True}
        )
        if cleaned_summary or cleaned_next_step:
            if toggles.get("decisions", True):
                structured.remember_decision(
                    topic,
                    normalized_decision or cleaned_summary or cleaned_next_step,
                    rationale=normalized_teaching_note or admitted.review_note or "",
                    next_step=cleaned_next_step,
                )
            if toggles.get("patterns", True):
                structured.remember_progress(
                    scenario,
                    cleaned_focus,
                    cleaned_summary or cleaned_next_step,
                    cleaned_next_step,
                )
            if teaching_signal:
                structured.remember_teaching_signal(
                    key=topic,
                    signal=teaching_signal,
                    source_focus=cleaned_focus,
                    scenario=scenario,
                    source="coach-turn",
                )
        if session_id and cleaned_next_step and toggles.get("patterns", True):
            structured.add_session_highlight(session_id, cleaned_next_step)
        if session_id and cleaned_summary and toggles.get("decisions", True):
            structured.add_session_highlight(session_id, cleaned_summary)
        if normalized_answer_mode:
            structured.remember_preference("teaching_preference.answer_mode", normalized_answer_mode, source="coach-turn")
        if normalized_response_language:
            structured.remember_preference(
                "teaching_preference.response_language",
                normalized_response_language,
                source="coach-turn",
            )
        self._stamp_coach_provenance(resolved_workspace_id, structured, admission)
        self._memory._persist_structured(resolved_workspace_id)

    def save_coach_settings(
        self,
        *,
        workspace_id: str | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        teaching_style: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        follow_current_file: bool | None = None,
        context_detail: str | None = None,
        include_current_file: bool | None = None,
        include_selection: bool | None = None,
        include_diagnostics: bool | None = None,
        include_related_files: bool | None = None,
        resource_search_mode: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        workspace_patch: dict[str, Any] = {"workspace_id": resolved_workspace_id}

        if answer_mode:
            structured.remember_preference("answer_mode", answer_mode, source="coach-settings")
            workspace_patch["answer_mode"] = answer_mode
        if response_language:
            structured.remember_preference("response_language", response_language, source="coach-settings")
            workspace_patch["response_language"] = response_language
        normalized_teaching_style = (teaching_style or "").strip()
        if normalized_teaching_style:
            structured.remember_preference("teaching_style", normalized_teaching_style, source="coach-settings")
            existing_profile = self._memory.repository.get_profile(resolved_workspace_id) or UserProfile()
            updated_profile = existing_profile.model_copy(update={"teaching_style": normalized_teaching_style})
            self._memory.repository.save_profile(resolved_workspace_id, updated_profile)
            structured.update_profile(**updated_profile.model_dump())
        if coach_defaults is not None:
            coach_defaults_dumped = coach_defaults.model_dump(exclude_unset=True)
            for key in _COACH_DEFAULT_PREF_FIELDS:
                if key in coach_defaults_dumped:
                    structured.remember_preference(key, getattr(coach_defaults, key), source="coach-settings")
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        for flag_key, flag_value in (
            ("follow_current_file", follow_current_file),
            ("include_current_file", include_current_file),
            ("include_selection", include_selection),
            ("include_diagnostics", include_diagnostics),
            ("include_related_files", include_related_files),
        ):
            if flag_value is not None:
                workspace_patch[flag_key] = flag_value
        if context_detail:
            workspace_patch["context_detail"] = context_detail
        normalized_resource_search_mode = (resource_search_mode or "").strip()
        if normalized_resource_search_mode:
            workspace_patch["resource_search_mode"] = normalized_resource_search_mode
            structured.remember_preference(
                "resource_search_mode",
                normalized_resource_search_mode,
                source="coach-settings",
            )

        structured.update_workspace(**workspace_patch)
        personal_service = getattr(self._memory, "personal_memory_service", None)
        if personal_service is not None:
            global_updates: dict[str, Any] = {}
            if response_language:
                global_updates["response_language"] = response_language
            if answer_mode:
                global_updates["answer_policy"] = answer_mode
            if normalized_teaching_style:
                global_updates["teaching_style"] = normalized_teaching_style
            if coach_defaults is not None and "custom_skills" in coach_defaults.model_dump(exclude_unset=True):
                global_updates["custom_skills"] = list(coach_defaults.custom_skills)
            if global_updates:
                personal_service.update_profile(workspace_id=resolved_workspace_id, **global_updates)
        self._memory._persist_structured(resolved_workspace_id)

    def record_reflection(
        self,
        task_id: str,
        summary: str,
        action_items: list[str] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        self._memory._structured_for(resolved_workspace_id).add_reflection(task_id, summary, action_items)
        self._memory._persist_structured(resolved_workspace_id)

    def record_coaching_reflection(
        self,
        *,
        workspace_id: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        user_message: str | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
        admission = _resolve_memory_provenance_admission(memory_provenance)
        admitted = _admit_reflection_fields(
            admission,
            focus_area=focus_area,
            summary=summary,
            next_step=next_step,
            review_note=review_note,
            decision=decision,
            teaching_note=teaching_note,
            evidence=evidence,
        )
        cleaned_summary = admitted.summary.strip()
        cleaned_next_step = admitted.next_step.strip()
        cleaned_review_note = (admitted.review_note or "").strip()
        cleaned_decision = (admitted.decision or "").strip()
        cleaned_teaching_note = (admitted.teaching_note or "").strip()
        cleaned_confidence = (confidence or "").strip()
        cleaned_evidence = _normalize_text_items(admitted.evidence, limit=4)
        cleaned_focus = sanitize_memory_anchor(str(admitted.focus_area or "").strip(), user_message)
        reflection_parts = [cleaned_summary, cleaned_next_step, cleaned_decision, cleaned_teaching_note]
        if admitted.review_note:
            reflection_parts.append(cleaned_review_note)
        reflection_summary = " ".join(part for part in reflection_parts if part).strip()
        if not reflection_summary:
            if workspace_id:
                resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
                self._stamp_coach_provenance(
                    resolved_workspace_id,
                    self._memory._structured_for(resolved_workspace_id),
                    admission,
                )
                self._memory._persist_structured(resolved_workspace_id)
            return

        if not workspace_id:
            return
        task_id = cleaned_focus or scenario or "coach-turn"
        action_items = [
            item
            for item in (cleaned_next_step, cleaned_decision, cleaned_teaching_note, cleaned_review_note)
            if item
        ]
        self.record_reflection(task_id, reflection_summary, action_items, workspace_id=workspace_id)
        structured = self._memory._structured_for(workspace_id)
        teaching_signal = (
            cleaned_teaching_note or cleaned_decision or cleaned_review_note or cleaned_next_step or cleaned_summary
        )
        structured.update_workspace(
            workspace_id=workspace_id,
            latest_coach_scenario=scenario,
            latest_coach_summary=cleaned_summary,
            latest_coach_next_step=cleaned_next_step,
            latest_coach_review_note=cleaned_review_note,
            latest_coach_focus_area=cleaned_focus,
            latest_coach_reflection=reflection_summary,
            latest_coach_teaching_signal=teaching_signal,
            latest_coach_decision=cleaned_decision,
            latest_coach_teaching_note=cleaned_teaching_note,
            latest_coach_confidence=cleaned_confidence,
            latest_coach_evidence=cleaned_evidence,
            **{
                COACHING_FOCUS_KEY: normalize_latest_coaching_focus(
                    {
                        "summary": cleaned_summary,
                        "next_step": cleaned_next_step,
                        "focus_area": cleaned_focus,
                        "teaching_goal": cleaned_teaching_note,
                    },
                    workspace_id,
                    adopt_scope=True,
                ),
            },
        )

        latest_session = structured.snapshot().session
        if latest_session:
            structured.update_session_thread(
                latest_session.session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                blocker=cleaned_review_note,
                teaching_signal=teaching_signal,
                decision=cleaned_decision,
                teaching_note=cleaned_teaching_note,
                confidence=cleaned_confidence,
                evidence=cleaned_evidence,
            )

        normalized_focus = self._memory._adaptation._normalize_focus_area(cleaned_focus)
        focus_backing = admission.focus_backing()
        mastery_allowed = focus_backing is None or focus_backing in _BACKED_PROVENANCES

        if normalized_focus and mastery_allowed:
            structured.update_mastery(normalized_focus, delta=0.05, confidence=0.62, review_after_days=2)
        if cleaned_next_step and normalized_focus and mastery_allowed:
            structured.update_mastery(
                f"{normalized_focus.lower().replace(' ', '-')}:next-step",
                delta=0.08,
                confidence=0.68,
                review_after_days=1,
            )

        if cleaned_review_note:
            weakness_key = (
                normalized_focus.lower().replace(" ", "-")
                if normalized_focus
                else f"{scenario}-review"
            )
            structured.record_weakness(
                weakness_key,
                cleaned_review_note,
                severity=2,
                review_after_days=2,
                context=cleaned_summary or cleaned_next_step,
            )
        if cleaned_review_note or cleaned_next_step or cleaned_summary:
            structured.remember_teaching_signal(
                key=normalized_focus or scenario or "coach-reflection",
                signal=cleaned_review_note or cleaned_next_step or cleaned_summary,
                source_focus=(admitted.focus_area or "").strip(),
                scenario=scenario,
                source="coach-reflection",
            )
        self._memory.record_teaching_assets_from_reflection(
            workspace_id,
            scenario=scenario,
            focus_area=admitted.focus_area,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            review_note=cleaned_review_note or None,
        )
        self._stamp_coach_provenance(workspace_id, structured, admission)
        self._memory._persist_structured(workspace_id)

    def record_evaluation_feedback(
        self,
        *,
        workspace_id: str | None = None,
        concepts: list[str],
        failed_checks: list[str],
        missing_requirements: list[str],
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        normalized_concepts = [item.strip() for item in concepts if item and item.strip()]
        normalized_failed_checks = [item.strip() for item in failed_checks if item and item.strip()]
        normalized_missing = [item.strip() for item in missing_requirements if item and item.strip()]
        feedback_summary = "; ".join(normalized_failed_checks or normalized_missing or normalized_concepts)
        focus_anchor = normalized_concepts[0] if normalized_concepts else "evaluation"

        structured.update_workspace(
            **{
                "latest_evaluation_feedback": feedback_summary,
                "latest_evaluation_failed_checks": list(normalized_failed_checks),
                "latest_evaluation_missing_requirements": list(normalized_missing),
                EVALUATION_KEY: normalize_latest_evaluation(
                    {
                        "summary": feedback_summary,
                        "next_step": "; ".join(normalized_failed_checks or normalized_missing),
                        "headline": focus_anchor,
                    },
                    resolved_workspace_id,
                    adopt_scope=True,
                ),
            }
        )
        if feedback_summary:
            structured.remember_teaching_signal(
                key=f"{focus_anchor}::evaluation-feedback",
                signal=feedback_summary,
                source_focus=focus_anchor,
                scenario="review_reflection",
                source="evaluation-feedback",
            )
        self._memory._persist_structured(resolved_workspace_id)
