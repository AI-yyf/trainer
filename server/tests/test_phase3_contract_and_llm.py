"""Phase 3 regression tests: 7 vertical slices and the converged `/v1/` OpenAPI
contract (<= 60 routes, zero overlap).

The `/v1/` assertions here are *invariants*, not snapshots: every capability the
converged surface reports is compared against the module that actually owns the
behaviour, so a response that hard-codes a host fact fails the suite.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.core.models import MemorySnapshot, ReviewQueueItem
from app.features.library.schemas import LibrarySearchHit
from app.features.library.service import _hit_dict
from app.features.v1_router import MAX_V1_ROUTES
from app.features.verify.verifiers import supported_toolchain_languages
from app.llm.library_exec_capability import library_exec_capability
from app.llm.tool_schemas import ORTHOGONAL_PRIMITIVE_NAMES
from app.main import create_app
from app.platform.version import SIDECAR_VERSION


def _settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer v1 Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-v1.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def test_v1_router_mounted_non_overlapping_and_under_route_budget(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    openapi_paths = app.openapi().get("paths", {})
    v1_ops = [
        (method.upper(), path)
        for path, ops in openapi_paths.items()
        if str(path).startswith("/v1/") and isinstance(ops, dict)
        for method in ops
    ]
    assert 7 <= len(v1_ops) <= MAX_V1_ROUTES
    assert len(v1_ops) == len(set(v1_ops)), "Overlapping /v1/ operations detected"

    with TestClient(app) as client:
        health = client.get("/v1/coach/health")
        assert health.status_code == 200
        assert health.json()["canonical_tool_count"] == len(ORTHOGONAL_PRIMITIVE_NAMES)
        assert health.json()["version"] == SIDECAR_VERSION

        verify_cap = client.get("/v1/verify/capabilities")
        assert verify_cap.status_code == 200
        capability = verify_cap.json()
        exec_capability = library_exec_capability()
        assert capability["sandbox"] == {
            "kernel_sandbox": exec_capability.kernel_sandbox,
            "backend": exec_capability.backend,
            "reason_code": exec_capability.reason_code,
        }
        assert capability["structural"]["tree_sitter_core"] is (
            importlib.util.find_spec("tree_sitter") is not None
        )
        assert capability["structural"]["tree_sitter_language_pack"] is (
            importlib.util.find_spec("tree_sitter_language_pack") is not None
        )
        assert capability["toolchain_languages"] == list(supported_toolchain_languages())

        bridge = client.get("/v1/browser-bridge/status")
        assert bridge.status_code == 200
        # Removal of the cookie vault / headless CDP is a source-tree fact, not runtime state.
        assert set(bridge.json()) == {
            "paired",
            "workspace_id",
            "workspace_name",
            "library_count",
            "download_target",
        }


def test_learning_memory_isolation_and_reviews_report_real_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(_settings(tmp_path))
    runtime = app.state.runtime

    snapshot = MemorySnapshot(
        workspace={"memory_scope": "project"},
        due_reviews=[
            ReviewQueueItem(
                concept="RAII",
                reason="missed twice",
                due_at="2026-01-01T00:00:00Z",
                source="weakness",
                severity="high",
            )
        ],
        due_review_count=1,
    )

    def fake_snapshot(workspace_id: str, *, readonly: bool = False) -> MemorySnapshot:
        return snapshot

    monkeypatch.setattr(runtime.memory_service, "snapshot", fake_snapshot)

    with TestClient(app) as client:
        reviews = client.get("/v1/learning/reviews", params={"workspace_id": "ws-1"})
        assert reviews.status_code == 200
        body = reviews.json()
        assert body["due_count"] == 1
        assert [item["concept"] for item in body["items"]] == ["RAII"]
        assert body["items"][0]["severity"] == "high"

        memory = client.get("/v1/learning/memory", params={"workspace_id": "ws-1"})
        assert memory.status_code == 200
        payload = memory.json()
        assert payload["memory_scope"] == "project"
        assert payload["isolated"] is True
        # Owner-wide profile/memory must never cross a project-scoped workspace boundary.
        for leaked in ("profile", "global_user_profile", "global_memory", "user_relationship_maturity"):
            assert leaked not in payload["workspace_memory"]


def test_converged_library_search_is_the_only_search_route(tmp_path: Path) -> None:
    """`/v1/library/search` is a replacement, never a lossy copy — and now the only route.

    The converged route used to drop every filter, force workspace-only, skip material
    recommendation, and return a reduced hit shape. It now owns the whole search contract,
    so this test pins the full-filter envelope, the retired `/resource/search` path, the
    browse-only admission decision, and the hit shape the contract model accepts.
    """
    app = create_app(_settings(tmp_path))
    runtime = app.state.runtime

    full_filter_request = {
        "workspace_id": "ws-1",
        "query": "binary search",
        "top_k": 5,
        "project_scope": "workspace",
        "project_id": "proj-1",
        "workspace_only": True,
        "trust_state": "trusted",
        "file_type": "markdown",
        "source_type": "article",
        "kind": "markdown",
        "index_state": "indexed",
    }

    with TestClient(app) as client:
        converged = client.post("/v1/library/search", json=full_filter_request)
        assert converged.status_code == 200
        body = converged.json()
        assert body["workspace_id"] == "ws-1"
        assert body["query"] == "binary search"
        assert body["total"] == len(body["hits"])
        assert body["ranking_strategy"]
        # Every filter the retired route honoured is still part of the answer.
        assert set(body["filters"]) == {
            "project_scope",
            "workspace_id",
            "project_id",
            "trust_state",
            "file_type",
            "source_type",
            "kind",
            "index_state",
        }

        # The legacy route is retired: a client that still calls it must fail loudly.
        assert client.post("/resource/search", json=full_filter_request).status_code == 404

        # Lexical-only search stays lexical-only.
        rerank = client.post(
            "/v1/library/search",
            json={"workspace_id": "ws-1", "query": "x", "semantic_rerank": True},
        )
        assert rerank.status_code == 422

        # Search only reads: a browse-only workspace must keep it.
        runtime.set_workspace_admission_mode("ws-1", "browse")
        browse = client.post("/v1/library/search", json=full_filter_request)
        assert browse.status_code == 200
        assert browse.json() == body

    # No lossy copy can come back: the serializer and the contract model must agree on
    # exactly the same hit fields, so a hit the service produces can never be rejected
    # or silently trimmed by the response model.
    serialized_keys = set(_hit_dict(SimpleNamespace()))
    assert serialized_keys == set(LibrarySearchHit.model_fields)
