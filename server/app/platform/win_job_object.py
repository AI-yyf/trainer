"""Win32 Job Object containment for Windows subprocess trees (Phase 1 / Stage 1).

Attaches child processes to a kernel Job Object configured with
``JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`` and an active process ceiling so
timed-out or cancelled verification commands never leave orphan ``pytest``,
``node``, or ``cargo`` processes on Windows. On non-Windows platforms this is
a clean, zero-overhead no-op context manager.
"""

from __future__ import annotations

import contextlib
import ctypes
import os
from ctypes import wintypes
from types import TracebackType
from typing import Any

_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
_JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class WindowsProcessJobObject:
    """Manage a Win32 Job Object whose closure kills the entire child tree."""

    def __init__(self, *, max_active_processes: int = 64) -> None:
        self._max_active_processes = max(4, int(max_active_processes))
        self._handle: Any = None
        self._kernel32: Any = None

    @property
    def active(self) -> bool:
        return self._handle is not None

    def open(self) -> bool:
        if os.name != "nt":
            return False
        windll = getattr(ctypes, "windll", None)
        if windll is None:  # pragma: no cover - defensive
            return False
        try:
            kernel32 = windll.kernel32
            handle = kernel32.CreateJobObjectW(None, None)
            if not handle:
                return False
            info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            info.BasicLimitInformation.LimitFlags = (
                _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | _JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            )
            info.BasicLimitInformation.ActiveProcessLimit = self._max_active_processes
            ok = kernel32.SetInformationJobObject(
                handle,
                _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                ctypes.byref(info),
                ctypes.sizeof(info),
            )
            if not ok:
                kernel32.CloseHandle(handle)
                return False
            self._kernel32 = kernel32
            self._handle = handle
            return True
        except Exception:
            return False

    def assign_process(self, proc: Any) -> bool:
        """Bind a ``subprocess.Popen`` handle to this Job Object."""
        if not self._handle or self._kernel32 is None:
            return False
        proc_handle = getattr(proc, "_handle", None)
        if proc_handle is None:
            return False
        try:
            return bool(self._kernel32.AssignProcessToJobObject(self._handle, int(proc_handle)))
        except Exception:
            return False

    def close(self) -> None:
        handle = self._handle
        kernel32 = self._kernel32
        self._handle = None
        self._kernel32 = None
        if handle and kernel32 is not None:
            with contextlib.suppress(Exception):
                kernel32.CloseHandle(handle)

    def __enter__(self) -> WindowsProcessJobObject:
        self.open()
        return self

    def __exit__(
        self,
        _exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _tb: TracebackType | None,
    ) -> None:
        self.close()
