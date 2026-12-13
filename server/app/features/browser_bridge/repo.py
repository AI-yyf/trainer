"""State-file persistence for the browser capture bridge.

Loads `browser_bridge.json` under the data root and owns the cross-process
state-file lock plus the bounded tombstone helpers. Every mutation runs under
the process-wide `BridgeState._lock`.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterable, Iterator
from contextlib import contextmanager

from .models import (
    _MAX_ACKED_DRAFT_IDS,
    _MAX_CONSUMED_BOOTSTRAP_HASHES,
    _MAX_REVOKED_CREDENTIAL_HASHES,
    _MAX_REVOKED_EXTENSION_ORIGINS,
    _MAX_TRUSTED_EXTENSION_ORIGINS,
    _STATE_VERSION,
    _PendingDraft,
    _utc_now_iso,
    normalize_extension_origin,
)
from .state import BridgeState

logger = logging.getLogger(__name__)


class PersistenceMixin(BridgeState):
    # ------------------------------------------------------------ persistence

    def _load_state(self) -> None:
        try:
            raw = self._state_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return
        except OSError as exc:  # pragma: no cover - unreadable data dir
            logger.warning("Browser bridge state could not be read: %s", exc)
            return
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            logger.warning("Browser bridge state file is not valid JSON; starting empty.")
            return
        if not isinstance(payload, dict) or payload.get("version") != _STATE_VERSION:
            return
        credentials = payload.get("credentials")
        if isinstance(credentials, list):
            for entry in credentials:
                if not isinstance(entry, dict):
                    continue
                token_hash = str(entry.get("token_hash") or "").strip()
                workspace_id = str(entry.get("workspace_id") or "").strip()
                if not token_hash or not workspace_id:
                    continue
                self._credentials[token_hash] = {
                    "token_hash": token_hash,
                    "token_suffix": str(entry.get("token_suffix") or ""),
                    "workspace_id": workspace_id,
                    "workspace_name": str(entry.get("workspace_name") or ""),
                    "created_at": str(entry.get("created_at") or ""),
                    "last_used_at": entry.get("last_used_at") or None,
                    "pair_code_id": str(entry.get("pair_code_id") or ""),
                }
        captures = payload.get("captures")
        if isinstance(captures, dict):
            self._captures = {
                str(key): dict(value)
                for key, value in captures.items()
                if isinstance(value, dict)
            }
        raw_origins = payload.get("trusted_extension_origins")
        if isinstance(raw_origins, list):
            self._trusted_extension_origins = [
                origin
                for origin in (normalize_extension_origin(item) for item in raw_origins)
                if origin
            ][:_MAX_TRUSTED_EXTENSION_ORIGINS]
        raw_bindings = payload.get("extension_binding_hashes")
        if isinstance(raw_bindings, dict):
            self._extension_binding_hashes = {
                origin: str(h).strip()
                for k, h in raw_bindings.items()
                if (origin := normalize_extension_origin(k)) and str(h or "").strip()
            }
        # Accepted-but-undelivered drafts survive restarts (T-0009): they were
        # acknowledged to the browser as stored, so losing them on a sidecar
        # restart would break that promise.
        raw_drafts = payload.get("pending_drafts")
        self._pending_drafts = self._parse_pending_drafts(raw_drafts)
        raw_acked = payload.get("acked_draft_client_ids")
        if isinstance(raw_acked, list):
            self._acked_draft_client_ids = [
                str(item) for item in raw_acked if str(item).strip()
            ][-_MAX_ACKED_DRAFT_IDS:]
        raw_consumed_drafts = payload.get("consumed_draft_ids")
        if isinstance(raw_consumed_drafts, list):
            self._consumed_draft_ids = [
                str(item) for item in raw_consumed_drafts if str(item).strip()
            ][-_MAX_ACKED_DRAFT_IDS:]
        raw_epoch = payload.get("pair_lockout_epoch")
        if isinstance(raw_epoch, int) and not isinstance(raw_epoch, bool) and raw_epoch >= 0:
            self._pair_lockout_epoch = raw_epoch
        raw_attempts = payload.get("pair_failed_attempts")
        if isinstance(raw_attempts, int) and not isinstance(raw_attempts, bool) and raw_attempts >= 0:
            self._pair_failed_attempts = raw_attempts
        self._pair_lockout_active = bool(payload.get("pair_lockout_active"))

    @staticmethod
    def _parse_pending_drafts(raw_drafts: object) -> list[_PendingDraft]:
        if not isinstance(raw_drafts, list):
            return []
        drafts: list[_PendingDraft] = []
        for entry in raw_drafts:
            if not isinstance(entry, dict):
                continue
            draft_id = str(entry.get("id") or "").strip()
            workspace_id = str(entry.get("workspace_id") or "").strip()
            text = str(entry.get("text") or "")
            if not draft_id or not workspace_id or not text:
                continue
            drafts.append(
                _PendingDraft(
                    id=draft_id,
                    workspace_id=workspace_id,
                    text=text,
                    client_id=str(entry.get("client_id") or ""),
                    created_at=str(entry.get("created_at") or _utc_now_iso()),
                    url=str(entry.get("url") or ""),
                    title=str(entry.get("title") or ""),
                    selection=str(entry.get("selection") or ""),
                    question=str(entry.get("question") or ""),
                    source_kind=str(entry.get("source_kind") or ""),
                )
            )
        return drafts

    @contextmanager
    def _state_file_lock(self) -> Iterator[None]:
        """Serialize the read-merge-replace cycle across sidecar processes via ``filelock``."""
        from ...platform.locking import advisory_file_lock

        with advisory_file_lock(self._state_lock_path, timeout=10.0):
            yield

    def _state_file_stamp(self) -> tuple[int, int, int] | None:
        try:
            stat = self._state_path.stat()
        except OSError:
            return None
        # os.replace swaps the inode; including it detects a same-size,
        # same-tick replacement that mtime/size alone would miss.
        return (stat.st_mtime_ns, stat.st_size, stat.st_ino)


    @staticmethod
    def _remember_bounded_ids_locked(
        target: list[str],
        values: Iterable[str],
        *,
        limit: int,
    ) -> None:
        for raw_item in values:
            item = raw_item.strip()
            if item and item not in target:
                target.append(item)
        if len(target) > limit:
            del target[: len(target) - limit]

    def _remember_consumed_bootstrap_hashes_locked(self, hashes: Iterable[str]) -> None:
        self._remember_bounded_ids_locked(
            self._consumed_bootstrap_hashes,
            hashes,
            limit=_MAX_CONSUMED_BOOTSTRAP_HASHES,
        )

    def _remember_revoked_token_hashes_locked(self, hashes: Iterable[str]) -> None:
        self._remember_bounded_ids_locked(
            self._revoked_token_hashes,
            hashes,
            limit=_MAX_REVOKED_CREDENTIAL_HASHES,
        )

    def _remember_revoked_extension_origins_locked(self, origins: Iterable[str]) -> None:
        self._remember_bounded_ids_locked(
            self._revoked_extension_origins,
            origins,
            limit=_MAX_REVOKED_EXTENSION_ORIGINS,
        )

