"""Constants, wire models and pure helpers for the browser capture bridge.

Everything here is side-effect free: no file I/O, no lock, no clock. The stateful
concerns live in the partial classes that `service.py` composes.
"""

from __future__ import annotations

import hashlib
import logging
import re
from dataclasses import dataclass

logger = logging.getLogger(__name__)

PAIR_CODE_LENGTH = 6
BOOTSTRAP_PAIR_PREFIX = "trbp-"
_BOOTSTRAP_PAIR_RE = re.compile(r"^trbp-[0-9a-f]{24,64}$")
AUTO_PAIR_ID = "auto"
# T-0037: /browser/pair is token-exempt and the code is 6 digits, so failed
# exchanges must be capped or a local loopback process can brute-force the
# window and obtain a long-lived workspace-bound credential.
PAIR_CODE_MAX_FAILED_ATTEMPTS = 5
PAIR_CODE_DEFAULT_TTL_SECONDS = 600
PAIR_CODE_MIN_TTL_SECONDS = 30
PAIR_CODE_MAX_TTL_SECONDS = 3600
CREDENTIAL_PREFIX = "trcb_"
BINDING_SECRET_PREFIX = "trbs_"
_STATE_FILE_NAME = "browser_bridge.json"
_STATE_VERSION = 1
# A browser sets the Origin of its own extension pages and refuses to let a
# page or an extension script choose another one, so an extension origin is
# the one claim about a browser caller the sidecar can trust. Chrome IDs are
# 32 letters a-p; Firefox uses a UUID.
_EXTENSION_ORIGIN_RE = re.compile(
    r"^(chrome-extension://[a-p]{32}"
    r"|moz-extension://[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$"
)
_MAX_TRUSTED_EXTENSION_ORIGINS = 8
_MAX_PENDING_BOOTSTRAP_HASHES = 8
# Tombstones are bounded, but far above anything a learner could outlive: a
# hash is only ever re-created by a brand-new random token.
_MAX_REVOKED_CREDENTIAL_HASHES = 512
_MAX_REVOKED_EXTENSION_ORIGINS = 64
_MAX_CONSUMED_BOOTSTRAP_HASHES = 128
# A trusted extension re-pairs automatically whenever the sidecar restarts
# under a new instance. Old credentials stay valid, so cap the pile instead of
# growing it forever.
_MAX_AUTO_CREDENTIALS_PER_WORKSPACE = 10
_MAX_REMEMBERED_CAPTURES = 200
_MAX_PENDING_DRAFTS = 50
_MAX_ACKED_DRAFT_IDS = 200
_DRAFT_SELECTION_LIMIT = 1200
_DRAFT_TITLE_LIMIT = 160
_DRAFT_QUESTION_LIMIT = 500
_SOURCE_KINDS = frozenset({"web", "pdf", "github_repo", "gitee_repo", "gitlab_repo"})
# Workspace and client id are joined with NUL: repository paths never contain
# it, so ("ws-a", "1") and ("ws-a\01", "") cannot collide.
_MAX_SUBSCRIBER_QUEUE = 64
_DRAFT_DEDUPE_SEPARATOR = "\u0000"


def is_valid_pair_secret(value: object) -> bool:
    """True for either a classic 6-digit code or a pre-seeded bootstrap token."""
    candidate = str(value or "").strip()
    if candidate.isdigit() and len(candidate) == PAIR_CODE_LENGTH:
        return True
    return bool(_BOOTSTRAP_PAIR_RE.match(candidate))


class BrowserPairingError(RuntimeError):
    """A display-safe pairing failure carrying its HTTP mapping."""

    def __init__(self, code: str, detail: str, *, status_code: int) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


@dataclass(frozen=True, slots=True)
class PairCodeRegistration:
    code: str
    workspace_id: str
    workspace_name: str
    created_at: str
    expires_at: float
    expires_in: int

    def as_payload(self) -> dict[str, object]:
        return {
            "code": self.code,
            "workspace_id": self.workspace_id,
            "workspace_name": self.workspace_name,
            "created_at": self.created_at,
            "expires_at": self.expires_at,
            "expires_in": self.expires_in,
        }


@dataclass(frozen=True, slots=True)
class BrowserCredential:
    token_hash: str
    token_suffix: str
    workspace_id: str
    workspace_name: str
    created_at: str
    last_used_at: str | None = None
    pair_code_id: str = ""

    def as_payload(self, *, credential: str = "") -> dict[str, object]:
        payload: dict[str, object] = {
            "workspace_id": self.workspace_id,
            "workspace_name": self.workspace_name,
            "created_at": self.created_at,
        }
        if credential:
            payload["credential"] = credential
        return payload


@dataclass(slots=True)
class _PendingDraft:
    id: str
    workspace_id: str
    text: str
    client_id: str
    created_at: str
    url: str = ""
    title: str = ""
    selection: str = ""
    question: str = ""
    source_kind: str = ""

    def as_payload(self) -> dict[str, str]:
        result = {"id": self.id, "workspace_id": self.workspace_id, "text": self.text}
        if self.url:
            result.update(url=self.url, title=self.title, selection=self.selection)
        if self.question:
            result["question"] = self.question
        if self.source_kind and self.source_kind != "web":
            result["source_kind"] = self.source_kind
        return result


def _hashed(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def normalize_extension_origin(value: object) -> str:
    """Return the canonical browser-extension origin, or ``""`` if it is not one."""
    text = str(value or "").strip().rstrip("/").lower()
    return text if text and _EXTENSION_ORIGIN_RE.match(text) else ""


def _draft_dedupe_key(workspace_id: str, client_id: str) -> str:
    return f"{workspace_id}{_DRAFT_DEDUPE_SEPARATOR}{client_id}"


def _utc_now_iso() -> str:
    from ...core.models import utc_now_iso

    return utc_now_iso()


