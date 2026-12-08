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

import ast
import logging
import os
import re
import shutil
import sys
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from .hooks import Hook, hooks_from_card_config, run_hooks
from .models import CheckCommand, CheckResult, CheckStatus, EvaluationRequest

logger = logging.getLogger(__name__)

DEFAULT_SUBJECT_FAMILY = "code"

# Evidence sources a pack may declare for its verdicts. ``ide_current_file`` is
# the historical, whitelisted source (``api/routes/learning.py``); the rubric
# source is declared here but stays *unused for evidence minting* until P2 #23
# widens the whitelist.
IDE_CURRENT_FILE_EVIDENCE_SOURCE = "ide_current_file"
RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE = "rubric_dual_review"


class CheckCommandPlanner(Protocol):
    """Turns an evaluation request into the deterministic commands to run."""

    def plan(self, request: EvaluationRequest) -> tuple[CheckCommand, ...]: ...


@dataclass(frozen=True)
class RubricItem:
    """One rubric entry: an assertion backed by a verbatim source anchor.

    The anchor is mandatory (fail-fast at construction) so template authors
    cannot ship anchor-free criteria; the reviewer additionally treats an
    anchor *absent from the submission* as Missing — an LLM must never grade
    against text it cannot point to.
    """

    statement: str
    anchor: str
    criteria: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not str(self.statement).strip():
            raise ValueError("rubric item requires a non-empty statement")
        if not str(self.anchor).strip():
            raise ValueError("rubric item requires a non-empty source anchor")
        if len(self.criteria) > 3:
            raise ValueError("rubric item allows at most 3 observable criteria")


@dataclass(frozen=True)
class RubricSpec:
    """Rubric for semantic review, built from a card's acceptance criteria."""

    items: tuple[RubricItem, ...]
    anchor_text: str = ""


@dataclass(slots=True)
class RubricReview:
    """Structured rubric review outcome. ``source`` names the reviewer lane."""

    status: CheckStatus
    summary: str
    matched: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    source: str = "local_rubric"


class RubricReviewer(Protocol):
    """Semantic review lane. LLM judges implement this with a cheap model
    distinct from the coach model (dual-model rule); the default lane is
    deterministic and local."""

    def review(self, spec: RubricSpec, submission: str) -> RubricReview: ...


def _normalize_rubric_text(value: str) -> str:
    """Normalize whitespace, Unicode forms, and smart quotes for anchor checks.

    Never alters semantic content; prevents brittle misses caused solely by
    smart-vs-straight quotes, line wrapping, or case differences while keeping
    anchor-absence strictly fail-closed.
    """
    normalized = unicodedata.normalize("NFKC", value)
    normalized = (
        normalized.replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
    )
    return re.sub(r"\s+", " ", normalized).strip().casefold()


class LocalRubricReviewer:
    """Anchor-grounded deterministic rubric review.

    A criterion is Matched only when its anchor appears in the learner's own
    ``submission`` (verbatim or after whitespace/quote normalization).
    ``spec.anchor_text`` is the *source reference excerpt* and is NEVER merged
    into the match corpus — otherwise an empty or unrelated submission would
    inherit anchors from the reference text and fabricate a pass.
    """

    source = "local_rubric"

    def review(self, spec: RubricSpec, submission: str) -> RubricReview:
        if not spec.items:
            return RubricReview(
                status=CheckStatus.SKIPPED,
                summary="No rubric items were supplied.",
                source=self.source,
            )
        cleaned_submission = str(submission or "")
        if not cleaned_submission.strip():
            missing_all = [item.statement for item in spec.items]
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"0/{len(spec.items)} rubric items matched; submission is empty.",
                matched=[],
                missing=missing_all,
                source=self.source,
            )
        normalized_submission = _normalize_rubric_text(cleaned_submission)
        matched: list[str] = []
        missing: list[str] = []
        for item in spec.items:
            if item.anchor in cleaned_submission or _normalize_rubric_text(item.anchor) in normalized_submission:
                matched.append(item.statement)
            else:
                missing.append(item.statement)
        if missing:
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"{len(matched)}/{len(spec.items)} rubric items matched; "
                + f"missing anchors for {len(missing)}.",
                matched=matched,
                missing=missing,
                source=self.source,
            )
        return RubricReview(
            status=CheckStatus.PASSED,
            summary=f"All {len(spec.items)} rubric items matched their anchors.",
            matched=matched,
            source=self.source,
        )


