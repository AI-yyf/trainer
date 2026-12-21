"""Cross-process revocation, tombstone reconciliation and the state write.

A credential or extension origin retired in one sidecar process must stay
retired in every other process sharing this LibraryRoot, so each mutation first
re-reads the on-disk tombstones and drops anything it still holds in memory.
`_write_state_locked` lives here rather than in `repo` because it is the one
persistence step that re-syncs that security state before replacing the file.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import time
from dataclasses import asdict

from .models import (
    _MAX_ACKED_DRAFT_IDS,
    _MAX_PENDING_BOOTSTRAP_HASHES,
    _MAX_PENDING_DRAFTS,
    _MAX_REMEMBERED_CAPTURES,
    _MAX_TRUSTED_EXTENSION_ORIGINS,
    _STATE_VERSION,
    PAIR_CODE_DEFAULT_TTL_SECONDS,
    _draft_dedupe_key,
    _PendingDraft,
    normalize_extension_origin,
)
from .repo import PersistenceMixin

logger = logging.getLogger(__name__)


class SecurityStateMixin(PersistenceMixin):
    def _sync_security_state_locked(
        self,
        *,
        force: bool = False,
        unrevoke_origins: set[str] | None = None,
        rearm_bootstrap_hashes: set[str] | None = None,
    ) -> None:
        """Fold the other sidecars' pairing state into this one.

        Several windows share one LibraryRoot, and each window runs its own
        sidecar over the same state file. A revocation in one process used to
        be invisible to the others: they kept accepting the credential, and
        their next write put it back in the file — so a lost browser was never
        really retired. Pairing state is therefore merged on every read and
        write: credentials and trusted origins are the union of what is on
        disk and what this process holds, minus the tombstones.
        """
        stamp = self._state_file_stamp()
        if not force and stamp is not None and stamp == self._synced_stamp:
            return
        self._synced_stamp = stamp
        disk_credentials: dict[str, dict[str, object]] = {}
        disk_origins: list[str] = []
        disk_bindings: dict[str, str] = {}
        disk_captures: dict[str, dict[str, object]] = {}
        disk_drafts: list[_PendingDraft] = []
        disk_epoch = 0
        disk_lockout_active = False
        payload = None
        try:
            raw = self._state_path.read_text(encoding="utf-8")
            payload = json.loads(raw)
        except (OSError, json.JSONDecodeError):
            payload = None
        if isinstance(payload, dict) and payload.get("version") == _STATE_VERSION:
            entries = payload.get("credentials")
            if isinstance(entries, list):
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    token_hash = str(entry.get("token_hash") or "").strip()
                    workspace_id = str(entry.get("workspace_id") or "").strip()
                    if not token_hash or not workspace_id:
                        continue
                    disk_credentials[token_hash] = {
                        "token_hash": token_hash,
                        "token_suffix": str(entry.get("token_suffix") or ""),
                        "workspace_id": workspace_id,
                        "workspace_name": str(entry.get("workspace_name") or ""),
                        "created_at": str(entry.get("created_at") or ""),
                        "last_used_at": entry.get("last_used_at") or None,
                        "pair_code_id": str(entry.get("pair_code_id") or ""),
                    }
            raw_captures = payload.get("captures")
            if isinstance(raw_captures, dict):
                disk_captures = {
                    str(key): dict(value)
                    for key, value in raw_captures.items()
                    if str(key).strip() and isinstance(value, dict)
                }
            disk_drafts = self._parse_pending_drafts(payload.get("pending_drafts"))
            raw_acked = payload.get("acked_draft_client_ids")
            if isinstance(raw_acked, list):
                self._remember_bounded_ids_locked(
                    self._acked_draft_client_ids,
                    (str(item) for item in raw_acked),
                    limit=_MAX_ACKED_DRAFT_IDS,
                )
            raw_consumed_drafts = payload.get("consumed_draft_ids")
            if isinstance(raw_consumed_drafts, list):
                self._remember_bounded_ids_locked(
                    self._consumed_draft_ids,
                    (str(item) for item in raw_consumed_drafts),
                    limit=_MAX_ACKED_DRAFT_IDS,
                )
            raw_epoch = payload.get("pair_lockout_epoch")
            if isinstance(raw_epoch, int) and not isinstance(raw_epoch, bool) and raw_epoch >= 0:
                disk_epoch = raw_epoch
            disk_lockout_active = bool(payload.get("pair_lockout_active"))
            origins = payload.get("trusted_extension_origins")
            if isinstance(origins, list):
                disk_origins = [
                    origin
                    for origin in (normalize_extension_origin(item) for item in origins)
                    if origin
                ]
            raw_bindings = payload.get("extension_binding_hashes")
            disk_bindings: dict[str, str] = (
                {
                    origin: str(h).strip()
                    for k, h in raw_bindings.items()
                    if (origin := normalize_extension_origin(k)) and str(h or "").strip()
                }
                if isinstance(raw_bindings, dict)
                else {}
            )
            revoked_hashes = payload.get("revoked_token_hashes")
            if isinstance(revoked_hashes, list):
                self._remember_revoked_token_hashes_locked(
                    str(item) for item in revoked_hashes
                )
            revoked_origins = payload.get("revoked_extension_origins")
            if isinstance(revoked_origins, list):
                self._remember_revoked_extension_origins_locked(
                    origin
                    for item in revoked_origins
                    if (origin := normalize_extension_origin(item))
                    and (not unrevoke_origins or origin not in unrevoke_origins)
                )
            consumed_bootstraps = payload.get("consumed_bootstrap_hashes")
            if isinstance(consumed_bootstraps, list):
                self._remember_consumed_bootstrap_hashes_locked(
                    code_hash
                    for item in consumed_bootstraps
                    if (code_hash := str(item))
                    and (not rearm_bootstrap_hashes or code_hash not in rearm_bootstrap_hashes)
                )
            raw_bootstraps = payload.get("pending_bootstrap_hashes")
            disk_bootstraps: dict[str, dict[str, object]] = {}
            if isinstance(raw_bootstraps, list):
                for entry in raw_bootstraps:
                    if not isinstance(entry, dict):
                        continue
                    code_hash = str(entry.get("code_hash") or "").strip()
                    workspace_id = str(entry.get("workspace_id") or "").strip()
                    raw_exp = entry.get("expires_at")
                    expires_at = float(raw_exp) if isinstance(raw_exp, (int, float)) else 0.0
                    if not code_hash or not workspace_id or expires_at <= 0.0:
                        continue
                    raw_exp_in = entry.get("expires_in")
                    expires_in = int(raw_exp_in) if isinstance(raw_exp_in, (int, float)) else PAIR_CODE_DEFAULT_TTL_SECONDS
                    disk_bootstraps[code_hash] = {
                        "code_hash": code_hash,
                        "workspace_id": workspace_id,
                        "workspace_name": str(entry.get("workspace_name") or workspace_id),
                        "created_at": str(entry.get("created_at") or ""),
                        "expires_at": expires_at,
                        "expires_in": expires_in,
                    }
        else:
            disk_bootstraps = {}
        revoked_hashes = set(self._revoked_token_hashes)
        merged = dict(disk_credentials)
        merged.update(self._credentials)
        self._credentials = {
            token_hash: entry for token_hash, entry in merged.items() if token_hash not in revoked_hashes
        }
        revoked_origins = set(self._revoked_extension_origins)
        origins = list(dict.fromkeys([*disk_origins, *self._trusted_extension_origins]))
        self._trusted_extension_origins = [
            origin for origin in origins if origin not in revoked_origins
        ][-_MAX_TRUSTED_EXTENSION_ORIGINS:]
        merged_bindings = dict(disk_bindings)
        merged_bindings.update(self._extension_binding_hashes)
        trusted_set = set(self._trusted_extension_origins)
        self._extension_binding_hashes = {
            origin: h
            for origin, h in merged_bindings.items()
            if origin in trusted_set and origin not in revoked_origins and h
        }
        merged_captures = dict(disk_captures)
        merged_captures.update(self._captures)
        while len(merged_captures) > _MAX_REMEMBERED_CAPTURES:
            merged_captures.pop(next(iter(merged_captures)))
        self._captures = merged_captures

        consumed_draft_set = set(self._consumed_draft_ids)
        acked_client_set = set(self._acked_draft_client_ids)
        merged_drafts_by_id: dict[str, _PendingDraft] = {}
        for draft in [*disk_drafts, *self._pending_drafts]:
            if draft.id in consumed_draft_set:
                continue
            if draft.client_id and _draft_dedupe_key(draft.workspace_id, draft.client_id) in acked_client_set:
                continue
            merged_drafts_by_id[draft.id] = draft
        merged_drafts = list(merged_drafts_by_id.values())
        if len(merged_drafts) > _MAX_PENDING_DRAFTS:
            merged_drafts = merged_drafts[-_MAX_PENDING_DRAFTS:]
        self._pending_drafts = merged_drafts

        # Keep pairing lockout/attempt tracking isolated to the active pairing window
        # owned by this BrowserBridgeService instance so sibling VS Code windows
        # sharing state on disk never pollute each other's retry counters.
        if disk_epoch > self._pair_lockout_epoch:
            self._pair_lockout_epoch = disk_epoch
            self._pair_lockout_active = disk_lockout_active
            self._pair_failed_attempts = 0
        elif disk_epoch == self._pair_lockout_epoch:
            self._pair_lockout_active = self._pair_lockout_active or disk_lockout_active
            if self._pair_lockout_active:
                self._pair_failed_attempts = 0

        now = self._clock()
        consumed_set = set(self._consumed_bootstrap_hashes)
        merged_bootstraps = dict(disk_bootstraps)
        merged_bootstraps.update(self._pending_bootstrap_hashes)
        def _expires_at_float(item: dict[str, object]) -> float:
            raw_val = item.get("expires_at")
            return float(raw_val) if isinstance(raw_val, (int, float)) else 0.0

        live_bootstraps = [
            entry
            for code_hash, entry in merged_bootstraps.items()
            if code_hash not in consumed_set and _expires_at_float(entry) > now
        ]
        live_bootstraps.sort(key=_expires_at_float)
        self._pending_bootstrap_hashes = {
            str(entry["code_hash"]): entry
            for entry in live_bootstraps[-_MAX_PENDING_BOOTSTRAP_HASHES:]
        }


    def _write_state_locked(
        self,
        *,
        unrevoke_origins: set[str] | None = None,
        rearm_bootstrap_hashes: set[str] | None = None,
    ) -> None:
        try:
            self._data_root.mkdir(parents=True, exist_ok=True)
            with self._state_file_lock():
                # Re-read under the inter-process lock: a revocation, draft, or
                # lockout written by another sidecar must survive this replace.
                # Only origins/bootstraps explicitly re-consented in this call
                # are cleared from the reloaded tombstones.
                self._sync_security_state_locked(
                    force=True,
                    unrevoke_origins=unrevoke_origins,
                    rearm_bootstrap_hashes=rearm_bootstrap_hashes,
                )
                payload = {
                    "version": _STATE_VERSION,
                    "credentials": list(self._credentials.values()),
                    "captures": self._captures,
                    "pending_drafts": [asdict(draft) for draft in self._pending_drafts],
                    "acked_draft_client_ids": list(self._acked_draft_client_ids),
                    "consumed_draft_ids": list(self._consumed_draft_ids),
                    "pair_lockout_epoch": self._pair_lockout_epoch,
                    "pair_failed_attempts": self._pair_failed_attempts,
                    "pair_lockout_active": self._pair_lockout_active,
                    "trusted_extension_origins": list(self._trusted_extension_origins),
                    "extension_binding_hashes": dict(self._extension_binding_hashes),
                    "revoked_token_hashes": list(self._revoked_token_hashes),
                    "revoked_extension_origins": list(self._revoked_extension_origins),
                    "pending_bootstrap_hashes": list(self._pending_bootstrap_hashes.values()),
                    "consumed_bootstrap_hashes": list(self._consumed_bootstrap_hashes),
                }
                serialized = json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2)
                # A unique temporary file: two processes must never write into
                # the same .tmp and replace each other's half-written JSON.
                fd, temp_name = tempfile.mkstemp(
                    prefix=f"{self._state_path.name}.",
                    suffix=".tmp",
                    dir=str(self._data_root),
                )
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as handle:
                        handle.write(serialized)
                        handle.flush()
                        os.fsync(handle.fileno())
                    # Windows refuses the replace while another process has
                    # the destination open for reading; readers do not take
                    # the writer lock, so retry the atomic swap briefly.
                    for attempt in range(5):
                        try:
                            os.replace(temp_name, self._state_path)
                            break
                        except PermissionError:
                            if attempt == 4:
                                raise
                            time.sleep(0.02)
                finally:
                    if os.path.exists(temp_name):
                        os.unlink(temp_name)
                # Held under the lock, so no peer can replace the file between
                # our replace and this stat.
                self._synced_stamp = self._state_file_stamp()
        except OSError as exc:  # pragma: no cover - unwritable data dir
            logger.warning("Browser bridge state could not be persisted: %s", exc)

