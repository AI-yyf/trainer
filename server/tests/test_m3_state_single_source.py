"""M3 regression tests: EventLedger single-source-of-truth, concurrency safety,
transactional atomicity, stream cancel safety, restart-surviving singleflight,
missing event emitters, card_router workspace scoping, and workspace_recovery retirement.
"""

from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI

from app.api.runtime import TrainerRuntime
from app.core.event_ledger import (
    EVENT_ACTIVE_CARD_SELECTED,
    EVENT_COACH_TURN_RECORDED,
    EVENT_PLAN_CLEARED,
    EVENT_PLAN_EVIDENCE_CREATED,
    EVENT_PLAN_GENERATED,
    EVENT_PLAN_REPLANNED_AFTER_FAILURE,
    EVENT_RESOURCE_UPLOADED,
    EventLedgerService,
)
from app.core.event_ledger_store import EventLedgerStore
from app.core.models import (
    EvidenceItem,
    LearningPlan,
    PlanStage,
    TrainingCardCandidateSnapshot,
)
from app.db.repository import TrainerRepository
from app.llm.provider_service import ProviderService
from app.training.card_router import CardRouterService
from tests.client_fixtures import build_client


def _runtime(client) -> TrainerRuntime:
    app = client.app
    assert isinstance(app, FastAPI)
    return app.state.runtime


