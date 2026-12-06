"""Seatbelt path rules: ``cd`` must work, and a symlinked home must still be denied.

Two defects lived in the macOS kernel-sandbox profile that bounds ``library_exec``:

* ``/bin/sh`` is bash in POSIX mode on macOS, and its ``cd`` builtin walks the whole
  ancestor chain of the working directory before it succeeds. Whenever ``<ProjectRoot>``
  (or a host home) sits above ``<LibraryRoot>`` -- the normal personal-mode layout -- those
  ancestors are read-denied, so every ``cd <dir>`` failed with a misleading
  "Not a directory" while ``stat``, ``ls``, ``test -d`` and Python's ``os.chdir`` all kept
  working. The coach burned a real turn on it.
* ``_resolve_real_host_homes`` returned lexically normalised paths only, while SBPL matches
  the path the kernel resolves. A home reached through a symlink (``/tmp`` ->
  ``/private/tmp``, a symlinked home directory) therefore never matched the deny rules, and
  ``library_exec`` could read that whole home -- including ``~/.trainer/browser/provider.json``,
  which holds the model API key.

The metadata allowance that restores ``cd`` covers the ancestor directories themselves
only: their listings, the metadata of files below them and every file content stay denied.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from app.llm.tool_primitives import (
    _build_macos_seatbelt_profile,
    _is_within_root,
    _resolve_real_host_homes,
)

pytestmark = pytest.mark.skipif(
    sys.platform != "darwin" or shutil.which("sandbox-exec") is None,
    reason="the Seatbelt profile only bounds library_exec on macOS",
)


def _run(profile: str, cwd: Path, command: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_cd_works_when_project_root_contains_library_root() -> None:
    base = Path(tempfile.mkdtemp(prefix="trainer-seatbelt-cd-"))
    try:
        if any(_is_within_root(home, base) for home in _resolve_real_host_homes()):
            pytest.skip("temp dir landed under a host home, where the home deny already covers it")
        project_root = base / "proj"
        library_root = project_root / "TrainerLibrary"
        (library_root / "sub").mkdir(parents=True)
        (library_root / "sub" / "inner.md").write_text("inner content\n", encoding="utf-8")
        (project_root / "app.py").write_text("SECRET_PROJECT_SOURCE\n", encoding="utf-8")

        profile = _build_macos_seatbelt_profile(library_root, project_root)

        # The regression: bash's POSIX-mode `cd` used to report "Not a directory".
        for command, expected_tail in (
            ("cd sub && pwd", "/sub"),
            (f'cd "{library_root.resolve()}/sub" && pwd', "/sub"),
            ("cd sub && cd .. && pwd", "TrainerLibrary"),
        ):
            result = _run(profile, library_root, command)
            assert result.returncode == 0, (command, result.stdout, result.stderr)
            assert "Not a directory" not in result.stderr, (command, result.stderr)
            assert result.stdout.strip().endswith(expected_tail), (command, result.stdout)

        # The allowance must not have opened anything: listing, file metadata and file
        # content above <LibraryRoot> stay denied.
        listing = _run(profile, library_root, "ls ..")
        assert listing.returncode != 0, listing.stdout
        assert "Operation not permitted" in listing.stderr, listing.stderr

        for command in (
            f'head -c 8 "{project_root.resolve()}/app.py"',
            f'python3 -c "import os;print(os.stat({str(project_root.resolve() / "app.py")!r}).st_size)"',
            f'ls "{project_root.resolve()}"',
            "touch ../evil.txt",
        ):
            denied = _run(profile, library_root, command)
            assert denied.returncode != 0, (command, denied.stdout)
            assert "SECRET_PROJECT_SOURCE" not in denied.stdout, (command, denied.stdout)
            assert "evil.txt" not in denied.stdout, (command, denied.stdout)

        # The library itself stays fully usable.
        usable = _run(profile, library_root, "cat sub/inner.md")
        assert usable.returncode == 0, (usable.stdout, usable.stderr)
        assert "inner content" in usable.stdout
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_host_home_deny_matches_a_home_reached_through_a_symlink(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base = Path(tempfile.mkdtemp(prefix="trainer-seatbelt-home-"))
    try:
        real_home = base / "real-home"
        real_home.mkdir()
        (real_home / "secret.txt").write_text("SECRET_HOME_VALUE\n", encoding="utf-8")
        link_home = base / "link-home"
        link_home.symlink_to(real_home, target_is_directory=True)
        library_root = base / "lib"
        library_root.mkdir()

        monkeypatch.setenv("HOME", str(link_home))
        monkeypatch.setenv("USERPROFILE", str(link_home))

        profile = _build_macos_seatbelt_profile(library_root, None)
        resolved_home = str(real_home.resolve())
        assert f'(deny file-read* (subpath "{resolved_home}"))' in profile, profile

        leaked = _run(profile, library_root, f'cat "{real_home}/secret.txt"')
        assert "SECRET_HOME_VALUE" not in leaked.stdout, (leaked.stdout, leaked.stderr)
        assert leaked.returncode != 0, leaked.stdout

        # The library is outside that home and must stay usable.
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        usable = _run(profile, library_root, "cat note.md")
        assert usable.returncode == 0, (usable.stdout, usable.stderr)
        assert "library content" in usable.stdout
    finally:
        shutil.rmtree(base, ignore_errors=True)


def test_resolve_real_host_homes_includes_the_symlink_resolved_form(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    base = Path(tempfile.mkdtemp(prefix="trainer-seatbelt-homes-"))
    try:
        real_home = base / "real-home"
        real_home.mkdir()
        link_home = base / "link-home"
        link_home.symlink_to(real_home, target_is_directory=True)
        monkeypatch.setenv("HOME", str(link_home))
        monkeypatch.setenv("USERPROFILE", str(link_home))

        homes = {str(home) for home in _resolve_real_host_homes()}
        assert str(link_home) in homes
        assert str(real_home.resolve()) in homes
        assert os.path.isabs(str(real_home.resolve()))
    finally:
        shutil.rmtree(base, ignore_errors=True)
