"""Architecture guardrail: the frozen sidecar must be able to import what it ships (Phase 6).

PyInstaller's static analysis only bundles modules it can see. A module loaded
through ``importlib.import_module`` / ``optional_import`` at call time is
invisible to it, and a module named in ``--exclude-module`` is dropped on
purpose — so a declared dependency can silently disappear from the packaged
sidecar while every source-level gate stays green. This suite pins both halves
against the real build configuration in
``extension/scripts/bundle-sidecar-binary.mjs``.
"""

from __future__ import annotations

import ast
import importlib.util
import json
import re
import subprocess
import sys
import tomllib
from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVER_ROOT = REPO_ROOT / "server"
APP_ROOT = SERVER_ROOT / "app"
BUNDLE_SCRIPT = REPO_ROOT / "extension" / "scripts" / "bundle-sidecar-binary.mjs"
PYPROJECT_PATH = SERVER_ROOT / "pyproject.toml"

DYNAMIC_IMPORT_CALLS = frozenset({"import_module", "optional_import", "__import__"})

# Runs in a child interpreter: a blocked import leaves half-initialised modules
# in ``sys.modules``, which must never leak into the rest of the suite.
_BLOCKER_SCRIPT = """
import importlib, json, sys

blocked = set(json.loads(sys.argv[1]))
modules = json.loads(sys.argv[2])


class Blocker:
    def find_spec(self, fullname, path=None, target=None):
        if fullname.split(".")[0] in blocked:
            raise ModuleNotFoundError(f"{fullname} is excluded from the frozen sidecar")
        return None


sys.meta_path.insert(0, Blocker())
failures = []
for name in modules:
    try:
        importlib.import_module(name)
    except Exception as exc:
        failures.append(f"{name}: {type(exc).__name__}: {exc}")
print(json.dumps(failures))
"""


def _normalize(name: str) -> str:
    return name.lower().replace("_", "-").replace(".", "-")


def _declared_distributions() -> set[str]:
    payload = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    return {_normalize(Requirement(raw).name) for raw in payload["project"]["dependencies"]}


def _bundle_config() -> tuple[set[str], set[str]]:
    text = BUNDLE_SCRIPT.read_text(encoding="utf-8")
    hidden = set(re.findall(r'"--hidden-import",\s*"([^"]+)"', text))
    excluded = set(re.findall(r'"--exclude-module",\s*"([^"]+)"', text))
    block = re.search(
        r'\[\s*((?:"[^"]+",?\s*)+)\]\.flatMap\(\(mod\)\s*=>\s*\["--exclude-module",\s*mod\]\)',
        text,
    )
    if block:
        excluded |= set(re.findall(r'"([^"]+)"', block.group(1)))
    # Sentinels: if the build script is reshaped, this gate has to fail loudly
    # instead of quietly parsing nothing and passing forever.
    assert "app.main" in hidden, "could not parse --hidden-import entries from the bundle script"
    assert "pytest" in excluded, "could not parse --exclude-module entries from the bundle script"
    return hidden, excluded


def _module_name(path: Path) -> str:
    parts = list(path.relative_to(SERVER_ROOT).with_suffix("").parts)
    if parts and parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def _resolve_relative(module: str, level: int, target: str | None) -> str | None:
    package_parts = module.split(".")[:-1]
    strip = level - 1
    if strip > len(package_parts):
        return None
    base = package_parts[: len(package_parts) - strip]
    return ".".join([*base, *([target] if target else [])])


def _scan_sources() -> tuple[set[str], set[str], dict[str, set[str]]]:
    static_top: set[str] = set()
    static_paths: set[str] = set()
    dynamic: dict[str, set[str]] = {}
    for path in sorted(APP_ROOT.rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        module = _module_name(path)
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    static_top.add(alias.name.split(".")[0])
                    static_paths.add(alias.name)
            elif isinstance(node, ast.ImportFrom):
                resolved = (
                    _resolve_relative(module, node.level, node.module)
                    if node.level
                    else node.module
                )
                if resolved:
                    static_top.add(resolved.split(".")[0])
                    static_paths.add(resolved)
            elif isinstance(node, ast.Call):
                func = node.func
                name = (
                    func.id
                    if isinstance(func, ast.Name)
                    else func.attr
                    if isinstance(func, ast.Attribute)
                    else None
                )
                if name in DYNAMIC_IMPORT_CALLS and node.args:
                    first = node.args[0]
                    if isinstance(first, ast.Constant) and isinstance(first.value, str):
                        site = f"{path.relative_to(REPO_ROOT)}:{node.lineno}"
                        dynamic.setdefault(first.value, set()).add(site)
    return static_top, static_paths, dynamic


def _third_party_modules(dynamic: dict[str, set[str]]) -> list[str]:
    declared = _declared_distributions()
    provided = metadata.packages_distributions()
    modules = {
        name
        for name in dynamic
        if name.split(".")[0] not in sys.stdlib_module_names and name.split(".")[0] != "app"
    }
    for import_name, distributions in provided.items():
        if any(_normalize(name) in declared for name in distributions):
            modules.add(import_name)
    # `packages_distributions()` also reports stray top-level files a wheel drops
    # next to its package (tree-sitter-python ships one); those are not modules.
    return sorted(name for name in modules if _importable(name))


def _importable(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def test_dynamic_imports_are_visible_to_pyinstaller() -> None:
    hidden, _excluded = _bundle_config()
    static_top, static_paths, dynamic = _scan_sources()
    declared = _declared_distributions()
    provided = metadata.packages_distributions()

    problems: list[str] = []
    for module, sites in sorted(dynamic.items()):
        top = module.split(".")[0]
        if top in sys.stdlib_module_names:
            continue
        if top == "app":
            if module not in static_paths and module not in hidden:
                problems.append(
                    f"{module} ({sorted(sites)}) is neither statically imported nor a --hidden-import"
                )
            continue
        distributions = provided.get(top, [])
        if not any(_normalize(name) in declared for name in distributions):
            problems.append(
                f"{module} ({sorted(sites)}) is not provided by any declared dependency; "
                "an optional import of something that can never resolve is dead code"
            )
            continue
        if top not in static_top and module not in hidden:
            problems.append(
                f"{module} ({sorted(sites)}) is only imported at call time, so PyInstaller "
                "cannot bundle it; add it to --hidden-import"
            )

    assert not problems, "frozen-sidecar visibility problems:\n" + "\n".join(
        f"  - {item}" for item in problems
    )


def test_excluded_modules_are_not_needed_at_import_time() -> None:
    _hidden, excluded = _bundle_config()
    _static_top, _static_paths, dynamic = _scan_sources()
    modules = _third_party_modules(dynamic)

    result = subprocess.run(
        [sys.executable, "-c", _BLOCKER_SCRIPT, json.dumps(sorted(excluded)), json.dumps(modules)],
        capture_output=True,
        text=True,
        check=True,
    )
    failures = json.loads(result.stdout.strip().splitlines()[-1])

    assert not failures, (
        "modules the frozen sidecar excludes are needed at import time:\n"
        + "\n".join(f"  - {item}" for item in failures)
    )
