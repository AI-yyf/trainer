"""Go, Rust, C and C++ check-command planning."""
from __future__ import annotations

import hashlib
import re
import shutil
from pathlib import Path

from .models import CheckCommand
from .toolchain_probe import _discover_c_cpp_flags, _find_upward_in_sandbox, _is_windows_platform


class CodeToolchainNativePlansMixin:
    """Go / Rust / C / C++ check-command planners."""

    def _plan_go(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        cache_root: Path | None,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        del cwd
        go_mod = _find_upward_in_sandbox(target_path, sandbox_root, "go.mod")
        go_cwd = str(go_mod.parent) if go_mod is not None else str(target_path.parent)
        gocache_dir = (cache_root / "go-cache") if cache_root is not None else (sandbox_root / ".gocache")
        gocache_dir.mkdir(parents=True, exist_ok=True)
        gotmp_dir = sandbox_root / ".gotmp"
        gotmp_dir.mkdir(parents=True, exist_ok=True)
        gomodcache_dir = (cache_root / "go-mod-cache") if cache_root is not None else (sandbox_root / ".gomodcache")
        gomodcache_dir.mkdir(parents=True, exist_ok=True)
        go_env = {
            "GOCACHE": str(gocache_dir),
            "GOMODCACHE": str(gomodcache_dir),
            "GOTMPDIR": str(gotmp_dir),
            "GOENV": "off",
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
        has_go_tests = (
            target_path.name.endswith("_test.go")
            or any(target_path.parent.glob("*_test.go"))
            or any(Path(go_cwd).rglob("*_test.go"))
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
        cache_root: Path | None,
        code: str,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        cargo_toml = _find_upward_in_sandbox(target_path, sandbox_root, "Cargo.toml")
        if cargo_toml is not None:
            if cache_root is not None:
                try:
                    rel_manifest_dir = cargo_toml.parent.relative_to(sandbox_root).as_posix()
                except ValueError:
                    rel_manifest_dir = "."
                if project_root_str:
                    stable_bytes = f"{project_root_str}:{rel_manifest_dir}".encode("utf-8")
                else:
                    stable_bytes = cargo_toml.read_bytes() + b":" + rel_manifest_dir.encode("utf-8")
                proj_hash = hashlib.sha1(stable_bytes).hexdigest()[:10]
                target_dir = cache_root / f"cargo-{proj_hash}"
            else:
                target_dir = sandbox_root / ".cargo-target"
            target_dir.mkdir(parents=True, exist_ok=True)
            rust_env = {"CARGO_TARGET_DIR": str(target_dir)}
            commands = [
                CheckCommand(
                    name="cargo-check",
                    argv=["cargo", "check", "--manifest-path", str(cargo_toml)],
                    cwd=cwd,
                    env=rust_env,
                    project_root=project_root_str,
                )
            ]
            has_src_tests = False
            src_dir = cargo_toml.parent / "src"
            if src_dir.is_dir():
                for idx, rs_path in enumerate(src_dir.rglob("*.rs")):
                    if idx >= 64:
                        break
                    try:
                        if "#[test]" in rs_path.read_text(encoding="utf-8", errors="replace"):
                            has_src_tests = True
                            break
                    except OSError:
                        continue
            if (
                "#[test]" in code
                or target_path.parent.name == "tests"
                or (cargo_toml.parent / "tests").is_dir()
                or has_src_tests
            ):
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

    def _plan_cmake_build(
        self,
        target_path: Path,
        cwd: str,
        sandbox_root: Path,
        project_root_str: str | None,
    ) -> tuple[CheckCommand, ...] | None:
        cmake_lists = _find_upward_in_sandbox(target_path, sandbox_root, "CMakeLists.txt")
        cmake_bin = shutil.which("cmake")
        if cmake_lists is None or not cmake_bin:
            return None
        try:
            cmake_text = cmake_lists.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
        if not (
            re.search(r"(?im)^\s*project\s*\(", cmake_text)
            and re.search(r"(?im)^\s*(?:add_executable|add_library|add_subdirectory|include)\s*\(", cmake_text)
        ):
            return None
        build_dir = sandbox_root / ".cmake-build"
        return (
            CheckCommand(
                name="cmake-configure",
                argv=[cmake_bin, "-S", str(cmake_lists.parent), "-B", str(build_dir)],
                cwd=cwd,
                project_root=project_root_str,
            ),
            CheckCommand(
                name="cmake-build",
                argv=[cmake_bin, "--build", str(build_dir)],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )

    def _plan_c(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        code: str,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        cmake_plan = self._plan_cmake_build(target_path, cwd, sandbox_root, project_root_str)
        if cmake_plan is not None:
            return cmake_plan
        compiler = shutil.which("clang") or shutil.which("gcc") or shutil.which("cc") or "cc"
        includes, std_flag = _discover_c_cpp_flags(target_path, sandbox_root, is_cpp=False)
        base_flags = [std_flag] if std_flag else []
        source_text = code
        if not source_text and target_path.is_file():
            try:
                source_text = target_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                source_text = ""
        if target_path.suffix.lower() == ".c" and re.search(r"\bint\s+main\s*\(", source_text):
            bin_path = str(sandbox_root / ("trainer_c_bin.exe" if _is_windows_platform() else "trainer_c_bin"))
            return (
                CheckCommand(
                    name="c-compile",
                    argv=[compiler, *base_flags, "-Wall", *includes, target, "-o", bin_path],
                    cwd=cwd,
                    project_root=project_root_str,
                ),
                CheckCommand(
                    name="c-run",
                    argv=[bin_path],
                    cwd=cwd,
                    project_root=project_root_str,
                ),
            )
        return (
            CheckCommand(
                name="c-syntax",
                argv=[compiler, *base_flags, "-fsyntax-only", "-Wall", *includes, target],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )

    def _plan_cpp(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        code: str,
        project_root_str: str | None = None,
    ) -> tuple[CheckCommand, ...]:
        cmake_plan = self._plan_cmake_build(target_path, cwd, sandbox_root, project_root_str)
        if cmake_plan is not None:
            return cmake_plan
        compiler = shutil.which("clang++") or shutil.which("g++") or shutil.which("c++") or "c++"
        includes, std_flag = _discover_c_cpp_flags(target_path, sandbox_root, is_cpp=True)
        effective_std = std_flag or "-std=c++17"
        source_text = code
        if not source_text and target_path.is_file():
            try:
                source_text = target_path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                source_text = ""
        if target_path.suffix.lower() in {".cpp", ".cc", ".cxx"} and re.search(
            r"\bint\s+main\s*\(", source_text
        ):
            bin_path = str(sandbox_root / ("trainer_cpp_bin.exe" if _is_windows_platform() else "trainer_cpp_bin"))
            return (
                CheckCommand(
                    name="cpp-compile",
                    argv=[compiler, effective_std, "-Wall", *includes, target, "-o", bin_path],
                    cwd=cwd,
                    project_root=project_root_str,
                ),
                CheckCommand(
                    name="cpp-run",
                    argv=[bin_path],
                    cwd=cwd,
                    project_root=project_root_str,
                ),
            )
        return (
            CheckCommand(
                name="cpp-syntax",
                argv=[compiler, effective_std, "-fsyntax-only", "-Wall", *includes, target],
                cwd=cwd,
                project_root=project_root_str,
            ),
        )
