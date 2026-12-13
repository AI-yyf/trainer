"""Instance state and class constants the SandboxService lanes share.

Every lane is a mixin over `SandboxService`, so each one reads attributes that
`SandboxService.__init__` owns and calls methods that live in a sibling lane.
This module declares that shared surface once, and the lanes are chained in
dependency order (`roots -> markdown -> authority -> state -> writes ->
resources -> removal -> artifacts -> renames`) so a lane only ever sees
collaborators that were defined before it.
"""

from __future__ import annotations

import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from ....core.event_ledger import EventLedgerService
    from ....features.workspace.authority import WorkspaceAuthority
    from ..resources.preview import PreviewService


class SandboxServiceState:
    """Attributes and constants `SandboxService.__init__` owns; every lane reads them."""

    _STRUCTURED_PREVIEW_READ_LIMIT = 256_000

    data_root: Path
    sandboxes_root: Path
    _workspace_authorities: dict[str, "WorkspaceAuthority"]
    _workspace_operation_locks: dict[str, threading.RLock]
    _workspace_operation_locks_guard: threading.Lock
    _event_ledger: "EventLedgerService | None"
    _workspace_path_resolver: Any | None
    _workspace_sandbox_root_resolver: Callable[..., str | None] | None
    _workspace_authority_resolver: Callable[[str], "WorkspaceAuthority | None"] | None
    _library_root_resolver: Callable[[str], Path | None] | None
    _preview_service: "PreviewService"
