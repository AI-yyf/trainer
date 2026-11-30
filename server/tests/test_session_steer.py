"""A learner can interject while a reply is being produced.

``POST /session/steer`` hands a message to the turn that is running: the agent
loop reads it before the next model call or between tool runs, so the reply
changes direction without being cancelled. The browser side panel reaches the
same queue through ``/browser/chat/steer``.

An interjection is accepted only by a turn that can read it — an agent turn,
which has boundaries — and only for a session of the caller's own workspace.
The transcript gets it when the turn reads it, never before: a reply that did
not see an interjection is never shown after it as if it had.
"""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from provider_fixtures import seed_verified_capabilities

from app.api.runtime import TrainerRuntime
from app.core.models import CapabilityFlags, ProviderConfig
from app.llm.provider_service import ProviderService
from tests.client_fixtures import build_client

STEER_TEXT = "别展开推导，直接看第 42 行。"
STEERED_REPLY = "好，直接看第 42 行：`retries` 在这里被读走。"
FIRST_ANSWER = "先看第一个边界。"

_PROFILE = {
    "long_term_goal": "Build a FastAPI trainer",
    "weekly_hours": 4,
    "teaching_style": "guided",
    "answer_policy": "guided",
}


def _runtime(client: TestClient) -> TrainerRuntime:
    application = client.app
    assert isinstance(application, FastAPI), "test client must wrap the Trainer FastAPI app"
    runtime = application.state.runtime
    assert isinstance(runtime, TrainerRuntime), "FastAPI app must expose a TrainerRuntime"
    return runtime


def _provider() -> ProviderConfig:
    return ProviderConfig(
        name="steer-provider",
        baseUrl="http://127.0.0.1:9/v1",
        apiKeyRef="trainer.steer",
        model="steer-model",
        capabilities=CapabilityFlags(chat=True, streaming=True, tools=True),
    )


def _start(client: TestClient, project: Path, workspace_id: str = "ws-steer") -> str:
    started = client.post(
        "/session/start",
        json={
            "workspace_id": workspace_id,
            "workspace_name": "Steer",
            "workspace_path": str(project),
            "profile": _PROFILE,
        },
    )
    assert started.status_code == 200, started.text
    return str(started.json()["session_id"])


def _turn_body(session_id: str, project: Path) -> dict[str, object]:
    return {
        "session_id": session_id,
        "workspace_id": "ws-steer",
        "intent": "coach",
        "message": "这段为什么会报 KeyError？请从推导讲起。",
        "answer_mode": "guided",
        "response_language": "zh-CN",
        "use_agent_loop": True,
        "provider": _provider().model_dump(by_alias=True),
        "api_key": "test-only-key",
        "current_file": {"path": str(project / "app.py"), "language_id": "python", "content": "print(1)\n"},
    }


def _steerable_provider(monkeypatch: pytest.MonkeyPatch) -> tuple[threading.Event, threading.Event, list[list[dict[str, Any]]]]:
    """A model whose first call waits until the test releases it.

    The first call reads ``app.py`` with a tool, which guarantees a second model
    call — the boundary at which a queued interjection is read.
    """
    blocked = threading.Event()
    release = threading.Event()
    seen: list[list[dict[str, Any]]] = []

    async def _call(messages: list[dict[str, object]], tools: list[dict[str, object]] | None) -> dict[str, object]:
        seen.append([dict(message) for message in messages])
        if len(seen) == 1:
            blocked.set()
            await asyncio.to_thread(release.wait, 15)
            return {"content": "", "tool_calls": [{"id": "c0", "name": "project_read", "arguments": {"path": "app.py"}}]}
        return {"content": STEERED_REPLY, "tool_calls": []}

    async def _call_stream(messages: list[dict[str, object]], tools: list[dict[str, object]] | None):
        response = await _call(messages, tools)
        content = str(response.get("content") or "")
        tool_calls = response.get("tool_calls")
        if content:
            yield {"type": "delta", "delta": content}
        yield {
            "type": "final",
            "content": content,
            "tool_calls": tool_calls if isinstance(tool_calls, list) else [],
            "stop_reason": "tool_calls" if tool_calls else "stop",
        }

    from types import SimpleNamespace

    fake_provider = SimpleNamespace(protocol="openai_chat_completions", call=_call, call_stream=_call_stream)

    def _fake_build_agent_provider(self: ProviderService, **_: object) -> tuple[object, object]:
        return fake_provider, fake_provider

    monkeypatch.setattr("app.llm.provider_service.ProviderService.build_agent_provider", _fake_build_agent_provider)
    return blocked, release, seen


