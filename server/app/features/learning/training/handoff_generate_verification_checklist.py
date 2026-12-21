"""TrainingHandoffGenerator part 2/5: _extract_next_steps, _extract_files_to_touch, _generate_verification_checklist, _generate_success_signal, _sync_handoff_verification_state, _generate_evidence_location."""

from __future__ import annotations

from typing import Any

from ....core.models import TrainingCardCandidateSnapshot
from ....platform.text import localized_text as _localized_text
from .handoff_core import TrainingHandoffGeneratorCore
from .handoff_models import (
    FILE_REFERENCE_PATTERN,
    ProjectHandoff,
)


class TrainingHandoffGeneratorGenerateVerificationChecklist(TrainingHandoffGeneratorCore):

    def _extract_next_steps(
        self,
        card: TrainingCardCandidateSnapshot,
        response_language: str | None = None,
    ) -> list[str]:
        """Extract next steps from card metadata.

        Card-authored steps pass through unchanged; the synthesized fallback
        steps are learner-facing, so they follow the zh-catalog /
        English-fallback convention.
        """
        steps = []

        # Priority: explicit next_steps field > deliverable > validation_method
        explicit = getattr(card, "next_steps", None)
        if explicit and isinstance(explicit, list):
            steps.extend([str(s) for s in explicit if s])
        elif explicit and isinstance(explicit, str):
            steps.append(explicit)

        deliverable = getattr(card, "deliverable", None)
        if deliverable and not steps:
            steps.append(_localized_text(
                f"Deliver: {deliverable}", f"交付：{deliverable}", response_language
            ))

        validation = getattr(card, "validation_method", None)
        if validation and not steps:
            steps.append(_localized_text(
                f"Verify by: {validation}", f"验证方式：{validation}", response_language
            ))

        # Fallback steps based on card type
        if not steps:
            card_type = getattr(card, "card_type", "flash") or "flash"
            if card_type == "practice":
                steps.append(_localized_text(
                    "Apply concept to current project",
                    "把概念应用到当前项目",
                    response_language,
                ))
            elif card_type == "drill":
                steps.append(_localized_text(
                    "Repeat drill with variation",
                    "用变化重复训练",
                    response_language,
                ))
            elif card_type == "transfer":
                steps.append(_localized_text(
                    "Transfer to project task",
                    "迁移到项目任务",
                    response_language,
                ))

        return steps[:5]  # Limit to 5 steps

    def _extract_files_to_touch(self, card: TrainingCardCandidateSnapshot) -> list[str]:
        """Extract file paths mentioned in card."""
        files = []

        # Look for file references in various fields
        for field_name in ["deliverable", "problem_statement", "hint", "validation_method"]:
            value = getattr(card, field_name, None)
            if value and isinstance(value, str):
                files.extend(match.group(0) for match in FILE_REFERENCE_PATTERN.finditer(value))

        # Also check explicit files field
        explicit_files = getattr(card, "files_to_touch", None)
        if explicit_files and isinstance(explicit_files, list):
            files.extend([str(f) for f in explicit_files if f])

        return list(dict.fromkeys(files))[:10]  # Dedupe and limit

    def _generate_verification_checklist(
        self,
        card: TrainingCardCandidateSnapshot,
        learner_result: dict[str, Any],
        *,
        response_language: str | None = None,
    ) -> list[str]:
        """Generate verification checklist for handoff."""
        checklist = []

        validation = getattr(card, "validation_method", "")
        if validation:
            checklist.append(_localized_text(
                f"Verify: {validation}", f"验证：{validation}", response_language
            ))

        evidence = self._clean_evidence_values(
            learner_result.get("verified_evidence")
            or learner_result.get("verification_output")
            or learner_result.get("evidence")
        )
        if evidence:
            checklist.append(_localized_text(
                "Inspect the submitted evidence against the declared validation method",
                "对照声明的验证方法检查所提交的证据",
                response_language,
            ))
        else:
            checklist.append(_localized_text(
                "Submit one inspectable result before crediting the card",
                "在计入卡片之前先提交一份可检查的结果",
                response_language,
            ))

        if not self._has_trusted_verification(learner_result):
            checklist.append(_localized_text(
                "Obtain server-side or evaluator verification; learner self-report is not sufficient",
                "获取服务端或评估器验证；学习者自我报告并不足够",
                response_language,
            ))

        # Add concept-specific checks
        concept = getattr(card, "concept", "") or getattr(card, "target_skill", "")
        if concept:
            checklist.append(_localized_text(
                f"Can explain: {concept}", f"能解释：{concept}", response_language
            ))
            checklist.append(_localized_text(
                f"Can apply: {concept}", f"能应用：{concept}", response_language
            ))

        # Default checklist if nothing specific
        if not checklist:
            checklist.extend([
                _localized_text(
                    "Submit one inspectable result", "提交一份可检查的结果", response_language
                ),
                _localized_text(
                    "Run the declared validation", "运行声明的验证", response_language
                ),
                _localized_text(
                    "Record a reflection before selecting the next card",
                    "在选择下一张卡片之前记录一条反思",
                    response_language,
                ),
            ])

        return checklist[:6]

    def _generate_success_signal(
        self,
        card: TrainingCardCandidateSnapshot,
        learner_result: dict[str, Any],
        mastery_delta: float,
        *,
        verification_state: str,
        response_language: str | None = None,
    ) -> str:
        """Describe evidence state without promoting a self-report into mastery."""
        concept = getattr(card, "concept", "") or getattr(card, "target_skill", "") or "the concept"

        if verification_state == "verified":
            return _localized_text(
                f"Verified evidence supports one result for {concept}. "
                "Use later recall or transfer to assess durable mastery.",
                f"已验证的证据支持 {concept} 的一次结果。"
                "请用后续回忆或迁移来评估持久掌握。",
                response_language,
            )
        if verification_state == "verification_required":
            return _localized_text(
                f"A result for {concept} is awaiting server-side verification.",
                f"{concept} 的结果正在等待服务端验证。",
                response_language,
            )
        if verification_state == "blocked":
            return _localized_text(
                f"Retry {concept} from the first reported blocker.",
                f"请从第一个报告的阻塞点重试 {concept}。",
                response_language,
            )
        return _localized_text(
            f"Return one inspectable result for {concept} before this card can be credited.",
            f"在这张卡片可以被计入之前，请先提交一份 {concept} 的可检查结果。",
            response_language,
        )

    def _sync_handoff_verification_state(self, handoff: ProjectHandoff, state: str) -> None:
        handoff.verification_state = state
        handoff.return_state = self._return_state(state)
        handoff.handoff_content.verification_state = state
        handoff.handoff_content.completion_claim = self._completion_claim(
            handoff.handoff_content.concept_practiced,
            state,
        )
        handoff.handoff_content.success_signal = self._generate_success_signal(
            TrainingCardCandidateSnapshot(
                card_id=handoff.card_id,
                target_skill=handoff.handoff_content.concept_practiced,
            ),
            {},
            0.0,
            verification_state=state,
        )

    def _generate_evidence_location(self, card: TrainingCardCandidateSnapshot, project_scope: str) -> str:
        """Generate the workspace path for evidence storage."""
        base = "notes/training-handoffs"
        if project_scope == "global":
            return f"{base}/global"
        elif project_scope == "sandbox":
            return f"{base}/sandbox"
        else:
            return f"{base}/current"
