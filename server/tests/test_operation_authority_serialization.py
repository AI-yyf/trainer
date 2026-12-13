"""Overlapping permission-elevation windows must not corrupt each other.

``WorkspaceAuthority`` is cached per workspace, and its permission level is
mutable state that an operation raises only for the duration of its own checks.
Two overlapping mutations on one workspace therefore read and write each other's
level:

* the second inherits an elevation it never asked for and never restores it, so
  the authority is left permanently above its base level; or
* the second restores the level it captured and strips the first one's
  elevation mid-flight, so a legitimate delete is refused with
  ``PermissionError`` while nothing was wrong.

The same instance owns the checkpoint counter, so the collision also hands two
operations the same checkpoint id and silently drops one rollback point.

Every test here drives the public sandbox API and pins its interleaving with
events or a barrier, so a regression fails deterministically instead of only
under load. A barrier that never gets its second party times out rather than
deadlocking, which is what makes these safe against the fixed code — the fixed
code legitimately keeps the second operation out.
"""

from __future__ import annotations

import threading
from pathlib import Path

import pytest

from app.core.models import SandboxDeleteRequest, SandboxWriteRequest
from app.features.library.sandbox.service import SandboxService
from app.features.workspace.authority import PermissionLevel, make_local_carrier_authority

# How long a window waits for an overlap it expects to be possible. The broken
# shape enters within microseconds, so this only has to outlast scheduling
# jitter; the fixed shape pays it in full on every run.
_OVERLAP_PROBE = 3.0
# How long a thread may take to finish once it is released.
_JOIN_TIMEOUT = 15.0


def _service_with_files(tmp_path: Path, workspace_id: str, *names: str) -> SandboxService:
    service = SandboxService(data_root=tmp_path)
    root = service.ensure_workspace_root(workspace_id)
    for name in names:
        (root / name).write_text("payload\n", encoding="utf-8")
    return service


