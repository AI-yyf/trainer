"""Pairing codes and trusted browser-extension origins.

The host registers a 6-digit, single-use, short-lived code; the browser
extension exchanges it once for a long-lived Bearer credential. Failed
exchanges are capped because the pair route is instance-token exempt.
"""

from __future__ import annotations

import secrets
from dataclasses import asdict
from uuid import uuid4

from .drafts import DraftsMixin
from .models import (
    _MAX_TRUSTED_EXTENSION_ORIGINS,
    BINDING_SECRET_PREFIX,
    BOOTSTRAP_PAIR_PREFIX,
    CREDENTIAL_PREFIX,
    PAIR_CODE_DEFAULT_TTL_SECONDS,
    PAIR_CODE_LENGTH,
    PAIR_CODE_MAX_FAILED_ATTEMPTS,
    PAIR_CODE_MAX_TTL_SECONDS,
    PAIR_CODE_MIN_TTL_SECONDS,
    BrowserCredential,
    BrowserPairingError,
    PairCodeRegistration,
    _hashed,
    _utc_now_iso,
    is_valid_pair_secret,
    normalize_extension_origin,
)


class PairingMixin(DraftsMixin):
    def register_pair_code(
        self,
        *,
        code: str,
        workspace_id: str,
        workspace_name: str,
        expires_in: int | float | None = None,
    ) -> PairCodeRegistration:
        normalized_code = str(code or "").strip()
        if not is_valid_pair_secret(normalized_code):
            raise BrowserPairingError(
                "invalid_pair_code",
                f"A pairing code must be {PAIR_CODE_LENGTH} digits or a valid bootstrap token.",
                status_code=422,
            )
        normalized_workspace = str(workspace_id or "").strip()
        if not normalized_workspace:
            raise BrowserPairingError(
                "invalid_workspace",
                "A pairing code must be registered for a workspace.",
                status_code=422,
            )
        try:
            ttl = int(expires_in) if expires_in is not None else PAIR_CODE_DEFAULT_TTL_SECONDS
        except (TypeError, ValueError) as exc:
            raise BrowserPairingError(
                "invalid_expiry",
                "expires_in must be a whole number of seconds.",
                status_code=422,
            ) from exc
        ttl = max(PAIR_CODE_MIN_TTL_SECONDS, min(ttl, PAIR_CODE_MAX_TTL_SECONDS))
        now = self._clock()
        registration = PairCodeRegistration(
            code=normalized_code,
            workspace_id=normalized_workspace,
            workspace_name=str(workspace_name or "").strip() or normalized_workspace,
            created_at=_utc_now_iso(),
            expires_at=now + ttl,
            expires_in=ttl,
        )
        with self._lock:
            self._sync_security_state_locked()
            self._prune_expired_codes_locked(now)
            # Registering a new code retires every previous one: exactly one
            # live pairing window exists at a time.
            self._pair_codes = {normalized_code: registration}
            self._latest_pair_code_id = uuid4().hex[:12]
            self._pair_lockout_epoch += 1
            self._pair_failed_attempts = 0
            self._pair_lockout_active = False
            rearm_bootstraps: set[str] | None = None
            if normalized_code.startswith(BOOTSTRAP_PAIR_PREFIX):
                code_hash = _hashed(normalized_code)
                rearm_bootstraps = {code_hash}
                self._consumed_bootstrap_hashes = [
                    item for item in self._consumed_bootstrap_hashes if item != code_hash
                ]
                self._pending_bootstrap_hashes[code_hash] = {
                    "code_hash": code_hash,
                    "workspace_id": registration.workspace_id,
                    "workspace_name": registration.workspace_name,
                    "created_at": registration.created_at,
                    "expires_at": registration.expires_at,
                    "expires_in": registration.expires_in,
                }
            self._write_state_locked(rearm_bootstrap_hashes=rearm_bootstraps)
        return registration

    def _prune_expired_codes_locked(self, now: float) -> None:
        expired = [
            code for code, registration in self._pair_codes.items() if registration.expires_at <= now
        ]
        for code in expired:
            self._pair_codes.pop(code, None)

    def exchange_pair_code(self, code: str, *, origin: str = "") -> tuple[BrowserCredential, str]:
        """Consume a pairing code and return ``(credential, raw_token)``.

        The raw token is returned exactly once — only its SHA-256 hash is kept.
        When the caller is a browser extension, its origin becomes trusted for
        zero-code auto-pairing: typing the code once is the learner's consent
        for *that* extension to reconnect on its own afterwards.
        """
        trusted_origin = normalize_extension_origin(origin)

        normalized_code = str(code or "").strip()
        if not normalized_code:
            raise BrowserPairingError(
                "invalid_pair_code",
                "A pairing code is required.",
                status_code=422,
            )
        now = self._clock()
        with self._lock:
            self._sync_security_state_locked()
            if self._pair_lockout_active:
                raise BrowserPairingError(
                    "pair_attempts_exceeded",
                    "Too many failed pairing attempts. Generate a new pairing code in Trainer.",
                    status_code=429,
                )
            registration = self._pair_codes.get(normalized_code)
            matched_bootstrap_hash = ""
            if registration is None and normalized_code.startswith(BOOTSTRAP_PAIR_PREFIX):
                self._sync_security_state_locked(force=True)
                candidate_hash = _hashed(normalized_code)
                persisted = self._pending_bootstrap_hashes.get(candidate_hash)
                if persisted is not None:
                    raw_exp = persisted.get("expires_at")
                    raw_exp_in = persisted.get("expires_in")
                    registration = PairCodeRegistration(
                        code=normalized_code,
                        workspace_id=str(persisted.get("workspace_id") or ""),
                        workspace_name=str(persisted.get("workspace_name") or ""),
                        created_at=str(persisted.get("created_at") or _utc_now_iso()),
                        expires_at=float(raw_exp) if isinstance(raw_exp, (int, float)) else 0.0,
                        expires_in=int(raw_exp_in) if isinstance(raw_exp_in, (int, float)) else PAIR_CODE_DEFAULT_TTL_SECONDS,
                    )
                    matched_bootstrap_hash = candidate_hash
            if registration is None:
                self._pair_failed_attempts += 1
                if (
                    self._pair_lockout_active
                    or self._pair_failed_attempts >= PAIR_CODE_MAX_FAILED_ATTEMPTS
                ):
                    # Kill the live window: repeated misses lock pairing until
                    # a fresh pairing code is explicitly registered in Trainer,
                    # even if no active code is currently registered.
                    self._pair_codes = {}
                    self._pair_failed_attempts = 0
                    self._pair_lockout_active = True
                    self._write_state_locked()
                    raise BrowserPairingError(
                        "pair_attempts_exceeded",
                        "Too many failed pairing attempts. Generate a new pairing code in Trainer.",
                        status_code=429,
                    )
                self._write_state_locked()
                raise BrowserPairingError(
                    "unknown_pair_code",
                    "This pairing code is not registered by Trainer (it may have been replaced).",
                    status_code=404,
                )
            if registration.expires_at <= now:
                self._pair_codes.pop(normalized_code, None)
                if matched_bootstrap_hash:
                    self._pending_bootstrap_hashes.pop(matched_bootstrap_hash, None)
                    self._remember_consumed_bootstrap_hashes_locked([matched_bootstrap_hash])
                    self._write_state_locked()
                raise BrowserPairingError(
                    "expired_pair_code",
                    "This pairing code has expired. Generate a new one in Trainer.",
                    status_code=410,
                )
            # Single use: the code is consumed by this exchange.
            self._pair_codes.pop(normalized_code, None)
            if normalized_code.startswith(BOOTSTRAP_PAIR_PREFIX):
                consumed_hash = matched_bootstrap_hash or _hashed(normalized_code)
                self._pending_bootstrap_hashes.pop(consumed_hash, None)
                self._remember_consumed_bootstrap_hashes_locked([consumed_hash])
            self._pair_failed_attempts = 0
            self._pair_lockout_active = False
            token = f"{CREDENTIAL_PREFIX}{secrets.token_urlsafe(32)}"
            credential = BrowserCredential(
                token_hash=_hashed(token),
                token_suffix=token[-4:],
                workspace_id=registration.workspace_id,
                workspace_name=registration.workspace_name,
                created_at=_utc_now_iso(),
                pair_code_id=self._latest_pair_code_id,
            )
            self._credentials[credential.token_hash] = {
                **asdict(credential),
                "last_used_at": None,
            }
            unrevoke_origins: set[str] | None = None
            if trusted_origin:
                self._trust_extension_origin_locked(trusted_origin)
                unrevoke_origins = {trusted_origin}
            self._write_state_locked(unrevoke_origins=unrevoke_origins)
        self._publish_event(credential.workspace_id, "pairing_changed", paired=True)
        return credential, token

    # ------------------------------------------------ trusted extension origins

    def _trust_extension_origin_locked(self, origin: str) -> None:
        # Trust is only recorded by the host or by a code exchange: the learner
        # just consented again, so an earlier revocation of this origin ends.
        self._revoked_extension_origins = [
            item for item in self._revoked_extension_origins if item != origin
        ]
        if origin in self._trusted_extension_origins:
            self._trusted_extension_origins.remove(origin)
        self._trusted_extension_origins.append(origin)
        while len(self._trusted_extension_origins) > _MAX_TRUSTED_EXTENSION_ORIGINS:
            self._trusted_extension_origins.pop(0)

    def trust_extension_origin(self, origin: str) -> bool:
        """Trust a browser-extension origin for zero-code pairing.

        Only host-authenticated callers and the pairing-code exchange record
        trust; the auto-pair routes only ever *read* the list.
        """
        normalized = normalize_extension_origin(origin)
        if not normalized:
            return False
        with self._lock:
            if normalized in self._trusted_extension_origins:
                return True
            self._trust_extension_origin_locked(normalized)
            self._write_state_locked(unrevoke_origins={normalized})
        return True

    def is_trusted_extension_origin(self, origin: str) -> bool:
        normalized = normalize_extension_origin(origin)
        if not normalized:
            return False
        with self._lock:
            self._sync_security_state_locked()
            return normalized in self._trusted_extension_origins

    def trusted_extension_origins(self) -> list[str]:
        with self._lock:
            self._sync_security_state_locked()
            return list(self._trusted_extension_origins)

    def issue_extension_binding_secret(self, origin: str) -> str:
        """Mint a per-extension re-pair secret (only its SHA-256 hash is stored on disk)."""
        normalized = normalize_extension_origin(origin)
        if not normalized:
            return ""
        secret = f"{BINDING_SECRET_PREFIX}{secrets.token_urlsafe(32)}"
        with self._lock:
            self._sync_security_state_locked()
            if normalized not in self._trusted_extension_origins:
                return ""
            self._extension_binding_hashes[normalized] = _hashed(secret)
            self._write_state_locked()
        return secret

    def verify_extension_binding_secret(self, origin: str, secret: str) -> bool:
        """Verify that ``secret`` matches the SHA-256 binding hash for trusted ``origin``."""
        normalized = normalize_extension_origin(origin)
        presented = str(secret or "").strip()
        if not normalized or not presented:
            return False
        with self._lock:
            self._sync_security_state_locked()
            expected_hash = self._extension_binding_hashes.get(normalized, "")
            if not expected_hash or normalized not in self._trusted_extension_origins:
                return False
            return secrets.compare_digest(_hashed(presented), expected_hash)

    # --------------------------------------------------------- host focus

    def mark_host_focus(self, workspace_id: str) -> str:
        """Record that this sidecar's Trainer window just gained focus.

        The browser extension probes every reachable sidecar before auto-pair
        and prefers the one with the newest focus signal, so a two-window setup
        binds to the window the learner is actually using.
        """
        normalized = str(workspace_id or "").strip()
        if not normalized:
            raise BrowserPairingError(
                "invalid_workspace",
                "Host focus needs a workspace.",
                status_code=422,
            )
        focused_at = _utc_now_iso()
        with self._lock:
            self._host_focus_workspace_id = normalized
            self._host_focus_at = focused_at
        return focused_at

    def focused_workspace_id(self) -> tuple[str, str]:
        """Return (workspace_id, focused_at) last reported by a live VS Code window."""
        with self._lock:
            return self._host_focus_workspace_id, self._host_focus_at

    # --------------------------------------------------------- auto pairing

