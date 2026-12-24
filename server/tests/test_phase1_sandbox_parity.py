"""Phase 1 regression tests: cross-platform sandbox parity and fail-closed Windows gate."""

from __future__ import annotations

import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest

from app.features.verify import runner_process as rp
from app.features.verify.sandbox_profiles import sbpl_escape
from app.llm import tool_primitives as tp
from app.platform import process as process_mod


def test_verify_bwrap_uses_minimal_empty_rootfs_without_dev_bind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proj = tmp_path / "proj"
    sbx = tmp_path / "sbx"
    cache = tmp_path / "cache"
    proj.mkdir()
    sbx.mkdir()
    cache.mkdir()
    monkeypatch.setattr(rp, "_macos_seatbelt_bin", lambda: None)
    monkeypatch.setattr(rp, "_linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    wrapped, backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python3", "-m", "pytest"],
        cwd=str(sbx),
        project_root=str(proj),
        env={"GOCACHE": str(cache)},
    )
    assert backend == "linux_bwrap"
    assert "--dev-bind" not in wrapped
    for flag in ("--die-with-parent", "--unshare-net", "--unshare-pid", "--unshare-ipc"):
        assert flag in wrapped
    assert "--tmpfs" in wrapped and "/tmp" in wrapped
    assert f"{proj.resolve()}" in wrapped
    assert f"{sbx.resolve()}" in wrapped
    assert f"{cache.resolve()}" in wrapped

    # Snippet mode (project_root=None) also uses empty-rootfs bwrap without --dev-bind.
    snip_wrapped, snip_backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python3", "-c", "print(1)"],
        cwd=str(sbx),
        project_root=None,
        env={},
    )
    assert snip_backend == "linux_bwrap"
    assert "--dev-bind" not in snip_wrapped
    assert "--unshare-net" in snip_wrapped and "--ro-bind" in snip_wrapped


def test_macos_seatbelt_denies_mach_ipc_helpers_and_extra_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proj = tmp_path / "proj"
    sbx = tmp_path / "sbx"
    proj.mkdir()
    sbx.mkdir()
    monkeypatch.setattr(rp, "_macos_seatbelt_bin", lambda: "/usr/bin/sandbox-exec")

    wrapped, backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python3", "-V"],
        cwd=str(sbx),
        project_root=str(proj),
    )
    assert backend == "macos_seatbelt"
    profile = wrapped[2]
    for helper in ("/usr/bin/mdfind", "/usr/bin/defaults", "/usr/bin/mdls", "/usr/bin/qlmanage"):
        assert f'(deny process-exec (literal "{helper}"))' in profile
    home = Path.home().resolve()
    for rel in ("Library/Keychains", "Library/Cookies", ".npmrc", ".git-credentials", ".zsh_history"):
        assert f'(deny file-read* file-write* (subpath "{sbpl_escape(home / rel)}"))' in profile


def test_library_exec_allows_trainer_tmp_cleanup_while_blocking_library_unlink(
    tmp_path: Path,
) -> None:
    import asyncio
    from types import SimpleNamespace

    from app.llm.tool_handlers.registry_core import ToolContext

    if not (tp._macos_sandbox_exec_usable() or tp._linux_bwrap_bin() or tp._windows_appcontainer_bin()):
        pytest.skip("kernel sandbox unavailable on host")
    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "notes.md").write_text("keep me\n", encoding="utf-8")

    ctx = ToolContext(
        runtime=SimpleNamespace(
            sandbox_service=SimpleNamespace(ensure_operation_root=lambda _ws: str(lib))
        ),
        workspace_id="ws-phase1-tmp",
        extra={"library_sandbox_work": True},
    )

    # Tempfile / TemporaryDirectory cleanup strictly inside <LibraryRoot>/.trainer-tmp succeeds
    # through the real Python audit hook (previously blocked unconditionally).
    tmp_test_script = lib / "check_tmp.py"
    tmp_test_script.write_text(
        "import os, pathlib, tempfile\n"
        "with tempfile.NamedTemporaryFile(dir=os.environ['TMPDIR'], delete=True) as f:\n"
        "    f.write(b'ok')\n"
        "    name = f.name\n"
        "assert not pathlib.Path(name).exists()\n"
        "with tempfile.TemporaryDirectory(dir=os.environ['TMPDIR']) as td:\n"
        "    p = pathlib.Path(td) / 'scratch.txt'\n"
        "    p.write_text('x', encoding='utf-8')\n"
        "print('TMP_CLEAN_OK')\n",
        encoding="utf-8",
    )
    ok_res = asyncio.run(
        tp._handle_library_exec(
            ctx,
            {"command": "python3 check_tmp.py", "auto_index": False},
        )
    )
    assert ok_res["ok"] is True and "TMP_CLEAN_OK" in str(ok_res.get("stdout", "")), ok_res

    # Deleting a real library file remains blocked at runtime by the audit hook.
    bad_script = lib / "try_delete.py"
    bad_script.write_text("import os\nos.unlink('notes.md')\n", encoding="utf-8")
    bad_res = asyncio.run(
        tp._handle_library_exec(
            ctx,
            {"command": "python3 try_delete.py", "auto_index": False},
        )
    )
    assert bad_res["ok"] is False or int(bad_res.get("exit_code") or 0) != 0
    assert (lib / "notes.md").is_file()


