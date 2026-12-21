"""Stage 4C single-track `/v1/` contract invariants for the public FastAPI app."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import Settings
from app.main import create_app

REPO_ROOT = Path(__file__).resolve().parents[2]
OPENAPI_SNAPSHOT_PATH = REPO_ROOT / "packages" / "contract" / "openapi.v1.json"
HTTP_METHODS = frozenset({"get", "post", "put", "patch", "delete"})


def _schema_ops(schema: dict[str, object]) -> set[tuple[str, str]]:
    paths = schema.get("paths")
    assert isinstance(paths, dict)
    ops: set[tuple[str, str]] = set()
    for path, item in paths.items():
        if not isinstance(item, dict):
            continue
        for method in item:
            if isinstance(method, str) and method.lower() in HTTP_METHODS:
                ops.add((method.upper(), str(path)))
    return ops


def test_public_openapi_is_strictly_v1_and_matches_contract(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    live_schema = app.openapi()
    live_paths = live_schema.get("paths", {})
    assert isinstance(live_paths, dict)
    non_v1 = sorted(path for path in live_paths if not path.startswith("/v1/"))
    assert non_v1 == [], f"Non-/v1/ paths leaked onto public OpenAPI: {non_v1}"

    live_ops = _schema_ops(live_schema)
    assert len(live_ops) <= 60, f"Public /v1/ route budget exceeded: {len(live_ops)}"

    committed_schema = json.loads(OPENAPI_SNAPSHOT_PATH.read_text(encoding="utf-8"))
    committed_ops = _schema_ops(committed_schema)
    assert live_ops == committed_ops


def test_retired_legacy_paths_return_404_with_token_and_401_without(
    tmp_path: Path, monkeypatch
) -> None:
    token = "stage4c-host-token"
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", token)
    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "data"))
    app = create_app(Settings(data_dir=tmp_path / "data"))

    retired_calls: tuple[tuple[str, str], ...] = (
        ("GET", "/health"),
        ("POST", "/session/start"),
        ("POST", "/session/message"),
        ("POST", "/turn"),
        ("GET", "/memory/summary"),
        ("POST", "/training/generate-card"),
        ("POST", "/browser/pair"),
        ("GET", "/browser/status"),
        ("POST", "/provider/test"),
        ("POST", "/workspace/classify"),
        ("POST", "/evaluate/current-file"),
        ("GET", "/user/profile"),
        ("GET", "/sandbox/state"),
    )

    with TestClient(app) as client:
        host_headers = {"x-trainer-token": token}
        for method, path in retired_calls:
            unauth = client.request(method, path)
            assert unauth.status_code == 401, (
                f"Expected 401 without token on retired {method} {path}, got {unauth.status_code}"
            )
            authed = client.request(method, path, headers=host_headers)
            assert authed.status_code == 404, (
                f"Expected 404 with host token on retired {method} {path}, got {authed.status_code}"
            )


def test_internal_dispatch_mounts_legacy_routers_privately_only() -> None:
    source_path = REPO_ROOT / "server" / "app" / "api" / "v1_internal_dispatch.py"
    text = source_path.read_text(encoding="utf-8")
    assert "LEGACY_BROWSER_LANE_PATHS" not in text
    assert re.search(r"\bapp\.include_router\s*\(", text) is None
    assert "internal_api_app.include_router(router)" in text
