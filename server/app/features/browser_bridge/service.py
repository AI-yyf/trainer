"""Pairing, Bearer credentials and the pending coach-draft queue.

Trust model (kept identical to the rest of the local sidecar): the sidecar
listens on loopback only and, when the extension manages it, every request must
carry the per-instance ``x-trainer-token``. On top of that, the browser
extension — which cannot read that instance token — authenticates with a
long-lived Bearer credential issued here:

- the host registers a 6-digit, single-use, short-lived pairing code;
- the browser extension exchanges the code once for a random credential;
- the credential is persisted (only its SHA-256 hash) in the sidecar data
  directory, so it survives restarts until it is revoked.

Zero-code auto-pairing is a convenience *on top of* that consent, never a
second way in: it mints a credential only for a browser-extension origin that
already redeemed a pairing code on this sidecar (the learner typed the code
once), or for a caller that proves the per-instance token. The Origin header is
set by the browser and cannot be forged by a web page or by another extension.

The boundary of that claim is the browser, not the host. The auto-pair route is
exempt from the instance token (the browser extension cannot read that token),
and a NATIVE process on the same machine can send any header it likes, including
a trusted extension origin. So zero-code pairing defends against web pages and
other extensions, not against a local process that already knows the paired
extension id; such a process can reach the browser lane of this loopback sidecar.
The instance token remains the boundary for everything outside the browser lane,
and revoking the pairing retires the origin for that process as well.

The pending coach-draft queue is strictly workspace-scoped: every queued draft
carries the workspace its selection was captured for (the credential's
workspace), and the host can only read/acknowledge drafts of the workspace it
polls for. A capture can therefore never surface in another project's coach.

Nothing in this module performs network fetches or library writes; the capture
pipeline itself lives in ``app.features.library.resources.capture``.
"""

from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Callable

from .credentials import CredentialsMixin
from .draft_text import build_coach_draft_text
from .models import (
    _STATE_FILE_NAME,
    BOOTSTRAP_PAIR_PREFIX,
    PAIR_CODE_MAX_FAILED_ATTEMPTS,
    BrowserCredential,
    BrowserPairingError,
    PairCodeRegistration,
    is_valid_pair_secret,
    normalize_extension_origin,
)


class BrowserBridgeService(CredentialsMixin):
    """Process-wide pairing/credential/draft state for the browser lane."""

    def __init__(
        self,
        data_root: Path,
        *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._data_root = Path(data_root)
        self._state_path = self._data_root / _STATE_FILE_NAME
        self._state_lock_path = self._data_root / f"{_STATE_FILE_NAME}.lock"
        self._clock = clock
        self._lock = threading.RLock()
        self._pair_codes = {}
        self._pending_bootstrap_hashes = {}
        self._consumed_bootstrap_hashes = []
        self._pair_failed_attempts = 0
        self._pair_lockout_active = False
        self._pair_lockout_epoch = 0
        self._latest_pair_code_id = ""
        self._credentials = {}
        self._trusted_extension_origins = []
        self._extension_binding_hashes = {}
        # Revocation tombstones. They only grow (bounded): a credential or an
        # origin retired in one sidecar process must stay retired in every
        # other process sharing this LibraryRoot, and no later write from a
        # process that still holds it in memory may bring it back.
        self._revoked_token_hashes = []
        self._revoked_extension_origins = []
        self._synced_stamp = None
        self._captures = {}
        self._pending_drafts = []
        self._acked_draft_client_ids = []
        self._consumed_draft_ids = []
        self._host_focus_workspace_id = ""
        self._host_focus_at = ""
        self._event_seq = 0
        self._subscribers = set()
        self._load_state()
        with self._lock:
            self._sync_security_state_locked(force=True)


__all__ = [
    "BOOTSTRAP_PAIR_PREFIX",
    "PAIR_CODE_MAX_FAILED_ATTEMPTS",
    "BrowserBridgeService",
    "BrowserCredential",
    "BrowserPairingError",
    "PairCodeRegistration",
    "build_coach_draft_text",
    "is_valid_pair_secret",
    "normalize_extension_origin",
]
