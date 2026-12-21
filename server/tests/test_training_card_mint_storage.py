"""A minted practice card is a card, not a ledger entry.

The card generator records ``card_candidate_created`` while it authors the
card. The card only reaches the learner if the candidate is stored afterwards.
If the store is refused — the linked source changed, the plan moved — the
learner is left with a ledger entry that claims a practice exists and a
workbench that has never heard of it.

This is the sequence a browser selection walks: capture a resource, pin its
version, and ask for a practice built from exactly that version.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.api.domains import training_activation
from app.api.domains.training import (
    CardGenerationRequest,
    eligible_resource_training_record,
    require_expected_training_resource_version,
)
from app.api.domains.training_activation import prepare_training_card_request
from tests.client_fixtures import build_client as build_trainer_client
from tests.client_fixtures import runtime_of


def build_client(tmp_path: Path) -> TestClient:
    return build_trainer_client(tmp_path)


def _indexed_resource(client: TestClient, workspace_id: str) -> str:
    upload = client.post(
        "/v1/library/resources/upload",
        json={
            "workspace_id": workspace_id,
            "kind": "text",
            "name": "Workspace scopes",
            "source": "inline://workspace-scopes.md",
            "content": "Always compare the original workspace_id to the returned workspace_id.\n",
            "content_encoding": "utf-8",
        },
    )
    assert upload.status_code == 200, upload.text
    resource_id = str(upload.json()["id"])
    indexed = client.post(
        "/v1/library/resources/action",
        json={"op": "index", "workspace_id": workspace_id,
            "resource_id": resource_id,
            "enable_network": False,},
    )
    assert indexed.status_code == 200, indexed.text
    return resource_id


def _admit_project(client: TestClient, tmp_path: Path, workspace_id: str) -> None:
    """Add the project to Trainer: cards from resources need a real project."""
    runtime = runtime_of(client)
    runtime.repository.ensure_default_local_owner()
    root_path = tmp_path / "TrainerWorkspace"
    project_path = root_path / "Projects" / "scopes"
    project_path.mkdir(parents=True, exist_ok=True)
    runtime.provision_project_adoption(
        workspace_id=workspace_id,
        root_path=str(root_path),
        project_path=str(project_path),
        project_name="scopes",
    )


def test_a_card_mint_finds_the_resource_behind_a_workspace_alias(tmp_path: Path) -> None:
    """A caller that names the workspace must find the resource it owns.

    The resource and its versions live under the workspace's project context.
    Looking them up by the raw workspace id finds nothing, and the learner is
    told the resource is gone or that the source changed — while nothing
    moved. Those two answers are lies, so they must not be the ones given.
    """
    workspace_id = "workspace-card-mint-storage"
    with build_client(tmp_path) as client:
        client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id})
        _admit_project(client, tmp_path, workspace_id)
        resource_id = _indexed_resource(client, workspace_id)
        runtime = runtime_of(client)
        context_id = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        resource = runtime.repository.get_resource(context_id, resource_id)
        assert resource is not None
        version_id = str(resource.version_id or "")
        content_hash = str(resource.content_hash or "")

        minted = client.post(
            "/v1/learning/training/cards",
            json={"op": "generate", "workspace_id": workspace_id,
                "source": "resource_knowledge",
                "card_type": "practice",
                "resource_id": resource_id,
                "expected_resource_version": {
                    "versionId": version_id,
                    "contentHash": content_hash,
                },},
        )
        detail = str(minted.json().get("detail") or "")
        assert "no longer available" not in detail, detail
        assert "linked source changed" not in detail, detail
        assert "could not find usable knowledge" not in detail, detail
        assert "还没有在这份资料里找到可用内容" not in detail, detail


def test_every_resource_lookup_resolves_the_workspace_alias(tmp_path: Path) -> None:
    """Each of the three lookups a mint makes must key on the project context id.

    The route above can only show that the learner is not told two of the three
    lies. This drives the lookups directly, so the third one is pinned as well:
    an alias lookup of the indexed fragments finds nothing and answers "Trainer
    could not find usable knowledge in this resource yet" while the resource is
    sitting in the library, fully indexed.
    """
    workspace_id = "workspace-card-mint-alias-lookups"
    with build_client(tmp_path) as client:
        client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id})
        _admit_project(client, tmp_path, workspace_id)
        resource_id = _indexed_resource(client, workspace_id)
        runtime = runtime_of(client)
        context_id = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        assert context_id != workspace_id, "the fixture must actually exercise an alias"

        resource = runtime.repository.get_resource(context_id, resource_id)
        assert resource is not None
        request = CardGenerationRequest.model_validate(
            {
                "workspace_id": workspace_id,
                "source": "resource_knowledge",
                "card_type": "practice",
                "resource_id": resource_id,
                "expectedResourceVersion": {
                    "versionId": str(resource.version_id or ""),
                    "contentHash": str(resource.content_hash or ""),
                },
            }
        )

        # The version pin must not claim the source moved.
        require_expected_training_resource_version(runtime, request)

        # The record must be eligible, which means its indexed knowledge has to
        # be found under the same key the resource row uses.
        eligible = eligible_resource_training_record(runtime, request)
        assert eligible is not None
        assert eligible.id == resource_id

        # The activation overlay resolves the record and its evidence again.
        payload = prepare_training_card_request(runtime, request)
        assert payload.resource_id == resource_id


def test_a_mint_refused_by_a_changed_source_leaves_no_ledger_claim(tmp_path: Path) -> None:
    """A refused mint must not claim that a card was created.

    The generator records the candidate before the card is stored. If the
    store is refused, that record has to go with it: a ledger entry that says
    "card candidate created" is a promise the learner will never see
    fulfilled.
    """
    workspace_id = "workspace-card-mint-refused"
    with build_client(tmp_path) as client:
        client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id})
        resource_id = _indexed_resource(client, workspace_id)
        runtime = runtime_of(client)
        version_store = runtime.resource_version_store
        assert version_store is not None
        version = version_store.current_version(workspace_id, resource_id) or {}

        refused = client.post(
            "/v1/learning/training/cards",
            json={"op": "generate", "workspace_id": workspace_id,
                "source": "resource_knowledge",
                "card_type": "practice",
                "resource_id": resource_id,
                "expected_resource_version": {
                    "versionId": str(version.get("version_id") or ""),
                    "contentHash": "sha256:not-the-current-content",
                },},
        )
        assert refused.status_code == 409, refused.text

        summary = client.get("/v1/learning/memory", params={"view": "summary", "workspace_id": workspace_id})
        candidates = summary.json().get("memory", {}).get("training_card_candidates") or []
        assert not candidates, f"a refused mint must not store a card: {candidates}"

        # The card never existed: the ledger must not claim it did.
        ledger = runtime.event_ledger
        assert ledger is not None
        created = ledger.query(event_type="card_candidate_created")
        assert not created, "a mint refused before the card existed must not be ledgered as created"


def test_a_refused_mint_leaves_a_trace_in_the_ledger(tmp_path: Path) -> None:
    """The source can move while the model writes the card.

    The generator has already recorded the candidate by then. The card is
    discarded, so the ledger has to say that the mint failed — otherwise the
    ledger claims a practice that was never stored.
    """
    workspace_id = "workspace-card-mint-refused-late"
    with build_client(tmp_path) as client:
        client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id})
        runtime = runtime_of(client)
        ledger = runtime.event_ledger
        assert ledger is not None

        request = CardGenerationRequest(
            workspace_id=workspace_id,
            source="resource_knowledge",
            card_type="practice",
            resource_id="resource-1",
        )
        training_activation.record_refused_card_generation(runtime, request)

        failures = ledger.query(event_type="card_generation_failed")
        assert failures, "a refused mint must leave a trace in the ledger"
        reasons = [str(entry.payload_ref.get("reason") or "") for entry in failures]
        assert any(reason for reason in reasons), [str(entry.payload_ref) for entry in failures]
