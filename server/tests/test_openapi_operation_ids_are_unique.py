"""The sidecar's OpenAPI schema must not reuse an operation id.

FastAPI derives an operation id from the endpoint name and path, so one route
registered for several methods emitted the same id once per method. Four routes
collided that way: browser auto-pair candidates, browser-chat user profile,
browser-chat global memory and browser-chat user memory. Each is now registered
once per method with an explicit id, and every method must stay reachable.

``POST /resource/digest`` had no caller in the extension, the tests or the docs,
so the route and its request model are gone; the teaching-digestion service path
stays reachable through the organizer sweep.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.main import create_app

_SPLIT_PATHS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("/browser/auto-pair/candidates", ("get", "post")),
    ("/browser/chat/user/profile", ("put", "patch")),
    ("/browser/chat/memory/global", ("post", "put")),
    ("/browser/chat/user/memory/{memory_id}", ("patch", "put")),
)


def _schema(tmp_path: Path) -> dict[str, Any]:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    schema: dict[str, Any] = app.openapi()
    return schema


def test_openapi_operation_ids_are_unique(tmp_path: Path) -> None:
    schema = _schema(tmp_path)
    seen: dict[str, str] = {}
    duplicates: list[str] = []
    paths = schema.get("paths", {})
    for path, operations in paths.items():
        if not isinstance(operations, dict):
            continue
        for method, operation in operations.items():
            if not isinstance(operation, dict):
                continue
            operation_id = operation.get("operationId")
            if not isinstance(operation_id, str) or not operation_id:
                continue
            location = f"{method.upper()} {path}"
            if operation_id in seen:
                duplicates.append(f"{operation_id}: {seen[operation_id]} and {location}")
            else:
                seen[operation_id] = location
    assert duplicates == []


def test_split_routes_keep_every_method(tmp_path: Path) -> None:
    schema = _schema(tmp_path)
    paths = schema.get("paths", {})
    for path, methods in _SPLIT_PATHS:
        operations = paths.get(path)
        assert isinstance(operations, dict), path
        for method in methods:
            assert method in operations, f"{method.upper()} {path}"


def test_dead_digest_route_is_not_published(tmp_path: Path) -> None:
    schema = _schema(tmp_path)
    paths = schema.get("paths", {})
    for retired in (
        "/resource/digest",
        "/sandbox/preview",
        "/resource/course/import",
        "/resource/course/adopt",
        "/resource/course/export",
        "/project/analysis",
        "/project/import/status",
        "/learner/state",
        "/plan/context",
        "/mcp/status",
    ):
        assert retired not in paths, retired