def test_event_ledger_store_concurrent_append_and_legacy_duplicate_seq_repair(tmp_path: Path) -> None:
    db_path = tmp_path / "concurrent_ledger.db"
    # Seed a legacy DB with duplicate and zero seq values BEFORE EventLedgerStore runs _ensure_schema
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE event_ledger (
            event_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '',
            event_type TEXT NOT NULL,
            occurred_at TEXT NOT NULL,
            actor TEXT NOT NULL DEFAULT 'system',
            scope TEXT NOT NULL DEFAULT '',
            project_id TEXT NOT NULL DEFAULT '',
            source_chain_json TEXT NOT NULL DEFAULT '[]',
            payload_ref_json TEXT NOT NULL DEFAULT '{}',
            before_state_ref_json TEXT NOT NULL DEFAULT '{}',
            after_state_ref_json TEXT NOT NULL DEFAULT '{}',
            reversibility TEXT NOT NULL DEFAULT 'irreversible',
            audit_note TEXT NOT NULL DEFAULT '',
            idempotency_key TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            workspace_epoch INTEGER NOT NULL DEFAULT 0,
            seq INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO event_ledger VALUES
            ('evt-legacy-1', 'ws-race', 'plan_generated', '2026-11-28T00:00:00Z', 'system', 'plan', 'ws-race', '[]', '{}', '{}', '{}', 'irreversible', '', '', '2026-11-28T00:00:00Z', 0, 1),
            ('evt-legacy-2', 'ws-race', 'plan_updated', '2026-11-28T00:00:01Z', 'system', 'plan', 'ws-race', '[]', '{}', '{}', '{}', 'irreversible', '', '', '2026-11-28T00:00:01Z', 0, 1),
            ('evt-legacy-3', 'ws-race', 'coach_turn_recorded', '2026-11-28T00:00:02Z', 'coach', 'coach', 'ws-race', '[]', '{}', '{}', '{}', 'reversible', '', '', '2026-11-28T00:00:02Z', 0, 0);
        """
    )
    conn.commit()
    conn.close()

    store = EventLedgerStore(db_path)
    ledger = EventLedgerService(store)

    # Verify in-place repair preserved all 3 legacy rows and created unique index on (workspace_id, seq)
    legacy_entries = ledger.effective_workspace_entries("ws-race", current_epoch_only=False)
    assert [e.event_id for e in legacy_entries] == ["evt-legacy-3", "evt-legacy-1", "evt-legacy-2"]
    assert [e.seq for e in legacy_entries] == [1, 2, 3]

    with sqlite3.connect(db_path) as check_conn:
        idx = check_conn.execute(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_event_ledger_workspace_seq_unique'"
        ).fetchone()
        assert idx is not None

    # Concurrent multi-threaded appends to the same workspace must never collide on seq
    def _worker(idx: int) -> int:
        entry = ledger.record_event(
            EVENT_COACH_TURN_RECORDED,
            workspace_id="ws-race",
            project_id="ws-race",
            payload_ref={"turn": idx},
        )
        return entry.seq

    with ThreadPoolExecutor(max_workers=8) as pool:
        seqs = list(pool.map(_worker, range(64)))

    assert len(seqs) == 64
    assert sorted(seqs) == list(range(4, 68))


def test_workspace_alias_canonicalization_and_card_router_workspace_projection(tmp_path: Path) -> None:
    repo = TrainerRepository(tmp_path / "canonical.db")
    context_id = "context-canon-1"
    alias = "legacy-ws-alias"
    with repo._connect() as conn:  # noqa: SLF001
        conn.execute(
            "INSERT OR IGNORE INTO workspace_context_aliases (alias, context_id, created_at) VALUES (?, ?, '2026-11-28T00:00:00Z')",
            (alias, context_id),
        )

    store = EventLedgerStore(tmp_path / "canonical.db")
    ledger = EventLedgerService(store, workspace_resolver=lambda wid: repo.resolve_context_id(wid) or wid)

    ledger.record_event(
        EVENT_PLAN_GENERATED,
        workspace_id=alias,
        project_id=alias,
        payload_ref={"plan_id": "plan-canon-1", "title": "Canonical Plan", "current_step_id": "s1"},
    )
    router = CardRouterService(event_ledger=ledger)
    card = TrainingCardCandidateSnapshot(
        card_id="card-canon-1",
        card_type="practice",
        title="Implement Canonical Projection",
        status="candidate",
        review_state="saved",
        focus_area="projection",
        target_skill="projection",
        why_now="Current focus",
        problem_statement="Implement canonical projection alignment.",
        deliverable="Passing alias projection tests.",
        validation_method="pytest",
    )
    result = router.select_active_card(
        [card],
        {"needs_rescue": False},
        {"active_stage_id": "s1"},
        workspace_id=alias,
    )
    assert result.selected_card_id == "card-canon-1"

    projected_via_alias = ledger.project_workspace_state(alias)
    projected_via_context = ledger.project_workspace_state(context_id)
    assert projected_via_alias == projected_via_context
    assert projected_via_context.workspace_id == context_id
    assert projected_via_context.active_plan_id == "plan-canon-1"
    assert projected_via_context.selected_card_id == "card-canon-1"
    assert ledger.count(event_type=EVENT_ACTIVE_CARD_SELECTED, project_id=context_id) == 1


def test_transactional_ledger_rollback_leaves_zero_orphan_events(tmp_path: Path) -> None:
    db_path = tmp_path / "atomic.db"
    repo = TrainerRepository(db_path)
    store = EventLedgerStore(db_path)
    ledger = EventLedgerService(store)
    ws = "ws-atomic"

    def _failing_tx(conn: sqlite3.Connection) -> None:
        ledger.record_event(
            EVENT_PLAN_GENERATED,
            workspace_id=ws,
            project_id=ws,
            payload_ref={"plan_id": "plan-aborted"},
            transaction=conn,
        )
        raise RuntimeError("simulated mid-transaction failure")

    with pytest.raises(RuntimeError, match="simulated mid-transaction failure"):
        repo.save_structured_memory(
            ws,
            {"workspace": {"workspace_id": ws, "marker": "should_rollback"}},
            on_commit_in_tx=_failing_tx,
        )

    assert repo.load_structured_memory(ws) is None
    assert ledger.count(project_id=ws) == 0


def test_all_five_missing_events_emit_and_project(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    with client:
        runtime = _runtime(client)
        assert runtime.event_ledger is not None
        ws = "ws-m3-events"

        plan = LearningPlan(
            id="plan-m3-1",
            title="M3 Plan",
            summary="Verify all events",
            current_stage_id="stage-1",
            current_step="Wire ledger",
            stages=[
                PlanStage(id="stage-1", title="Stage 1", goal="Wire ledger", status="active", outcomes=["events"])
            ],
        )
        runtime.repository.save_plan(ws, plan)
        runtime.memory_service.bind_explicit_generated_plan(ws, plan)

        # 1. EVENT_PLAN_EVIDENCE_CREATED
        runtime.memory_service.enqueue_evidence(
            ws,
            EvidenceItem(
                id="ev-plan-1",
                summary="Plan bound evidence",
                concepts=["events"],
                outcome="pass",
                target_plan_stage_id="stage-1",
            ),
            verified=True,
            verification_source="pytest",
        )
        assert runtime.event_ledger.count(event_type=EVENT_PLAN_EVIDENCE_CREATED, project_id=ws) == 1

        # 2. EVENT_PLAN_REPLANNED_AFTER_FAILURE
        runtime.memory_service.persist_plan_runtime_advance_after_verify(
            ws,
            plan,
            request_id="replan-1",
            replanned_after_failure=True,
        )
        assert runtime.event_ledger.count(event_type=EVENT_PLAN_REPLANNED_AFTER_FAILURE, project_id=ws) == 1

        # 3. EVENT_PLAN_CLEARED
        runtime.memory_service.clear_workspace_plan(ws, reason="learner_reset")
        assert runtime.event_ledger.count(event_type=EVENT_PLAN_CLEARED, project_id=ws) == 1
        projected_cleared = runtime.event_ledger.project_workspace_state(ws)
        assert projected_cleared.has_live_plan is False
        assert projected_cleared.active_plan_id is None

        # 4. EVENT_RESOURCE_UPLOADED
        import base64

        start_res = client.post("/session/start", json={"workspace_id": ws, "workspace_name": "M3"})
        session_id = start_res.json()["session_id"]
        src_file = tmp_path / "notes.md"
        src_file.write_text("# Notes\nAttention scaling factor.\n", encoding="utf-8")
        upload_res = client.post(
            "/resource/upload",
            json={
                "session_id": session_id,
                "workspace_id": ws,
                "name": "notes.md",
                "kind": "markdown",
                "source": str(src_file),
                "content": base64.b64encode(src_file.read_bytes()).decode("ascii"),
                "content_encoding": "base64",
                "tags": [],
            },
        )
        assert upload_res.status_code == 200, upload_res.text
        assert runtime.event_ledger.count(event_type=EVENT_RESOURCE_UPLOADED, project_id=ws) == 1

        # 5. Streaming EVENT_COACH_TURN_RECORDED
        async def _fake_stream(*args, **kwargs):
            yield "Here is a clean streaming explanation."

        with patch.object(ProviderService, "coaching_reply_stream", new=_fake_stream):
            res = client.post(
                "/session/message/stream",
                json={
                    "workspace_id": ws,
                    "session_id": session_id,
                    "message": "Explain scaling factor in Attention.",
                    "request_id": "req-stream-event-1",
                    "use_agent_loop": False,
                },
            )
        assert res.status_code == 200
        assert runtime.event_ledger.count(event_type=EVENT_COACH_TURN_RECORDED, project_id=ws) == 1


def test_stream_cancellation_before_persistence_leaves_zero_side_effects(tmp_path: Path) -> None:
    client = build_client(tmp_path)
    with client:
        runtime = _runtime(client)
        assert runtime.event_ledger is not None
        ws = "ws-m3-cancel"
        start_res = client.post("/session/start", json={"workspace_id": ws, "workspace_name": "Cancel Demo"})
        session_id = start_res.json()["session_id"]

        stream_id = "stream-cancel-test-1"

        async def _slow_cancelled_stream(*args, **kwargs):
            yield "Partial chunk before cancel..."
            # Cancel mid-stream via the real runtime cancellation endpoint
            client.post("/stream/cancel", json={"stream_id": stream_id})

        with patch.object(ProviderService, "coaching_reply_stream", new=_slow_cancelled_stream):
            res = client.post(
                "/session/message/stream",
                json={
                    "workspace_id": ws,
                    "session_id": session_id,
                    "message": "Should not persist after cancel.",
                    "request_id": "req-cancel-1",
                    "stream_id": stream_id,
                    "use_agent_loop": False,
                },
            )
        assert res.status_code == 200
        assert "cancelled" in res.text or '"outcome": "failure"' in res.text
        assert runtime.event_ledger.count(event_type=EVENT_COACH_TURN_RECORDED, project_id=ws) == 0
        state = runtime.ensure_session(session_id, workspace_id=ws)
        assistant_msgs = [m for m in state.snapshot.messages if m.role == "assistant"]
        assert assistant_msgs == []
        # Cancelled requests must not be durably cached as successful replays
        assert runtime.repository.load_completed_request(ws, session_id, "req-cancel-1") is None


def test_durable_singleflight_survives_sidecar_restart_without_duplicate_turn(tmp_path: Path) -> None:
    ws = "ws-m3-restart"
    request_id = "req-survive-restart-1"
    provider_calls = 0

    async def _counting_reply(self, *args, **kwargs):  # noqa: ANN001, ANN002, ANN003
        nonlocal provider_calls
        provider_calls += 1
        return "Deterministic coaching reply #1"

    client1 = build_client(tmp_path)
    with client1, patch.object(ProviderService, "coaching_reply", new=_counting_reply):
        start_res = client1.post("/session/start", json={"workspace_id": ws, "workspace_name": "Restart"})
        session_id = start_res.json()["session_id"]
        res1 = client1.post(
            "/session/message",
            json={
                "workspace_id": ws,
                "session_id": session_id,
                "message": "What is backprop?",
                "request_id": request_id,
                "use_agent_loop": False,
            },
        )
        assert res1.status_code == 200
        body1 = res1.json()
        assert body1["reply"]["content"] == "Deterministic coaching reply #1"
        assert provider_calls == 1

    # Brand-new FastAPI app / empty in-memory singleflight dict on the same data_dir
    client2 = build_client(tmp_path)
    with client2, patch.object(ProviderService, "coaching_reply", new=_counting_reply):
        runtime2 = _runtime(client2)
        assert runtime2.event_ledger is not None
        res2 = client2.post(
            "/session/message",
            json={
                "workspace_id": ws,
                "session_id": session_id,
                "message": "What is backprop?",
                "request_id": request_id,
                "use_agent_loop": False,
            },
        )
        assert res2.status_code == 200
        body2 = res2.json()
        assert body2["reply"]["content"] == "Deterministic coaching reply #1"
        assert provider_calls == 1
        assert runtime2.event_ledger.count(event_type=EVENT_COACH_TURN_RECORDED, project_id=ws) == 1
