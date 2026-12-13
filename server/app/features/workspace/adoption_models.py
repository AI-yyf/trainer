"""Adoption job record, status vocabulary and JSON persistence helpers."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

ProjectAdoptionJobStatus = Literal[
    "queued",
    "running",
    "completed",
    "interrupted",
    "retry_required",
]

_SKIPPED_DIRECTORIES = {
    ".git",
    "node_modules",
    ".trainer",
    ".venv",
    "venv",
    "__pycache__",
    ".hypothesis",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    ".pyre",
    ".cache",
    ".tox",
    ".eggs",
    ".idea",
    ".gitlab",
    ".svn",
    ".hg",
    ".next",
    ".nuxt",
    ".output",
    ".gradle",
    ".dart_tool",
    ".cargo",
    ".rustup",
    ".terraform",
}


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
    tmp_path.replace(path)


def _read_json(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


@dataclass(frozen=True, slots=True)
class ProjectAdoptionJobRecord:
    job_id: str
    workspace_id: str
    discovery_id: str
    project_path: str
    project_name: str
    root_id: str | None
    root_path: str
    context_id: str | None
    status: ProjectAdoptionJobStatus
    progress: float
    progress_message: str
    created_at: str
    updated_at: str
    started_at: str | None = None
    completed_at: str | None = None
    inventory_path: str | None = None
    inventory: dict[str, Any] | None = None
    result: dict[str, Any] | None = None
    retry_reason: str | None = None

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "job_id": self.job_id,
            "workspace_id": self.workspace_id,
            "discovery_id": self.discovery_id,
            "project_path": self.project_path,
            "project_name": self.project_name,
            "root_id": self.root_id,
            "root_path": self.root_path,
            "context_id": self.context_id,
            "status": self.status,
            "progress": self.progress,
            "progress_message": self.progress_message,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
            "inventory_path": self.inventory_path,
            "inventory": self.inventory,
            "result": self.result,
            "retry_reason": self.retry_reason,
        }
        return payload
