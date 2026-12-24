from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.core.models import ProviderConfig
from app.standalone import StandaloneOptions
from app.standalone_provider_file import (
    apply_personal_provider_reload,
    load_personal_provider_file,
)


def _write_0600(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if os.name != "nt":
        os.chmod(path, 0o600)


def test_load_personal_provider_file_parses_and_enforces_mode(tmp_path: Path) -> None:
    cfg_path = tmp_path / "provider.json"
    _write_0600(
        cfg_path,
        json.dumps(
            {
                "baseUrl": "https://api.example/v1",
                "model": "gpt-4o",
                "protocol": "openai_chat_completions_compatible",
                "apiKey": "sk-inline",
            }
        ),
    )
    raw, extras, key = load_personal_provider_file(tmp_path)
    assert raw["model"] == "gpt-4o"
    assert key == "sk-inline"
    assert isinstance(extras, dict)

    if os.name != "nt":
        os.chmod(cfg_path, 0o644)
        with pytest.raises(ValueError, match="chmod 600"):
            load_personal_provider_file(tmp_path)


@pytest.mark.asyncio
async def test_apply_personal_provider_reload_swaps_and_preserves_on_invalid_json(tmp_path: Path) -> None:
    cfg_path = tmp_path / "provider.json"
    _write_0600(
        cfg_path,
        json.dumps(
            {
                "baseUrl": "https://api.example/v1",
                "model": "deepseek-chat",
                "protocol": "openai_chat_completions_compatible",
                "apiKey": "sk-new",
                "syncMode": "vscode-mirror",
            }
        ),
    )
    remembered: list[tuple[str, str, str]] = []
    runtime = SimpleNamespace(
        remember_workspace_provider=lambda ws, cfg, api_key="": remembered.append((ws, cfg.model, api_key))
    )
    app = SimpleNamespace(state=SimpleNamespace(runtime=runtime, standalone={"provider_model": "old", "provider_state": "failed"}))
    opts = StandaloneOptions(
        root=tmp_path / "study",
        name="Trainer",
        personal=True,
        port=34880,
        host="127.0.0.1",
        allow_non_loopback=False,
        provider_base_url="https://api.example/v1",
        provider_model="old",
        provider_protocol="openai_chat_completions_compatible",
        api_key="sk-old",
    )
    holder = [opts]

    async def fake_check(_client: object, provider: ProviderConfig, _key: str, _ws: str) -> dict[str, object]:
        return {"ok": True, "detail": f"connected {provider.model}"}

    ok = await apply_personal_provider_reload(
        app,
        holder,
        "tok",
        tmp_path,
        workspace_id="ws-personal",
        check_provider_fn=fake_check,
    )
    assert ok is True
    assert holder[0].provider_model == "deepseek-chat"
    assert remembered == [("ws-personal", "deepseek-chat", "sk-new")]
    assert app.state.standalone["provider_model"] == "deepseek-chat"
    assert app.state.standalone["provider_state"] == "ok"

    # Invalid JSON keeps the last good provider intact.
    _write_0600(cfg_path, "{broken json")
    bad = await apply_personal_provider_reload(
        app,
        holder,
        "tok",
        tmp_path,
        workspace_id="ws-personal",
        check_provider_fn=fake_check,
    )
    assert bad is False
    assert holder[0].provider_model == "deepseek-chat"
    assert app.state.standalone["provider_model"] == "deepseek-chat"
