"""Default hooks/reviewer and the evaluation pipeline that owns the sandbox run."""
from __future__ import annotations

import logging
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Protocol

from ...features.learning.training.specs import RequirementItem, TaskSpec
from .check_cache import CHECK_RESULT_CACHE
from .check_names import _DYNAMIC_CHECK_NAMES, _NON_PYTHON_SUFFIXES, _STATIC_CHECK_NAMES
from .command_runner import CommandRunner, default_command_runner
from .llm_judge import analyze_semantic_requirements
from .models import CheckCommand, CheckResult, CheckStatus, EvaluationRequest, SemanticReview
from .models import EvaluationReport as LaneEvaluationReport
from .project_sandbox import (
    _PROJECT_SANDBOX_DEGRADE_SUMMARIES,
    _copy_project_to_sandbox_with_reason,
    _path_is_within,
    _snippet_filename_for_language,
    project_sandbox_degrade_summary,
)
from .verifiers import VerifierPack, verifier_pack_for

logger = logging.getLogger(__name__)


class HypothesisHook(Protocol):
    def run(self, request: EvaluationRequest) -> CheckResult: ...

class SemanticReviewer(Protocol):
    def review(self, spec: TaskSpec, code: str, checks: list[CheckResult]) -> SemanticReview: ...

class DefaultHypothesisHook:
    def run(self, request: EvaluationRequest) -> CheckResult:
        del request
        return CheckResult(
            name="hypothesis",
            status=CheckStatus.SKIPPED,
            summary="No Hypothesis hook is configured yet; core API can inject one later.",
        )

class DefaultSemanticReviewer:
    def review(self, spec: TaskSpec, code: str, checks: list[CheckResult]) -> SemanticReview:
        raw_requirements = getattr(spec, "requirements", None)
        requirements: list[RequirementItem]
        if raw_requirements is None:
            raw_criteria = getattr(spec, "acceptance_criteria", None) or []
            requirements = [
                RequirementItem(category="constraint", text=str(item))
                for item in raw_criteria
                if str(item).strip()
            ]
        else:
            requirements = list(raw_requirements)
        return analyze_semantic_requirements(
            requirements,
            code,
            checks,
            dynamic_check_names=_DYNAMIC_CHECK_NAMES,
            static_check_names=_STATIC_CHECK_NAMES,
        )

