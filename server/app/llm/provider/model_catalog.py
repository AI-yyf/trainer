"""Model catalog discovery and caching for ProviderService (Mixin-free)."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable, Iterator
from time import monotonic
from typing import Any, cast

import httpx

from ...core.models import ProviderConfig, ProviderModelsResponse, ProviderModelTokenLimit
from ..provider.errors import provider_http_failure
from ..provider_gateway import (
    catalog_endpoint_type_claims,
    gateway_fingerprint_diagnostics,
    inspect_provider_gateway_headers,
)
from .capability import _allows_keyless_local_provider
from .catalog_metadata import collect_openai_catalog_metadata, iter_native_catalog_page
from .redaction import redact_provider_error

logger = logging.getLogger(__name__)

_NATIVE_MODEL_DISCOVERY_MAX_PAGES = 20
_NATIVE_MODEL_DISCOVERY_MAX_MODELS = 2000
_ANTHROPIC_MODELS_PAGE_SIZE = 100
_GEMINI_MODELS_PAGE_SIZE = 100


def resolve_model_name(provider: ProviderConfig | None, override: str | None = None) -> str:
    if override and override.strip():
        return override.strip()
    if provider and provider.model.strip():
        return provider.model.strip()
    return "gpt-4o-mini"


def model_candidates_for(provider: ProviderConfig | None, override: str | None = None) -> list[str]:
    normalized = resolve_model_name(provider, override).strip()
    candidates: list[str] = []

    def add(candidate: str | None) -> None:
        value = candidate.strip() if isinstance(candidate, str) else ""
        if value and value not in candidates:
            candidates.append(value)

    add(normalized)
    lowered = normalized.lower()
    for variant in (
        lowered,
        lowered.replace(".", "-"),
        lowered.replace("-", "."),
        lowered.replace("_", "-"),
        lowered.replace("_", "."),
        lowered.replace(".", "").replace("-", "").replace("_", ""),
    ):
        add(variant)
    if lowered == "mimo-v2.5" or normalized == "MiMo-V2.5":
        add("mimo-v2.5")
        add("mimo-v2.5-pro")
    return candidates


def normalize_model_id(value: object) -> str | None:
    if isinstance(value, str):
        normalized = value.strip()
        return normalized or None
    return None


def resolve_model_from_list(
    provider: ProviderConfig | None,
    requested_model: str,
    available_models: list[str],
    *,
    candidates_fn: Callable[[str | None], list[str]] | None = None,
) -> str | None:
    requested = requested_model.strip()
    if not requested or not available_models:
        return None
    normalized_candidates = (
        candidates_fn(requested) if candidates_fn is not None else model_candidates_for(provider, requested)
    )
    available_by_lower = {model.lower(): model for model in available_models}
    available_by_flat = {
        model.lower().replace(".", "").replace("-", "").replace("_", ""): model
        for model in available_models
    }
    for candidate in normalized_candidates:
        if direct := available_by_lower.get(candidate.lower()):
            return direct
        if fuzzy := available_by_flat.get(candidate.lower().replace(".", "").replace("-", "").replace("_", "")):
            return fuzzy
    return available_by_lower.get(requested.lower())


def catalog_extra_headers(provider: ProviderConfig) -> dict[str, str]:
    defaults = getattr(provider, "request_defaults", None)
    if not isinstance(defaults, dict):
        return {}
    raw = defaults.get("extra_headers") or defaults.get("extraHeaders")
    if not isinstance(raw, dict):
        return {}
    return {str(k).strip(): str(v) for k, v in raw.items() if isinstance(k, str) and isinstance(v, str) and k.strip()}


def anthropic_base_url_is_official(provider: ProviderConfig) -> bool:
    return "anthropic.com" in str(provider.base_url or "").strip().lower()


def gemini_models_endpoint(provider: ProviderConfig) -> str:
    base_url = str(provider.base_url or "").strip().rstrip("/") or "https://generativelanguage.googleapis.com/v1beta"
    if base_url.endswith(":generateContent") or "/models/" in base_url:
        base_url = base_url.rsplit("/models/", 1)[0] if "/models/" in base_url else base_url
    if base_url.rstrip("/").endswith("/models"):
        return base_url
    if base_url.endswith("/v1") or base_url.endswith("/v1beta"):
        return f"{base_url}/models"
    return f"{base_url}/v1beta/models"


def gemini_base_url_is_google_native(provider: ProviderConfig) -> bool:
    base_url = str(provider.base_url or "").strip().lower().rstrip("/")
    return (
        "googleapis.com" in base_url
        or base_url.endswith("/v1beta")
        or "/v1beta/" in base_url
        or ":generatecontent" in base_url
        or ":streamgeneratecontent" in base_url
    )


def iter_listed_models(response: object) -> list[object]:
    """Iterate a models.list payload without treating MagicMock as a catalog."""
    data = getattr(response, "data", None)
    if isinstance(data, list):
        return data
    if isinstance(response, list):
        return response
    if type(response).__module__.startswith("unittest.mock") or not callable(getattr(response, "__iter__", None)):
        return []
    try:
        return list(cast("list[object]", response))
    except TypeError:
        return []


def auto_paging_iterator(response: object) -> Iterator[object] | None:
    if isinstance(response, list) or type(response).__module__.startswith("unittest.mock"):
        return None
    if not isinstance(getattr(response, "data", None), list) or not callable(auto := getattr(response, "auto_paging_iter", None)):
        return None
    try:
        iterator = auto()
    except Exception as exc:
        logger.debug("Suppressed exception in model_catalog: %s", exc)
        return None
    return cast("Iterator[object]", iterator) if hasattr(iterator, "__iter__") else None


def collect_listed_model_items(response: object, notes: list[str]) -> tuple[list[object], bool]:
    auto_iterator = auto_paging_iterator(response)
    if auto_iterator is None:
        return iter_listed_models(response), False
    items: list[object] = []
    try:
        for item in auto_iterator:
            items.append(item)
            if len(items) >= _NATIVE_MODEL_DISCOVERY_MAX_MODELS:
                notes.append(f"OpenAI-compatible listing stopped at {_NATIVE_MODEL_DISCOVERY_MAX_MODELS} models; the provider reported more.")
                return items, True
    except Exception as exc:
        logger.debug("Model catalog pagination interrupted (%s)", exc.__class__.__name__)
        notes.append(redact_provider_error(exc, fallback="OpenAI-compatible listing interrupted mid-pagination; kept the models fetched so far."))
        return items, True
    return items, False


def _string_body_field(body: dict[str, Any], key: str) -> str | None:
    value = body.get(key)
    return value if isinstance(value, str) and value.strip() else None


def _anthropic_page_model_items(body: dict[str, Any]) -> Iterator[tuple[str, ProviderModelTokenLimit | None, dict[str, bool] | None]]:
    return iter_native_catalog_page(body, collection_key="data", id_key="id", normalize_id=normalize_model_id)


def _gemini_page_model_items(body: dict[str, Any]) -> Iterator[tuple[str, ProviderModelTokenLimit | None, dict[str, bool] | None]]:
    return iter_native_catalog_page(body, collection_key="models", id_key="name", normalize_id=normalize_model_id, id_prefix="models/")


def walk_native_model_pages(
    *,
    api_key: str,
    client: httpx.Client,
    url: str,
    headers: dict[str, str],
    first_body: dict[str, Any],
    protocol_label: str,
    has_more: Callable[[dict[str, Any]], bool],
    cursor_of: Callable[[dict[str, Any]], str | None],
    params_with_cursor: Callable[[str], dict[str, Any]],
    collect_items: Callable[[dict[str, Any]], Iterator[tuple[str, ProviderModelTokenLimit | None, dict[str, bool] | None]]],
    diagnostics: list[str],
) -> tuple[list[str], dict[str, ProviderModelTokenLimit], dict[str, dict[str, bool]], bool]:
    models: list[str] = []
    model_token_limits: dict[str, ProviderModelTokenLimit] = {}
    model_capabilities: dict[str, dict[str, bool]] = {}
    seen: set[str] = set()

    def _consume(page_body: dict[str, Any]) -> None:
        for model_id, token_limit, caps in collect_items(page_body):
            if model_id and model_id not in seen:
                seen.add(model_id)
                models.append(model_id)
                if token_limit is not None:
                    model_token_limits[model_id] = token_limit
                if caps:
                    model_capabilities[model_id] = caps

    body = first_body
    pages = 1
    _consume(body)
    while has_more(body):
        if not (cursor := cursor_of(body)):
            diagnostics.append(f"{protocol_label} reported more models without a pagination cursor; returning the {len(seen)} models fetched so far.")
            return models, model_token_limits, model_capabilities, True
        if pages >= _NATIVE_MODEL_DISCOVERY_MAX_PAGES:
            diagnostics.append(f"{protocol_label} listing stopped after {_NATIVE_MODEL_DISCOVERY_MAX_PAGES} pages; the provider reported more models.")
            return models, model_token_limits, model_capabilities, True
        if len(seen) >= _NATIVE_MODEL_DISCOVERY_MAX_MODELS:
            diagnostics.append(f"{protocol_label} listing stopped at {_NATIVE_MODEL_DISCOVERY_MAX_MODELS} models; the provider reported more models.")
            return models, model_token_limits, model_capabilities, True
        pages += 1
        try:
            response = client.get(url, headers=headers, params=params_with_cursor(cursor))
        except Exception as exc:
            logger.debug("Model catalog page request failed (%s)", exc.__class__.__name__)
            diagnostics.append(redact_provider_error(exc, api_key=api_key, fallback=f"{protocol_label} listing interrupted on page {pages}; returning the models fetched so far."))
            return models, model_token_limits, model_capabilities, True
        if response.status_code >= 400:
            diagnostics.append(redact_provider_error({"upstream_body": response.text}, api_key=api_key, fallback=f"{protocol_label} listing stopped on page {pages} (HTTP {response.status_code}); returning the models fetched so far."))
            return models, model_token_limits, model_capabilities, True
        try:
            body = response.json()
        except ValueError:
            diagnostics.append(f"{protocol_label} listing stopped on page {pages}: the response was not valid JSON; returning the models fetched so far.")
            return models, model_token_limits, model_capabilities, True
        _consume(body)
    return models, model_token_limits, model_capabilities, False


def provider_cache_key(provider: ProviderConfig, api_key: str | None) -> tuple[str, str]:
    try:
        fingerprint = json.dumps(provider.model_dump(mode="json", by_alias=True, exclude_none=True), ensure_ascii=True, sort_keys=True)
    except Exception as exc:
        logger.debug("Suppressed exception in model_catalog: %s", exc)
        fingerprint = repr(provider)
    key_fp = hashlib.sha256((api_key.strip() if isinstance(api_key, str) else "").encode("utf-8")).hexdigest()
    return fingerprint, key_fp


def get_cached_models(service: Any, provider: ProviderConfig, api_key: str | None) -> ProviderModelsResponse | None:
    cache_key = provider_cache_key(provider, api_key)
    cached = service._models_cache.get(cache_key)
    if not cached:
        return None
    cached_at, response = cached
    configured_ttl = getattr(provider, "cache_ttl_seconds", None)
    ttl_seconds = (
        max(0.0, float(configured_ttl))
        if isinstance(configured_ttl, (int, float)) and not isinstance(configured_ttl, bool)
        else service._MODEL_CACHE_TTL_SECONDS
    )
    if ttl_seconds <= 0 or monotonic() - cached_at > ttl_seconds:
        service._models_cache.pop(cache_key, None)
        return None
    return response.model_copy(update={"cache_hit": True})


def store_cached_models(service: Any, provider: ProviderConfig, api_key: str | None, response: ProviderModelsResponse) -> None:
    if response.listed and not response.incomplete:
        service._models_cache[provider_cache_key(provider, api_key)] = (monotonic(), response.model_copy(update={"cache_hit": False}))


def models_response_from_ids(
    service: Any,
    provider: ProviderConfig,
    models: list[str],
    *,
    diagnostics: list[str],
    listed: bool = True,
    model_token_limits: dict[str, ProviderModelTokenLimit] | None = None,
    model_capabilities: dict[str, dict[str, bool]] | None = None,
    incomplete: bool = False,
) -> ProviderModelsResponse:
    unique_models = sorted({model for model in models if model}, key=str.lower)
    has_visible = bool(unique_models)
    resolved = resolve_model_from_list(provider, provider.model, unique_models, candidates_fn=service._model_candidates)
    detail = f"Fetched {len(unique_models)} models." if unique_models else "Provider responded, but did not return any visible models."
    if resolved:
        detail += f" Resolved configured model to {resolved}."
    if incomplete:
        detail += " Catalog may be incomplete: listing stopped before the provider finished."
    return ProviderModelsResponse(
        ok=has_visible,
        detail=detail,
        available_models=unique_models,
        resolved_model=resolved,
        model_token_limits={k: v for k, v in (model_token_limits or {}).items() if k in unique_models},
        model_capabilities={k: v for k, v in (model_capabilities or {}).items() if k in unique_models},
        resolved_from_input=bool(resolved and resolved != provider.model),
        listed=listed and has_visible,
        diagnostics=[*diagnostics, f"Listed {len(unique_models)} models from provider {provider.name}.", *([f"Resolved configured model to {resolved}."] if resolved else [])],
        incomplete=incomplete,
    )


def _list_native_models(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    *,
    protocol_label: str,
    init_diag: str,
    url: str,
    headers: dict[str, str],
    initial_params: dict[str, Any],
    is_official: bool,
    fallback_note: str,
    empty_fallback_detail: str | None,
    has_more: Callable[[dict[str, Any]], bool],
    cursor_of: Callable[[dict[str, Any]], str | None],
    params_with_cursor: Callable[[str], dict[str, Any]],
    collect_items: Callable[[dict[str, Any]], Iterator[tuple[str, ProviderModelTokenLimit | None, dict[str, bool] | None]]],
) -> ProviderModelsResponse:
    diagnostics = [init_diag]
    with service._direct_http_client(provider, timeout=60.0) as client:
        response = client.get(url, headers=headers, params=initial_params)
        if response.status_code >= 400:
            detail = redact_provider_error({"upstream_body": response.text}, api_key=api_key, fallback=f"{protocol_label} Models list failed (HTTP {response.status_code})")
            if not is_official:
                fb = openai_list_models(service, provider, api_key)
                return fb.model_copy(update={"diagnostics": [*diagnostics, fallback_note, detail, *fb.diagnostics]})
            raise provider_http_failure(response, detail=detail)
        models, limits, caps, incomplete = walk_native_model_pages(
            api_key=api_key, client=client, url=url, headers=headers, first_body=response.json(),
            protocol_label=protocol_label, has_more=has_more, cursor_of=cursor_of,
            params_with_cursor=params_with_cursor, collect_items=collect_items, diagnostics=diagnostics,
        )
    if empty_fallback_detail and not models and not is_official:
        fb = openai_list_models(service, provider, api_key)
        return fb.model_copy(update={"diagnostics": [*diagnostics, empty_fallback_detail, *fb.diagnostics]})
    return models_response_from_ids(service, provider, models, diagnostics=diagnostics, model_token_limits=limits, model_capabilities=caps, incomplete=incomplete)


def anthropic_list_models(service: Any, provider: ProviderConfig, api_key: str) -> ProviderModelsResponse:
    return _list_native_models(
        service, provider, api_key,
        protocol_label="Anthropic",
        init_diag="Using native anthropic_messages model listing.",
        url=f"{service._anthropic_base_url(provider)}/v1/models",
        headers={**catalog_extra_headers(provider), "x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        initial_params={"limit": _ANTHROPIC_MODELS_PAGE_SIZE},
        is_official=anthropic_base_url_is_official(provider),
        fallback_note="Native Anthropic model listing was unavailable on this gateway; tried OpenAI-compatible /models.",
        empty_fallback_detail=None,
        has_more=lambda p: bool(p.get("has_more")),
        cursor_of=lambda p: _string_body_field(p, "last_id"),
        params_with_cursor=lambda c: {"limit": _ANTHROPIC_MODELS_PAGE_SIZE, "after_id": c},
        collect_items=_anthropic_page_model_items,
    )


def gemini_list_models(service: Any, provider: ProviderConfig, api_key: str) -> ProviderModelsResponse:
    return _list_native_models(
        service, provider, api_key,
        protocol_label="Gemini",
        init_diag="Using native gemini_generate_content model listing.",
        url=gemini_models_endpoint(provider),
        headers={**catalog_extra_headers(provider), "x-goog-api-key": api_key, "content-type": "application/json"},
        initial_params={"pageSize": _GEMINI_MODELS_PAGE_SIZE},
        is_official=gemini_base_url_is_google_native(provider),
        fallback_note="Native Gemini model listing did not return usable models on a non-Google endpoint; trying OpenAI-compatible /models for this gateway.",
        empty_fallback_detail="Gemini Models list returned HTTP 200 but no usable native models.",
        has_more=lambda p: bool(p.get("nextPageToken")),
        cursor_of=lambda p: _string_body_field(p, "nextPageToken"),
        params_with_cursor=lambda c: {"pageSize": _GEMINI_MODELS_PAGE_SIZE, "pageToken": c},
        collect_items=_gemini_page_model_items,
    )


def openai_list_models(service: Any, provider: ProviderConfig, api_key: str) -> ProviderModelsResponse:
    client = service._create_sync_client(provider, api_key)
    try:
        extra_headers = catalog_extra_headers(provider)
        response = client.models.list(extra_headers=extra_headers) if extra_headers else client.models.list()
        notes: list[str] = []
        items, incomplete = collect_listed_model_items(response, notes)
        models, limits, caps = collect_openai_catalog_metadata(items, normalize_model_id)
    finally:
        if callable(close := getattr(client, "close", None)):
            try:
                close()
            except Exception as exc:
                logger.debug("Model catalog sync client close raised: %s", exc)
    protocol = service._configured_protocol(provider)
    listing_note = (
        f"Using OpenAI-shaped model listing as a catalog probe for provider {provider.name}."
        if protocol is None
        else f"Using OpenAI-compatible model listing for provider {provider.name}."
    )
    return models_response_from_ids(service, provider, models, diagnostics=[listing_note, *notes], model_token_limits=limits, model_capabilities=caps, incomplete=incomplete)


def gateway_fingerprint_diagnostics_for(service: Any, provider: ProviderConfig, api_key: str) -> list[str]:
    base_url = service._normalized_openai_compatible_base_url(provider)
    if not base_url:
        return []
    try:
        with service._direct_http_client(provider, timeout=2.0) as client:
            response = client.get(f"{base_url.rstrip('/')}/models", headers={**catalog_extra_headers(provider), "Authorization": f"Bearer {api_key}"})
        claims = catalog_endpoint_type_claims(response.json() if response.status_code < 400 else None)
        return list(gateway_fingerprint_diagnostics(inspect_provider_gateway_headers(response.headers, catalog_endpoint_types=claims)))
    except Exception as exc:
        logger.debug("Suppressed exception in model_catalog: %s", exc)
        return []


def list_models_for(service: Any, provider: ProviderConfig, api_key: str | None, *, skip_cache: bool = False) -> ProviderModelsResponse:
    effective_key = (api_key or "").strip()
    if not effective_key:
        if _allows_keyless_local_provider(provider):
            effective_key = "local-no-key"
        else:
            return ProviderModelsResponse(
                ok=False,
                detail="Provider config is saved, but no API key is available. Trainer cannot fetch models until you add one.",
                error_category="missing_api_key",
                retryable=False,
                diagnostics=["No API key supplied for model listing."],
            )
    if not skip_cache and (cached := get_cached_models(service, provider, effective_key)) is not None:
        return cached
    try:
        protocol = service._configured_protocol(provider)
        if protocol == "anthropic_messages":
            result = anthropic_list_models(service, provider, effective_key)
        elif protocol == "gemini_generate_content":
            result = gemini_list_models(service, provider, effective_key)
        else:
            result = openai_list_models(service, provider, effective_key)
        store_cached_models(service, provider, effective_key, result)
        return result
    except Exception as exc:  # pragma: no cover - network dependent
        category, retryable, status_code, _, _ = service._classify_error(exc)
        logger.warning("Model catalog listing failed (category=%s, status=%s)", category, status_code)
        return ProviderModelsResponse(
            ok=False,
            detail=service._detail_from_category(category, provider=provider, error=exc),
            error_category=category,
            retryable=retryable,
            status_code=status_code,
            diagnostics=["Model listing request failed.", redact_provider_error(exc, api_key=api_key)],
        )
