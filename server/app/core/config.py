"""Runtime configuration and sanitized child-process environments."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    sidecar_host: str = "127.0.0.1"
    sidecar_port: int = 8765
    data_dir: Path = Path(".trainer")
    database_name: str = "trainer.sqlite3"
    identity_dir_name: str = "Identity"
    # Deprecated alias retained while main.py transitions off semantic storage dir naming.
    qdrant_dir_name: str = "qdrant"
    default_provider_base_url: str = "https://api.openai.com/v1"
    default_provider_model: str = "gpt-4.1-mini"
    enable_network_fetch: bool = False

    model_config = SettingsConfigDict(env_prefix="TRAINER_", extra="ignore")

    @property
    def database_path(self) -> Path:
        return self.data_dir / self.database_name

    @property
    def qdrant_path(self) -> Path:
        return self.data_dir / self.qdrant_dir_name


@dataclass(frozen=True)
class AppSettings:
    app_name: str
    host: str
    port: int
    data_dir: Path
    database_name: str
    default_session_stage: str
    summary_message_limit: int
    enable_network_fetch: bool = False

    @property
    def database_path(self) -> Path:
        return self.data_dir / self.database_name

    @classmethod
    def from_env(cls) -> "AppSettings":
        base = Settings()
        data_dir = Path(
            os.getenv(
                "TRAINER_DATA_DIR",
                str(Path.home() / ".trainer" / "server-data"),
            )
        )
        host = os.getenv("TRAINER_HOST") or base.sidecar_host
        port = int(os.getenv("TRAINER_PORT") or str(base.sidecar_port))
        database_name = os.getenv("TRAINER_DB_NAME") or base.database_name
        return cls(
            app_name=os.getenv("TRAINER_APP_NAME", "Trainer Server"),
            host=host,
            port=port,
            data_dir=data_dir,
            database_name=database_name,
            default_session_stage=os.getenv("TRAINER_DEFAULT_SESSION_STAGE", "intake"),
            summary_message_limit=int(os.getenv("TRAINER_SUMMARY_MESSAGE_LIMIT", "6")),
            enable_network_fetch=base.enable_network_fetch,
        )


SIDECAR_SECRET_ENV_VARS: tuple[str, ...] = ("TRAINER_SIDECAR_TOKEN",)
_CHILD_PROCESS_EXTRA_SECRET_ENV_VARS: tuple[str, ...] = (
    "TRAINER_OPENAI_API_KEY",
    "TRAINER_ANTHROPIC_API_KEY",
    "TRAINER_GEMINI_API_KEY",
    "TRAINER_PROVIDER_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
    "DEEPSEEK_API_KEY",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "HF_TOKEN",
    "NPM_TOKEN",
)


def child_process_environment(
    base: Mapping[str, str] | None = None,
    overrides: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """A copy of ``base`` (default: this process's environment) for a child.

    The sidecar's own secrets and ambient provider/cloud tokens are removed so
    learner code, project test suites, and MCP servers never inherit them.
    ``overrides`` are applied last so an explicit per-process setting wins.
    """
    source = os.environ if base is None else base
    secret_names = {
        name.casefold()
        for name in (*SIDECAR_SECRET_ENV_VARS, *_CHILD_PROCESS_EXTRA_SECRET_ENV_VARS)
    }
    environment = {
        key: value
        for key, value in source.items()
        if str(key).casefold() not in secret_names
    }
    if overrides:
        environment.update({str(key): str(value) for key, value in overrides.items()})
    return environment