@dataclass(slots=True)
class VerifierVerdict:
    """Combined verdict over deterministic hooks + rubric review.

    ``PASSED`` means "verified candidate" — downstream evidence generation
    still routes through the trusted-source whitelist, unchanged.
    """

    status: CheckStatus
    summary: str
    hook_results: tuple[CheckResult, ...] = ()
    rubric_review: RubricReview | None = None


def combine_verdict(
    hook_results: tuple[CheckResult, ...],
    rubric_review: RubricReview | None,
    *,
    human_adopted: bool = False,
) -> VerifierVerdict:
    """Fail-closed combination rule (§2.2 dual-track rule).

    1. Any deterministic hook FAILED/ERROR → FAILED.
    2. Rubric review FAILED/ERROR → FAILED.
    3. A PASSING rubric review **never verifies on its own**: without at least
       one PASSED deterministic hook or an explicit human adoption, the
       verdict stays PENDING ("LLM review alone is not evidence").
    4. Otherwise (all hooks passed + rubric passed or absent) → PASSED.
    """
    failed_hooks = [
        result for result in hook_results if result.status in {CheckStatus.FAILED, CheckStatus.ERROR}
    ]
    if failed_hooks:
        return VerifierVerdict(
            status=CheckStatus.FAILED,
            summary=f"Deterministic hook failed: {failed_hooks[0].name} — {failed_hooks[0].summary}",
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    if rubric_review is not None and rubric_review.status in {CheckStatus.FAILED, CheckStatus.ERROR}:
        return VerifierVerdict(
            status=CheckStatus.FAILED,
            summary=f"Rubric review failed: {rubric_review.summary}",
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    incomplete_hooks = [
        result
        for result in hook_results
        if result.status in {CheckStatus.SKIPPED, CheckStatus.PENDING}
    ]
    if incomplete_hooks and not human_adopted:
        incomplete_names = ", ".join(result.name for result in incomplete_hooks[:4])
        return VerifierVerdict(
            status=CheckStatus.PENDING,
            summary=(
                f"Deterministic check incomplete ({incomplete_names}): all deterministic "
                "checks must pass before verification can succeed."
            ),
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    deterministic_pass = any(result.status == CheckStatus.PASSED for result in hook_results)
    if not deterministic_pass and not human_adopted:
        return VerifierVerdict(
            status=CheckStatus.PENDING,
            summary=(
                "Semantic review passed, but no deterministic check or human "
                "adoption backs it; LLM review alone is not evidence."
            ),
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    return VerifierVerdict(
        status=CheckStatus.PASSED,
        summary="Deterministic checks and rubric review both satisfied.",
        hook_results=hook_results,
        rubric_review=rubric_review,
    )


@dataclass(frozen=True)
class LiteratureSubmissionVerifier:
    """Bundle of card-driven hooks + reviewer for one literature submission."""

    hooks: tuple[Hook, ...] = ()
    reviewer: RubricReviewer = field(default_factory=LocalRubricReviewer)
    rubric: RubricSpec | None = None
    human_adopted: bool = False
    locale: str | None = None

    def verify(self, submission: str, *, locale: str | None = None) -> VerifierVerdict:
        effective_locale = locale or self.locale
        hook_results = run_hooks(self.hooks, submission, locale=effective_locale)
        rubric_review = self.reviewer.review(self.rubric, submission) if self.rubric is not None else None
        return combine_verdict(hook_results, rubric_review, human_adopted=self.human_adopted)


@dataclass(frozen=True)
class EmptyCommandPlanner:
    """Subject families verified without shell commands (literature, ...)."""

    def plan(self, request: EvaluationRequest) -> tuple[CheckCommand, ...]:
        del request
        return ()


@dataclass(frozen=True)
class VerifierPack:
    """Per-subject verification bundle.

    ``deterministic_hooks`` holds hook *constructors/configurations* the tool
    route (#9) instantiates per card; ``semantic_rubric`` is reserved for the
    literature flow where each card builds its ``RubricSpec`` from acceptance
    criteria. The code pack ships without them so the migration stays
    behavior-identical.

    ``evidence_source`` names the trust source a verdict of this pack may be
    minted under, and ``persists_practice_evidence`` is the fail-closed
    switch: a pack whose source is not yet whitelisted must NOT write
    training evidence through the tool route. Flipping that flag is P2 #23's
    job, together with the whitelist change — never a local decision.
    """

    subject_family: str
    command_planner: CheckCommandPlanner
    deterministic_hooks: tuple[Any, ...] = field(default=())
    semantic_rubric: Any | None = None
    evidence_source: str = IDE_CURRENT_FILE_EVIDENCE_SOURCE
    persists_practice_evidence: bool = True


_TS_SUFFIXES = frozenset({".ts", ".tsx", ".mts", ".cts"})
_JS_SUFFIXES = frozenset({".js", ".jsx", ".mjs", ".cjs"})
_GO_SUFFIXES = frozenset({".go"})
_RUST_SUFFIXES = frozenset({".rs"})
_C_SUFFIXES = frozenset({".c", ".h"})
_CPP_SUFFIXES = frozenset({".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"})


def _find_upward_in_sandbox(start: Path, sandbox_root: Path, filename: str) -> Path | None:
    """Walk upward from ``start`` without ever leaving ``sandbox_root``."""
    resolved_root = sandbox_root.resolve()
    current = start.resolve()
    if current.is_file():
        current = current.parent
    while True:
        candidate = current / filename
        if candidate.is_file():
            return candidate
        if current == resolved_root or current.parent == current:
            return None
        try:
            current.relative_to(resolved_root)
        except ValueError:
            return None
        current = current.parent


def _is_windows_platform() -> bool:
    return os.name == "nt"


def _tsc_bin_rel_candidates() -> tuple[str, ...]:
    if _is_windows_platform():
        return (
            "node_modules/.bin/tsc.cmd",
            "node_modules/.bin/tsc.exe",
            "node_modules/.bin/tsc",
        )
    return ("node_modules/.bin/tsc",)


def _resolve_tsc_bin(
    target_path: Path,
    sandbox_root: Path,
    project_root: Path | None = None,
) -> str:
    candidates = _tsc_bin_rel_candidates()
    for rel in candidates:
        local_bin = _find_upward_in_sandbox(target_path, sandbox_root, rel)
        if local_bin is not None:
            return str(local_bin)
    if project_root is not None:
        resolved_project = project_root.resolve()
        for rel in candidates:
            project_bin = _find_upward_in_sandbox(target_path, project_root, rel)
            if project_bin is not None:
                return str(project_bin)
            direct_project_bin = resolved_project / Path(rel)
            if direct_project_bin.is_file():
                return str(direct_project_bin)
    return shutil.which("tsc") or "tsc"


def _resolve_project_venv_python(
    target_path: Path | None,
    project_root: Path | None,
) -> str | None:
    """Locate a learner project's local virtualenv Python without leaving project_root."""
    if project_root is None:
        return None
    resolved_project = project_root.resolve()
    rel_candidates = (
        (".venv/Scripts/python.exe", "venv/Scripts/python.exe")
        if _is_windows_platform()
        else (".venv/bin/python", ".venv/bin/python3", "venv/bin/python", "venv/bin/python3")
    )
    if target_path is not None:
        for rel in rel_candidates:
            found = _find_upward_in_sandbox(target_path, resolved_project, rel)
            if found is not None:
                return str(found)
    for rel in rel_candidates:
        direct = resolved_project / Path(rel)
        if direct.is_file():
            return str(direct)
    return None


def _is_js_ts_test_file(path: Path) -> bool:
    name = path.name.lower()
    return ".test." in name or ".spec." in name


class CodeToolchainPlanner:
    """Multi-language, sandbox-safe deterministic code check planner.

    Dispatches by target file suffix so non-Python projects (TypeScript,
    JavaScript, Go, Rust, C, C++) are never misrouted through ruff/pyright/pytest,
    while Python files keep the exact historical ruff + pyright + pytest +
    optional ``__main__`` script chain.

    Sandbox discipline is mandatory across every language: without an explicit
    ``EvaluationRequest.workspace`` the planner refuses to run, and all compiler
    or build caches (``GOCACHE``, ``GOTMPDIR``, ``CARGO_TARGET_DIR``, emitted
    metadata) are forced under the throwaway sandbox directory so zero artifacts
    ever land in ``<ProjectRoot>``.
    """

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

        project_root = Path(request.project_root).resolve() if request.project_root else None
        project_root_str = str(project_root) if project_root is not None else None
        if suffix in _TS_SUFFIXES and target_path is not None:
            return self._plan_typescript(target_path, target, cwd, sandbox_root, project_root)
        if suffix in _JS_SUFFIXES and target_path is not None:
            return self._plan_javascript(target_path, target, cwd, project_root_str)
        if suffix in _GO_SUFFIXES and target_path is not None:
            return self._plan_go(target_path, target, cwd, sandbox_root, project_root_str)
        if suffix in _RUST_SUFFIXES and target_path is not None:
            return self._plan_rust(target_path, target, cwd, sandbox_root, request.code or "", project_root_str)
        if suffix in _C_SUFFIXES and target_path is not None:
            return self._plan_c(target, cwd, project_root_str)
        if suffix in _CPP_SUFFIXES and target_path is not None:
            return self._plan_cpp(target, cwd, project_root_str)
        return self._plan_python(request, target, cwd)

    def _plan_python(
        self, request: EvaluationRequest, target: str, cwd: str
    ) -> tuple[CheckCommand, ...]:
        pytest_args = list(request.pytest_args) if request.pytest_args else [target]
        if "-p" not in pytest_args:
            pytest_args = [*pytest_args, "-p", "no:cacheprovider"]
        # PyInstaller's sys.executable is the sidecar launcher, not a Python CLI.
        # Prefer the learner's own project virtualenv (.venv / venv) over a bare system python.
        target_path = Path(request.target_path).resolve() if request.target_path else None
        project_root = Path(request.project_root).resolve() if request.project_root else None
        project_root_str = str(project_root) if project_root is not None else None
        project_venv_python = (
            _resolve_project_venv_python(target_path, project_root)
            if not request.verification_python
            else None
        )
        python = request.verification_python or project_venv_python or (
            (shutil.which("python3") or shutil.which("python") or "python3")
            if getattr(sys, "frozen", False)
            else sys.executable
        )
        modules = bool(
            request.verification_python
            or project_venv_python
            or getattr(sys, "frozen", False)
        )
        commands = [
            CheckCommand(
                name="ruff",
                argv=[python, "-m", "ruff", "check", target] if modules else ["ruff", "check", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
            CheckCommand(
                name="pyright",
                argv=[python, "-m", "pyright", target] if modules else ["pyright", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
            CheckCommand(
                name="pytest",
                argv=[python, "-m", "pytest", *pytest_args],
                cwd=cwd,
                project_root=project_root_str,
            ),
        ]
        if _has_python_script_entrypoint(request.code or ""):
            commands.append(
                CheckCommand(
                    name="python-script",
                    argv=[python, "-B", target],
                    cwd=cwd,
                    project_root=project_root_str,
                )
            )
        return tuple(commands)

    def _plan_typescript(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        project_root: Path | None = None,
    ) -> tuple[CheckCommand, ...]:
        project_root_str = str(project_root) if project_root is not None else None
        tsc = _resolve_tsc_bin(target_path, sandbox_root, project_root)
        tsconfig = _find_upward_in_sandbox(target_path, sandbox_root, "tsconfig.json")
        if tsconfig is None and project_root is not None:
            tsconfig = _find_upward_in_sandbox(target_path, project_root, "tsconfig.json")
        if tsconfig is not None:
            argv = [tsc, "--noEmit", "--incremental", "false", "--pretty", "false", "-p", str(tsconfig)]
        else:
            argv = [
                tsc,
                "--noEmit",
                "--pretty",
                "false",
                "--skipLibCheck",
                "--target",
                "ES2022",
                "--module",
                "ESNext",
                "--moduleResolution",
                "bundler",
                target,
            ]
        commands = [CheckCommand(name="tsc", argv=argv, cwd=cwd, project_root=project_root_str)]
        if _is_js_ts_test_file(target_path):
            commands.append(
                CheckCommand(
                    name="node-test",
                    argv=["node", "--experimental-strip-types", "--test", target],
                    cwd=cwd,
                    project_root=project_root_str,
                )
            )
        return tuple(commands)

    def _plan_javascript(
        self, target_path: Path, target: str, cwd: str, project_root_str: str | None = None
    ) -> tuple[CheckCommand, ...]:
        commands = [
            CheckCommand(
                name="node-check",
                argv=["node", "--check", target],
                cwd=cwd,
                project_root=project_root_str,
            )
        ]
        if _is_js_ts_test_file(target_path):
            commands.append(
                CheckCommand(
                    name="node-test",
                    argv=["node", "--test", target],
                    cwd=cwd,
                    project_root=project_root_str,
                )
            )
        return tuple(commands)

    def _plan_go(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        go_mod = _find_upward_in_sandbox(target_path, sandbox_root, "go.mod")
        go_cwd = str(go_mod.parent) if go_mod is not None else str(target_path.parent)
        go_env = {
            "GOCACHE": str(sandbox_root / ".gocache"),
            "GOTMPDIR": str(sandbox_root / ".gotmp"),
        }
        pkg_target = "./..." if go_mod is not None else target
        commands = [
            CheckCommand(
                name="go-vet",
                argv=["go", "vet", pkg_target],
                cwd=go_cwd,
                env=go_env,
                project_root=project_root_str,
            )
        ]
        has_go_tests = target_path.name.endswith("_test.go") or any(
            Path(go_cwd).glob("*_test.go")
        )
        if has_go_tests:
            commands.append(
                CheckCommand(
                    name="go-test",
                    argv=["go", "test", "-count=1", pkg_target],
                    cwd=go_cwd,
                    env=go_env,
                    project_root=project_root_str,
                )
            )
        return tuple(commands)

    def _plan_rust(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        code: str,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        cargo_toml = _find_upward_in_sandbox(target_path, sandbox_root, "Cargo.toml")
        if cargo_toml is not None:
            rust_env = {"CARGO_TARGET_DIR": str(sandbox_root / ".cargo-target")}
            commands = [
                CheckCommand(
                    name="cargo-check",
                    argv=["cargo", "check", "--manifest-path", str(cargo_toml)],
                    cwd=cwd,
                    env=rust_env,
                    project_root=project_root_str,
                )
            ]
            if "#[test]" in code or target_path.parent.name == "tests":
                commands.append(
                    CheckCommand(
                        name="cargo-test",
                        argv=["cargo", "test", "--manifest-path", str(cargo_toml)],
                        cwd=cwd,
                        env=rust_env,
                        project_root=project_root_str,
                    )
                )
            return tuple(commands)
        meta_out = str(sandbox_root / "libcheck.rmeta")
        crate_type = "bin" if "fn main" in code else "lib"
        return (
            CheckCommand(
                name="rustc",
                argv=["rustc", "--crate-type", crate_type, "--emit=metadata", "-o", meta_out, target],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )

    def _plan_c(
        self, target: str, cwd: str, project_root_str: str | None = None
    ) -> tuple[CheckCommand, ...]:
        compiler = shutil.which("clang") or shutil.which("gcc") or shutil.which("cc") or "cc"
        return (
            CheckCommand(
                name="c-syntax",
                argv=[compiler, "-fsyntax-only", "-Wall", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )

    def _plan_cpp(
        self, target: str, cwd: str, project_root_str: str | None = None
    ) -> tuple[CheckCommand, ...]:
        compiler = shutil.which("clang++") or shutil.which("g++") or shutil.which("c++") or "c++"
        return (
            CheckCommand(
                name="cpp-syntax",
                argv=[compiler, "-std=c++17", "-fsyntax-only", "-Wall", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )


PythonToolchainPlanner = CodeToolchainPlanner


def _has_python_script_entrypoint(code: str) -> bool:
    """Run explicit executable entry points, never credit an empty library module."""
    try:
        module = ast.parse(code)
    except SyntaxError:
        return False
    for statement in module.body:
        if not isinstance(statement, ast.If) or not isinstance(statement.test, ast.Compare):
            continue
        test = statement.test
        if len(test.ops) != 1 or not isinstance(test.ops[0], ast.Eq):
            continue
        operands = [test.left, *test.comparators]
        if not (any(isinstance(node, ast.Name) and node.id == "__name__" for node in operands)
                and any(isinstance(node, ast.Constant) and node.value == "__main__"
                        for node in operands)):
            continue
        if any(isinstance(node, (ast.Assert, ast.Call))
               for item in statement.body for node in ast.walk(item)
               if not isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))):
            return True
    return False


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