class EvaluationPipeline:
    def __init__(
        self,
        *,
        runner: CommandRunner | None = None,
        hypothesis_hook: HypothesisHook | None = None,
        semantic_reviewer: SemanticReviewer | None = None,
        verifier_pack: VerifierPack | None = None,
    ) -> None:
        self._runner = runner or default_command_runner()
        self._hypothesis_hook = hypothesis_hook or DefaultHypothesisHook()
        self._semantic_reviewer = semantic_reviewer or DefaultSemanticReviewer()
        # Subject-scoped deterministic check plan (§2.2 verifier registry).
        # Missing/unknown families resolve to the "code" pack, i.e. the exact
        # pre-registry chain; packs never add trust sources, only commands.
        self._verifier_pack = verifier_pack or verifier_pack_for(None)

    def plan_commands(self, request: EvaluationRequest) -> list[CheckCommand]:
        # Delegates to the pack's planner (PythonToolchainPlanner for "code",
        # moved verbatim so behavior is identical). Subclasses/tests may still
        # override this method; the sandbox-cwd fail-closed guard lives inside
        # the planner and propagates.
        return list(self._verifier_pack.command_planner.plan(request))

    def evaluate(self, request: EvaluationRequest) -> LaneEvaluationReport:
        # Always own a TemporaryDirectory as tool cwd — ignore any caller workspace
        # that might point at the learner project.
        temp_dir = tempfile.TemporaryDirectory()
        target_path_value = request.target_path
        target = target_path_value or "<snippet>"
        code = request.code or ""

        try:
            sandbox = temp_dir.name
            reported_target = target
            project_copy = False
            sandbox_degrade_reason: str | None = None
            if target_path_value is not None:
                # Fail-close: never rewrite the learner project. Copy in-memory
                # content (or the on-disk bytes) into the sandbox and run tools there.
                project_root_value = request.project_root
                project_root = (
                    Path(project_root_value).resolve()
                    if project_root_value
                    else None
                )
                raw_target = Path(target_path_value)
                if (
                    not raw_target.is_absolute()
                    and project_root is not None
                    and project_root.is_dir()
                ):
                    original_target = (project_root / raw_target).resolve()
                else:
                    original_target = raw_target.resolve()
                original_abs = str(original_target)
                if not code:
                    if (
                        project_root is None
                        or not project_root.is_dir()
                        or not _path_is_within(original_target, project_root)
                    ):
                        raise ValueError(
                            "Verification target file must reside within the active project root when content is omitted."
                        )
                    code = original_target.read_text(encoding="utf-8")
                if (
                    project_root is not None
                    and project_root.is_dir()
                    and _path_is_within(original_target, project_root)
                ):
                    copied_ok, sandbox_degrade_reason = _copy_project_to_sandbox_with_reason(
                        project_root, Path(sandbox)
                    )
                    if copied_ok:
                        # Run the project's own tests against the learner's edited
                        # file inside the bounded sandbox copy. The real project is
                        # never written to.
                        relative_target = original_target.relative_to(project_root)
                        sandbox_file = Path(sandbox) / relative_target
                        sandbox_file.parent.mkdir(parents=True, exist_ok=True)
                        sandbox_file.write_text(code, encoding="utf-8")
                        sandbox_target = str(sandbox_file)
                        request = EvaluationRequest(
                            spec=request.spec,
                            target_path=sandbox_target,
                            code=code,
                            workspace=sandbox,
                            pytest_args=list(request.pytest_args),
                            project_root=str(project_root),
                            hypothesis_target=request.hypothesis_target,
                            verification_python=request.verification_python,
                            cache_dir=request.cache_dir,
                            language_id=request.language_id,
                        )
                        target = sandbox_target
                        reported_target = original_abs
                        project_copy = True
                if not project_copy and sandbox_degrade_reason in _PROJECT_SANDBOX_DEGRADE_SUMMARIES:
                    logger.warning(
                        "Full-project evaluation sandbox degraded (%s) for %s; falling back to single-file sandbox.",
                        sandbox_degrade_reason,
                        project_root,
                    )
                if not project_copy:
                    if (
                        project_root is not None
                        and project_root.is_dir()
                        and _path_is_within(original_target, project_root)
                    ):
                        rel_target = original_target.relative_to(project_root)
                        sandbox_file = Path(sandbox) / rel_target
                        sandbox_file.parent.mkdir(parents=True, exist_ok=True)
                        for manifest_name in (
                            "pyproject.toml",
                            "pytest.ini",
                            "tsconfig.json",
                            "package.json",
                            "go.mod",
                            "Cargo.toml",
                            "CMakeLists.txt",
                        ):
                            src_manifest = project_root / manifest_name
                            if src_manifest.is_file() and not src_manifest.is_symlink():
                                shutil.copy2(src_manifest, Path(sandbox) / manifest_name)
                    else:
                        sandbox_name = Path(target_path_value).name or "trainer_current_file.py"
                        sandbox_file = Path(sandbox) / sandbox_name
                    sandbox_file.write_text(code, encoding="utf-8")
                    sandbox_target = str(sandbox_file)
                    request = EvaluationRequest(
                        spec=request.spec,
                        target_path=sandbox_target,
                        code=code,
                        workspace=sandbox,
                        pytest_args=request.pytest_args or [sandbox_target],
                        project_root=str(project_root) if project_root is not None else request.project_root,
                        hypothesis_target=request.hypothesis_target,
                        verification_python=request.verification_python,
                        cache_dir=request.cache_dir,
                        language_id=request.language_id,
                    )
                    target = sandbox_target
                    reported_target = original_abs
            elif request.code is not None:
                # Snippet-only: materialize under TemporaryDirectory, never under the project.
                snippet_name = _snippet_filename_for_language(request.language_id)
                temp_path = Path(sandbox) / snippet_name
                temp_path.write_text(request.code, encoding="utf-8")
                request = EvaluationRequest(
                    spec=request.spec,
                    target_path=str(temp_path),
                    code=request.code,
                    workspace=sandbox,
                    pytest_args=request.pytest_args,
                    hypothesis_target=request.hypothesis_target,
                    verification_python=request.verification_python,
                    cache_dir=request.cache_dir,
                    language_id=request.language_id,
                )
                target = str(temp_path)
                reported_target = target
            else:
                request = EvaluationRequest(
                    spec=request.spec,
                    target_path=request.target_path,
                    code=code,
                    workspace=sandbox,
                    pytest_args=request.pytest_args,
                    hypothesis_target=request.hypothesis_target,
                    verification_python=request.verification_python,
                    cache_dir=request.cache_dir,
                    language_id=request.language_id,
                )

            planned = self.plan_commands(request)
            _uncached_sequential = frozenset(
                {
                    "python-script",
                    "c-compile",
                    "cpp-compile",
                    "c-run",
                    "cpp-run",
                    "cmake-configure",
                    "cmake-build",
                }
            )
            commands = [command for command in planned if command.name not in _uncached_sequential]
            sandbox = request.workspace or ""
            cached_results = [
                CHECK_RESULT_CACHE.get(command, sandbox, self._runner) for command in commands
            ]
            if commands and all(result is not None for result in cached_results):
                checks = [result for result in cached_results if result is not None]
            elif commands:
                if len(commands) > 1:
                    with ThreadPoolExecutor(max_workers=len(commands)) as pool:
                        checks = list(pool.map(self._runner.run, commands))
                else:
                    checks = [self._runner.run(command) for command in commands]
                for command, result in zip(commands, checks, strict=False):
                    CHECK_RESULT_CACHE.put(command, sandbox, result, self._runner)
            else:
                checks = []
            for seq_cmd in planned:
                if seq_cmd.name not in _uncached_sequential:
                    continue
                if seq_cmd.name in {"c-run", "cpp-run", "cmake-build"}:
                    compile_name = (
                        "cmake-configure"
                        if seq_cmd.name == "cmake-build"
                        else ("c-compile" if seq_cmd.name == "c-run" else "cpp-compile")
                    )
                    compile_ok = any(
                        c.name == compile_name and c.status == CheckStatus.PASSED
                        for c in checks
                    )
                    if not compile_ok:
                        checks.append(
                            CheckResult(
                                name=seq_cmd.name,
                                status=CheckStatus.SKIPPED,
                                command=seq_cmd.argv,
                                summary=f"Skipped {seq_cmd.name} because {compile_name} did not pass.",
                            )
                        )
                        continue
                checks.append(self._runner.run(seq_cmd))
            target_suffix = Path(request.target_path).suffix.lower() if request.target_path else ".py"
            if target_suffix not in _NON_PYTHON_SUFFIXES:
                checks.append(self._hypothesis_hook.run(request))
            semantic_review = self._semantic_reviewer.review(request.spec, code, checks)
            recommendations = list(semantic_review.recommendations)
            sandbox_backends = [
                check.sandbox_backend
                for check in checks
                if check.sandbox_backend is not None
            ]
            enforced_flags = [
                check.kernel_sandbox_enforced
                for check in checks
                if check.kernel_sandbox_enforced is not None
            ]
            reflection: dict[str, Any] = {
                "summary": semantic_review.summary,
                "missing_requirements": list(semantic_review.missing_requirements),
                "failed_checks": [
                    check.name for check in checks if check.status == CheckStatus.FAILED
                ],
                "kernel_sandbox_enforced": (
                    all(enforced_flags) if enforced_flags else None
                ),
                "sandbox_backend": (
                    sandbox_backends[0] if len(set(sandbox_backends)) == 1 else (
                        ",".join(dict.fromkeys(sandbox_backends)) if sandbox_backends else None
                    )
                ),
            }
            degrade_summary = project_sandbox_degrade_summary(sandbox_degrade_reason)
            if degrade_summary is not None:
                checks.append(
                    CheckResult(
                        name="project-sandbox-scope",
                        status=CheckStatus.SKIPPED,
                        summary=degrade_summary,
                    )
                )
                recommendations.append(degrade_summary)
                reflection["project_sandbox_degraded"] = True
                reflection["project_sandbox_degrade_reason"] = sandbox_degrade_reason
            overall_status = self._overall_status(checks, semantic_review)
            return LaneEvaluationReport(
                target=reported_target,
                overall_status=overall_status,
                checks=checks,
                semantic_review=semantic_review,
                missing_requirements=list(semantic_review.missing_requirements),
                recommendations=recommendations,
                reflection=reflection,
            )
        finally:
            temp_dir.cleanup()

    def _overall_status(
        self, checks: list[CheckResult], semantic_review: SemanticReview
    ) -> CheckStatus:
        if semantic_review.status in {CheckStatus.FAILED, CheckStatus.ERROR}:
            return CheckStatus.FAILED
        if any(check.status == CheckStatus.ERROR for check in checks):
            return CheckStatus.ERROR
        # Every failing check counts, `hypothesis` included. This used to exempt that one
        # name, which would have turned the first real property-test hook into a report
        # with `passed: true` sitting next to a `failed` dynamic check. The default hook
        # always returns SKIPPED, so nothing changes for the shipped configuration; what
        # changes is that a future hook cannot silently downgrade a real failure.
        if any(check.status == CheckStatus.FAILED for check in checks):
            return CheckStatus.FAILED
        return CheckStatus.PASSED
