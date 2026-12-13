"""Memory snapshot assembly.

Extracted from ``MemoryService.snapshot`` so the service module stays focused on
writes and the snapshot's cache/projection rules have one owner. The builder
receives the live service (typed ``Any`` to avoid a circular import) and only
reads its public attributes/methods.
"""

from __future__ import annotations

import time
from copy import deepcopy
from types import SimpleNamespace
from typing import Any

from ....core.models import (
    MemorySnapshot,
)
from ....platform.db_version import sqlite_state_token
from .snapshot_assemble import _assemble_snapshot, _finalize_snapshot
from .snapshot_focus import _derive_snapshot_focus
from .snapshot_inputs import _load_snapshot_inputs
from .snapshot_observations import _curate_snapshot_observations
from .snapshot_overlay import _apply_snapshot_overlay
from .snapshot_payload import _build_snapshot_payload
from .snapshot_support import _GENERIC_NEXT_AFTER_CURRENT_EN as _GENERIC_NEXT_AFTER_CURRENT_EN
from .snapshot_support import _GENERIC_NEXT_AFTER_CURRENT_ZH as _GENERIC_NEXT_AFTER_CURRENT_ZH
from .snapshot_support import _localize_plan_runtime_next_after as _localize_plan_runtime_next_after
from .snapshot_support import _localized_plan_next_after as _localized_plan_next_after
from .snapshot_support import _readonly_snapshot_view


def build_memory_snapshot(
    service: Any,
    workspace_id: str,
    *,
    readonly: bool = False,
) -> MemorySnapshot:
    repo_generation = sqlite_state_token(service.repository)
    ledger = getattr(service, "_event_ledger", None)
    ledger_identity = id(ledger) if ledger is not None else 0
    ledger_generation = getattr(ledger, "write_generation", 0) if ledger is not None else 0
    time_bucket = int(time.time())
    cached = service._snapshot_cache.get(workspace_id)
    if (
        cached is not None
        and cached[0] == repo_generation
        and cached[1] == service._persist_generation
        and cached[2] == ledger_identity
        and cached[3] == ledger_generation
        and cached[4] == time_bucket
    ):
        if readonly:
            return _readonly_snapshot_view(cached)
        # Fresh object graph per mutable call so callers never taint cached state.
        return deepcopy(cached[5])
    state = SimpleNamespace()
    state.ledger = ledger
    state.ledger_generation = ledger_generation
    state.ledger_identity = ledger_identity
    state.time_bucket = time_bucket
    _load_snapshot_inputs(state, service, workspace_id)
    _derive_snapshot_focus(state, service, workspace_id)
    _curate_snapshot_observations(state, service, workspace_id)
    _build_snapshot_payload(state, service, workspace_id)
    _apply_snapshot_overlay(state, service, workspace_id)
    _assemble_snapshot(state, service, workspace_id)
    return _finalize_snapshot(state, service, workspace_id, readonly=readonly)
