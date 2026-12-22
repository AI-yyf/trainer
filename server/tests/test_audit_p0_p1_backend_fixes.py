"""Regression tests for P0-P2 audit backend fixes (#1, #7, #8, #10, #12a)."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.models import ActiveCardSelectionResult, TrainingCardCandidateSnapshot
from app.features.coach.blob_gc import gc_orphan_turn_blobs, sync_session_blob_refs
from app.features.coach.repo import COACH_SCHEMA
from app.features.coach.storage_engine import (
    BLOB_REF_KEY,
    put_turn_blob,
    strip_heavy_fields_for_transport,
)
from app.features.learning.training.evidence import try_adjust_answered_flashcard_rating
from app.features.verify.models import CheckStatus
from app.features.verify.rubric_review import RubricItem, RubricReview, combine_verdict
from app.features.verify.sandbox_profiles import build_seatbelt_profile
from app.llm import tool_primitives
from app.main import create_app
from app.platform.db import SqliteConnectionPool, apply_schema


def _auth_headers(app: Any) -> dict[str, str]:
    token = getattr(app.state, "instance_token", None)
    return {"X-Trainer-Instance-Token": token} if token else {}


def _start_ws(client: TestClient, headers: dict[str, str], ws: str) -> None:
    resp = client.post(
        "/v1/coach/sessions/action",
        headers=headers,
        json={"op": "start", "workspace_id": ws, "workspace_name": ws},
    )
    assert resp.status_code == 200, resp.text


def test_non_code_training_snippet_rubric_passes_and_advances_card(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    rt = app.state.runtime
    headers = _auth_headers(app)
    client = TestClient(app)
    ws = "ws-noncode-rubric"
    _start_ws(client, headers, ws)

    card = TrainingCardCandidateSnapshot(
        card_id="nc-1",
        card_type="practice",
        title="Explain attention scaling",
        focus_area="attention",
        status="candidate",
        review_state="saved",
        learning_subtype="writing",
    )
    rt.memory_service.upsert_card(ws, card)
    rt.memory_service.persist_active_card_selection(
        ws, ActiveCardSelectionResult(selected_card=card, selected_card_id=card.card_id)
    )
    rubric = [{"statement": "Mentions scaling factor", "anchor": "1/sqrt(d_k)"}]
    base = {"target": "snippet", "workspace_id": ws, "session_id": f"sess-{ws}", "evaluation_source": "training", "training_card_id": card.card_id}

    bad = client.post("/v1/verify/evaluate", headers=headers, json={**base, "language_id": "markdown", "content": "No normalization.", "rubric_items": rubric})
    assert bad.status_code == 200 and bad.json()["passed"] is False

    good = client.post(
        "/v1/verify/evaluate",
        headers=headers,
        json={**base, "language_id": "markdown", "content": "We divide logits by 1/sqrt(d_k) to prevent softmax saturation.", "rubric_items": rubric},
    )
    assert good.status_code == 200, good.text
    body = good.json()
    assert body["passed"] is True
    assert any(c["id"] == "submission_non_empty" and c["status"] == "passed" for c in body["static_checks"])
    assert any(c["id"] == "semantic-review" and c["status"] == "passed" for c in body["semantic_checks"])
    updated_card = rt.memory_service.get_card(ws, card.card_id)
    assert updated_card is not None and updated_card.status == "active"
    handoff = rt.memory_service.structured_for_workspace(ws)._workspace.get("latest_training_handoff")
    assert isinstance(handoff, dict) and handoff.get("verification_state") == "verified"

    code_blocked = client.post("/v1/verify/evaluate", headers=headers, json={**base, "language_id": "python", "content": "def f(): return 1\n"})
    assert code_blocked.status_code == 200 and code_blocked.json()["passed"] is False
    assert any(c["id"] == "current-file-required" for c in code_blocked.json()["static_checks"])

    review = RubricReview(status=CheckStatus.PASSED, summary="ok", matched=["s"], source="local_rubric")
    assert combine_verdict((), review, human_adopted=False).status is CheckStatus.PENDING
    assert RubricItem(statement="s", anchor="a").anchor == "a"


def test_flashcard_candidate_self_rated_again_dimension_and_assistance(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    rt = app.state.runtime
    headers = _auth_headers(app)
    client = TestClient(app)
    ws = "ws-flash-fixes"
    _start_ws(client, headers, ws)

    pending = TrainingCardCandidateSnapshot(
        card_id="fc-pending",
        card_type="flash",
        title="Pending flashcard",
        focus_area="caching",
        status="candidate",
        review_state="pending",
        answer_mode="text",
        expected_answer="invalidate cache",
    )
    for item in (
        pending,
        pending.model_copy(update={"card_id": "fc-archived", "status": "archived"}),
        pending.model_copy(update={"card_id": "fc-again", "review_state": "saved"}),
        pending.model_copy(update={"card_id": "fc-hint", "review_state": "saved"}),
    ):
        rt.memory_service.upsert_card(ws, item)

    assert client.post(
        "/v1/learning/training/cards", headers=headers, json={"op": "flashcard_answer", "workspace_id": ws, "card_id": "fc-archived", "learner_answer": "invalidate cache"}
    ).status_code == 409

    ok_pending = client.post(
        "/v1/learning/training/cards", headers=headers, json={"op": "flashcard_answer", "workspace_id": ws, "card_id": "fc-pending", "learner_answer": "invalidate cache"}
    )
    assert ok_pending.status_code == 200, ok_pending.text
    p_body = ok_pending.json()
    assert p_body["correct"] is True
    assert p_body["recall_evidence"]["dimension"] == "delayed_recall"
    assert p_body["recall_evidence"]["delayed_recall"] is False
    assert p_body["recall_evidence"]["scheduled"]["independent_mastery_recorded"] is True
    saved_pending = rt.memory_service.get_card(ws, "fc-pending")
    assert saved_pending is not None and saved_pending.review_state == "saved"

    adj = try_adjust_answered_flashcard_rating(
        rt, workspace_id=ws, card_id="fc-pending", explicit_rating="again", learner_answer="invalidate cache"
    )
    assert adj is not None
    recall_ev = adj["recall_evidence"]
    assert isinstance(recall_ev, dict) and recall_ev["rating"] == "again"
    fsrs_states = rt.memory_service.structured_for_workspace(ws)._workspace["latest_training_fsrs_states"]
    assert fsrs_states["fc-pending"]["success_streak"] == 0
    assert fsrs_states["fc-pending"]["fail_streak"] == 1

    self_again = client.post(
        "/v1/learning/training/cards", headers=headers, json={"op": "flashcard_answer", "workspace_id": ws, "card_id": "fc-again", "learner_answer": "", "rating": "again"}
    )
    assert self_again.status_code == 200, self_again.text
    a_body = self_again.json()
    assert a_body["card_status"] == "answered" and a_body["retry_required"] is False and a_body["self_rated_again"] is True
    assert a_body["recall_evidence"]["rating"] == "again" and a_body["recall_evidence"]["delayed_recall"] is False

    hinted = client.post(
        "/v1/learning/training/cards",
        headers=headers,
        json={"op": "flashcard_answer", "workspace_id": ws, "card_id": "fc-hint", "learner_answer": "invalidate cache", "assistance_level": "hint"},
    )
    assert hinted.status_code == 200, hinted.text
    h_body = hinted.json()
    assert h_body["recall_evidence"]["rating"] == "hard"
    assert h_body["recall_evidence"]["scheduled"]["independent_mastery_recorded"] is False


def test_lazy_reasoning_and_tool_result_blobs_survive_save_session_and_node_gc(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    rt = app.state.runtime
    headers = _auth_headers(app)
    client = TestClient(app)
    ws, sid = "ws-blob-persist", "sess-blob-persist"

    reasoning_text = "R" * 4000
    tool_result_dict = {"ok": True, "payload": "T" * 4000}
    raw_messages = [
        {
            "id": "m-1",
            "role": "assistant",
            "parts": [
                {"type": "reasoning", "text": reasoning_text},
                {"type": "tool_result", "name": "read", "result": tool_result_dict},
            ],
        }
    ]
    slimmed = strip_heavy_fields_for_transport(raw_messages, repository=rt.repository, workspace_id=ws, session_id=sid)
    r_ptr, t_ptr = slimmed[0]["parts"][0]["text"], slimmed[0]["parts"][1]["result"]
    assert r_ptr["lazy"] is True and t_ptr["lazy"] is True

    rt.repository.save_session(sid, ws, {"snapshot": {"messages": raw_messages}})
    for ptr, expected in (
        (r_ptr, reasoning_text),
        (t_ptr, json.dumps(tool_result_dict, ensure_ascii=False, separators=(",", ":"))),
    ):
        resp = client.get(f"/v1/coach/blobs/{ptr['blob_id']}?workspace_id={ws}", headers=headers)
        assert resp.status_code == 200, resp.text
        assert resp.json()["content"] == expected

    pool = SqliteConnectionPool(tmp_path / "gc.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, COACH_SCHEMA)
    with pool.connect(immediate=True) as conn:
        inline_target = put_turn_blob(conn, "I" * 3000, workspace_id=ws, session_id=sid)
        nested_target = put_turn_blob(conn, "N" * 3000, workspace_id=ws, session_id=sid)
        orphan_sha = put_turn_blob(conn, "O" * 3000, workspace_id=ws, session_id=sid)
        container_sha = put_turn_blob(conn, json.dumps({"nested": {BLOB_REF_KEY: nested_target}}), workspace_id=ws, session_id=sid)
        conn.execute(
            """
            INSERT INTO session_nodes (node_id, parent_id, session_id, workspace_id, kind, blob_ref, inline_json, seq, created_at)
            VALUES (?, NULL, ?, ?, 'message', NULL, ?, 0, '2026-01-01T00:00:00Z'),
                   (?, NULL, ?, ?, 'message', ?, NULL, 1, '2026-01-01T00:00:01Z')
            """,
            ("n-inline", sid, ws, json.dumps({"ref": {BLOB_REF_KEY: inline_target}}), "n-blob", sid, ws, container_sha),
        )
        sync_session_blob_refs(conn, {}, workspace_id=ws, session_id=sid)
        gc_orphan_turn_blobs(conn, vacuum_pages=0)
        surviving = {r["sha256"] for r in conn.execute("SELECT sha256 FROM turn_blobs")}
        assert {inline_target, nested_target, container_sha} <= surviving
        assert orphan_sha not in surviving


def test_seatbelt_blocks_outside_writes_and_windows_appcontainer_denies_nested_secrets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proj, cwd, cache, outside = (tmp_path / n for n in ("proj", "cwd", "cache", "outside"))
    proj, cwd, cache, outside = proj.resolve(), cwd.resolve(), cache.resolve(), outside.resolve()
    nested_secret = (cache / "secret").resolve()
    for d in (proj, cwd, cache, nested_secret, outside):
        d.mkdir(parents=True, exist_ok=True)
    profile = build_seatbelt_profile(
        resolved_project=proj, resolved_cwd=cwd, isolated_dirs=(nested_secret,), safe_cache_dirs=(cache,)
    )
    assert "(deny file-write*)" in profile
    assert '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))' in profile

    sb = shutil.which("sandbox-exec")
    if sys.platform == "darwin" and sb:
        probe = "import pathlib, sys; pathlib.Path(sys.argv[1]).write_text('x')"
        assert subprocess.run([sb, "-p", profile, sys.executable, "-c", probe, str(cwd / "ok.txt")]).returncode == 0
        assert subprocess.run([sb, "-p", profile, sys.executable, "-c", probe, str(cache / "ok.txt")]).returncode == 0
        assert subprocess.run([sb, "-p", profile, sys.executable, "-c", probe, str(outside / "no.txt")]).returncode != 0
        assert subprocess.run([sb, "-p", profile, sys.executable, "-c", probe, str(proj / "no.txt")]).returncode != 0
        assert subprocess.run([sb, "-p", profile, sys.executable, "-c", probe, str(nested_secret / "no.txt")]).returncode != 0

    lib = (tmp_path / "lib").resolve()
    nested_proj, nested_data = (lib / "proj").resolve(), (lib / "runtime").resolve()
    nested_vault = (nested_data / "browser-cookies.json").resolve()
    for d in (lib, nested_proj, nested_data):
        d.mkdir(parents=True, exist_ok=True)
    nested_vault.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(tool_primitives, "_macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(tool_primitives, "_linux_bwrap_bin", lambda: None)
    monkeypatch.setattr(tool_primitives, "_windows_appcontainer_bin", lambda: "C:/bin/trainer-win-sandbox.exe")
    monkeypatch.setattr(tool_primitives, "_sidecar_secret_deny_paths", lambda: ([nested_data], [nested_vault]))
    argv, backend = tool_primitives._build_sandboxed_exec_argv("echo hi", library_root=lib, project_root=nested_proj)
    assert backend == "windows_appcontainer" and argv is not None
    assert "--ro" in argv and str(nested_proj) in argv and str(nested_data) in argv and str(nested_vault) in argv
    env = tool_primitives._build_library_exec_env(lib, project_root=nested_proj)
    assert env["TEMP"] == env["TMPDIR"] and env["TMP"] == env["TMPDIR"]
    assert os.path.basename(env["TMPDIR"]) == ".trainer-tmp"


def test_sqlite_nested_deferred_to_immediate_honors_busy_timeout(tmp_path: Path) -> None:
    db_path = tmp_path / "nested.sqlite3"
    pool = SqliteConnectionPool(db_path)
    with pool.connect(immediate=True) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)")

    writer_ready, release_writer = threading.Event(), threading.Event()

    def _hold_write_lock() -> None:
        other = sqlite3.connect(str(db_path), timeout=5.0)
        other.execute("PRAGMA journal_mode=WAL")
        other.execute("BEGIN IMMEDIATE")
        other.execute("INSERT INTO t (id, val) VALUES (1, 'other')")
        writer_ready.set()
        release_writer.wait(timeout=3.0)
        other.commit()
        other.close()

    t = threading.Thread(target=_hold_write_lock)
    t.start()
    try:
        assert writer_ready.wait(timeout=2.0)
        with pool.connect() as outer:
            outer.execute("BEGIN DEFERRED")
            _ = outer.execute("SELECT COUNT(*) FROM t").fetchone()
            assert outer.in_transaction is True
            releaser = threading.Timer(0.15, release_writer.set)
            releaser.start()
            started = time.monotonic()
            with pool.connect(immediate=True) as inner:
                inner.execute("INSERT INTO t (id, val) VALUES (2, 'inner')")
            elapsed = time.monotonic() - started
            releaser.cancel()
            assert elapsed >= 0.1
    finally:
        release_writer.set()
        t.join(timeout=3.0)

    with pool.connect() as check:
        assert sorted(r[0] for r in check.execute("SELECT id FROM t").fetchall()) == [1, 2]
