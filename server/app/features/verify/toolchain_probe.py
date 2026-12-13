"""Toolchain discovery for native project verification.

Split out of ``verifiers`` so that module keeps one lane per file: locating the
real compiler/test runner a project already uses (tsc, node, project venv, C/C++
flags) and matching an edited file to the test that covers it — never installing
or inventing a toolchain.
"""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path
from typing import Any

_TS_SUFFIXES = frozenset({".ts", ".tsx", ".mts", ".cts"})
_JS_SUFFIXES = frozenset({".js", ".jsx", ".mjs", ".cjs"})
_GO_SUFFIXES = frozenset({".go"})
_RUST_SUFFIXES = frozenset({".rs"})
_C_SUFFIXES = frozenset({".c", ".h"})
_CPP_SUFFIXES = frozenset({".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx"})

#: Languages the planner dispatches on, paired with the suffix set that selects them.
#: Python is the fallback branch of ``CodeToolchainPlanner.plan``, so it has no set.
_TOOLCHAIN_LANGUAGE_SUFFIXES: tuple[tuple[str, frozenset[str]], ...] = (
    ("typescript", _TS_SUFFIXES),
    ("javascript", _JS_SUFFIXES),
    ("go", _GO_SUFFIXES),
    ("rust", _RUST_SUFFIXES),
    ("c", _C_SUFFIXES),
    ("cpp", _CPP_SUFFIXES),
)


def supported_toolchain_languages() -> tuple[str, ...]:
    """Languages ``CodeToolchainPlanner`` really dispatches, derived from its suffix sets.

    Capability reporting must not carry a hand-written language list that can drift from
    the planner, so the answer is read off the same sets the dispatch branches test.
    """
    return ("python", *(name for name, suffixes in _TOOLCHAIN_LANGUAGE_SUFFIXES if suffixes))


def _find_upward_in_sandbox(
    start: Path,
    sandbox_root: Path,
    filename: str,
    *,
    relative_to_root: Path | None = None,
) -> Path | None:
    """Walk upward from ``start`` without ever leaving ``sandbox_root``.

    When ``start`` lives inside a temporary ``sandbox_root`` and we are now
    probing ``project_root``, ``relative_to_root`` remaps the relative subpath
    onto ``sandbox_root`` before walking upward.
    """
    resolved_root = sandbox_root.resolve()
    current = start.resolve()
    if relative_to_root is not None:
        try:
            rel = current.relative_to(relative_to_root.resolve())
            current = resolved_root / rel
        except ValueError:
            current = resolved_root
    if current.is_file() or not current.exists():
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
            project_bin = _find_upward_in_sandbox(
                target_path, resolved_project, rel, relative_to_root=sandbox_root
            )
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


def _resolve_node_bin(
    name: str,
    target_path: Path,
    sandbox_root: Path,
    project_root: Path | None = None,
) -> str | None:
    rel_candidates = (
        (f"node_modules/.bin/{name}.cmd", f"node_modules/.bin/{name}.exe", f"node_modules/.bin/{name}")
        if _is_windows_platform()
        else (f"node_modules/.bin/{name}",)
    )
    for rel in rel_candidates:
        found = _find_upward_in_sandbox(target_path, sandbox_root, rel)
        if found is not None:
            return str(found)
    if project_root is not None:
        resolved_project = project_root.resolve()
        for rel in rel_candidates:
            found = _find_upward_in_sandbox(
                target_path, resolved_project, rel, relative_to_root=sandbox_root
            )
            if found is not None:
                return str(found)
            direct = resolved_project / Path(rel)
            if direct.is_file():
                return str(direct)
    return None


def _read_package_json_upward(
    target_path: Path,
    sandbox_root: Path,
    project_root: Path | None,
) -> dict[str, Any] | None:
    pkg_path = _find_upward_in_sandbox(target_path, sandbox_root, "package.json")
    if pkg_path is None and project_root is not None:
        pkg_path = _find_upward_in_sandbox(
            target_path, project_root, "package.json", relative_to_root=sandbox_root
        )
    if pkg_path is None:
        return None
    try:
        loaded = json.loads(pkg_path.read_text(encoding="utf-8", errors="replace"))
        return loaded if isinstance(loaded, dict) else None
    except (OSError, ValueError):
        return None


def _detect_js_ts_runner(pkg: dict[str, Any] | None) -> str:
    if not pkg:
        return "node"
    deps: dict[str, Any] = {}
    for key in ("dependencies", "devDependencies", "peerDependencies"):
        section = pkg.get(key)
        if isinstance(section, dict):
            deps.update(section)
    scripts = pkg.get("scripts")
    test_script = str(scripts.get("test") or "").lower() if isinstance(scripts, dict) else ""
    if "vitest" in deps or "vitest" in test_script:
        return "vitest"
    if "jest" in deps or "jest" in test_script:
        return "jest"
    return "node"


