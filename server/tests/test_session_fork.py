"""A side question is asked on a branch of the conversation.

``POST /session/fork`` (and ``/browser/chat/session/fork`` for the side panel)
creates a session of its own that carries the named conversation's history up
to one message. The main line is never rewritten, the branch says which
conversation and message it came from, and it is continued like any other
conversation.
"""

import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.runtime import TrainerRuntime
from app.llm.provider_service import ProviderService
from tests.client_fixtures import build_client

WORKSPACE = "workspace-session-fork"


def _start(client, workspace: str = WORKSPACE) -> str:
    response = client.post(
        "/session/start",
        json={
            "workspace_id": workspace,
            "workspace_name": "trainer-session-fork",
            "profile": {
                "long_term_goal": "Branch coverage",
                "weekly_hours": 3,
                "teaching_style": "guided",
                "answer_policy": "guided",
            },
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["session_id"]


def _say(client, session_id: str, text: str) -> None:
    with patch.object(ProviderService, "coaching_reply", autospec=True) as coaching_reply:
        coaching_reply.return_value = f"教练回复：{text}"
        response = client.post(
            "/session/message",
            json={
                "session_id": session_id,
                "workspace_id": WORKSPACE,
                "message": text,
                "response_language": "zh-CN",
            },
        )
    assert response.status_code == 200, response.text


def _runtime(client: TestClient) -> TrainerRuntime:
    application = client.app
    assert isinstance(application, FastAPI), "test client must wrap the Trainer FastAPI app"
    runtime = application.state.runtime
    assert isinstance(runtime, TrainerRuntime), "FastAPI app must expose a TrainerRuntime"
    return runtime


def _message_ids(client, session_id: str) -> list[str]:
    response = client.post(
        "/session/activate",
        json={"session_id": session_id, "workspace_id": WORKSPACE},
    )
    assert response.status_code == 200, response.text
    return [message["id"] for message in response.json()["snapshot"]["messages"]]


def _fork(client, session_id: str, anchor_message_id: str | None = None):
    payload: dict[str, object] = {"session_id": session_id, "workspace_id": WORKSPACE}
    if anchor_message_id:
        payload["anchor_message_id"] = anchor_message_id
    return client.post("/session/fork", json=payload)


def test_a_branch_carries_the_history_up_to_the_anchored_message(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "第一条问题")
        _say(client, main, "第二条问题")
        ids = _message_ids(client, main)
        # [q1, a1, q2, a2]: branch from the first answer.
        assert len(ids) == 4
        anchor = ids[1]

        response = _fork(client, main, anchor)
        assert response.status_code == 200, response.text
        body = response.json()
        branch = body["session_id"]
        assert branch != main
        assert body["workspace_id"] == WORKSPACE
        snapshot = body["snapshot"]
        assert snapshot["parent_session_id"] == main
        assert snapshot["branch_anchor_message_id"] == anchor
        assert [message["id"] for message in snapshot["messages"]] == ids[:2]

        # The main line is exactly as it was.
        assert _message_ids(client, main) == ids


def test_a_branch_continues_like_any_conversation_without_touching_the_main_line(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "主线问题")
        ids = _message_ids(client, main)

        branch = _fork(client, main).json()["session_id"]
        _say(client, branch, "支线追问")

        activated = client.post(
            "/session/activate",
            json={"session_id": branch, "workspace_id": WORKSPACE},
        )
        assert activated.status_code == 200, activated.text
        contents = [message["content"] for message in activated.json()["snapshot"]["messages"]]
        assert contents[-2] == "支线追问"
        assert contents[-1] == "教练回复：支线追问"
        # Still named after the conversation it was asked from.
        assert activated.json()["snapshot"]["parent_session_id"] == main
        assert _message_ids(client, main) == ids


def test_a_branch_without_an_anchor_carries_the_whole_history(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "问题")
        ids = _message_ids(client, main)

        response = _fork(client, main)
        assert response.status_code == 200, response.text
        snapshot = response.json()["snapshot"]
        assert [message["id"] for message in snapshot["messages"]] == ids
        assert snapshot["branch_anchor_message_id"] == ids[-1]


def test_a_branch_names_a_real_message_of_the_named_conversation(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "问题")
        other = _start(client)
        _say(client, other, "另一条会话")

        assert _fork(client, main, "message-missing").status_code == 404
        # A message of another conversation is not an anchor here.
        foreign_anchor = _message_ids(client, other)[0]
        assert _fork(client, main, foreign_anchor).status_code == 404
        # An unknown conversation is never silently replaced by the latest one.
        assert _fork(client, "session-missing").status_code == 404
        missing_id = client.post("/session/fork", json={"workspace_id": WORKSPACE})
        assert missing_id.status_code == 422
        # Nothing above created a branch.
        listed = client.get("/session/list", params={"workspace_id": WORKSPACE}).json()
        assert [item["session_id"] for item in listed] == [other, main]


def test_the_conversation_list_says_which_conversation_a_branch_came_from(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "主线问题")
        anchor = _message_ids(client, main)[1]
        branch = _fork(client, main, anchor).json()["session_id"]

        listed = client.get("/session/list", params={"workspace_id": WORKSPACE}).json()
        by_id = {item["session_id"]: item for item in listed}
        assert by_id[branch]["parent_session_id"] == main
        assert by_id[branch]["branch_anchor_message_id"] == anchor
        assert "parent_session_id" not in by_id[main]


def test_a_branch_is_not_taken_while_a_reply_is_in_flight(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        started = threading.Event()
        release = threading.Event()

        def slow_reply(*_args: object, **_kwargs: object) -> str:
            started.set()
            release.wait(10)
            return "教练回复：慢"

        with patch.object(ProviderService, "coaching_reply", autospec=True) as coaching_reply:
            coaching_reply.side_effect = slow_reply
            with ThreadPoolExecutor(max_workers=1) as pool:
                turn = pool.submit(
                    client.post,
                    "/session/message",
                    json={
                        "session_id": main,
                        "workspace_id": WORKSPACE,
                        "message": "慢一点",
                        "response_language": "zh-CN",
                    },
                )
                try:
                    assert started.wait(10), "the turn never reached the model"
                    blocked = _fork(client, main)
                finally:
                    release.set()
                assert turn.result().status_code == 200

        assert blocked.status_code == 409
        # The reply landed on the main line and no branch was created.
        listed = client.get("/session/list", params={"workspace_id": WORKSPACE}).json()
        assert [item["session_id"] for item in listed] == [main]


def test_the_side_panel_lane_branches_the_paired_workspaces_conversation(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "主线问题")
        ids = _message_ids(client, main)

        code = "135790"
        registered = client.post(
            "/browser/pair-code",
            json={"code": code, "expires_in": 600, "session_id": main, "workspace_id": WORKSPACE},
        )
        assert registered.status_code == 200, registered.text
        paired = client.post("/browser/pair", json={"code": code})
        assert paired.status_code == 200, paired.text
        headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

        response = client.post(
            "/browser/chat/session/fork",
            json={"session_id": main, "anchor_message_id": ids[1]},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        snapshot = response.json()["snapshot"]
        assert [message["id"] for message in snapshot["messages"]] == ids[:3]
        assert snapshot["parent_session_id"] == main

        # The lane carries no workspace of its own: the credential names it.
        foreign = client.post(
            "/browser/chat/session/fork",
            json={"session_id": main, "anchor_message_id": ids[1], "workspace_id": "ws-other"},
            headers=headers,
        )
        assert foreign.status_code == 200, foreign.text
        assert foreign.json()["workspace_id"] == WORKSPACE


@pytest.mark.parametrize("anchor", [None, "message-missing"])
def test_an_empty_conversation_can_still_be_branched(tmp_path: Path, anchor) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        if anchor is not None:
            # An empty conversation has no message to anchor to.
            assert _fork(client, main, anchor).status_code == 404
            return
        response = _fork(client, main)
        assert response.status_code == 200, response.text
        assert response.json()["snapshot"]["branch_anchor_message_id"] is None


def test_a_branch_from_an_earlier_message_does_not_inherit_a_later_assessment(
    tmp_path: Path,
) -> None:
    """A closed-book assessment the main line opened three turns after the
    anchor must not lock a side question asked from that anchor."""
    from app.core.models import TeachingDecision

    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "第一问")
        first_answer = _message_ids(client, main)[1]
        _say(client, main, "第二问")
        # The main line is now in a closed-book assessment (its latest decision).
        main_ids = _message_ids(client, main)
        runtime = _runtime(client)
        state = runtime.sessions[main]
        assert state is not None
        state.snapshot.teaching_decision = TeachingDecision(
            mode="review_reflection", closed_book_assessment=True
        )
        runtime.save_session_state(main)

        from_earlier = _fork(client, main, first_answer).json()["snapshot"]
        from_latest = _fork(client, main).json()["snapshot"]

        assert from_earlier["teaching_decision"] is None
        # The main line keeps its messages and its assessment; branching
        # touches neither.
        assert _message_ids(client, main) == main_ids
        assert _runtime(client).sessions[main].snapshot.teaching_decision is not None
        # A branch of the latest point continues the state as it stands.
        assert from_latest["teaching_decision"]["closed_book_assessment"] is True


def test_the_side_panel_branch_carries_the_model_readiness_like_a_new_conversation(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        main = _start(client)
        _say(client, main, "主线问题")
        ids = _message_ids(client, main)

        code = "135790"
        registered = client.post(
            "/browser/pair-code",
            json={"code": code, "expires_in": 600, "session_id": main, "workspace_id": WORKSPACE},
        )
        assert registered.status_code == 200, registered.text
        paired = client.post("/browser/pair", json={"code": code})
        headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

        branched = client.post(
            "/browser/chat/session/fork",
            json={"session_id": main, "anchor_message_id": ids[1]},
            headers=headers,
        ).json()
        fresh = client.post("/browser/chat/session/new", headers=headers).json()

        assert "workspace_provider" in branched
        assert branched["workspace_provider"] == fresh["workspace_provider"]

