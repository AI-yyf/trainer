"""Mutable process-wide state shared by every browser-capture concern.

The bridge is one object behind one re-entrant lock: pairing, credentials,
capture idempotency, the draft queue and the event fan-out all mutate the same
state and must not interleave. `BrowserBridgeService` is therefore split into
partial classes that form a cumulative chain — `repo` -> `security_state` ->
`drafts` -> `pairing` -> `credentials` — so a call into an earlier concern
resolves through the MRO without any stub or forward declaration, while this
base keeps the attribute contract in one place.
"""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Callable

from .models import PairCodeRegistration, _PendingDraft


class BridgeState:
    """Attribute contract for the composed `BrowserBridgeService`."""

    # Touching on every request would rewrite the state file at request rate;
    # the last_used_at refresh is persisted at most this often.
    _touch_persist_interval_seconds = 60.0

    _data_root: Path
    _state_path: Path
    _state_lock_path: Path
    _clock: Callable[[], float]
    _lock: threading.RLock

    _pair_codes: dict[str, PairCodeRegistration]
    _pending_bootstrap_hashes: dict[str, dict[str, object]]
    _consumed_bootstrap_hashes: list[str]
    _pair_failed_attempts: int
    _pair_lockout_active: bool
    _pair_lockout_epoch: int
    _latest_pair_code_id: str

    _credentials: dict[str, dict[str, object]]
    _trusted_extension_origins: list[str]
    _extension_binding_hashes: dict[str, str]
    # Revocation tombstones. They only grow (bounded): a credential or an
    # origin retired in one sidecar process must stay retired in every other
    # process sharing this LibraryRoot, and no later write from a process that
    # still holds it in memory may bring it back.
    _revoked_token_hashes: list[str]
    _revoked_extension_origins: list[str]
    _synced_stamp: tuple[int, int, int] | None

    _captures: dict[str, dict[str, object]]
    _pending_drafts: list[_PendingDraft]
    _acked_draft_client_ids: list[str]
    _consumed_draft_ids: list[str]

    _host_focus_workspace_id: str
    _host_focus_at: str

    _event_seq: int
    _subscribers: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, object]]]]