def _stream_turn(client: TestClient, body: dict[str, object]) -> list[str]:
    chunks: list[str] = []
    with client.stream("POST", "/session/message/stream", json=body, headers={"accept": "text/event-stream"}) as response:
        assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
        for line in response.iter_lines():
            if not line.startswith("data:"):
                continue
            frame = json.loads(line[5:].strip())
            if isinstance(frame.get("chunk"), str):
                chunks.append(frame["chunk"])
    return chunks


def test_a_steer_is_not_queued_when_no_turn_is_running(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        session_id = _start(client, tmp_path)

        response = client.post("/session/steer", json={"session_id": session_id, "message": STEER_TEXT})

        assert response.status_code == 200, response.text
        assert response.json() == {"ok": False, "session_id": session_id, "queued": False, "reason": "no_turn_in_flight"}
        assert runtime.drain_steer_messages(session_id) == []
        state = runtime.sessions.get(session_id)
        assert state is not None
        assert [message.content for message in state.snapshot.messages if message.metadata.get("steer")] == []


def test_a_steer_needs_both_a_session_and_a_message(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        session_id = _start(client, tmp_path)
        assert client.post("/session/steer", json={"message": STEER_TEXT}).status_code == 400
        assert client.post("/session/steer", json={"session_id": session_id, "message": "   "}).status_code == 400


@pytest.mark.asyncio
async def test_an_unread_interjection_does_not_outlive_the_turn(tmp_path: Path) -> None:
    """A turn that never reaches a loop boundary (the plain lane has none) must
    not hand its interjection to the next turn of the same session."""
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        session_id = _start(client, tmp_path)
        assert runtime.is_turn_in_flight(session_id) is False

        async with runtime.acquire_session_lock(session_id):
            assert runtime.is_turn_in_flight(session_id) is True
            runtime.enqueue_steer_message(session_id, STEER_TEXT)
            assert runtime.drain_steer_messages(session_id) == [STEER_TEXT]

            runtime.enqueue_steer_message(session_id, "unread")
        assert runtime.is_turn_in_flight(session_id) is False
        assert runtime.drain_steer_messages(session_id) == []


@pytest.mark.parametrize("lane", ["/session/steer", "/browser/chat/steer"])
def test_an_interjection_turns_the_reply_that_is_running(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lane: str) -> None:
    project = tmp_path / "repo"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked, release, seen = _steerable_provider(monkeypatch)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        seed_verified_capabilities(runtime, _provider(), "test-only-key", tools=True)
        session_id = _start(client, project)

        headers: dict[str, str] = {}
        if lane.startswith("/browser/"):
            code = "135790"
            registered = client.post(
                "/browser/pair-code",
                json={"code": code, "expires_in": 600, "session_id": session_id, "workspace_id": "ws-steer"},
            )
            assert registered.status_code == 200, registered.text
            paired = client.post("/browser/pair", json={"code": code})
            assert paired.status_code == 200, paired.text
            headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

        chunks: list[str] = []
        failure: list[BaseException] = []

        def run_turn() -> None:
            try:
                chunks.extend(_stream_turn(client, _turn_body(session_id, project)))
            except BaseException as exc:  # noqa: BLE001 - surfaced on the test thread
                failure.append(exc)

        worker = threading.Thread(target=run_turn, name="steer-turn")
        worker.start()
        assert blocked.wait(15), "the model never started answering"

        steered = client.post(lane, json={"session_id": session_id, "message": STEER_TEXT}, headers=headers)

        release.set()
        worker.join(30)

    assert not failure, failure[0]
    assert not worker.is_alive(), "the turn did not finish"
    assert steered.status_code == 200, steered.text
    assert steered.json()["queued"] is True
    # The second model call — not the first — saw the interjection, and the
    # reply the learner reads is the one written after it.
    assert len(seen) == 2, len(seen)
    assert STEER_TEXT not in json.dumps(seen[0], ensure_ascii=False)
    assert STEER_TEXT in json.dumps(seen[1], ensure_ascii=False)
    # The call the model had chosen is answered — skipped — before the
    # interjection; a message between a tool call and its result is a
    # malformed request on every protocol.
    roles_after = [(str(message.get("role")), str(message.get("content") or "")) for message in seen[1]]
    assert STEER_TEXT in roles_after[-1], roles_after[-3:]
    assert roles_after[-2][0] == "tool" and "Skipped" in roles_after[-2][1], roles_after[-3:]
    assert roles_after[-3][0] == "assistant" and seen[1][-3].get("tool_calls"), roles_after[-3:]
    assert "".join(chunks) == STEERED_REPLY
    state = runtime.sessions.get(session_id)
    assert state is not None
    roles = [(message.role, message.content) for message in state.snapshot.messages]
    assert ("user", STEER_TEXT) in roles
    assert roles[-1] == ("assistant", STEERED_REPLY)
    # Nothing is left behind for the next turn.
    assert runtime.drain_steer_messages(session_id) == []


def test_a_browser_steer_without_a_paired_credential_is_refused(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        session_id = _start(client, tmp_path)
        response = client.post("/browser/chat/steer", json={"session_id": session_id, "message": STEER_TEXT})
        assert response.status_code == 401, response.text


def _steer_records(runtime: TrainerRuntime, session_id: str) -> list[tuple[str, bool]]:
    state = runtime.sessions.get(session_id)
    assert state is not None
    return [
        (message.content, bool(message.metadata.get("consumed")))
        for message in state.snapshot.messages
        if message.metadata.get("steer")
    ]


def _run_blocked_turn(
    client: TestClient,
    body: dict[str, object],
    blocked: threading.Event,
    release: threading.Event,
) -> tuple[threading.Thread, list[str], list[BaseException]]:
    chunks: list[str] = []
    failure: list[BaseException] = []

    def run_turn() -> None:
        try:
            chunks.extend(_stream_turn(client, body))
        except BaseException as exc:  # noqa: BLE001 - surfaced on the test thread
            failure.append(exc)

    worker = threading.Thread(target=run_turn, name="steer-turn")
    worker.start()
    assert blocked.wait(15), "the model never started answering"
    return worker, chunks, failure


def test_an_interjection_is_recorded_when_it_is_read_not_when_it_is_queued(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = tmp_path / "repo"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked, release, _ = _steerable_provider(monkeypatch)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        seed_verified_capabilities(runtime, _provider(), "test-only-key", tools=True)
        session_id = _start(client, project)
        worker, _, failure = _run_blocked_turn(
            client, _turn_body(session_id, project), blocked, release
        )

        steered = client.post("/session/steer", json={"session_id": session_id, "message": STEER_TEXT})

        # Accepted, but not written: the model call that has not seen it is still running.
        assert steered.status_code == 200, steered.text
        assert steered.json()["queued"] is True
        assert _steer_records(runtime, session_id) == []
        assert runtime.accepts_steer(session_id) is True

        release.set()
        worker.join(30)
        assert not failure, failure[0]
        assert not worker.is_alive(), "the turn did not finish"
        assert runtime.accepts_steer(session_id) is False
        # Written once, by the turn, after it was read, before the reply it shaped.
        assert _steer_records(runtime, session_id) == [(STEER_TEXT, True)]
        state = runtime.sessions.get(session_id)
        assert state is not None
        assert state.snapshot.messages[-1].role == "assistant"


@pytest.mark.parametrize("lane", ["/session/steer", "/browser/chat/steer"])
def test_a_plain_turn_takes_no_interjection_and_records_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lane: str
) -> None:
    """A reply with no loop boundary cannot read an interjection. It says so
    at once, so the client sends the text as the next message; nothing is
    written into the transcript behind the running reply."""
    project = tmp_path / "repo"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked = threading.Event()
    release = threading.Event()

    async def _reply_stream(*_args: object, **_kwargs: object):
        blocked.set()
        await asyncio.to_thread(release.wait, 15)
        yield "这一轮没有循环边界。"

    monkeypatch.setattr(ProviderService, "coaching_reply_stream", _reply_stream)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        session_id = _start(client, project)
        body = dict(_turn_body(session_id, project), use_agent_loop=False)
        worker, _, failure = _run_blocked_turn(client, body, blocked, release)

        headers: dict[str, str] = {}
        if lane.startswith("/browser/"):
            code = "135790"
            registered = client.post(
                "/browser/pair-code",
                json={"code": code, "expires_in": 600, "session_id": session_id, "workspace_id": "ws-steer"},
            )
            assert registered.status_code == 200, registered.text
            paired = client.post("/browser/pair", json={"code": code})
            headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

        steered = client.post(lane, json={"session_id": session_id, "message": STEER_TEXT}, headers=headers)

        assert runtime.is_turn_in_flight(session_id) is True
        assert steered.status_code == 200, steered.text
        assert steered.json() == {
            "ok": False,
            "session_id": session_id,
            "queued": False,
            "reason": "turn_cannot_take_an_interjection",
        }
        assert runtime.steer_queues.get(session_id) in (None, [])

        release.set()
        worker.join(30)
        assert not failure, failure[0]
        assert not worker.is_alive(), "the turn did not finish"
        assert _steer_records(runtime, session_id) == []
        assert runtime.drain_steer_messages(session_id) == []


@pytest.mark.parametrize("lane", ["/session/steer", "/browser/chat/steer"])
def test_a_session_of_another_project_is_not_reachable_through_a_steer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lane: str
) -> None:
    """A credential paired to one project cannot inject into another project's
    running conversation, whatever session id it names."""
    project = tmp_path / "repo-b"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked, release, seen = _steerable_provider(monkeypatch)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        seed_verified_capabilities(runtime, _provider(), "test-only-key", tools=True)
        session_b = _start(client, project, workspace_id="ws-project-b")
        body = dict(_turn_body(session_b, project), workspace_id="ws-project-b")
        worker, chunks, failure = _run_blocked_turn(client, body, blocked, release)

        if lane.startswith("/browser/"):
            # Paired to project A; the lane stamps that workspace on the request.
            code = "135790"
            registered = client.post(
                "/browser/pair-code",
                json={"code": code, "expires_in": 600, "workspace_id": "ws-project-a"},
            )
            assert registered.status_code == 200, registered.text
            paired = client.post("/browser/pair", json={"code": code})
            headers = {"Authorization": f"Bearer {paired.json()['credential']}"}
            injected = client.post(lane, json={"session_id": session_b, "message": STEER_TEXT}, headers=headers)
        else:
            injected = client.post(
                lane,
                json={"session_id": session_b, "message": STEER_TEXT, "workspace_id": "ws-project-a"},
            )

        assert injected.status_code == 404, injected.text
        assert runtime.steer_queues.get(session_b) in (None, [])

        release.set()
        worker.join(30)
        assert not failure, failure[0]
        assert not worker.is_alive(), "the turn did not finish"
        # The reply ran its ordinary course: the tool call, then the answer,
        # and no model call ever saw the injected text.
        assert len(seen) == 2, len(seen)
        assert all(STEER_TEXT not in json.dumps(call, ensure_ascii=False) for call in seen)
        assert _steer_records(runtime, session_b) == []


@pytest.mark.parametrize("safe_to_stream", [True, False])
def test_an_interjection_typed_during_the_final_answer_gets_one_more_exchange(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, safe_to_stream: bool
) -> None:
    """Typed while the model is writing its answer: the reply is not finished
    until it has taken the interjection in (Pi's steering rule).

    What the learner read before typing is part of the reply for good — in the
    stream and in the transcript — whichever way the provider streams it."""
    project = tmp_path / "repo"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked = threading.Event()
    release = threading.Event()
    seen: list[list[dict[str, Any]]] = []

    async def _call(messages: list[dict[str, object]], tools: list[dict[str, object]] | None) -> dict[str, object]:
        seen.append([dict(message) for message in messages])
        if len(seen) == 1:
            blocked.set()
            await asyncio.to_thread(release.wait, 15)
            return {"content": FIRST_ANSWER, "tool_calls": []}
        return {"content": STEERED_REPLY, "tool_calls": []}

    async def _call_stream(messages: list[dict[str, object]], tools: list[dict[str, object]] | None):
        response = await _call(messages, tools)
        content = str(response.get("content") or "")
        if content:
            delta: dict[str, object] = {"type": "delta", "delta": content}
            if safe_to_stream:
                delta["safe_to_stream"] = True
            yield delta
        yield {"type": "final", "content": content, "tool_calls": [], "stop_reason": "stop"}

    from types import SimpleNamespace

    fake_provider = SimpleNamespace(protocol="openai_chat_completions", call=_call, call_stream=_call_stream)

    def _fake_build_agent_provider(self: ProviderService, **_: object) -> tuple[object, object]:
        return fake_provider, fake_provider

    monkeypatch.setattr("app.llm.provider_service.ProviderService.build_agent_provider", _fake_build_agent_provider)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        seed_verified_capabilities(runtime, _provider(), "test-only-key", tools=True)
        session_id = _start(client, project)
        worker, chunks, failure = _run_blocked_turn(
            client, _turn_body(session_id, project), blocked, release
        )

        steered = client.post("/session/steer", json={"session_id": session_id, "message": STEER_TEXT})
        assert steered.json()["queued"] is True

        release.set()
        worker.join(30)
        assert not failure, failure[0]
        assert not worker.is_alive(), "the turn did not finish"
        assert len(seen) == 2, len(seen)
        assert STEER_TEXT in json.dumps(seen[1], ensure_ascii=False)
        assert _steer_records(runtime, session_id) == [(STEER_TEXT, True)]

        shown = "".join(chunks)
        assert FIRST_ANSWER in shown
        assert STEERED_REPLY in shown
        assert shown.index(FIRST_ANSWER) < shown.index(STEERED_REPLY)
        state = runtime.sessions.get(session_id)
        assert state is not None
        reply = [message.content for message in state.snapshot.messages if message.role == "assistant"][-1]
        assert FIRST_ANSWER in reply
        assert STEERED_REPLY in reply


@pytest.mark.asyncio
async def test_an_interjection_the_turn_never_read_is_kept_and_marked_unread(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        session_id = _start(client, tmp_path)

        async with runtime.acquire_session_lock(session_id):
            runtime.set_steerable(session_id, True)
            runtime.note_steer_stream(session_id, "stream-1")
            runtime.enqueue_steer_message(session_id, "typed during the finalize tool")
            # The turn ends without another boundary.

        assert runtime.accepts_steer(session_id) is False
        assert runtime.drain_steer_messages(session_id) == []
        # Not handed to the next turn, not lost, and not passed off as read.
        assert _steer_records(runtime, session_id) == [("typed during the finalize tool", False)]
        state = runtime.sessions.get(session_id)
        assert state is not None
        record = next(m for m in state.snapshot.messages if m.metadata.get("steer"))
        assert record.metadata["stream_id"] == "stream-1"



def test_a_failed_exchange_after_an_interjection_keeps_the_answer_that_was_complete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The answer was complete when the learner interjected. If the model then
    fails on the exchange the interjection opened, that answer is still the
    reply — it is not replaced by a failure notice — and the interjection is
    kept in the transcript as read but unanswered."""
    project = tmp_path / "repo"
    project.mkdir()
    (project / "app.py").write_text("print(1)\n", encoding="utf-8")
    blocked = threading.Event()
    release = threading.Event()
    seen: list[list[dict[str, Any]]] = []

    async def _call(messages: list[dict[str, object]], tools: list[dict[str, object]] | None) -> dict[str, object]:
        seen.append([dict(message) for message in messages])
        if len(seen) == 1:
            blocked.set()
            await asyncio.to_thread(release.wait, 15)
            return {"content": FIRST_ANSWER, "tool_calls": []}
        raise RuntimeError("provider down")

    async def _call_stream(messages: list[dict[str, object]], tools: list[dict[str, object]] | None):
        response = await _call(messages, tools)
        content = str(response.get("content") or "")
        yield {"type": "delta", "delta": content, "safe_to_stream": True}
        yield {"type": "final", "content": content, "tool_calls": [], "stop_reason": "stop"}

    from types import SimpleNamespace

    fake_provider = SimpleNamespace(protocol="openai_chat_completions", call=_call, call_stream=_call_stream)

    def _fake_build_agent_provider(self: ProviderService, **_: object) -> tuple[object, object]:
        return fake_provider, fake_provider

    monkeypatch.setattr("app.llm.provider_service.ProviderService.build_agent_provider", _fake_build_agent_provider)

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        seed_verified_capabilities(runtime, _provider(), "test-only-key", tools=True)
        session_id = _start(client, project)
        worker, chunks, failure = _run_blocked_turn(
            client, _turn_body(session_id, project), blocked, release
        )

        assert client.post("/session/steer", json={"session_id": session_id, "message": STEER_TEXT}).json()["queued"] is True

        release.set()
        worker.join(30)
        assert not failure, failure[0]
        assert not worker.is_alive(), "the turn did not finish"

        # The exchange was attempted — the model saw the interjection…
        assert len(seen) == 2, len(seen)
        assert STEER_TEXT in json.dumps(seen[1], ensure_ascii=False)
        # …and when it failed, the answer that was already complete stood.
        shown = "".join(chunks)
        assert FIRST_ANSWER in shown
        assert "出错" not in shown
        assert _steer_records(runtime, session_id) == [(STEER_TEXT, False)]
        state = runtime.sessions.get(session_id)
        assert state is not None
        reply = [message.content for message in state.snapshot.messages if message.role == "assistant"][-1]
        assert FIRST_ANSWER in reply
        assert "出错" not in reply


async def test_an_unread_interjection_does_not_outlive_a_turn_that_breaks_off(tmp_path: Path) -> None:
    """A turn that ends in an exception — a failed or cancelled non-streaming
    turn — closes the window the same way: the interjection is kept, marked
    unread, and is not handed to the next turn as if this one had read it."""
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        session_id = _start(client, tmp_path)

        with pytest.raises(RuntimeError, match="provider crashed"):
            async with runtime.acquire_session_lock(session_id):
                runtime.set_steerable(session_id, True)
                runtime.enqueue_steer_message(session_id, STEER_TEXT)
                raise RuntimeError("provider crashed")

        assert runtime.is_turn_in_flight(session_id) is False
        assert runtime.accepts_steer(session_id) is False
        assert runtime.drain_steer_messages(session_id) == []
        assert _steer_records(runtime, session_id) == [(STEER_TEXT, False)]


async def test_a_turn_closed_from_another_task_still_closes_its_steering_window(tmp_path: Path) -> None:
    """A stream the client abandons is closed from another task, so the
    context variable's token cannot be reset where the generator finishes.
    That refusal must neither raise nor skip the cleanup: an interjection the
    turn never read is kept, marked unread, and not handed to the next turn."""
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        session_id = _start(client, tmp_path)
        manager = runtime.acquire_session_lock(session_id)
        await manager.__aenter__()
        runtime.set_steerable(session_id, True)
        runtime.enqueue_steer_message(session_id, STEER_TEXT)

        async def close_from_elsewhere() -> None:
            await manager.__aexit__(None, None, None)

        # A fresh task runs in a copy of this context: to the generator it is
        # another context, as a cancelled request's cleanup is.
        await asyncio.create_task(close_from_elsewhere())

        assert runtime.accepts_steer(session_id) is False
        assert runtime.drain_steer_messages(session_id) == []
        assert _steer_records(runtime, session_id) == [(STEER_TEXT, False)]
        assert runtime.is_turn_in_flight(session_id) is False
        # The window can be opened again for the next turn of this session.
        async with runtime.acquire_session_lock(session_id):
            assert runtime.is_turn_in_flight(session_id) is True
