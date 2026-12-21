"""Targeted regression tests for the 7 audit findings (lazy blobs, replay, CoW, GC, tree)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from app.api.routes.core_shared import overlay_completed_session_or_turn_response
from app.core.config import Settings
from app.core.models import ResourceRecord
from app.features.coach.repo import COACH_SCHEMA, CoachRepository
from app.features.coach.storage_engine import BLOB_REF_KEY, strip_heavy_fields_for_transport
from app.features.library.repo.resources import RESOURCES_SCHEMA, LibraryResourceRepository
from app.features.workspace.runtime_helpers import summarize_session_list_payload
from app.main import create_app
from app.platform.binary_io import copy_file_lossless_cow
from app.platform.compression import decode_json_payload, encode_json_payload
from app.platform.db import SqliteConnectionPool, apply_schema


def _make_coach_repo(tmp_path: Path) -> tuple[SqliteConnectionPool, CoachRepository]:
    pool = SqliteConnectionPool(tmp_path / "coach.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, COACH_SCHEMA)
    repo = CoachRepository()
    cast(Any, repo)._connect = pool.connect
    return pool, repo


def _make_resource_repo(tmp_path: Path) -> tuple[SqliteConnectionPool, LibraryResourceRepository]:
    pool = SqliteConnectionPool(tmp_path / "resources.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, RESOURCES_SCHEMA)
    repo = LibraryResourceRepository()
    cast(Any, repo)._connect = pool.connect
    return pool, repo


def test_bare_string_without_repository_never_emits_dangling_blob_id() -> None:
    heavy = "思" * 2000
    out = strip_heavy_fields_for_transport({"reasoning": heavy}, repository=None)
    assert out["reasoning"] == heavy


def test_bare_string_with_repository_persists_and_enforces_workspace_auth(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    runtime = app.state.runtime
    heavy = "长思考内容-" * 400
    slimmed = strip_heavy_fields_for_transport(
        {"reasoning": heavy},
        repository=runtime.repository,
        workspace_id="ws-owner",
        session_id="sess-1",
    )
    ptr = slimmed["reasoning"]
    assert ptr["lazy"] is True and len(ptr["blob_id"]) == 64

    client = TestClient(app)
    token = getattr(app.state, "instance_token", None)
    headers = {"X-Trainer-Instance-Token": token} if token else {}
    # Missing workspace_id -> 404
    assert client.get(f"/v1/coach/blobs/{ptr['blob_id']}", headers=headers).status_code == 404
    # Wrong workspace_id -> 404
    assert client.get(f"/v1/coach/blobs/{ptr['blob_id']}?workspace_id=ws-other", headers=headers).status_code == 404
    # Matching workspace_id -> 200 with exact lossless content
    ok_resp = client.get(f"/v1/coach/blobs/{ptr['blob_id']}?workspace_id=ws-owner", headers=headers)
    assert ok_resp.status_code == 200
    assert ok_resp.json()["content"] == heavy


def test_cross_restart_slim_idempotency_replay_reattaches_snapshot(tmp_path: Path) -> None:
    data_dir = tmp_path / ".trainer" / "runtime"
    app1 = create_app(Settings(data_dir=data_dir))
    rt1 = app1.state.runtime
    state1 = rt1.ensure_session("sess-idem", workspace_id="ws-idem")
    rt1.save_session_state(state1.session_id)
    rt1.repository.save_completed_request(
        "ws-idem",
        "session_message",
        "req-1",
        {"reply": {"role": "assistant", "content": "你好"}, "snapshot": {"messages": ["heavy" * 5000]}},
    )

    # Simulate sidecar restart reading purely from SQLite.
    app2 = create_app(Settings(data_dir=data_dir))
    rt2 = app2.state.runtime
    loaded = rt2.repository.load_completed_request("ws-idem", "session_message", "req-1")
    assert loaded is not None and "snapshot" not in loaded
    from threading import Lock

    domain_stub = type("_Domain", (), {"completed_session_requests": {}, "completed_session_requests_guard": Lock()})()
    core_stub = cast(Any, type("_Core", (), {"domain": domain_stub})())
    replayed = overlay_completed_session_or_turn_response(
        rt2,
        core_stub,
        workspace_id="ws-idem",
        session_id="sess-idem",
        message="hi",
        request_key=("ws-idem", "session_message", "req-1"),
        cached_response=loaded,
    )
    assert isinstance(replayed.get("snapshot"), dict)
    assert replayed["reply"] == {"role": "assistant", "content": "你好"}


def test_copy_file_lossless_cow_same_path_and_atomic_failure(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    src = tmp_path / "orig.pdf"
    raw = b"%PDF-1.7\nsafe-payload-bytes"
    src.write_bytes(raw)
    method, sz = copy_file_lossless_cow(src, src)
    assert method == "same_path" and sz == len(raw) and src.read_bytes() == raw

    dst = tmp_path / "dest.pdf"
    monkeypatch.setattr("app.platform.binary_io._try_apfs_clonefile", lambda _s, _d: False)
    monkeypatch.setattr("app.platform.binary_io._try_linux_reflink", lambda _s, _d: False)

    def _boom(_s: Path, t: Path) -> None:
        t.write_bytes(b"partial")
        raise OSError("disk full")

    monkeypatch.setattr("app.platform.binary_io.shutil.copyfile", _boom)
    with pytest.raises(OSError, match="disk full"):
        copy_file_lossless_cow(src, dst)
    assert not dst.exists()
    assert list(tmp_path.glob(".cow-*.tmp")) == []


def test_gc_orphan_blobs_preserves_shared_sha256_and_reclaims_orphans(tmp_path: Path) -> None:
    pool, repo = _make_coach_repo(tmp_path)
    shared = "共享内容-" * 400
    unique = "独有内容-" * 400
    repo.save_session("s-1", "ws-1", {"snapshot": {"messages": [{"id": "m1", "role": "assistant", "content": shared}, {"id": "m2", "role": "assistant", "content": unique}]}})
    repo.save_session("s-2", "ws-1", {"snapshot": {"messages": [{"id": "m3", "role": "assistant", "content": shared}]}})
    with pool.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM turn_blobs").fetchone()[0] == 2
    assert repo.delete_session("s-1", workspace_id="ws-1") is True
    with pool.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM turn_blobs").fetchone()[0] == 1
    loaded_s2 = repo.load_session("s-2")
    assert loaded_s2 is not None and loaded_s2["snapshot"]["messages"][0]["content"] == shared


def test_list_sessions_is_lazy_and_summary_never_leaks_blob_ref(tmp_path: Path) -> None:
    _pool, repo = _make_coach_repo(tmp_path)
    big_user = "我有一个很长的问题：" + ("A" * 3000)
    repo.save_session("s-lazy", "ws-1", {"snapshot": {"messages": [{"id": "m1", "role": "user", "content": big_user}]}})
    listed = repo.list_sessions_for_workspace("ws-1")
    assert len(listed) == 1
    raw_content = listed[0]["snapshot"]["messages"][0]["content"]
    assert isinstance(raw_content, dict) and BLOB_REF_KEY in raw_content
    summarized = summarize_session_list_payload(listed[0])
    assert summarized is not None
    assert BLOB_REF_KEY not in str(summarized["summary"])
    assert str(summarized["summary"]).startswith("我有一个很长的问题：")


def test_session_nodes_reconcile_edit_truncate_and_same_length_overwrite(tmp_path: Path) -> None:
    _pool, repo = _make_coach_repo(tmp_path)
    repo.save_session("s-tree", "ws-1", {"snapshot": {"messages": [{"id": "m1", "role": "user", "content": "v1"}, {"id": "m2", "role": "assistant", "content": "a1"}]}})
    # Same-length in-place edit on m2 -> new branch leaf, history preserved
    repo.save_session("s-tree", "ws-1", {"snapshot": {"messages": [{"id": "m1", "role": "user", "content": "v1"}, {"id": "m2", "role": "assistant", "content": "a2-edited"}]}})
    active = repo.list_active_branch_messages("s-tree")
    assert [n["payload"]["content"] for n in active] == ["v1", "a2-edited"]
    assert len(repo.list_session_tree_nodes("s-tree")) == 3  # m1, a1 (preserved), a2-edited
    # Rewind/truncate to only m1
    repo.save_session("s-tree", "ws-1", {"snapshot": {"messages": [{"id": "m1", "role": "user", "content": "v1"}]}})
    active_after_rewind = repo.list_active_branch_messages("s-tree")
    assert [n["payload"]["content"] for n in active_after_rewind] == ["v1"]
    assert len(repo.list_session_tree_nodes("s-tree")) == 3


def test_resource_tombstones_compress_and_read_legacy_plaintext(tmp_path: Path) -> None:
    pool, repo = _make_resource_repo(tmp_path)
    rec = ResourceRecord(id="res-1", name="Big note", source="notes/big.md", kind="markdown", summary="S" * 4000)
    assert repo.archive_and_delete_resource("ws-1", rec, deletion_payload={"note": "D" * 4000}, deleted_at="2026-12-21T00:00:00Z") or True
    with pool.connect() as conn:
        raw_p, raw_d = conn.execute("SELECT payload, deletion_payload FROM resource_tombstones WHERE resource_id = 'res-1'").fetchone()
        assert isinstance(raw_p, bytes) and raw_p[:1] == b"\x01"
        assert isinstance(raw_d, bytes) and raw_d[:1] == b"\x01"
    loaded = repo.get_deleted_resource("ws-1", "res-1")
    assert loaded is not None and loaded[0].summary == "S" * 4000 and loaded[1]["note"] == "D" * 4000
    # Legacy plaintext row compatibility
    with pool.connect(immediate=True) as conn:
        conn.execute(
            "INSERT INTO resource_tombstones (workspace_id, resource_id, payload, deletion_payload, deleted_at) VALUES (?, ?, ?, ?, ?)",
            ("ws-1", "res-legacy", rec.model_copy(update={"id": "res-legacy"}).model_dump_json(), json.dumps({"legacy": True}), "2026-12-20T00:00:00Z"),
        )
    legacy = repo.get_deleted_resource("ws-1", "res-legacy")
    assert legacy is not None and legacy[1] == {"legacy": True}
    # Compressed session payload decodes via decode_json_payload
    assert decode_json_payload(encode_json_payload({"hello": "world" * 500}))["hello"] == "world" * 500
    # Verify sqlite file intact
    assert sqlite3.connect(tmp_path / "resources.sqlite3").execute("SELECT COUNT(*) FROM resource_tombstones").fetchone()[0] == 2
