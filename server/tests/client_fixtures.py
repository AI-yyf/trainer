"""Shared FastAPI TestClient and AppSettings builders for core server tests."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from provider_fixtures import seed_verified_capabilities

from app.api.runtime import TrainerRuntime
from app.core.models import CapabilityFlags, ProviderConfig
from app.core.settings import AppSettings
from app.llm.provider_service import ProviderService
from app.main import create_app


def make_app_settings(
    data_dir: Path,
    *,
    app_name: str = "Trainer Test Server",
    database_name: str = "trainer-test.db",
    enable_network_fetch: bool = False,
) -> AppSettings:
    return AppSettings(
        app_name=app_name,
        host="127.0.0.1",
        port=8765,
        data_dir=data_dir,
        database_name=database_name,
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=enable_network_fetch,
    )


def runtime_of(client: TestClient) -> TrainerRuntime:
    application = client.app
    assert isinstance(application, FastAPI), "test client must wrap the Trainer FastAPI app"
    runtime = application.state.runtime
    assert isinstance(runtime, TrainerRuntime), "FastAPI app must expose a TrainerRuntime"
    return runtime


def build_client(tmp_path: Path, *, configure_provider: bool = True) -> TestClient:
    app = create_app(make_app_settings(tmp_path, enable_network_fetch=True))
    if configure_provider:
        provider = ProviderConfig(
            name="test-openai-compatible",
            baseUrl="http://127.0.0.1:9/v1",
            apiKeyRef="trainer.default",
            model="gpt-4o-mini",
            capabilities=CapabilityFlags(
                chat=True,
                responses=True,
                vision=False,
                embeddings=True,
                tools=False,
                jsonSchema=False,
                streaming=True,
            ),
        )
        runtime = app.state.runtime
        runtime.provider_config = provider
        runtime.provider_api_key = "sk-test"
        runtime.provider_service = ProviderService(config=provider, api_key="sk-test")
        runtime.provider_service_cache.clear()
        seed_verified_capabilities(runtime, provider, "sk-test", tools=False)
    return TestClient(app)