def test_windows_appcontainer_fails_closed_on_legacy_v1_and_passes_cache_and_deny_args(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bin = tmp_path / "trainer-win-sandbox.exe"
    fake_bin.write_bytes(b"mz")
    process_mod.windows_appcontainer_bin.cache_clear()
    monkeypatch.setattr(process_mod.sys, "platform", "win32")
    monkeypatch.setattr(process_mod.shutil, "which", lambda _name: None)
    monkeypatch.setenv("TRAINER_WIN_SANDBOX_BIN", str(fake_bin))

    try:
        with patch.object(
            process_mod.subprocess,
            "run",
            return_value=subprocess.CompletedProcess(args=[], returncode=0, stdout=b"", stderr=b""),
        ):
            assert process_mod.windows_appcontainer_bin() is None

        process_mod.windows_appcontainer_bin.cache_clear()
        with patch.object(
            process_mod.subprocess,
            "run",
            return_value=subprocess.CompletedProcess(
                args=[],
                returncode=0,
                stdout=b"ephemeral-sid-v2\n",
                stderr=b"",
            ),
        ):
            assert process_mod.windows_appcontainer_bin() == str(fake_bin.resolve())
    finally:
        process_mod.windows_appcontainer_bin.cache_clear()

    proj = tmp_path / "proj"
    sbx = tmp_path / "sbx"
    cache = tmp_path / "cache"
    proj.mkdir()
    sbx.mkdir()
    cache.mkdir()
    monkeypatch.setattr(rp, "_macos_seatbelt_bin", lambda: None)
    monkeypatch.setattr(rp, "_linux_bwrap_bin", lambda: None)
    monkeypatch.setattr(rp, "_windows_appcontainer_bin", lambda: str(fake_bin))
    wrapped, backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python", "-m", "pytest"],
        cwd=str(sbx),
        project_root=str(proj),
        env={"GOCACHE": str(cache)},
    )
    assert backend == "windows_appcontainer"
    assert "--scope" in wrapped
    assert "--rw" in wrapped and str(cache.resolve()) in wrapped
    assert "--deny" in wrapped and str(Path.home().resolve() / ".ssh") in wrapped


def test_windows_sandbox_rust_source_implements_ephemeral_sid_v2_contract() -> None:
    win_root = Path(__file__).resolve().parents[2] / "tools" / "trainer-win-sandbox" / "src"
    cli_rs = (win_root / "cli.rs").read_text(encoding="utf-8")
    win_rs = (win_root / "win_sandbox.rs").read_text(encoding="utf-8")
    main_rs = (win_root / "main.rs").read_text(encoding="utf-8")
    combined = f"{cli_rs}\n{win_rs}\n{main_rs}"
    assert "Trainer.KernelSandbox.v1" not in combined
    assert "ephemeral-sid-v2" in cli_rs
    assert "build_ephemeral_profile_name" in cli_rs and "build_ephemeral_profile_name" in win_rs
    assert "DeleteAppContainerProfile" in win_rs
    assert "REVOKE_ACCESS" in win_rs
    assert "precreate_deny_dir" in win_rs
    assert "SetConsoleCtrlHandler" in win_rs
    assert "Drop for AclGuard" in win_rs
