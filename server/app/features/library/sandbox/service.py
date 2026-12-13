from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from ..resources.preview import PreviewService
from . import operations as ops
from .service_markdown import (
    _PRESERVE_ORIGINAL_SANDBOX_EXTENSIONS as _PRESERVE_ORIGINAL_SANDBOX_EXTENSIONS,
)
from .service_renames import SandboxRenamesMixin

if TYPE_CHECKING:
    from ....core.event_ledger import EventLedgerService
    from ....features.workspace.authority import WorkspaceAuthority

logger = logging.getLogger(__name__)


class SandboxService(SandboxRenamesMixin):
    def __init__(
        self,
        data_root: Path,
        event_ledger: EventLedgerService | None = None,
        workspace_path_resolver: Any | None = None,
        workspace_sandbox_root_resolver: Callable[..., str | None] | None = None,
        workspace_authority_resolver: Callable[[str], "WorkspaceAuthority | None"] | None = None,
        library_root_resolver: Callable[[str], Path | None] | None = None,
    ) -> None:
        self.data_root = data_root
        self.sandboxes_root = self.data_root / "sandboxes"
        ops.ensure_directory(self.sandboxes_root)
        self._workspace_authorities: dict[str, "WorkspaceAuthority"] = {}
        self._workspace_operation_locks: dict[str, threading.RLock] = {}
        self._workspace_operation_locks_guard = threading.Lock()
        self._event_ledger = event_ledger
        self._workspace_path_resolver = workspace_path_resolver
        self._workspace_sandbox_root_resolver = workspace_sandbox_root_resolver
        self._workspace_authority_resolver = workspace_authority_resolver
        self._library_root_resolver = library_root_resolver
        self._preview_service = PreviewService()
