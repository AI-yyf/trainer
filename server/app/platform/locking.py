"""Cross-platform advisory file locking backed by ``filelock``."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from filelock import FileLock


@contextmanager
def advisory_file_lock(lock_path: Path, *, timeout: float = 10.0) -> Iterator[None]:
    """Acquire an inter-process advisory file lock with bounded timeout."""
    lock_file = Path(lock_path)
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    lock = FileLock(str(lock_file), timeout=timeout)
    with lock:
        yield
