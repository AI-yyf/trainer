"""Standalone ``provider.json`` loader, legacy plaintext migration, and hot-reload watcher."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import os
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

from .core.library_root_registry import resolve_browser_home_dir
from .platform.keychain import load_standalone_api_key, store_standalone_api_key
from .standalone_provider import (
    build_standalone_provider_config,
    extract_standalone_provider_extras,
)

logger = logging.getLogger(__name__)


def _write_json_0600_atomic(target: Path, payload: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(dir=target.parent, prefix=".provider-", suffix=".tmp")
    temp_path = Path(temp_name)
    try:
        if os.name != "nt":
            try:
                os.chmod(temp_path, 0o600)
            except OSError:
                pass
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(temp_path, target)
    finally:
        temp_path.unlink(missing_ok=True)


def _migrate_plaintext_key_fail_closed(
    config_path: Path,
    config: dict[str, Any],
    plaintext_key: str,
    *,
    home: Path,
) -> tuple[dict[str, Any], str]:
    """Migrate a legacy plaintext ``apiKey`` into OS secure storage and scrub JSON only after readback."""
    account = str(config.get("apiKeyAccount") or "default").strip() or "default"
    if not store_standalone_api_key(plaintext_key, account=account, home=home):
        raise ValueError(
            f"Plaintext apiKey in {config_path} could not be migrated into OS secure storage. "
            "Configure OS keychain/DPAPI or pass TRAINER_PROVIDER_API_KEY via environment."
        )
    if load_standalone_api_key(account=account, home=home) != plaintext_key:
        raise ValueError(
            f"OS secure storage readback verification failed while migrating {config_path}; "
            "refusing to use or rewrite plaintext apiKey."
        )
    scrubbed = {
        **config,
        "apiKey": "",
        "apiKeyStorage": "keychain",
        "apiKeyAccount": account,
    }
    _write_json_0600_atomic(config_path, scrubbed)
    return scrubbed, plaintext_key


def load_personal_provider_file(home: Path) -> tuple[dict[str, Any], dict[str, Any], str]:
    """Read and validate ``home/provider.json``; migrates legacy plaintext keys fail-closed."""
    config_path = home / "provider.json"
    if not config_path.is_file():
        return {}, {}, os.getenv("TRAINER_PROVIDER_API_KEY", "").strip()
    if os.name != "nt" and config_path.stat().st_mode & 0o077:
        raise ValueError(f"Use chmod 600 on {config_path} before starting the browser service")
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
    except (ValueError, OSError) as exc:
        raise ValueError(f"Could not read the JSON model connection in {config_path}") from exc
    if (
        not isinstance(config, dict)
        or not all(isinstance(config.get(k, ""), str) for k in ("baseUrl", "model", "protocol", "apiKey"))
        or not isinstance(config.get("ignoreSystemProxy", False), bool)
    ):
        raise ValueError(f"Invalid model connection in {config_path}")
    try:
        extras = extract_standalone_provider_extras(config)
    except ValueError as exc:
        raise ValueError(f"Invalid model connection in {config_path}: {exc}") from exc
    legacy_inline_key = str(config.get("apiKey") or "").strip()
    if legacy_inline_key:
        config, migrated_key = _migrate_plaintext_key_fail_closed(
            config_path, config, legacy_inline_key, home=home
        )
        api_key = os.getenv("TRAINER_PROVIDER_API_KEY", "").strip() or migrated_key
    else:
        api_key = os.getenv("TRAINER_PROVIDER_API_KEY", "").strip() or (
            load_standalone_api_key(account=str(config.get("apiKeyAccount") or "default"), home=home)
            if config.get("apiKeyStorage") == "keychain"
            else ""
        )
    return config, extras, api_key


def _file_stamp(path: Path) -> tuple[int, int] | None:
    try:
        st = path.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size


async def apply_personal_provider_reload(
    app: Any,
    options_holder: list[Any],
    token: str,
    home: Path,
    *,
    workspace_id: str,
    check_provider_fn: Callable[[httpx.AsyncClient, Any, str, str], Any],
) -> bool:
    """Reload ``provider.json`` into runtime state; keeps last good provider on invalid JSON."""
    try:
        raw, extras, api_key = load_personal_provider_file(home)
    except ValueError as exc:
        logger.warning("Ignoring invalid standalone provider.json update: %s", exc)
        return False
    if not raw:
        return False
    current = options_holder[0]
    updated = dataclasses.replace(
        current,
        ignore_system_proxy=bool(raw.get("ignoreSystemProxy", False)),
        provider_base_url=str(raw.get("baseUrl") or "").strip(),
        provider_model=str(raw.get("model") or "").strip(),
        provider_protocol=str(raw.get("protocol") or "").strip(),
        api_key=api_key,
        provider_extras=extras,
    )
    provider = build_standalone_provider_config(
        base_url=updated.provider_base_url,
        model=updated.provider_model,
        protocol=updated.provider_protocol,
        ignore_system_proxy=updated.ignore_system_proxy,
        extra_headers=updated.provider_extra_headers,
        provider_extras=updated.provider_extras,
    )
    if not updated.provider_base_url or not updated.provider_model:
        return False
    options_holder[0] = updated
    runtime = getattr(getattr(app, "state", None), "runtime", None)
    remember = getattr(runtime, "remember_workspace_provider", None)
    if callable(remember):
        remember(workspace_id, provider, api_key=api_key)
    summary = getattr(getattr(app, "state", None), "standalone", None)
    if isinstance(summary, dict):
        summary["provider_model"] = provider.model
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://127.0.0.1",
            headers={"x-trainer-token": token},
        ) as client:
            outcome = await check_provider_fn(client, provider, api_key, workspace_id)
        summary.update(
            provider_state="ok" if outcome.get("ok") else "failed",
            provider_error=outcome.get("error_category"),
            provider_detail=str(outcome.get("detail") or ""),
        )
    return True


async def watch_personal_provider(
    app: Any,
    options_holder: list[Any],
    token: str,
    *,
    home: Path | None = None,
    workspace_id: str,
    check_provider_fn: Callable[[httpx.AsyncClient, Any, str, str], Any],
    interval_seconds: float = 3.0,
) -> None:
    """Poll ``provider.json`` mtime/size and hot-reload model configuration."""
    target_home = home if home is not None else resolve_browser_home_dir()
    config_path = target_home / "provider.json"
    last_stamp = _file_stamp(config_path)
    while True:
        await asyncio.sleep(interval_seconds)
        current_stamp = _file_stamp(config_path)
        if current_stamp is None or current_stamp == last_stamp:
            continue
        last_stamp = current_stamp
        await apply_personal_provider_reload(
            app,
            options_holder,
            token,
            target_home,
            workspace_id=workspace_id,
            check_provider_fn=check_provider_fn,
        )
