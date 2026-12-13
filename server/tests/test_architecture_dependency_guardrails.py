"""Architecture guardrail: declared dependencies <-> real imports (Phase 6).

A frozen PyInstaller sidecar only ships what the build can see. An import of an
undeclared distribution, or a declared dependency that is missing from the
environment, breaks the packaged runtime long after the source tree still looks
healthy. This suite pins both directions, plus the migration trap the LLM-layer
refactor can fall into: importing a ``pydantic_ai`` submodule whose optional
provider extra is not installed.
"""

from __future__ import annotations

import ast
import importlib
import sys
import tomllib
from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVER_ROOT = REPO_ROOT / "server"
APP_ROOT = SERVER_ROOT / "app"
PYPROJECT_PATH = SERVER_ROOT / "pyproject.toml"

FIRST_PARTY_MODULES = frozenset({"app", "run_sidecar"})


def _normalize(name: str) -> str:
    return name.lower().replace("_", "-").replace(".", "-")


def _declared_requirements() -> dict[str, Requirement]:
    payload = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    declared: dict[str, Requirement] = {}
    for raw in payload["project"]["dependencies"]:
        requirement = Requirement(raw)
        declared[_normalize(requirement.name)] = requirement
    return declared


def _python_sources() -> list[Path]:
    sources = sorted(path for path in APP_ROOT.rglob("*.py") if "__pycache__" not in path.parts)
    entrypoint = SERVER_ROOT / "run_sidecar.py"
    if entrypoint.exists():
        sources.append(entrypoint)
    return sources


def _imported_modules() -> dict[str, set[str]]:
    """Top-level module name -> repo-relative files that import it."""
    found: dict[str, set[str]] = {}
    for source in _python_sources():
        tree = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
        relative = str(source.relative_to(REPO_ROOT))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    found.setdefault(alias.name.split(".")[0], set()).add(relative)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                found.setdefault(node.module.split(".")[0], set()).add(relative)
    return found


def _dotted_imports() -> dict[str, set[str]]:
    """Fully qualified module path -> repo-relative files that import it."""
    found: dict[str, set[str]] = {}
    for source in _python_sources():
        tree = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
        relative = str(source.relative_to(REPO_ROOT))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    found.setdefault(alias.name, set()).add(relative)
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                found.setdefault(node.module, set()).add(relative)
    return found


def test_every_third_party_import_is_declared() -> None:
    """No runtime import may come from a distribution pyproject does not declare."""
    declared = _declared_requirements()
    provided = metadata.packages_distributions()
    problems: list[str] = []
    for module, files in sorted(_imported_modules().items()):
        if module in FIRST_PARTY_MODULES or module in sys.stdlib_module_names:
            continue
        distributions = provided.get(module, [])
        if not distributions:
            problems.append(
                f"{module} (imported by {sorted(files)}) is provided by no installed distribution"
            )
            continue
        if not any(_normalize(name) in declared for name in distributions):
            problems.append(
                f"{module} (imported by {sorted(files)}) comes from {sorted(distributions)}, "
                "which server/pyproject.toml does not declare"
            )
    assert not problems, "undeclared runtime imports:\n" + "\n".join(f"  - {item}" for item in problems)


def test_declared_dependencies_are_installed_at_compatible_versions() -> None:
    """Every declared runtime dependency is present and satisfies its specifier."""
    problems: list[str] = []
    for _, requirement in sorted(_declared_requirements().items()):
        try:
            version = metadata.version(requirement.name)
        except metadata.PackageNotFoundError:
            problems.append(f"{requirement.name} is declared but not installed")
            continue
        if not requirement.specifier.contains(version, prereleases=True):
            problems.append(
                f"{requirement.name} {version} does not satisfy {requirement.specifier}"
            )
    assert not problems, "dependency drift:\n" + "\n".join(f"  - {item}" for item in problems)


def test_requirements_txt_matches_declared_dependencies() -> None:
    """The documented ``pip install -r server/requirements.txt`` path must stay installable.

    The eight README translations tell contributors to install from
    ``requirements.txt``. When that file drifts from ``pyproject.toml`` the
    documented path silently produces an environment the sidecar cannot import.
    """
    declared = {
        _normalize(requirement.name): str(requirement.specifier)
        for requirement in _declared_requirements().values()
    }
    listed: dict[str, str] = {}
    for line in (SERVER_ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines():
        entry = line.strip()
        if not entry or entry.startswith("#"):
            continue
        requirement = Requirement(entry)
        listed[_normalize(requirement.name)] = str(requirement.specifier)

    missing = sorted(set(declared) - set(listed))
    extra = sorted(set(listed) - set(declared))
    mismatched = sorted(name for name in set(declared) & set(listed) if declared[name] != listed[name])
    assert not (missing or extra or mismatched), (
        "server/requirements.txt drifted from server/pyproject.toml:\n"
        + "\n".join(f"  - missing: {name}" for name in missing)
        + "\n".join(f"  - undeclared: {name}" for name in extra)
        + "\n".join(f"  - specifier: {name} {listed[name]} != {declared[name]}" for name in mismatched)
    )


def test_pydantic_ai_submodules_used_by_the_app_are_importable() -> None:
    """A half-migrated LLM layer must fail here, not inside the frozen binary.

    ``pydantic-ai-slim`` ships its provider models as optional extras. Importing
    ``pydantic_ai.models.openai`` without a compatible ``openai`` SDK raises only
    at import time, which is exactly the failure a packaged sidecar would hit
    after the sources already passed review.
    """
    used = {
        module: files
        for module, files in _dotted_imports().items()
        if module.startswith("pydantic_ai.")
    }
    problems: list[str] = []
    for module in sorted(used):
        try:
            importlib.import_module(module)
        except ImportError as error:
            problems.append(f"{module} (imported by {sorted(used[module])}) is not importable: {error}")
    assert not problems, "unimportable pydantic-ai modules:\n" + "\n".join(
        f"  - {item}" for item in problems
    )
