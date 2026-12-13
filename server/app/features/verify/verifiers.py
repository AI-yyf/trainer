"""Subject-scoped verifier registry (§2.2 of the general-coach pivot design).

Evidence semantics are unchanged and non-negotiable: ``verified`` only ever
comes from a trusted verifier run against real files, human claims never
promote a card, and the trust-source whitelist (``api/routes/learning.py``)
stays the single authority. A pack is *data about which deterministic checks
belong to a subject family* — registering a pack never creates a new trust
source and never loosens the fail-closed routing below.

P1 #7 scope: the existing Python toolchain chain (ruff + pyright + pytest +
optional script run) moves verbatim into the ``"code"`` pack.
P1 #8 scope: the ``"literature"`` pack registers with the deterministic hook
library (``hooks.py``), the anchor-forced rubric lane and the fail-closed
combine rule — an LLM rubric review can never verify on its own. The
trust-source whitelist (``api/routes/learning.py``) is untouched; rubric
sources join it only in P2 (#23).
"""
from __future__ import annotations

import logging
import sys  # noqa: F401 - monkeypatch target
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .hooks import Hook, hooks_from_card_config, run_hooks
from .models import CheckCommand, CheckResult, EvaluationRequest
from .rubric_review import (
    DEFAULT_SUBJECT_FAMILY,
    RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE,
    EmptyCommandPlanner,
    LocalRubricReviewer,
    RubricReviewer,
    RubricSpec,
    VerifierPack,
    VerifierVerdict,
    combine_verdict,
)
from .rubric_review import IDE_CURRENT_FILE_EVIDENCE_SOURCE as IDE_CURRENT_FILE_EVIDENCE_SOURCE
from .rubric_review import CheckCommandPlanner as CheckCommandPlanner
from .rubric_review import LiteratureSubmissionVerifier as LiteratureSubmissionVerifier
from .rubric_review import RubricItem as RubricItem
from .rubric_review import RubricReview as RubricReview
from .rubric_review import _normalize_formula_text as _normalize_formula_text
from .rubric_review import _normalize_rubric_text as _normalize_rubric_text
from .toolchain_plans_native import CodeToolchainNativePlansMixin
from .toolchain_plans_web import CodeToolchainWebPlansMixin
from .toolchain_probe import (
    _C_SUFFIXES,
    _CPP_SUFFIXES,
    _GO_SUFFIXES,
    _JS_SUFFIXES,
    _RUST_SUFFIXES,
    _TS_SUFFIXES,
)
from .toolchain_probe import _detect_js_ts_runner as _detect_js_ts_runner
from .toolchain_probe import _discover_c_cpp_flags as _discover_c_cpp_flags
from .toolchain_probe import _discover_matching_js_ts_test as _discover_matching_js_ts_test
from .toolchain_probe import _discover_matching_python_test as _discover_matching_python_test
from .toolchain_probe import _find_upward_in_sandbox as _find_upward_in_sandbox
from .toolchain_probe import _is_windows_platform as _is_windows_platform
from .toolchain_probe import _read_package_json_upward as _read_package_json_upward
from .toolchain_probe import _resolve_node_bin as _resolve_node_bin
from .toolchain_probe import _resolve_project_venv_python as _resolve_project_venv_python
from .toolchain_probe import _resolve_tsc_bin as _resolve_tsc_bin
from .toolchain_probe import supported_toolchain_languages as supported_toolchain_languages

logger = logging.getLogger(__name__)


class CodeToolchainPlanner(CodeToolchainWebPlansMixin, CodeToolchainNativePlansMixin):
    """Multi-language, sandbox-safe deterministic code check planner.

    Dispatches by target file suffix so non-Python projects (TypeScript,
    JavaScript, Go, Rust, C, C++) are never misrouted through ruff/pyright/pytest.
    Discovers project-native manifests/tests/runners when available and keeps all
    build caches inside ``EvaluationRequest.cache_dir`` or the throwaway sandbox
    so zero artifacts ever land in ``<ProjectRoot>``.
    """

    def _resolve_cache_root(self, request: EvaluationRequest, sandbox_root: Path) -> Path | None:
        raw = str(getattr(request, "cache_dir", "") or "").strip()
        if not raw:
            return None
        cache_root = Path(raw).expanduser().resolve()
        cache_root.mkdir(parents=True, exist_ok=True)
        return cache_root

    def plan(self, request: EvaluationRequest) -> tuple[CheckCommand, ...]:
        cwd = request.workspace
        if not cwd:
            raise ValueError(
                "EvaluationRequest.workspace sandbox cwd is required; "
                "refusing project/os.getcwd() to avoid tool cache side effects."
            )
        target_path = Path(request.target_path).resolve() if request.target_path else None
        target = str(target_path) if target_path is not None else "."
        suffix = target_path.suffix.lower() if target_path is not None else ".py"
        sandbox_root = Path(cwd).resolve()
        cache_root = self._resolve_cache_root(request, sandbox_root)

        project_root = Path(request.project_root).resolve() if request.project_root else None
        project_root_str = str(project_root) if project_root is not None else None
        if suffix in _TS_SUFFIXES and target_path is not None:
            return self._plan_typescript(target_path, target, cwd, sandbox_root, project_root, cache_root)
        if suffix in _JS_SUFFIXES and target_path is not None:
            return self._plan_javascript(target_path, target, cwd, sandbox_root, project_root, cache_root)
        if suffix in _GO_SUFFIXES and target_path is not None:
            return self._plan_go(target_path, target, cwd, sandbox_root, cache_root, project_root_str)
        if suffix in _RUST_SUFFIXES and target_path is not None:
            return self._plan_rust(target_path, target, cwd, sandbox_root, cache_root, request.code or "", project_root_str)
        if suffix in _C_SUFFIXES and target_path is not None:
            return self._plan_c(target_path, target, cwd, sandbox_root, request.code or "", project_root_str)
        if suffix in _CPP_SUFFIXES and target_path is not None:
            return self._plan_cpp(target_path, target, cwd, sandbox_root, request.code or "", project_root_str)
        if target_path is not None and suffix not in {".py", ".pyi"}:
            # Never misroute unsupported languages (Java, C#, Ruby, SQL, Markdown, etc.)
            # into Python's ruff/pyright/pytest pipeline; let deterministic hooks + rubric handle them.
            return ()
        return self._plan_python(request, target, cwd, sandbox_root)

