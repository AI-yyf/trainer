"""Provider service & capability-test cache mixin for TrainerRuntime."""

from __future__ import annotations

import hashlib
import json
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit, urlunsplit

from ..core.models import ProviderConfig
from ..core.workspace_scope_runtime import PROVIDER_CAPABILITY_KEY
from ..llm.provider_protocols import normalize_provider_protocol
from ..llm.provider_service import ProviderService
from ..llm.vision_challenge import VISION_PROBE_VERSION

if TYPE_CHECKING:
    pass

logger = logging.getLogger("trainer.runtime")

def _provider_service_cache_key(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> str:
    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return f"__default__::{api_key_fingerprint}"
    try:
        provider_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        # Route payloads materialize the default protocol while persisted
        # provider configs may leave it implicit. Both describe the same
        # transport and must share capability/test cache truth.
        provider_payload["protocol"] = normalize_provider_protocol(
            getattr(provider_config, "protocol", None)
        )
        serialized = json.dumps(
            provider_payload,
            ensure_ascii=True,
            sort_keys=True,
        )
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        serialized = repr(provider_config)
    return "::".join([serialized, api_key_fingerprint])


def _provider_test_record_matches(record: dict[str, Any], config: Any) -> bool:
    def normalized_endpoint(value: object) -> str:
        text = str(value or "").strip().rstrip("/")
        try:
            parsed = urlsplit(text)
            credentials, separator, authority = parsed.netloc.rpartition("@")
            netloc = f"{credentials}{separator}{authority.lower()}"
            return urlunsplit(parsed._replace(scheme=parsed.scheme.lower(), netloc=netloc))
        except ValueError:
            return text

    record_base_url = normalized_endpoint(record.get("baseUrl") or record.get("base_url"))
    config_base_url = normalized_endpoint(getattr(config, "base_url", None))
    if not record_base_url or record_base_url != config_base_url:
        return False
    record_model = str(record.get("model") or "").strip()
    config_model = str(getattr(config, "model", None) or "").strip()
    if not record_model or record_model != config_model:
        return False
    record_protocol = str(record.get("protocol") or "").strip()
    config_protocol = str(getattr(config, "protocol", None) or "").strip()
    if record_protocol and config_protocol:
        if record_protocol != config_protocol:
            return False
    return True


def _parse_utc_timestamp(raw: object) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        parsed = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _provider_test_checked_at(record: dict[str, Any]) -> datetime | None:
    return _parse_utc_timestamp(record.get("checkedAt") or record.get("checked_at"))


def _provider_capability_cache_key(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> str:
    """Identify a tested transport while ignoring display-only provider metadata.

    Declared capability flags and requestDefaults must not segment the cache:
    a failed/unknown last-test has to invalidate the same transport that a
    prior success observed, or tools_ready can stick from a sibling key.
    """

    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return f"__default__::{api_key_fingerprint}"
    try:
        full_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        payload = {
            "baseUrl": str(full_payload.get("baseUrl") or "").strip().rstrip("/"),
            "model": str(full_payload.get("model") or "").strip(),
            "protocol": normalize_provider_protocol(getattr(provider_config, "protocol", None)),
        }
        serialized = json.dumps(payload, ensure_ascii=True, sort_keys=True)
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        serialized = repr(provider_config)
    return "::".join([serialized, api_key_fingerprint])


def _provider_capability_transport_markers(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> tuple[str, str, str]:
    """Return (baseUrl, model, api_key_fingerprint) used to invalidate sibling keys."""

    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return ("", "", api_key_fingerprint)
    try:
        full_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        base_url = str(full_payload.get("baseUrl") or "").strip().rstrip("/")
        model = str(full_payload.get("model") or "").strip()
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        base_url = str(getattr(provider_config, "base_url", "") or "").strip().rstrip("/")
        model = str(getattr(provider_config, "model", "") or "").strip()
    return (base_url, model, api_key_fingerprint)


def _capability_cache_key_matches_transport(
    cache_key: str,
    *,
    base_url: str,
    model: str,
    api_key_fingerprint: str = "",
    protocol: str | None = None,
) -> bool:
    """Exact transport match against a serialized capability cache key.

    Avoids substring false positives such as ``gpt-4`` invalidating ``gpt-4o``
    or ``https://api.example.com`` invalidating ``https://api.example.com/v2``.
    """
    payload_part, sep, key_fp = cache_key.rpartition("::")
    if not sep:
        return False
    if api_key_fingerprint and key_fp != api_key_fingerprint:
        return False
    try:
        parsed = json.loads(payload_part)
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        return False
    if not isinstance(parsed, dict):
        return False
    parsed_base = str(parsed.get("baseUrl") or parsed.get("base_url") or "").strip().rstrip("/")
    parsed_model = str(parsed.get("model") or "").strip()
    if base_url and parsed_base != base_url:
        return False
    if model and parsed_model != model:
        return False
    if protocol and parsed.get("protocol"):
        parsed_protocol = normalize_provider_protocol(parsed.get("protocol"))
        if parsed_protocol != normalize_provider_protocol(protocol):
            return False
    return True


class RuntimeProviderCacheMixin:
    """Cohesive provider service cache and capability-test rehydration methods."""

    if TYPE_CHECKING:
        repository: Any
        memory_service: Any
        provider_service: ProviderService
        provider_service_cache: dict[str, ProviderService]
        workspace_provider_services: dict[str, ProviderService]
        provider_capability_cache: dict[str, dict[str, Any]]

    def overlay_last_test_on_service(self, provider_service: ProviderService) -> ProviderService:
        """Stamp last-test capability truth onto a live ProviderService.

        Default OpenAI-compatible templates pin ``tools`` false. A successful
        connection test must overlay that pin on the default runtime service
        used by coach send and generate-card, not only on a cache clone.
        """
        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        states = self.provider_capability_cache.get(
            _provider_capability_cache_key(config, api_key),
        )
        if not states:
            return provider_service
        replace_observed = getattr(provider_service, "replace_observed_capability_states", None)
        if callable(replace_observed):
            replace_observed(states)
            return provider_service
        apply_observed = getattr(provider_service, "apply_observed_capability_states", None)
        if callable(apply_observed):
            apply_observed(states)
        return provider_service

    def _overlay_last_test_on_matching_services(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        states: dict[str, str],
    ) -> None:
        target_key = _provider_capability_cache_key(provider_config, api_key)
        seen: set[int] = set()
        for service in (
            self.provider_service,
            *self.provider_service_cache.values(),
            *self.workspace_provider_services.values(),
        ):
            marker = id(service)
            if marker in seen:
                continue
            seen.add(marker)
            config = getattr(service, "_config", None)
            service_key = getattr(service, "_api_key", None)
            if _provider_capability_cache_key(config, service_key) != target_key:
                continue
            replace_observed = getattr(service, "replace_observed_capability_states", None)
            if callable(replace_observed):
                replace_observed(states)
                continue
            apply_observed = getattr(service, "apply_observed_capability_states", None)
            if callable(apply_observed):
                apply_observed(states)

    def provider_service_for(
        self,
        provider_config: ProviderConfig | None,
        api_key: str | None,
    ) -> ProviderService:
        if provider_config is None and api_key is None:
            return self.overlay_last_test_on_service(self.provider_service)

        resolved_config = (
            provider_config
            if provider_config is not None
            else getattr(self.provider_service, "_config", None)
        )
        resolved_api_key = api_key
        if resolved_api_key is None and provider_config is not None:
            current_config = getattr(self.provider_service, "_config", None)
            if current_config is not None and (
                self._normalize_transport_marker(getattr(current_config, "base_url", ""))
                == self._normalize_transport_marker(getattr(provider_config, "base_url", ""))
                and str(getattr(current_config, "api_key_ref", "") or "")
                == str(getattr(provider_config, "api_key_ref", "") or "")
            ):
                resolved_api_key = getattr(self.provider_service, "_api_key", None)

        key = _provider_service_cache_key(resolved_config, resolved_api_key)
        cached = self.provider_service_cache.get(key)
        if cached is not None:
            return self.overlay_last_test_on_service(cached)

        created = ProviderService(config=resolved_config, api_key=resolved_api_key)
        self.provider_service_cache[key] = created
        if len(self.provider_service_cache) > 16:
            oldest_key = next(iter(self.provider_service_cache))
            if oldest_key != key:
                self.provider_service_cache.pop(oldest_key, None)
        return self.overlay_last_test_on_service(created)

    def remember_workspace_provider(
        self,
        workspace_id: str | None,
        provider_config: ProviderConfig | None,
        api_key: str | None,
    ) -> None:
        """Keep the provider the UI host just used for one workspace.

        Only a request that carries a provider is recorded, so the host stays
        the only party that chooses a provider. The stored object is the same
        cached ``ProviderService`` every request-scoped lane already uses; it
        lives in this process and is never written to disk.
        """
        raw = str(workspace_id or "").strip()
        if not raw or provider_config is None:
            return
        workspace = self.repository.resolve_context_id(raw) or raw
        self.workspace_provider_services[workspace] = self.provider_service_for(
            provider_config, api_key
        )
        while len(self.workspace_provider_services) > 32:
            oldest = next(iter(self.workspace_provider_services))
            if oldest == workspace:
                break
            self.workspace_provider_services.pop(oldest, None)

    def workspace_provider_service(self, workspace_id: str | None) -> ProviderService | None:
        """The provider the UI host last used for this workspace, if any."""
        raw = str(workspace_id or "").strip()
        if not raw:
            return None
        resolved = self.repository.resolve_context_id(raw) or raw
        return self.workspace_provider_services.get(resolved) or self.workspace_provider_services.get(raw)

    def remember_provider_capability_test(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        result: Any,
    ) -> None:
        """Cache observed provider capabilities without retaining credentials."""

        key = _provider_capability_cache_key(provider_config, api_key)
        live_ok = bool(getattr(result, "ok", False))
        evidence = getattr(result, "capability_evidence", None) or []
        if isinstance(result, dict):
            live_ok = bool(result.get("ok"))
            evidence = result.get("capability_evidence") or result.get("capabilityEvidence") or []
        states: dict[str, str] = {
            "connection": "verified" if live_ok else "unverified",
        }
        checked_at_raw = (
            (result.get("checked_at") or result.get("checkedAt"))
            if isinstance(result, dict)
            else (getattr(result, "checked_at", None) or getattr(result, "checkedAt", None))
        )
        if isinstance(checked_at_raw, str) and checked_at_raw.strip():
            states["checked_at"] = checked_at_raw.strip()
        if live_ok:
            for item in evidence:
                if isinstance(item, dict):
                    name = str(item.get("name") or "").strip().lower()
                    state = str(item.get("state") or "").strip().lower()
                else:
                    name = str(getattr(item, "name", "") or "").strip().lower()
                    state = str(getattr(item, "state", "") or "").strip().lower()
                if name and state:
                    states[name] = state
            if states.get("vision") == "verified":
                states["vision_probe_version"] = VISION_PROBE_VERSION
            states["verified_at"] = datetime.now(UTC).isoformat()
        # Failed/unknown/never must not leave sibling transport keys marking tools ready.
        if not live_ok:
            base_url, model, api_key_fingerprint = _provider_capability_transport_markers(
                provider_config, api_key
            )
            for cache_key in list(self.provider_capability_cache):
                if not _capability_cache_key_matches_transport(
                    cache_key,
                    base_url=base_url,
                    model=model,
                    api_key_fingerprint=api_key_fingerprint,
                    protocol=getattr(provider_config, "protocol", None),
                ):
                    continue
                invalidated = {"connection": "unverified"}
                self.provider_capability_cache[cache_key] = invalidated
                try:
                    self.repository.save_provider_capability(cache_key, invalidated)
                except Exception:
                    logger.warning("[provider] sibling capability invalidation failed", exc_info=True)
        self.provider_capability_cache[key] = states
        # Pi-agent 式持久化:能力真值落盘,重启即加载,不再要求用户重测。
        try:
            self.repository.save_provider_capability(key, states)
        except Exception:
            # Capability truth is only a cache. Losing it must not fail the
            # probe, but a silent failure leaves the in-memory cache and the
            # disk disagreeing after a restart with nothing to diagnose.
            logger.warning("[provider] capability persistence failed", exc_info=True)
        if len(self.provider_capability_cache) > 16:
            oldest_key = next(iter(self.provider_capability_cache))
            if oldest_key != key:
                self.provider_capability_cache.pop(oldest_key, None)
        self._overlay_last_test_on_matching_services(provider_config, api_key, states)

    def mark_provider_live_turn_succeeded(self, provider_service: ProviderService) -> None:
        """Promote capability cache after a real turn succeeds so stale failed tests cannot linger."""
        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        if config is None:
            return
        key = _provider_capability_cache_key(config, api_key)
        existing = self.provider_capability_cache.get(key)
        states: dict[str, str] = dict(existing) if isinstance(existing, dict) else {}
        states["connection"] = "verified"
        states["streaming"] = "verified"
        states["verified_at"] = datetime.now(UTC).isoformat()
        self.provider_capability_cache[key] = states
        try:
            self.repository.save_provider_capability(key, states)
        except Exception:
            logger.warning("[provider] live turn capability persistence failed", exc_info=True)
        self._overlay_last_test_on_matching_services(config, api_key, states)

    PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS = 30 * 60

    def adopt_request_provider_evidence(
        self,
        request: Any,
        provider_service: ProviderService,
    ) -> None:
        """Seed this runtime from a host-recorded, fresh connection test.

        A project admission can move the sidecar to a new data root, which
        starts a new process with an empty capability cache. The host keeps the
        passed test result and sends it with the next turn; adopting it here
        restores exactly that provider's observed capabilities instead of
        forcing the learner to re-test seconds later. Fail-closed: only an
        explicit ``ok`` record for the same base URL/model/protocol, checked
        within the same 30-minute freshness window the UI uses, is accepted.
        """

        record = getattr(request, "last_test_result", None)
        if not isinstance(record, dict) or record.get("ok") is not True:
            return
        config = getattr(provider_service, "_config", None)
        if config is None:
            return
        if not _provider_test_record_matches(record, config):
            return
        checked_at = _provider_test_checked_at(record)
        if checked_at is None:
            return
        age_seconds = (datetime.now(UTC) - checked_at).total_seconds()
        if age_seconds < -60 or age_seconds > self.PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS:
            return
        api_key = getattr(provider_service, "_api_key", None)
        self.remember_provider_capability_test(config, api_key, record)

    def hydrate_provider_capability_cache(self) -> None:
        """Reload persisted capability truth into the process cache at boot."""
        try:
            rows = self.repository.list_provider_capabilities()
        except Exception as exc:
            logger.debug("Suppressed exception in runtime: %s", exc)
            return
        for cache_key, states in rows:
            # White-pixel marker probes proved image acceptance, not visual
            # understanding. Preserve all other cached capabilities on upgrade.
            if states.get("vision") == "verified" and states.get("vision_probe_version") != VISION_PROBE_VERSION:
                states = {**states, "vision": "unverified"}
            self.provider_capability_cache.setdefault(cache_key, states)

    @staticmethod
    def _normalize_transport_marker(value: object) -> str:
        return str(value or "").strip().rstrip("/").casefold()

    def _last_test_targets_provider(
        self,
        provider_config: ProviderConfig,
        last_test: dict[str, Any],
        api_key: str | None = None,
    ) -> bool:
        test_base = self._normalize_transport_marker(
            last_test.get("base_url") or last_test.get("baseUrl")
        )
        test_model = self._normalize_transport_marker(last_test.get("model"))
        config_base = self._normalize_transport_marker(getattr(provider_config, "base_url", ""))
        config_model = self._normalize_transport_marker(getattr(provider_config, "model", ""))
        if not test_base or not test_model or not config_base or not config_model:
            return False
        if test_base != config_base or test_model != config_model:
            return False
        test_protocol = self._normalize_transport_marker(last_test.get("protocol"))
        config_protocol = self._normalize_transport_marker(getattr(provider_config, "protocol", ""))
        if test_protocol and config_protocol and test_protocol != config_protocol:
            return False
        record_key_fp = str(
            last_test.get("api_key_fingerprint") or last_test.get("apiKeyFingerprint") or ""
        ).strip()
        if record_key_fp and api_key is not None:
            current_fp = hashlib.sha256(api_key.strip().encode("utf-8")).hexdigest()
            if record_key_fp != current_fp:
                return False
        return True

    def _should_apply_rehydrated_record(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        record: dict[str, Any],
    ) -> bool:
        if record.get("ok") is True:
            return True
        cached = self.provider_capability_cache.get(
            _provider_capability_cache_key(provider_config, api_key)
        )
        if not isinstance(cached, dict) or cached.get("connection") != "verified":
            return True
        verified_at = _parse_utc_timestamp(cached.get("verified_at"))
        if verified_at is None:
            return True
        checked_at = _provider_test_checked_at(record)
        return checked_at is not None and checked_at > verified_at

    def rehydrate_last_test(
        self,
        provider_config: ProviderConfig | None,
        api_key: str | None,
        *,
        last_test: dict[str, Any] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        """Restore last-test capability truth after a sidecar restart.

        Host last-test and workspace recovery records are observations from a
        prior live /provider/test. They must match the current transport.
        """
        if provider_config is None:
            return
        if isinstance(last_test, dict) and self._last_test_targets_provider(
            provider_config, last_test, api_key
        ):
            if self._should_apply_rehydrated_record(provider_config, api_key, last_test):
                self.remember_provider_capability_test(provider_config, api_key, last_test)
            return
        workspace = str(workspace_id or "").strip()
        if not workspace:
            return
        try:
            snapshot = self.memory_service.snapshot(workspace)
        except Exception as exc:
            logger.debug("Suppressed exception in runtime: %s", exc)
            return
        record = None
        raw_workspace = getattr(snapshot, "workspace", None)
        if isinstance(raw_workspace, dict):
            record = raw_workspace.get(PROVIDER_CAPABILITY_KEY)
        if isinstance(record, dict) and self._last_test_targets_provider(
            provider_config, record, api_key
        ):
            if self._should_apply_rehydrated_record(provider_config, api_key, record):
                self.remember_provider_capability_test(provider_config, api_key, record)

    def provider_capability_state_for(self, provider_service: ProviderService, name: str) -> str:
        """Return the last observed state for a service, never a declared claim."""

        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        key = _provider_capability_cache_key(config, api_key)
        return self.provider_capability_cache.get(key, {}).get(
            str(name).strip().lower(),
            "unverified",
        )

    def provider_connection_verified(self, provider_service: ProviderService) -> bool:
        return self.provider_capability_state_for(provider_service, "connection") == "verified"

