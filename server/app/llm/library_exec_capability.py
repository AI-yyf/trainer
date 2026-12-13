"""Host capability of the ``library_exec`` lane.

``library_exec`` is bounded by an OS kernel sandbox (macOS Seatbelt / Linux bubblewrap) and
fails closed without one, so "can this host run a command?" is a per-host capability that
has to be reported — by the tool schema the model plans against and by the sandbox
capability summary — instead of assumed. The probes themselves stay in ``tool_primitives``,
where the exec lane lives; this module only turns them into the answer and its wording.
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass


@dataclass(frozen=True)
class LibraryExecCapability:
    """What actually bounds ``library_exec`` on this host."""

    kernel_sandbox: bool
    backend: str
    echo_only: bool
    reason_code: str
    summary: str


def library_exec_capability() -> LibraryExecCapability:
    """Report the kernel sandbox that currently bounds ``library_exec`` on this host."""
    # Imported here rather than at module scope: ``tool_primitives`` imports this module for
    # its schema description, so a top-level import would be a cycle. Reading the probes at
    # call time also keeps them the single source of truth for tests that patch the lane.
    import sys

    from ..platform.process import linux_bwrap_diagnostics
    from .tool_primitives import (
        _linux_bwrap_bin,
        _macos_sandbox_exec_usable,
        _windows_appcontainer_bin,
    )

    if _macos_sandbox_exec_usable():
        return LibraryExecCapability(
            kernel_sandbox=True,
            backend="macos_seatbelt",
            echo_only=False,
            reason_code="",
            summary="library_exec runs under the macOS Seatbelt kernel sandbox (sandbox-exec).",
        )
    if _linux_bwrap_bin():
        return LibraryExecCapability(
            kernel_sandbox=True,
            backend="linux_bwrap",
            echo_only=False,
            reason_code="",
            summary="library_exec runs under the Linux bubblewrap kernel sandbox (bwrap).",
        )
    if _windows_appcontainer_bin():
        return LibraryExecCapability(
            kernel_sandbox=True,
            backend="windows_appcontainer",
            echo_only=False,
            reason_code="",
            summary="library_exec runs under the Windows AppContainer kernel sandbox (trainer-win-sandbox).",
        )
    echo_available = bool(shutil.which("echo")) or os.path.exists("/bin/echo")
    detail = (
        "No OS kernel sandbox on this host (neither macOS sandbox-exec, Linux bwrap, nor Windows AppContainer): "
        "library_exec fails closed and can only run a bare echo."
    )
    if sys.platform.startswith("linux"):
        _bin, _reason, diag = linux_bwrap_diagnostics()
        if diag:
            detail = f"{detail} {diag}"
    return LibraryExecCapability(
        kernel_sandbox=False,
        backend="none",
        echo_only=echo_available,
        reason_code="kernel_sandbox_unavailable",
        summary=detail,
    )


def library_exec_tool_description() -> str:
    """Describe ``library_exec`` for this host.

    The schema is the model's only warning before it plans a step around running a command,
    and the tool fails closed on a host without a kernel sandbox (Windows today), so the
    limitation belongs here instead of only in the error a later call returns.
    """
    if library_exec_capability().kernel_sandbox:
        return (
            "Run a bounded command strictly inside cwd=<LibraryRoot> under the OS kernel "
            "sandbox (blocks rm/escapes and network; auto-indexes new files in SQLite FTS5 "
            "while keeping original source files intact on disk)."
        )
    return (
        "Unavailable on this host: library_exec needs an OS kernel sandbox (macOS Seatbelt "
        "sandbox-exec / Linux bubblewrap) and this host has neither, so every call fails "
        "closed (only a bare echo can run). Do not plan steps that depend on running "
        "commands; use project_read/project_verify (read-only) and library_read/library_write "
        "instead, and tell the learner why."
    )