def test_a_second_operation_cannot_enter_while_the_first_holds_the_workspace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The elevation window is exclusive per workspace.

    ``check_permission`` is the first thing an operation does inside its window,
    so it marks entry for both the delete (DESTRUCTIVE) and the write (APPLY).
    Watching ``set_permission_level`` instead would miss the broken shape: the
    second operation inherits the first one's raised level and never elevates.
    """
    workspace_id = "workspace-authority-exclusive"
    service = _service_with_files(tmp_path, workspace_id, "first.md", "second.md")
    authority = service._sandbox_authority(workspace_id)

    original_check = authority.check_permission
    first_in_window = threading.Event()
    release_first = threading.Event()
    second_in_window = threading.Event()

    def check_permission(operation: str, path: str | Path) -> bool:
        op = str(operation).strip().lower()
        if op == "write":
            second_in_window.set()
        elif op == "delete" and not first_in_window.is_set():
            first_in_window.set()
            release_first.wait(timeout=_JOIN_TIMEOUT)
        return original_check(operation, path)

    monkeypatch.setattr(authority, "check_permission", check_permission)

    failures: list[BaseException] = []

    def run_delete() -> None:
        try:
            service.delete(
                workspace_id,
                SandboxDeleteRequest(workspace_id=workspace_id, path="first.md"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failures.append(exc)

    def run_write() -> None:
        try:
            service.write(
                workspace_id,
                SandboxWriteRequest(workspace_id=workspace_id, path="second.md", content="after\n"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failures.append(exc)

    first = threading.Thread(target=run_delete)
    first.start()
    try:
        assert first_in_window.wait(timeout=_JOIN_TIMEOUT), "the delete never entered its window"
        second = threading.Thread(target=run_write)
        second.start()
        try:
            assert not second_in_window.wait(timeout=1.0), (
                "a second sandbox operation entered its elevation window while the "
                "first still held the workspace, so the two windows overlap"
            )
        finally:
            release_first.set()
            second.join(timeout=_JOIN_TIMEOUT)
        assert second_in_window.is_set(), "the second operation never ran"
    finally:
        release_first.set()
        first.join(timeout=_JOIN_TIMEOUT)

    assert not failures, f"an operation failed: {failures[0]!r}"
    assert authority.permission_level is PermissionLevel.INSPECT


def test_an_overlapping_write_cannot_strip_a_delete_of_its_elevation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The failure a learner would see: a legitimate delete refused with 403.

    ``write`` needs APPLY and ``delete`` needs DESTRUCTIVE. The write raises the
    shared authority to APPLY, the delete then raises it to DESTRUCTIVE and
    captures APPLY, and when the write finishes first it restores INSPECT —
    taking the delete's elevation with it.
    """
    workspace_id = "workspace-authority-strip"
    service = _service_with_files(tmp_path, workspace_id, "doomed.md", "note.md")
    authority = service._sandbox_authority(workspace_id)

    original_set_level = authority.set_permission_level
    original_check = authority.check_permission

    write_raised = threading.Event()
    delete_raised = threading.Event()
    write_finished = threading.Event()

    def set_permission_level(level: PermissionLevel) -> None:
        original_set_level(level)
        if level is PermissionLevel.APPLY:
            write_raised.set()
            # Broken shape: the delete enters while this window is still open.
            # Fixed shape: the delete blocks on the workspace lock, so this
            # wait times out and the write finishes on its own.
            delete_raised.wait(timeout=_OVERLAP_PROBE)
        elif level is PermissionLevel.DESTRUCTIVE:
            delete_raised.set()

    def check_permission(operation: str, path: str | Path) -> bool:
        if str(operation).strip().lower() == "delete":
            # Run only once the write window has closed and restored.
            write_finished.wait(timeout=_JOIN_TIMEOUT)
        return original_check(operation, path)

    monkeypatch.setattr(authority, "set_permission_level", set_permission_level)
    monkeypatch.setattr(authority, "check_permission", check_permission)

    write_error: list[BaseException] = []
    delete_error: list[BaseException] = []

    def run_write() -> None:
        try:
            service.write(
                workspace_id,
                SandboxWriteRequest(workspace_id=workspace_id, path="note.md", content="hello\n"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            write_error.append(exc)
        finally:
            write_finished.set()

    def run_delete() -> None:
        try:
            service.delete(
                workspace_id,
                SandboxDeleteRequest(workspace_id=workspace_id, path="doomed.md"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            delete_error.append(exc)

    writer = threading.Thread(target=run_write)
    writer.start()
    assert write_raised.wait(timeout=_JOIN_TIMEOUT), "the write never raised the authority"
    deleter = threading.Thread(target=run_delete)
    deleter.start()
    writer.join(timeout=_JOIN_TIMEOUT)
    deleter.join(timeout=_JOIN_TIMEOUT)

    assert not write_error, f"the write failed: {write_error[0]!r}"
    assert not delete_error, f"the delete failed: {delete_error[0]!r}"
    assert authority.permission_level is PermissionLevel.INSPECT


def test_two_overlapping_deletes_cannot_collide_on_a_checkpoint_id(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The checkpoint counter is read-modify-write state on the same instance.

    ``_checkpoint_counter`` is swapped for a stand-in whose addition waits for a
    second caller, so both threads are guaranteed to hold the same value when
    they increment. Without exclusivity both store the same number back and both
    mint ``cp-0001``, which silently drops one operation's rollback point.
    """
    workspace_id = "workspace-authority-checkpoints"
    service = _service_with_files(tmp_path, workspace_id, "alpha.md", "beta.md")
    authority = service._sandbox_authority(workspace_id)

    both_incrementing = threading.Barrier(2, timeout=_OVERLAP_PROBE)

    class _RacingCounter:
        def __init__(self, value: int) -> None:
            self._value = value

        def __add__(self, other: int) -> int:
            try:
                both_incrementing.wait()
            except threading.BrokenBarrierError:
                # Fixed shape: the other window is still locked out.
                pass
            return self._value + other

    monkeypatch.setattr(authority, "_checkpoint_counter", _RacingCounter(0))

    failures: list[BaseException] = []

    def run_delete(name: str) -> None:
        try:
            service.delete(
                workspace_id,
                SandboxDeleteRequest(workspace_id=workspace_id, path=name),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failures.append(exc)

    threads = [threading.Thread(target=run_delete, args=(name,)) for name in ("alpha.md", "beta.md")]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=_JOIN_TIMEOUT)
        assert not thread.is_alive(), "a delete never finished"

    assert not failures, f"a delete failed: {failures[0]!r}"
    assert authority.permission_level is PermissionLevel.INSPECT
    assert len(authority._checkpoints) == 2, (
        f"expected one checkpoint per delete, got {sorted(authority._checkpoints)}: "
        "the two operations minted the same id and one rollback point was lost"
    )


def test_two_workspaces_do_not_wait_on_each_other(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The lock is per workspace, not global."""
    service = SandboxService(data_root=tmp_path)
    first_id = "workspace-authority-a"
    second_id = "workspace-authority-b"
    first_root = service.ensure_workspace_root(first_id)
    second_root = service.ensure_workspace_root(second_id)
    (first_root / "first.md").write_text("payload\n", encoding="utf-8")
    (second_root / "second.md").write_text("payload\n", encoding="utf-8")

    first_authority = service._sandbox_authority(first_id)
    original_set_level = first_authority.set_permission_level
    first_raised = threading.Event()
    release_first = threading.Event()
    second_finished = threading.Event()

    def set_permission_level(level: PermissionLevel) -> None:
        original_set_level(level)
        if level is PermissionLevel.DESTRUCTIVE:
            first_raised.set()
            release_first.wait(timeout=_JOIN_TIMEOUT)

    monkeypatch.setattr(first_authority, "set_permission_level", set_permission_level)

    failures: list[BaseException] = []

    def run_first() -> None:
        try:
            service.delete(
                first_id,
                SandboxDeleteRequest(workspace_id=first_id, path="first.md"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failures.append(exc)

    def run_second() -> None:
        try:
            service.delete(
                second_id,
                SandboxDeleteRequest(workspace_id=second_id, path="second.md"),
            )
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failures.append(exc)
        finally:
            second_finished.set()

    first = threading.Thread(target=run_first)
    first.start()
    try:
        assert first_raised.wait(timeout=_JOIN_TIMEOUT)
        second = threading.Thread(target=run_second)
        second.start()
        try:
            assert second_finished.wait(timeout=_JOIN_TIMEOUT), (
                "an unrelated workspace was blocked by another workspace's operation"
            )
        finally:
            second.join(timeout=_JOIN_TIMEOUT)
    finally:
        release_first.set()
        first.join(timeout=_JOIN_TIMEOUT)

    assert not failures, f"an operation failed: {failures[0]!r}"


def test_nested_windows_on_one_thread_still_run(tmp_path: Path) -> None:
    """A re-entrant window must not deadlock the thread that already holds one."""
    service = SandboxService(data_root=tmp_path)
    workspace_id = "workspace-authority-nested"
    service.ensure_workspace_root(workspace_id)
    authority = service._sandbox_authority(workspace_id)
    observed: list[bool] = []
    failure: list[BaseException] = []

    def nest() -> None:
        try:
            with service._operation_authority(workspace_id, PermissionLevel.DESTRUCTIVE) as outer:
                with service._operation_authority(workspace_id, PermissionLevel.APPLY) as inner:
                    observed.append(inner is outer)
        except BaseException as exc:  # noqa: BLE001 - surfaced by the assertions below
            failure.append(exc)

    worker = threading.Thread(target=nest)
    worker.start()
    worker.join(timeout=_JOIN_TIMEOUT)
    assert not worker.is_alive(), "a nested elevation window deadlocked its own thread"
    assert not failure, f"nesting failed: {failure[0]!r}"
    assert observed == [True]
    assert authority.permission_level is PermissionLevel.INSPECT


def test_a_failing_operation_still_restores_the_base_level(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A window that blows up mid-operation must not leave the authority raised."""
    workspace_id = "workspace-authority-raises"
    service = _service_with_files(tmp_path, workspace_id, "doomed.md")
    authority = service._sandbox_authority(workspace_id)

    def explode(path: object) -> str:
        raise RuntimeError("trash bucket unavailable")

    monkeypatch.setattr(authority, "trash_path", explode)

    with pytest.raises(RuntimeError):
        service.delete(
            workspace_id,
            SandboxDeleteRequest(workspace_id=workspace_id, path="doomed.md"),
        )

    assert authority.permission_level is PermissionLevel.INSPECT


def test_library_carrier_elevation_windows_are_serialized(tmp_path: Path) -> None:
    """The library carrier caches one authority per (workspace, root) too.

    ``build_resources_router`` builds a single ``LibraryService`` for the whole
    router, so every concurrent request shares that cache and its
    ``elevated_permission`` windows.
    """
    root = tmp_path / "library"
    root.mkdir()
    authority = make_local_carrier_authority(root, trash_base=".trash")

    first_entered = threading.Event()
    release_first = threading.Event()
    second_entered = threading.Event()

    def hold_first() -> None:
        with authority.elevated_permission(PermissionLevel.APPLY):
            first_entered.set()
            release_first.wait(timeout=_JOIN_TIMEOUT)

    def enter_second() -> None:
        with authority.elevated_permission(PermissionLevel.DESTRUCTIVE):
            second_entered.set()

    first = threading.Thread(target=hold_first)
    first.start()
    try:
        assert first_entered.wait(timeout=_JOIN_TIMEOUT)
        second = threading.Thread(target=enter_second)
        second.start()
        try:
            assert not second_entered.wait(timeout=1.0), (
                "a second library carrier window entered while the first was "
                "still elevated, so one can strip or inherit the other's level"
            )
        finally:
            release_first.set()
            second.join(timeout=_JOIN_TIMEOUT)
        assert second_entered.is_set(), "the second library window never ran"
    finally:
        release_first.set()
        first.join(timeout=_JOIN_TIMEOUT)

    assert authority.permission_level is PermissionLevel.INSPECT
