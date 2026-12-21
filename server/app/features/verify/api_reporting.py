"""Lane-to-API report and check projection for EvaluatorService."""
from __future__ import annotations

from typing import Literal

from ...core.models import EvaluationCheck, EvaluationReport
from ...platform.text import localized_text as _localized_text
from .acceptance_evidence import _acceptance_progress_from_detail
from .check_names import (
    _DYNAMIC_CHECK_NAMES,
    _EXECUTION_VERIFIED_CHECK_NAMES,
    _STATIC_CHECK_NAMES,
)
from .models import CheckResult, CheckStatus
from .models import EvaluationReport as LaneEvaluationReport


class EvaluatorApiReportMixin:
    """Projects a lane evaluation report onto the public API models."""

    def _to_api_report(
        self,
        task_spec_id: str | None,
        report: LaneEvaluationReport,
        *,
        context_notes: list[str] | None = None,
        vscode_diagnostics: list[str] | None = None,
        training_acceptance_check: EvaluationCheck | None = None,
        requires_dynamic_verification: bool = False,
        response_language: str | None = None,
    ) -> EvaluationReport:
        diagnostics = [item.strip() for item in (vscode_diagnostics or []) if item and item.strip()]
        has_error_diagnostics = any(item.lower().startswith("[error]") for item in diagnostics)
        sandbox_scope_checks = [
            check for check in report.checks if check.name == "project-sandbox-scope"
        ]
        static_checks = [
            self._to_api_check(check)
            for check in report.checks
            if check.name in _STATIC_CHECK_NAMES
        ]
        for scope_check in sandbox_scope_checks:
            static_checks.append(
                EvaluationCheck(
                    id="project-sandbox-scope",
                    label="project-sandbox-scope",
                    status="skipped",
                    detail=scope_check.summary,
                )
            )
        if diagnostics:
            static_checks.append(
                EvaluationCheck(
                    id="vscode-diagnostics",
                    label="VS Code diagnostics",
                    status="failed" if has_error_diagnostics else "warning",
                    detail="\n".join(diagnostics[:8]),
                )
            )
        dynamic_checks = [
            self._to_api_check(check)
            for check in report.checks
            if check.name in _DYNAMIC_CHECK_NAMES
        ]
        semantic_detail_lines = [
            *(context_notes or []),
            *[check.summary.strip() for check in sandbox_scope_checks if check.summary.strip()],
            f"VS Code diagnostics attached: {len(diagnostics)}." if diagnostics else "",
            report.semantic_review.summary.strip(),
            *[item.strip() for item in report.missing_requirements if item and item.strip()],
        ]
        semantic_detail = "\n".join(item for item in semantic_detail_lines if item)
        failed_tool_labels = [
            check.name
            for check in report.checks
            if check.status in {CheckStatus.FAILED, CheckStatus.ERROR}
        ]
        has_dynamic_verification = any(
            check.name in _EXECUTION_VERIFIED_CHECK_NAMES and check.status == CheckStatus.PASSED
            for check in report.checks
        )
        verification_required = requires_dynamic_verification and not has_dynamic_verification
        if has_error_diagnostics:
            failed_tool_labels.append("vscode-diagnostics")
        training_acceptance_blocks = (
            training_acceptance_check is not None and training_acceptance_check.status != "passed"
        )
        passed = (
            report.overall_status == CheckStatus.PASSED
            and not has_error_diagnostics
            and not training_acceptance_blocks
            and not verification_required
        )
        if passed:
            passed_tools = [check.name for check in report.checks if check.status == CheckStatus.PASSED]
            summary = (
                _localized_text(
                    f"Executable checks passed: {', '.join(passed_tools)}.",
                    f"可执行检查通过：{'、'.join(passed_tools)}。",
                    response_language,
                )
                if passed_tools
                else _localized_text(
                    "The implementation passed the current evaluation loop.",
                    "实现通过了当前评估循环。",
                    response_language,
                )
            )
            if training_acceptance_check is not None:
                summary += _localized_text(
                    " Training acceptance signals matched.",
                    " 训练验收信号已匹配。",
                    response_language,
                )
            if report.semantic_review.status == CheckStatus.PASSED and report.semantic_review.summary:
                summary += f" {report.semantic_review.summary}"
        elif failed_tool_labels:
            summary = _localized_text(
                f"Evaluation failed on: {', '.join(failed_tool_labels)}.",
                f"评估未通过项：{'、'.join(failed_tool_labels)}。",
                response_language,
            )
        elif training_acceptance_blocks:
            acceptance_progress = _acceptance_progress_from_detail(
                training_acceptance_check.detail if training_acceptance_check else ""
            )
            if acceptance_progress is not None:
                matched_count, total_count, missing_preview = acceptance_progress
                summary = _localized_text(
                    f"Training acceptance: {matched_count}/{total_count} acceptance signals matched.",
                    f"训练验收：{matched_count}/{total_count} 个验收信号已匹配。",
                    response_language,
                )
                if missing_preview:
                    summary = _localized_text(
                        f"{summary} Still missing: {missing_preview}.",
                        f"{summary} 仍缺少：{missing_preview}。",
                        response_language,
                    )
                if verification_required:
                    summary += _localized_text(
                        " Verification is still required because no dynamic verifier actually ran.",
                        " 仍需验证：尚无动态验证器实际运行。",
                        response_language,
                    )
            else:
                summary = _localized_text(
                    "Training practice verification needs current-file evidence for the card acceptance signals.",
                    "训练练习验证需要当前文件证据来核对该卡片的验收信号。",
                    response_language,
                )
        elif verification_required:
            summary = _localized_text(
                "Verification is still required because no dynamic verifier actually ran.",
                "仍需验证：尚无动态验证器实际运行。",
                response_language,
            )
        elif report.missing_requirements:
            summary = _localized_text(
                "Evaluation found requirement gaps that still need to be implemented.",
                "评估发现仍有需求缺口需要实现。",
                response_language,
            )
        else:
            summary = report.semantic_review.summary or _localized_text(
                "Evaluation found a blocking issue.",
                "评估发现一个阻塞问题。",
                response_language,
            )
        if sandbox_scope_checks:
            summary += _localized_text(
                " (Degraded to single-file sandbox: project exceeded full-copy limit.)",
                "（项目超过完整拷贝上限，已退化为单文件沙箱验证。）",
                response_language,
            )
        if passed:
            next_step = _localized_text(
                "Record a reflection on the verified result, then bring it back to Coach.",
                "记录一条针对已验证结果的反思，然后带回 Coach。",
                response_language,
            )
        elif report.recommendations:
            next_step = report.recommendations[0]
        elif has_error_diagnostics:
            next_step = _localized_text(
                "Fix the VS Code diagnostics attached to the current file, then re-run evaluation.",
                "先修复当前文件附带的 VS Code 诊断问题，再重新运行评估。",
                response_language,
            )
        elif (
            training_acceptance_check is not None
            and "No training acceptance criteria" in training_acceptance_check.detail
        ):
            next_step = _localized_text(
                "Provide concrete acceptance criteria or expected symbols for this practice card, then re-run verification.",
                "为这张练习卡提供具体的验收标准或期望符号，然后重新运行验证。",
                response_language,
            )
        elif verification_required:
            next_step = _localized_text(
                "Run at least one dynamic verifier, then re-run verification.",
                "先运行至少一个动态验证器，再重新运行验证。",
                response_language,
            )
        elif training_acceptance_blocks:
            acceptance_progress = _acceptance_progress_from_detail(
                training_acceptance_check.detail if training_acceptance_check else ""
            )
            if acceptance_progress is not None and acceptance_progress[2]:
                first_missing = acceptance_progress[2].split(";")[0].strip()
                next_step = _localized_text(
                    "Implement the missing practice acceptance signals in the current file "
                    f'(starting with "{first_missing}"), then re-run verification.',
                    f"在当前文件中实现缺失的练习验收信号（从“{first_missing}”开始），然后重新运行验证。",
                    response_language,
                )
            else:
                next_step = _localized_text(
                    "Implement the missing practice acceptance signals in the current file, then re-run verification.",
                    "在当前文件中实现缺失的练习验收信号，然后重新运行验证。",
                    response_language,
                )
        elif failed_tool_labels:
            next_step = _localized_text(
                "Fix failed checks first, then re-run evaluation.",
                "先修复未通过的检查，再重新运行评估。",
                response_language,
            )
        elif report.missing_requirements:
            next_step = _localized_text(
                "Implement the missing requirement signals, then re-run evaluation.",
                "先实现缺失的需求信号，再重新运行评估。",
                response_language,
            )
        else:
            next_step = _localized_text(
                "Tighten the implementation around the first blocker, then re-run evaluation.",
                "围绕第一个阻塞点收紧实现，再重新运行评估。",
                response_language,
            )
        semantic_checks = [
            EvaluationCheck(
                id="semantic-review",
                label="semantic-review",
                status="skipped" if report.semantic_review.status == CheckStatus.SKIPPED
                else "passed" if report.semantic_review.status == CheckStatus.PASSED else "failed",
                detail=semantic_detail or report.semantic_review.summary,
            )
        ]
        if training_acceptance_check is not None:
            semantic_checks.append(training_acceptance_check)
        return EvaluationReport(
            task_spec_id=task_spec_id,
            summary=summary,
            static_checks=static_checks,
            dynamic_checks=dynamic_checks,
            semantic_checks=semantic_checks,
            next_step=next_step,
            reflection=report.reflection.get("summary"),
            passed=passed,
        )

    def _to_api_check(self, check: CheckResult) -> EvaluationCheck:
        status_map: dict[
            CheckStatus,
            Literal["passed", "failed", "warning", "skipped"],
        ] = {
            CheckStatus.PASSED: "passed",
            CheckStatus.FAILED: "failed",
            CheckStatus.SKIPPED: "skipped",
            CheckStatus.ERROR: "warning",
            CheckStatus.PENDING: "warning",
        }
        detail = check.summary or check.stderr or check.stdout or "No output."
        if check.name == "python-script" and check.status == CheckStatus.PASSED:
            detail = "Script exited successfully.\n" + (check.stdout.strip() or "No stdout.")
        if check.status in {CheckStatus.FAILED, CheckStatus.ERROR}:
            output = (check.stderr or check.stdout).strip()
            if output and output != detail:
                detail = f"{detail}\n{output[-1000:]}"
        return EvaluationCheck(
            id=check.name, label=check.name, status=status_map[check.status], detail=detail[:1200]
        )
