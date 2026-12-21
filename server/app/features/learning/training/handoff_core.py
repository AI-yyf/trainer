"""TrainingHandoffGenerator part 1/5: __init__, _leftover_identity, _live_handoff_card_title, _clean_evidence_values, _has_recorded_try, _phase_sequence, _phase_history_for, _advance_phase."""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from typing import Any

from ....core.workspace_live_identity import live_training_card_title
from ....platform.text import localized_text as _localized_text
from .handoff_models import (
    ProjectHandoff,
    TrainingPhase,
    TrainingPhaseEvent,
)


class TrainingHandoffGeneratorCore:

    """Generates and manages training-to-project handoffs."""

    # Standard handoff sections
    TAKEAWAY_TEMPLATES = {
        "recall": "Key recall from this card: {concept}",
        "practice": "Practice attempt for: {concept}. Verification is still required before crediting completion.",
        "drill": "Drill attempt for: {concept}. Keep the result provisional until the verification checklist is satisfied.",
        "transfer": "Transfer attempt for: {concept}. Return with inspectable evidence before crediting the result.",
    }

    # zh catalog for key_takeaway (learner-facing); keys mirror TAKEAWAY_TEMPLATES
    # and every non-zh (or unknown) locale falls back to the English catalog.
    TAKEAWAY_TEMPLATES_ZH = {
        "recall": "这张卡片的关键回忆：{concept}",
        "practice": "练习尝试：{concept}。在计入完成之前仍需验证。",
        "drill": "训练尝试：{concept}。在验证清单满足之前，结果保持临时状态。",
        "transfer": "迁移尝试：{concept}。请带着可检查的证据回来，再计入结果。",
    }

    _TRUSTED_VERIFICATION_SOURCES = frozenset(
        {
            "automated_test",
            "deterministic_hook",
            "evaluator",
            "ide_current_file",
            "rubric_dual_review",
            "server_evaluator",
            "test_runner",
            "verification_service",
        }
    )

    _VERIFICATION_SOURCE_ALIASES = {"current_ide_file": "ide_current_file"}

    def __init__(
        self,
        workspace_root: Path | None = None,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> None:
        self._workspace_root = workspace_root
        self._handoff_cache: dict[str, ProjectHandoff] = {}
        self._leftover_plan = leftover_plan
        self._leftover_runtime = leftover_runtime if isinstance(leftover_runtime, dict) else {}
        self._leftover_task_title = leftover_task_title

    def _leftover_identity(
        self,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str | None = None,
    ) -> tuple[Any, dict[str, Any], str]:
        plan = leftover_plan if leftover_plan is not None else self._leftover_plan
        runtime = leftover_runtime if leftover_runtime is not None else self._leftover_runtime
        task_title = self._leftover_task_title if leftover_task_title is None else leftover_task_title
        return plan, runtime if isinstance(runtime, dict) else {}, task_title

    def _live_handoff_card_title(
        self,
        card_title: str,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str | None = None,
    ) -> str:
        plan, runtime, task_title = self._leftover_identity(
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )
        return live_training_card_title(
            plan=plan,
            runtime=runtime,
            existing=runtime,
            task_title=task_title,
            card_title=card_title,
        )

    @staticmethod
    def _clean_evidence_values(value: object) -> list[str]:
        if value is None:
            return []
        values = value if isinstance(value, (list, tuple, set)) else [value]
        return [str(item).strip() for item in values if str(item).strip()]

    @classmethod
    def _has_recorded_try(cls, learner_result: dict[str, Any]) -> bool:
        if cls._clean_evidence_values(
            learner_result.get("verified_evidence")
            or learner_result.get("verification_output")
            or learner_result.get("evidence")
        ):
            return True
        return any(
            key in learner_result
            for key in ("correct", "answer", "response", "submission", "attempt", "result")
        )

    @staticmethod
    def _phase_sequence() -> tuple[TrainingPhase, ...]:
        return (
            TrainingPhase.LEARN,
            TrainingPhase.TRY,
            TrainingPhase.VERIFY,
            TrainingPhase.REFLECT,
            TrainingPhase.RETURN,
        )

    @classmethod
    def _phase_history_for(
        cls,
        phase: TrainingPhase,
        recorded_at: datetime,
    ) -> list[TrainingPhaseEvent]:
        details = {
            TrainingPhase.LEARN: "Card handoff generated.",
            TrainingPhase.TRY: "Learner submitted a practice attempt.",
            TrainingPhase.VERIFY: "Trusted verifier attested submitted evidence.",
            TrainingPhase.REFLECT: "Learner recorded a reflection.",
            TrainingPhase.RETURN: "Training handoff returned to the coach.",
        }
        history: list[TrainingPhaseEvent] = []
        for candidate in cls._phase_sequence():
            history.append(
                TrainingPhaseEvent(
                    phase=candidate,
                    recorded_at=recorded_at,
                    detail=details[candidate],
                )
            )
            if candidate is phase:
                break
        return history

    @classmethod
    def _advance_phase(
        cls,
        handoff: ProjectHandoff,
        next_phase: TrainingPhase,
        *,
        detail: str,
        recorded_at: datetime,
    ) -> None:
        sequence = cls._phase_sequence()
        current_index = sequence.index(handoff.phase)
        expected = sequence[current_index + 1] if current_index + 1 < len(sequence) else None
        if expected is not next_phase:
            expected_name = expected.value if expected is not None else "no further phase"
            raise ValueError(
                f"Cannot advance training handoff from {handoff.phase.value} to {next_phase.value}; "
                f"expected {expected_name}."
            )
        handoff.phase = next_phase
        handoff.phase_history.append(
            TrainingPhaseEvent(phase=next_phase, recorded_at=recorded_at, detail=detail)
        )

    @classmethod
    def _canonical_verification_source(cls, value: object) -> str:
        source = str(value or "learner_submission").strip().lower()
        return cls._VERIFICATION_SOURCE_ALIASES.get(source, source)

    @classmethod
    def _verification_source(cls, learner_result: dict[str, Any]) -> str:
        return cls._canonical_verification_source(
            str(
                learner_result.get("verification_source")
                or learner_result.get("evidence_source")
                or "learner_submission"
            )
        )

    @classmethod
    def _has_trusted_verification(cls, learner_result: dict[str, Any]) -> bool:
        """A client-side success flag cannot establish a completion claim.

        A verifier must identify itself, the result must include a non-empty
        inspectable artifact, and the evaluator must explicitly attest to it.
        This intentionally rejects a learner-provided ``verified=True`` flag.
        """
        source = cls._verification_source(learner_result)
        evidence = cls._clean_evidence_values(
            learner_result.get("verified_evidence")
            or learner_result.get("verification_output")
            or learner_result.get("evidence")
        )
        return bool(
            learner_result.get("verified_by_evaluator")
            and source in cls._TRUSTED_VERIFICATION_SOURCES
            and evidence
        )

    @classmethod
    def _initial_phase(cls, learner_result: dict[str, Any]) -> TrainingPhase:
        if cls._has_trusted_verification(learner_result):
            return TrainingPhase.VERIFY
        if cls._has_recorded_try(learner_result):
            return TrainingPhase.TRY
        return TrainingPhase.LEARN

    @classmethod
    def _verification_state(cls, learner_result: dict[str, Any]) -> str:
        if cls._has_trusted_verification(learner_result):
            return "verified"
        if cls._clean_evidence_values(
            learner_result.get("evidence")
            or learner_result.get("verification_output")
            or learner_result.get("verified_evidence")
        ):
            return "verification_required"
        if learner_result.get("correct") is False and learner_result:
            return "blocked"
        return "evidence_required"

    @staticmethod
    def _safe_path_segment(value: str, fallback: str) -> str:
        """Return a stable path segment without letting card data escape the workspace."""
        normalized = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(value or "").strip())
        normalized = normalized.strip(".-")
        return normalized[:96] or fallback

    @staticmethod
    def _parse_datetime(value: object) -> datetime | None:
        if not value:
            return None
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None

    def _completion_claim(
        self, concept: str, verification_state: str, response_language: str | None = None
    ) -> str:
        if verification_state == "verified":
            return _localized_text(
                f"Verified evidence supports this card result for {concept}. "
                "It is not a claim of durable mastery; schedule later recall or transfer.",
                f"已验证的证据支持 {concept} 的这一次卡片结果。"
                "它不是对持久掌握的断言；请安排后续回忆或迁移来检验。",
                response_language,
            )
        if verification_state == "blocked":
            return _localized_text(
                f"This card is not complete for {concept}; return with the first blocker and retry evidence.",
                f"{concept} 的这张卡片尚未完成；请带着第一个阻塞点和重试证据回来。",
                response_language,
            )
        if verification_state == "verification_required":
            return _localized_text(
                f"A learner result for {concept} was received, but it needs server-side verification "
                "before it can count as card completion.",
                f"已收到 {concept} 的学习者结果，但在计入卡片完成之前需要服务端验证。",
                response_language,
            )
        return _localized_text(
            f"No verifiable evidence was returned for {concept}; the card remains in progress.",
            f"未收到 {concept} 的可验证证据；卡片保持进行中。",
            response_language,
        )

    @staticmethod
    def _return_state(verification_state: str) -> str:
        return {
            "verified": "return_to_coach",
            "blocked": "resume_training",
            "verification_required": "verify_then_return",
            "evidence_required": "resume_training",
        }.get(verification_state, "resume_training")
