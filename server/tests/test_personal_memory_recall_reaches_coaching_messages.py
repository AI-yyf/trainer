"""Personal memory must reach the coaching turn, and only the memories that should.

These tests drive the production path end to end: real ``create_app`` runtime ->
``build_coach_context`` -> ``build_coaching_messages``. They deliberately avoid
hand-written ``coach_context`` dictionaries and source-shape assertions, so a wiring
break (renamed context key, dropped assembly step, lost status or scope filter) fails
here instead of silently degrading cross-session memory continuity.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.api.domains.coach_context import build_coach_context
from app.core.models import UserProfile
from app.llm.prompts import build_coaching_messages
from tests.client_fixtures import build_client, runtime_of

MESSAGE = "How should I approach derivations in this project?"


def _start_workspace(client: TestClient, workspace_id: str) -> None:
    response = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": "Memory"},
    )
    assert response.status_code == 200


def _build_turn(
    client: TestClient, workspace_id: str
) -> tuple[dict[str, object], list[dict[str, str]]]:
    runtime = runtime_of(client)
    state = runtime.ensure_session(None, workspace_id=workspace_id)
    state.snapshot.memory = runtime.memory_service.snapshot(workspace_id)
    coach_context = build_coach_context(
        runtime,
        snapshot=state.snapshot,
        message=MESSAGE,
        current_file=None,
        response_language="en",
        active_view="coach",
    )
    messages = build_coaching_messages(
        UserProfile(target_project="Memory"),
        MESSAGE,
        response_language="en",
        coach_context=coach_context,
    )
    return coach_context, messages


def _recalled_titles(coach_context: dict[str, object]) -> set[str]:
    recalled = coach_context.get("personal_memory_items")
    assert isinstance(recalled, list)
    return {str(item.get("title")) for item in recalled if isinstance(item, dict)}


def _prompt_text(messages: list[dict[str, str]]) -> str:
    return "\n".join(message["content"] for message in messages)


def test_recalled_memory_reaches_final_turn_messages(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        workspace_id = "ws-recall-reach"
        _start_workspace(client, workspace_id)
        personal = runtime_of(client).memory_service.personal_memory_service
        personal.remember(
            kind="preference",
            title="Derivation first",
            content="Learner wants derivations before any code sample.",
            scope="global",
            confidence=0.9,
        )
        personal.remember(
            kind="shared_episode",
            title="Project episode",
            content="In this project we debugged the borrow checker together.",
            scope=f"project:{workspace_id}",
            confidence=0.9,
        )
        personal.remember(
            kind="cognitive_habit",
            title="Boundary check habit",
            content="Always checks boundary conditions before claiming done.",
            scope="global",
            confidence=0.95,
        )

        coach_context, messages = _build_turn(client, workspace_id)

        assert _recalled_titles(coach_context) == {"Derivation first", "Project episode"}
        user_message = messages[-1]["content"]
        system_prompt = messages[0]["content"]
        assert "Relevant personal memory" in user_message
        assert "Derivation first" in user_message
        assert "Project episode" in user_message
        # A confirmed habit belongs to Tier 2 and must not be duplicated into Tier 3.
        assert "Boundary check habit" in system_prompt
        assert "Boundary check habit" not in user_message


def test_foreign_project_memory_never_reaches_this_workspace_turn(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        workspace_id = "ws-isolation"
        _start_workspace(client, workspace_id)
        personal = runtime_of(client).memory_service.personal_memory_service
        # Same kind and matching wording on both sides, so only the scope can decide.
        personal.remember(
            kind="shared_episode",
            title="Local derivations episode",
            content="In this project we walked through derivations step by step.",
            scope=f"project:{workspace_id}",
            confidence=0.95,
        )
        personal.remember(
            kind="shared_episode",
            title="Foreign derivations episode",
            content="In another project we walked through derivations step by step.",
            scope="project:ws-elsewhere",
            confidence=0.95,
        )

        coach_context, messages = _build_turn(client, workspace_id)

        titles = _recalled_titles(coach_context)
        assert "Local derivations episode" in titles
        assert "Foreign derivations episode" not in titles
        prompt_text = _prompt_text(messages)
        assert "Local derivations episode" in prompt_text
        assert "Foreign derivations episode" not in prompt_text


def test_superseded_memory_is_replaced_and_never_recalled(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        workspace_id = "ws-supersede"
        _start_workspace(client, workspace_id)
        personal = runtime_of(client).memory_service.personal_memory_service
        old = personal.remember(
            kind="preference",
            title="Old derivation rule",
            content="Old rule: show code first for derivations.",
            scope="global",
            confidence=0.9,
        )
        prior, created = personal.supersede(
            old.id,
            content="New rule: show derivations first, then code.",
            title="New derivation rule",
        )
        assert prior.status == "superseded"
        assert created.status == "active"

        coach_context, messages = _build_turn(client, workspace_id)

        titles = _recalled_titles(coach_context)
        assert "New derivation rule" in titles
        assert "Old derivation rule" not in titles
        prompt_text = _prompt_text(messages)
        assert "New derivation rule" in prompt_text
        assert "Old derivation rule" not in prompt_text


def test_deleted_memory_never_returns_to_the_turn(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        workspace_id = "ws-deleted"
        _start_workspace(client, workspace_id)
        personal = runtime_of(client).memory_service.personal_memory_service
        gone = personal.remember(
            kind="preference",
            title="Deleted derivation note",
            content="Deleted note about derivations the learner asked to forget.",
            scope="global",
            confidence=0.9,
        )
        personal.delete(gone.id, reason="learner asked to forget")

        coach_context, messages = _build_turn(client, workspace_id)

        assert "Deleted derivation note" not in _recalled_titles(coach_context)
        assert "Deleted derivation note" not in _prompt_text(messages)


def test_turn_without_personal_memory_has_no_memory_block(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        workspace_id = "ws-no-memory"
        _start_workspace(client, workspace_id)

        coach_context, messages = _build_turn(client, workspace_id)

        assert _recalled_titles(coach_context) == set()
        assert "Relevant personal memory" not in _prompt_text(messages)
