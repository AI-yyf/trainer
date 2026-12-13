"""Browser bridge vertical slice: pairing, Bearer credentials and the coach draft queue.

The Trainer Capture browser extension talks to the sidecar through this lane:
a short-lived 6-digit pairing code registered by the host is exchanged for a
long-lived Bearer credential, and selection drafts queue here until the host
polls them into the Coach composer.

The stateful service is split into partial classes that form a cumulative chain
(`repo` -> `security_state` -> `drafts` -> `pairing` -> `credentials`), so
each file stays readable while the composed object keeps one lock and one state
file exactly as the single-class version did.
"""

from .draft_text import build_coach_draft_text
from .models import (
    BOOTSTRAP_PAIR_PREFIX,
    BrowserCredential,
    BrowserPairingError,
    PairCodeRegistration,
    is_valid_pair_secret,
    normalize_extension_origin,
)
from .router import build_browser_bridge_v1_router
from .schemas import BrowserBridgeStatusResponse
from .service import BrowserBridgeService

__all__ = [
    "BOOTSTRAP_PAIR_PREFIX",
    "BrowserBridgeService",
    "BrowserBridgeStatusResponse",
    "BrowserCredential",
    "BrowserPairingError",
    "PairCodeRegistration",
    "build_browser_bridge_v1_router",
    "build_coach_draft_text",
    "is_valid_pair_secret",
    "normalize_extension_origin",
]