def _discover_matching_python_test(target_path: Path, sandbox_root: Path) -> Path | None:
    stem = target_path.stem
    if stem.startswith("test_") or stem.endswith("_test"):
        return target_path
    candidates: list[Path] = [
        target_path.parent / f"test_{stem}.py",
        target_path.parent / f"{stem}_test.py",
        sandbox_root / "tests" / f"test_{stem}.py",
        sandbox_root / "tests" / f"{stem}_test.py",
    ]
    try:
        rel_parent = target_path.resolve().parent.relative_to(sandbox_root.resolve())
        if str(rel_parent) != ".":
            candidates.append(sandbox_root / "tests" / rel_parent / f"test_{stem}.py")
    except ValueError:
        pass
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _discover_matching_js_ts_test(target_path: Path, sandbox_root: Path) -> Path | None:
    if _is_js_ts_test_file(target_path):
        return target_path
    stem = target_path.stem
    suffixes = (".test.ts", ".spec.ts", ".test.tsx", ".spec.tsx", ".test.mts", ".test.js", ".spec.js", ".test.mjs", ".spec.mjs")
    dirs = [target_path.parent, target_path.parent / "__tests__", sandbox_root / "tests", sandbox_root / "__tests__"]
    for directory in dirs:
        for ext in suffixes:
            candidate = directory / f"{stem}{ext}"
            if candidate.is_file():
                return candidate
    # Broaden discovery: if a sibling or module test directory holds test files,
    # pick a stem-prefix match or the sole test file in the same folder.
    for directory in dirs:
        if not directory.is_dir():
            continue
        found = sorted(p for p in directory.iterdir() if p.is_file() and _is_js_ts_test_file(p))
        for p in found:
            if stem and p.stem.lower().startswith(stem.lower()):
                return p
        if len(found) == 1:
            return found[0]
    return None


def _discover_c_cpp_flags(
    target_path: Path,
    sandbox_root: Path,
    *,
    is_cpp: bool,
) -> tuple[list[str], str]:
    includes: list[str] = []
    seen_inc: set[str] = set()

    def _add_inc(path: Path) -> None:
        resolved = str(path)
        if path.is_dir() and resolved not in seen_inc:
            seen_inc.add(resolved)
            includes.extend(["-I", resolved])

    _add_inc(target_path.parent)
    _add_inc(sandbox_root / "include")

    std_flag = "-std=c++17" if is_cpp else ""
    cmake = _find_upward_in_sandbox(target_path, sandbox_root, "CMakeLists.txt")
    if cmake is not None:
        _add_inc(cmake.parent / "include")
        try:
            cmake_text = cmake.read_text(encoding="utf-8", errors="replace")
            if is_cpp:
                m_std = re.search(r"CMAKE_CXX_STANDARD\s+(\d+)", cmake_text)
                if m_std:
                    std_flag = f"-std=c++{m_std.group(1)}"
            else:
                m_cstd = re.search(r"CMAKE_C_STANDARD\s+(\d+)", cmake_text)
                if m_cstd:
                    std_flag = f"-std=c{m_cstd.group(1)}"
            for raw_inc in re.findall(r"include_directories\s*\(([^)]+)\)", cmake_text, re.IGNORECASE):
                for part in raw_inc.split():
                    cleaned = part.strip().strip('"').strip("'").replace("${CMAKE_CURRENT_SOURCE_DIR}", ".")
                    if cleaned and not cleaned.startswith("$"):
                        _add_inc((cmake.parent / cleaned).resolve())
        except OSError:
            pass

    cc_json = _find_upward_in_sandbox(target_path, sandbox_root, "compile_commands.json")
    if cc_json is not None:
        try:
            entries = json.loads(cc_json.read_text(encoding="utf-8", errors="replace"))
            if isinstance(entries, list):
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    cmd = str(entry.get("command") or "")
                    if target_path.name in str(entry.get("file") or "") or len(entries) == 1:
                        entry_dir_raw = str(entry.get("directory") or "").strip()
                        base_dir = Path(entry_dir_raw) if entry_dir_raw else cc_json.parent
                        if not base_dir.is_dir():
                            base_dir = cc_json.parent
                        for m in re.findall(r"-I\s*([^\s\"']+)", cmd):
                            inc_path = Path(m)
                            if not inc_path.is_absolute():
                                inc_path = (base_dir / inc_path).resolve(strict=False)
                            _add_inc(inc_path)
                        if is_cpp:
                            m_cc_std = re.search(r"-std=(c\+\+\w+|gnu\+\+\w+)", cmd)
                            if m_cc_std:
                                std_flag = f"-std={m_cc_std.group(1)}"
                        break
        except (OSError, ValueError):
            pass

    return includes, std_flag