PythonToolchainPlanner = CodeToolchainPlanner

def code_toolchain_pack() -> VerifierPack:
    """The ``"code"`` pack: multi-language sandboxed toolchain checks."""
    return VerifierPack(subject_family=DEFAULT_SUBJECT_FAMILY, command_planner=CodeToolchainPlanner())

def python_toolchain_pack() -> VerifierPack:
    """Compatibility alias for ``code_toolchain_pack``."""
    return code_toolchain_pack()

def literature_pack() -> VerifierPack:
    """The ``"literature"`` pack.

    No shell commands: verification runs through card-driven deterministic
    hooks and the anchor-forced rubric lane. Passing independent verification
    persists practice evidence under ``RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE``
    only when both deterministic hooks and submission-grounded rubric checks
    pass (fail-closed via ``combine_verdict``).
    """
    return VerifierPack(
        subject_family="literature",
        command_planner=EmptyCommandPlanner(),
        deterministic_hooks=(hooks_from_card_config,),
        evidence_source=RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE,
        persists_practice_evidence=True,
    )

def study_rubric_pack(subject_family: str) -> VerifierPack:
    """Generic non-command verification pack for folderless study subjects.

    Uses card-driven deterministic hooks + anchor-grounded rubric review with
    ``persists_practice_evidence=True`` so passing independent verification
    persists real practice evidence without a local code repository.
    """
    return VerifierPack(
        subject_family=subject_family,
        command_planner=EmptyCommandPlanner(),
        deterministic_hooks=(hooks_from_card_config,),
        evidence_source=RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE,
        persists_practice_evidence=True,
    )

VERIFIER_REGISTRY: dict[str, VerifierPack] = {
    DEFAULT_SUBJECT_FAMILY: python_toolchain_pack(),
    "literature": literature_pack(),
    "math_theory": study_rubric_pack("math_theory"),
    "language_study": study_rubric_pack("language_study"),
    "research_paper": study_rubric_pack("research_paper"),
    "general_study": study_rubric_pack("general_study"),
}

def verifier_pack_for(subject_family: str | None) -> VerifierPack:
    """Fail-closed subject routing.

    Unknown, empty or unregistered families fall back to the ``"code"`` pack —
    the exact behavior before the registry existed. A pack only starts
    applying once it is registered here by name; nothing else in the codebase
    can widen what runs.
    """
    normalized = str(subject_family or "").strip().lower()
    return VERIFIER_REGISTRY.get(normalized, VERIFIER_REGISTRY[DEFAULT_SUBJECT_FAMILY])

def verify_submission_with_pack(
    pack: VerifierPack,
    *,
    submission: str,
    card_config: Mapping[str, Any] | None = None,
    rubric: RubricSpec | None = None,
    reviewer: RubricReviewer | None = None,
    human_adopted: bool = False,
    locale: str | None = None,
    extra_deterministic: tuple[CheckResult, ...] = (),
) -> VerifierVerdict:
    """Run a pack's non-command lane over one submission (P1 #9).

    Command packs are executed by ``EvaluationPipeline``; this entry is for
    packs whose evidence is *in-process* (hooks + rubric). ``extra_deterministic``
    carries caller-side deterministic results (the tool route's acceptance
    signal match) so they count toward the combine rule instead of being
    invisible to it. A malformed card declaration yields no hooks rather than
    an exception — silence must never read as a pass, and
    ``combine_verdict`` then refuses to verify on rubric alone.
    """
    hooks: list[Hook] = []
    config = dict(card_config or {})
    if locale and "locale" not in config:
        config["locale"] = locale
    for builder in pack.deterministic_hooks:
        try:
            hooks.extend(builder(config))
        except Exception as exc:  # noqa: BLE001 - a bad card declaration yields no hooks, never a pass
            logger.warning("Verifier hook builder failed for card config: %s", exc)
            continue
    hook_results = (*extra_deterministic, *run_hooks(tuple(hooks), submission, locale=locale))
    resolved_reviewer: RubricReviewer = reviewer if reviewer is not None else LocalRubricReviewer()
    rubric_review = resolved_reviewer.review(rubric, submission) if rubric is not None else None
    return combine_verdict(hook_results, rubric_review, human_adopted=human_adopted)

__all__ = [
    "CheckCommandPlanner",
    "CodeToolchainPlanner",
    "DEFAULT_SUBJECT_FAMILY",
    "EmptyCommandPlanner",
    "IDE_CURRENT_FILE_EVIDENCE_SOURCE",
    "LiteratureSubmissionVerifier",
    "LocalRubricReviewer",
    "PythonToolchainPlanner",
    "RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE",
    "RubricItem",
    "RubricReview",
    "RubricReviewer",
    "RubricSpec",
    "VERIFIER_REGISTRY",
    "VerifierPack",
    "VerifierVerdict",
    "code_toolchain_pack",
    "combine_verdict",
    "literature_pack",
    "python_toolchain_pack",
    "study_rubric_pack",
    "supported_toolchain_languages",
    "verifier_pack_for",
    "verify_submission_with_pack",
]
