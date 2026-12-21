from __future__ import annotations

import logging
import shutil  # noqa: F401 - monkeypatch target
import subprocess  # noqa: F401 - monkeypatch target
import sys  # noqa: F401 - monkeypatch target
from typing import Any

from ...core.models import EvaluateCurrentFileRequest, EvaluateSnippetRequest, EvaluationReport
from ...core.models import TaskSpec as ApiTaskSpec
from .acceptance_evidence import (
    _convert_spec,
    _requires_code_evidence,
    _uses_training_acceptance_only,
)
from .api_reporting import EvaluatorApiReportMixin
from .check_names import _EXECUTION_VERIFIED_CHECK_NAMES
from .command_runner import SubprocessCommandRunner as SubprocessCommandRunner
from .models import CheckStatus, EvaluationRequest
from .pipeline import DefaultSemanticReviewer as DefaultSemanticReviewer
from .pipeline import EvaluationPipeline
from .project_sandbox import _copy_project_to_sandbox as _copy_project_to_sandbox
from .training_acceptance import EvaluatorTrainingAcceptanceMixin

logger = logging.getLogger(__name__)


class EvaluatorService(EvaluatorApiReportMixin, EvaluatorTrainingAcceptanceMixin):

    def __init__(self, pipeline: EvaluationPipeline | None = None) -> None:
        self.pipeline = pipeline or EvaluationPipeline()

    def evaluate_current_file(
        self,
        request: EvaluateCurrentFileRequest,
        spec: ApiTaskSpec | None = None,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
        response_language: str | None = None,
        project_root: str | None = None,
        cache_dir: str | None = None,
    ) -> EvaluationReport:
        if spec is not None and request.task_spec_id != spec.id:
            spec = None
        from .rubric_eval_bridge import (
            build_non_code_initial_report,
            is_non_code_evaluation_request,
            resolve_non_code_subject_family,
        )

        if is_non_code_evaluation_request(request):
            return build_non_code_initial_report(
                request,
                subject_family=resolve_non_code_subject_family(request),
            )
        use_training_acceptance_only = _uses_training_acceptance_only(
            source=request.evaluation_source,
            spec=spec,
            acceptance_criteria=request.acceptance_criteria,
            learner_deliverables=request.learner_deliverables,
            expected_symbols=request.expected_symbols,
        )
        report = self.pipeline.evaluate(
            EvaluationRequest(
                spec=_convert_spec(
                    None if use_training_acceptance_only else spec,
                    request.task_spec_id,
                ),
                target_path=request.file_path,
                language_id=request.language_id or "",
                code=request.content,
                project_root=project_root,
                verification_python=request.verification_python,
                cache_dir=cache_dir,
            )
        )
        training_acceptance_check = self._training_acceptance_check(
            source=request.evaluation_source,
            code=request.content,
            language_id=request.language_id,
            acceptance_criteria=request.acceptance_criteria,
            learner_deliverables=request.learner_deliverables,
            expected_symbols=request.expected_symbols,
            execution_passed=report.overall_status == CheckStatus.PASSED and any(
                check.name in _EXECUTION_VERIFIED_CHECK_NAMES and check.status == CheckStatus.PASSED
                for check in report.checks
            ),
            script_stdout=next((
                check.stdout for check in report.checks
                if check.name == "python-script" and check.status == CheckStatus.PASSED
            ), None),
        )
        context_notes = self._evaluation_context_notes(
            source=request.evaluation_source,
            file_path=request.file_path,
            language_id=request.language_id,
            training_card_title=request.training_card_title,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )
        return self._to_api_report(
            request.task_spec_id,
            report,
            context_notes=context_notes,
            vscode_diagnostics=request.diagnostics,
            training_acceptance_check=training_acceptance_check,
            requires_dynamic_verification=(
                _requires_code_evidence(request.language_id)
            ),
            response_language=response_language,
        )

    def evaluate_snippet(
        self,
        request: EvaluateSnippetRequest,
        spec: ApiTaskSpec | None = None,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
        response_language: str | None = None,
        cache_dir: str | None = None,
    ) -> EvaluationReport:
        if spec is not None and request.task_spec_id != spec.id:
            spec = None
        from .rubric_eval_bridge import (
            build_non_code_initial_report,
            is_non_code_evaluation_request,
            resolve_non_code_subject_family,
        )

        if is_non_code_evaluation_request(request):
            return build_non_code_initial_report(
                request,
                subject_family=resolve_non_code_subject_family(request),
            )
        use_training_acceptance_only = _uses_training_acceptance_only(
            source=request.evaluation_source,
            spec=spec,
            acceptance_criteria=request.acceptance_criteria,
            learner_deliverables=request.learner_deliverables,
            expected_symbols=request.expected_symbols,
        )
        report = self.pipeline.evaluate(
            EvaluationRequest(
                spec=_convert_spec(
                    None if use_training_acceptance_only else spec,
                    request.task_spec_id,
                ),
                code=request.content,
                verification_python=request.verification_python,
                cache_dir=cache_dir,
                language_id=request.language_id,
            )
        )
        training_acceptance_check = self._training_acceptance_check(
            source=request.evaluation_source,
            code=request.content,
            language_id=request.language_id,
            acceptance_criteria=request.acceptance_criteria,
            learner_deliverables=request.learner_deliverables,
            expected_symbols=request.expected_symbols,
            execution_passed=report.overall_status == CheckStatus.PASSED and any(
                check.name in _EXECUTION_VERIFIED_CHECK_NAMES and check.status == CheckStatus.PASSED
                for check in report.checks
            ),
            script_stdout=next((
                check.stdout for check in report.checks
                if check.name == "python-script" and check.status == CheckStatus.PASSED
            ), None),
        )
        context_notes = self._evaluation_context_notes(
            source=request.evaluation_source,
            file_path=None,
            language_id=request.language_id,
            training_card_title=request.training_card_title,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )
        return self._to_api_report(
            request.task_spec_id,
            report,
            context_notes=context_notes,
            vscode_diagnostics=request.diagnostics,
            training_acceptance_check=training_acceptance_check,
            requires_dynamic_verification=(
                _requires_code_evidence(request.language_id)
            ),
            response_language=response_language,
        )
