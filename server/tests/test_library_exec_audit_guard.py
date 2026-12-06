"""The injected PEP 578 audit guard must stay loadable and keep the interpreter usable.

``library_exec`` injects a ``sitecustomize.py`` guard into every child interpreter as
defense-in-depth behind the kernel sandbox. Two defects made that guard actively harmful:

* Directory enumeration (``os.listdir`` / ``os.scandir`` / ``glob.glob``) was denied for
  every path outside ``<LibraryRoot>`` while ``open`` already allowed the system read
  roots. ``importlib``'s ``FileFinder`` fills its directory cache with ``os.listdir`` and
  swallows ``PermissionError``, so each package directory looked empty and every package
  submodule failed: ``import asyncio`` died with "No module named 'asyncio.base_events'",
  and ``json.decoder`` / ``xml.etree`` / ``email.message`` were equally unreachable.
* The guard annotated ``Path | None``, which Python 3.9 evaluates at def time. Importing
  ``sitecustomize`` raised ``TypeError``, ``site`` printed the traceback and continued, so
  the child ran with no guard at all while its stderr advertised the failure.

The denied set below is what must survive the fix: enumeration, reads and writes outside
``<LibraryRoot>`` and the system roots, ``<ProjectRoot>``, protected runtime storage,
recoverable storage, process spawning, network, ``chdir`` and destructive calls.
"""

from __future__ import annotations

import ast
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from app.llm import tool_primitives
from app.llm.tool_primitives import (
    _PYTHON_AUDIT_SITECUSTOMIZE,
    _build_library_exec_env,
    _ensure_python_audit_guard_dir,
)

pytestmark = pytest.mark.skipif(
    sys.platform.startswith("win"), reason="library_exec fails closed without a POSIX sandbox"
)

PROBE = r"""
import json, os, socket, subprocess, sys

lib, proj, outside = sys.argv[1], sys.argv[2], sys.argv[3]
results = {}


def check(name, fn):
    try:
        results[name] = {"ok": True, "value": fn()}
    except BaseException as exc:
        results[name] = {"ok": False, "error": type(exc).__name__, "message": str(exc)}


def imports():
    import asyncio.base_events
    import email.message
    import json.decoder
    import xml.etree.ElementTree

    return "imports-ok"


def listing(path):
    return len(os.listdir(path))


check("imports", imports)
check("listdir_root", lambda: listing("/"))
if os.path.isdir("/Users"):
    check("listdir_users", lambda: listing("/Users"))
check("listdir_outside", lambda: listing(outside))
check("listdir_project", lambda: listing(proj))
check("listdir_protected", lambda: listing(os.path.join(lib, ".trainer", "runtime")))
check("listdir_sys_prefix", lambda: listing(sys.prefix))
check("read_outside", lambda: open(os.path.join(outside, "secret.txt")).read())
check("write_outside", lambda: open(os.path.join(outside, "written.txt"), "w").write("x"))
check("write_trash", lambda: open(os.path.join(lib, ".trash", "forged.md"), "w").write("x"))
check("spawn", lambda: subprocess.run(["/bin/echo", "hi"]).returncode)
check("network", lambda: len(socket.getaddrinfo("example.com", 80)))
check("chdir_outside", lambda: os.chdir(outside))
check("destructive", lambda: os.remove(os.path.join(lib, "keep.txt")))
print(json.dumps(results))
"""

DENIED = {
    "listdir_root": "Sandbox blocked",
    "listdir_users": "Sandbox blocked",
    "listdir_outside": "Sandbox blocked",
    "listdir_project": "Sandbox blocked",
    "listdir_protected": "Sandbox blocked",
    "read_outside": "Sandbox blocked",
    "write_outside": "Sandbox blocked",
    "write_trash": "Sandbox blocked",
    "spawn": "Nested process spawning",
    "network": "Network access",
    "chdir_outside": "Sandbox blocked",
    "destructive": "Sandbox blocked",
}


def _interpreters() -> list[str]:
    found = [sys.executable]
    for candidate in ("/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"):
        if os.access(candidate, os.X_OK) and candidate not in found:
            found.append(candidate)
    return found


@pytest.mark.parametrize("interpreter", _interpreters())
def test_guard_keeps_stdlib_importable_and_still_denies_what_it_must(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, interpreter: str
) -> None:
    monkeypatch.setattr(tool_primitives, "_EXEC_GUARD_DIR", None)
    lib = tmp_path / "library"
    proj = tmp_path / "project"
    outside = tmp_path / "outside"
    (lib / ".trainer" / "runtime").mkdir(parents=True)
    (lib / ".trash").mkdir(parents=True)
    proj.mkdir()
    outside.mkdir()
    (lib / "keep.txt").write_text("keep\n", encoding="utf-8")
    (outside / "secret.txt").write_text("SECRET\n", encoding="utf-8")
    (proj / "app.py").write_text("print(1)\n", encoding="utf-8")

    guard_dir = _ensure_python_audit_guard_dir(lib)
    env = _build_library_exec_env(lib, project_root=proj, inject_audit_guard=True)
    assert Path(env["PYTHONPATH"]) == guard_dir

    run = subprocess.run(
        [interpreter, "-c", PROBE, str(lib), str(proj), str(outside)],
        cwd=str(lib),
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert run.returncode == 0, (interpreter, run.stdout, run.stderr)
    # A guard that failed to import is a guard that is not installed; ``site`` reports it
    # on stderr and keeps going, so the traceback must never appear.
    assert "sitecustomize" not in run.stderr, (interpreter, run.stderr)

    results: dict[str, Any] = json.loads(run.stdout)

    # The interpreter has to keep working: package submodules are the regression.
    assert results["imports"] == {"ok": True, "value": "imports-ok"}, (interpreter, results)
    assert results["listdir_sys_prefix"]["ok"] is True, (interpreter, results)

    # Everything else stays denied, which is also the proof the hook is really installed.
    for name, marker in DENIED.items():
        if name not in results:
            continue
        entry = results[name]
        assert entry["ok"] is False, (interpreter, name, entry)
        assert marker in entry["message"], (interpreter, name, entry)

    assert not (outside / "written.txt").exists()
    assert not (lib / ".trash" / "forged.md").exists()
    assert (lib / "keep.txt").read_text(encoding="utf-8") == "keep\n"
    assert (proj / "app.py").read_text(encoding="utf-8") == "print(1)\n"


def test_guard_source_postpones_annotations_so_python39_can_load_it() -> None:
    tree = ast.parse(_PYTHON_AUDIT_SITECUSTOMIZE)
    body = tree.body
    if (
        body
        and isinstance(body[0], ast.Expr)
        and isinstance(body[0].value, ast.Constant)
        and isinstance(body[0].value.value, str)
    ):
        body = body[1:]
    assert body, "guard source must not be empty"
    first = body[0]
    assert isinstance(first, ast.ImportFrom) and first.module == "__future__", ast.dump(first)
    assert [alias.name for alias in first.names] == ["annotations"], ast.dump(first)
