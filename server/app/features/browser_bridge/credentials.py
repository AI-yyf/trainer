"""Bearer credential issue, lookup and revocation.

Only the SHA-256 hash of a credential is persisted, so it survives restarts
until it is explicitly revoked. Zero-code auto-pairing mints a credential only
for an origin that already redeemed a pairing code on this sidecar.
"""

from __future__ import annotations

import secrets
from dataclasses import asdict

from .models import (
    _MAX_AUTO_CREDENTIALS_PER_WORKSPACE,
    AUTO_PAIR_ID,
    CREDENTIAL_PREFIX,
    BrowserCredential,
    BrowserPairingError,
    _hashed,
    _utc_now_iso,
    normalize_extension_origin,
)
from .pairing import PairingMixin


class CredentialsMixin(PairingMixin):
    def issue_auto_credential(
        self,
        *,
        workspace_id: str,
        workspace_name: str,
        extension_origin: str = "",
    ) -> tuple[BrowserCredential, str]:
        """Issue a long-lived workspace-bound credential without a pair code.

        The browser extension discovers the loopback sidecar and calls the
        auto-pair route. The route is the gate (loopback + an extension origin
        this sidecar already trusts, or the per-instance token); this method
        re-checks an origin-based authorization under the state lock so a
        revocation that lands between the route check and mint cannot leave a
        fresh valid credential behind. Auto-issued credentials for one
        workspace are capped: a restart under a new sidecar instance mints
        another, and the oldest unused one is retired past the cap.
        """
        normalized_workspace = str(workspace_id or "").strip()
        if not normalized_workspace:
            raise BrowserPairingError(
                "invalid_workspace",
                "Automatic pairing needs a workspace.",
                status_code=422,
            )
        normalized_origin = normalize_extension_origin(extension_origin)
        token = f"{CREDENTIAL_PREFIX}{secrets.token_urlsafe(32)}"
        credential = BrowserCredential(
            token_hash=_hashed(token),
            token_suffix=token[-4:],
            workspace_id=normalized_workspace,
            workspace_name=str(workspace_name or "").strip() or normalized_workspace,
            created_at=_utc_now_iso(),
            pair_code_id=AUTO_PAIR_ID,
        )
        with self._lock:
            if normalized_origin and not self.is_trusted_extension_origin(normalized_origin):
                raise BrowserPairingError(
                    "extension_not_paired",
                    "Pair this browser once with a pairing code from Trainer; it reconnects on its own afterwards.",
                    status_code=403,
                )
            self._credentials[credential.token_hash] = {
                **asdict(credential),
                "last_used_at": None,
            }
            self._prune_auto_credentials_locked(normalized_workspace)
            self._write_state_locked()
        self._publish_event(credential.workspace_id, "pairing_changed", paired=True)
        return credential, token

    def _prune_auto_credentials_locked(self, workspace_id: str) -> None:
        auto_entries = [
            (str(entry.get("created_at") or ""), token_hash)
            for token_hash, entry in self._credentials.items()
            if str(entry.get("pair_code_id") or "") == AUTO_PAIR_ID
            and str(entry.get("workspace_id") or "") == workspace_id
        ]
        excess = len(auto_entries) - _MAX_AUTO_CREDENTIALS_PER_WORKSPACE
        for _, token_hash in sorted(auto_entries)[: max(excess, 0)]:
            if self._credentials.pop(token_hash, None) is not None:
                # Another sidecar may still hold this credential in memory;
                # the tombstone prevents its next write from resurrecting it.
                self._remember_revoked_token_hashes_locked([token_hash])

    # ------------------------------------------------------------ credentials

    def credential_for_token(self, token: str, *, touch: bool = True) -> BrowserCredential | None:
        normalized = str(token or "").strip()
        if not normalized:
            return None
        token_hash = _hashed(normalized)
        with self._lock:
            # A revocation in another sidecar process must be honoured here
            # before this token is accepted again.
            self._sync_security_state_locked()
            entry = self._credentials.get(token_hash)
            if entry is None:
                return None
            now_iso = _utc_now_iso()
            if touch:
                entry["last_used_at"] = now_iso
                # The token hash is what matters; last_used_at rides the
                # throttled persist below.
                self._maybe_persist_touch_locked()
            return self._credential_from_entry(entry)

    def has_credential_for_workspace(self, workspace_id: str) -> bool:
        normalized = str(workspace_id or "").strip()
        if not normalized:
            return False
        with self._lock:
            self._sync_security_state_locked()
            return any(
                str(entry.get("workspace_id") or "").strip() == normalized
                for entry in self._credentials.values()
            )

    def _maybe_persist_touch_locked(self) -> None:
        now = self._clock()
        last = getattr(self, "_last_touch_persist_at", 0.0)
        if now - float(last) < self._touch_persist_interval_seconds:
            return
        self._last_touch_persist_at = now
        self._write_state_locked()

    @staticmethod
    def _credential_from_entry(entry: dict[str, object]) -> BrowserCredential:
        return BrowserCredential(
            token_hash=str(entry.get("token_hash") or ""),
            token_suffix=str(entry.get("token_suffix") or ""),
            workspace_id=str(entry.get("workspace_id") or ""),
            workspace_name=str(entry.get("workspace_name") or ""),
            created_at=str(entry.get("created_at") or ""),
            last_used_at=str(entry["last_used_at"]) if entry.get("last_used_at") else None,
            pair_code_id=str(entry.get("pair_code_id") or ""),
        )

    def revoke_token(self, token: str) -> bool:
        normalized = str(token or "").strip()
        if not normalized:
            return False
        token_hash = _hashed(normalized)
        revoked_workspace = ""
        with self._lock:
            self._sync_security_state_locked()
            popped = self._credentials.pop(token_hash, None)
            removed = popped is not None
            if popped is not None:
                revoked_workspace = str(popped.get("workspace_id") or "").strip()
            if removed:
                self._remember_revoked_token_hashes_locked([token_hash])
                self._write_state_locked()
        if removed:
            self._publish_event(revoked_workspace or "*", "pairing_changed", paired=False)
        return removed

    def revoke_registered_pairing(self) -> dict[str, object]:
        """Host-side revocation (``DELETE /browser/pair`` without a Bearer token).

        The host revokes "the pairing", not one browser credential: it drops the
        pending code and *every* browser credential — code-paired or
        auto-issued — and forgets the trusted extension origins, so a lost or
        unwanted browser can always be retired from the workbench and cannot
        pair itself again without the learner typing a new code.
        """
        with self._lock:
            self._sync_security_state_locked()
            had_pending_code = self._pair_codes != {} or self._pending_bootstrap_hashes != {}
            self._pair_codes = {}
            if self._pending_bootstrap_hashes:
                self._remember_consumed_bootstrap_hashes_locked(self._pending_bootstrap_hashes.keys())
                self._pending_bootstrap_hashes.clear()
            removed = list(self._credentials)
            self._credentials.clear()
            self._latest_pair_code_id = ""
            had_trusted_origins = self._trusted_extension_origins != []
            # Retire them for every sidecar over this LibraryRoot, and make
            # sure no process that still holds them in memory writes them back.
            self._remember_revoked_token_hashes_locked(removed)
            self._remember_revoked_extension_origins_locked(self._trusted_extension_origins)
            self._trusted_extension_origins = []
            self._extension_binding_hashes.clear()
            changed = bool(removed or had_pending_code or had_trusted_origins)
            if changed:
                self._write_state_locked()
            result: dict[str, object] = {
                "revoked": True,
                "had_registration": had_pending_code or bool(removed) or had_trusted_origins,
                "credentials_revoked": len(removed),
            }
        if changed:
            self._publish_event("*", "pairing_changed", paired=False)
        return result

    def credential_count(self) -> int:
        with self._lock:
            return len(self._credentials)

    # ----------------------------------------------------------- idempotency

