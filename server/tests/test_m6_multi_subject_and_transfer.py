"""M6 regression tests: folderless multi-subject study projects, non-code verification persistence,
and normalized cross-project transfer isolation.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.runtime import TrainerRuntime
from app.core.models import CapabilityFlags, ProviderConfig, TrainingCardCandidateSnapshot
from app.features.workspace.provisioning import ProjectProvisioningConflictError
from app.llm.provider_service import ProviderService
from app.llm.tools import ToolContext, _handle_verify_practice_current_file
from tests.client_fixtures import build_client


def _create_client(tmp_path: Path) -> tuple[TestClient, TrainerRuntime]:
    client = build_client(tmp_path)
    app = cast(FastAPI, client.app)
    runtime = cast(TrainerRuntime, app.state.runtime)
    return client, runtime


def test_folderless_study_projects_and_code_project_run_in_parallel_with_isolation(
    tmp_path: Path,
) -> None:
    client, runtime = _create_client(tmp_path)
    trainer_root = tmp_path / "trainer-root"
    trainer_root.mkdir(parents=True, exist_ok=True)
    code_repo = tmp_path / "code-repo"
    code_repo.mkdir(parents=True, exist_ok=True)
    (code_repo / "main.py").write_text("def solve(x: int) -> int:\n    return x + 1\n", encoding="utf-8")

    classify_study = client.post(
        "/v1/workspace/action",
        json={"op": "classify", "project_kind": "study",
            "study_topic": "English Close Reading",
            "subject_family": "language_study",
            "root_path": str(trainer_root),
            "response_language": "en-US",},
    )
    assert classify_study.status_code == 200
    classify_payload = classify_study.json()
    assert classify_payload["subject_family"] == "language_study"
    assert classify_payload["folder_role"] == "learning_materials"
    assert classify_payload["project_discovery"]["trusted_boundary"] is False

    adopt_english = client.post(
        "/v1/workspace/action",
        json={"op": "study_adopt", "project_path": "study://english-reading",
            "project_name": "English Reading",
            "subject_family": "language_study",
            "root_path": str(trainer_root),},
    )
    assert adopt_english.status_code == 200
    english_data = adopt_english.json()
    assert english_data["folderless_study_project"] is True
    assert english_data["subject_family"] == "language_study"
    english_id = english_data["project_identity"]["contextId"]

    adopt_math = client.post(
        "/v1/workspace/action",
        json={"op": "study_adopt", "study_slug": "transformer-math",
            "project_name": "Transformer Math",
            "subject_family": "math_theory",
            "root_path": str(trainer_root),},
    )
    assert adopt_math.status_code == 200
    math_data = adopt_math.json()
    assert math_data["folderless_study_project"] is True
    assert math_data["subject_family"] == "math_theory"
    math_id = math_data["project_identity"]["contextId"]

    assert english_id != math_id

    code_prov = runtime.provision_project_adoption(
        workspace_id="legacy-code-ws",
        project_path=str(code_repo),
        project_name="code-repo",
        root_path=str(trainer_root),
    )
    assert code_prov.context_id not in {english_id, math_id}

    # Folderless study projects return a graceful overview without 422 missing directory
    overview = client.post("/v1/workspace/action", json={"op": "project_overview", "workspace_id": english_id})
    assert overview.status_code == 200
    assert overview.json()["folderless_study_project"] is True
    assert overview.json()["file_count"] == 0

    # Strict workspace memory isolation across parallel subjects
    runtime.memory_service.record_learning_outcome(
        workspace_id=english_id,
        concepts=["collocation-analysis"],
        outcome="concept_answered_correctly",
        verified_result="English close-reading insight verified.",
        summary="English close-reading insight verified.",
        verified_by_evaluator=True,
    )
    math_snapshot = runtime.memory_service.snapshot(math_id)
    english_snapshot = runtime.memory_service.snapshot(english_id)
    code_snapshot = runtime.memory_service.snapshot(code_prov.context_id)
    assert "English close-reading insight verified." not in " ".join(math_snapshot.recent_wins)
    assert "English close-reading insight verified." not in " ".join(code_snapshot.recent_wins)
    assert math_snapshot.active_thread is None or "English" not in (math_snapshot.active_thread.summary or "")
    assert code_snapshot.active_thread is None or "English" not in (code_snapshot.active_thread.summary or "")
    assert english_snapshot.active_thread is not None
    assert "English" in (english_snapshot.active_thread.summary or "") or any(
        "collocation-analysis" in item.lower() for item in english_snapshot.recent_wins
    )


def test_unknown_uri_schemes_and_invalid_study_uris_remain_fail_closed(tmp_path: Path) -> None:
    _client, runtime = _create_client(tmp_path)
    trainer_root = tmp_path / "trainer-root"
    trainer_root.mkdir(parents=True, exist_ok=True)
    assert runtime.project_provisioning_service is not None

    with pytest.raises(ProjectProvisioningConflictError):
        runtime.project_provisioning_service.provision(
            project_path="ftp://example.com/project",
            project_name="bad-uri",
            root_path=str(trainer_root),
        )

    with pytest.raises(ProjectProvisioningConflictError):
        runtime.project_provisioning_service.provision(
            project_path="study://../escape",
            project_name="bad-study",
            root_path=str(trainer_root),
        )


def test_non_code_pack_verification_persists_evidence_with_honest_assistance(
    tmp_path: Path,
) -> None:
    _client, runtime = _create_client(tmp_path)
    trainer_root = tmp_path / "trainer-root"
    trainer_root.mkdir(parents=True, exist_ok=True)

    math_prov = runtime.provision_project_adoption(
        workspace_id=None,
        project_path="study://transformer-math",
        project_name="Transformer Math",
        root_path=str(trainer_root),
        subject_family="math_theory",
    )
    ws_id = math_prov.context_id
    card = TrainingCardCandidateSnapshot(
        card_id="card-math-attention",
        title="Derive scaled dot-product attention variance",
        card_type="practice",
        status="active",
        review_state="saved",
        target_skill="Scaled Dot-Product Attention",
        dependency_key="scaled-dot-product-attention",
        validation_method="Verify scaling by sqrt(d_k) keeps variance invariant.",
    )
    runtime.memory_service.upsert_card(ws_id, card)
    structured = runtime.memory_service._structured_for(ws_id)
    structured._dependency_mastery["scaled-dot-product-attention"] = {
        "concept": "Scaled Dot-Product Attention",
        "mastery_stage": "understood",
    }
    runtime.memory_service._persist_structured(ws_id)
    card_id = card.card_id

    rubric_only_context = ToolContext(
        workspace_id=ws_id,
        runtime=runtime,
        extra={
            "subject_family": "math_theory",
            "deliverable_kind": "text_payload",
            "current_file": {
                "path": "notes/attention-variance.md",
                "language_id": "markdown",
                "subject_family": "math_theory",
                "deliverable_kind": "text_payload",
                "content": "We divide QK^T by sqrt(d_k) because variance grows proportionally to d_k.",
                "rubric_items": [
                    {
                        "statement": "Explains scaling by sqrt(d_k)",
                        "anchor": "sqrt(d_k)",
                        "criteria": ["sqrt(d_k)", "variance"],
                    }
                ],
                "anchor_text": "sqrt(d_k) keeps softmax gradients stable when variance grows.",
                "diagnostics": [],
            },
        },
    )
    rubric_only = asyncio.run(
        _handle_verify_practice_current_file(rubric_only_context, {"training_card_id": card_id})
    )
    assert rubric_only["passed"] is False
    assert rubric_only["status"] == "needs_review"
    assert rubric_only["practice_evidence_persisted"] is False

    # Passing deterministic hook + rubric persists evidence AND respects assistance_level
    passing_assisted_context = ToolContext(
        workspace_id=ws_id,
        runtime=runtime,
        extra={
            "subject_family": "math_theory",
            "deliverable_kind": "text_payload",
            "current_file": {
                "path": "notes/attention-variance.md",
                "language_id": "markdown",
                "subject_family": "math_theory",
                "deliverable_kind": "text_payload",
                "assistance_level": "demonstrated",
                "content": (
                    "If q and k have independent unit-variance components, the dot product q.k has mean 0 "
                    "and variance d_k. Dividing by sqrt(d_k) restores unit variance so softmax avoids saturation."
                ),
                "card_config": {
                    "verification_hooks": [
                        {
                            "name": "variance-terms",
                            "kind": "required_phrases",
                            "phrases": ["variance d_k", "sqrt(d_k)", "softmax"],
                        }
                    ]
                },
                "rubric_items": [
                    {
                        "statement": "Shows dot-product variance scales with d_k",
                        "anchor": "variance d_k",
                        "criteria": ["variance d_k", "sqrt(d_k)"],
                    }
                ],
                "anchor_text": "dot product q.k has variance d_k; dividing by sqrt(d_k) avoids softmax saturation.",
                "diagnostics": [],
            },
        },
    )
    assisted_verdict = asyncio.run(
        _handle_verify_practice_current_file(
            passing_assisted_context,
            {
                "training_card_id": card_id,
                "acceptance_criteria": ["variance d_k", "sqrt(d_k)"],
                "assistance_level": "demonstrated",
            },
        )
    )
    assert assisted_verdict["passed"] is True
    assert assisted_verdict["subject_family"] == "math_theory"
    assert assisted_verdict["practice_evidence_persisted"] is True
    assert assisted_verdict["persisted_training_evidence"] is True

    # Assisted verification must NOT advance dependency mastery to "applied"
    structured = runtime.memory_service._structured_for(ws_id)
    assert structured._dependency_mastery["scaled-dot-product-attention"]["mastery_stage"] == "understood"


def test_normalized_cross_project_transfer_requires_two_distinct_workspaces(
    tmp_path: Path,
) -> None:
    _client, runtime = _create_client(tmp_path)
    trainer_root = tmp_path / "trainer-root"
    trainer_root.mkdir(parents=True, exist_ok=True)
    code_repo = tmp_path / "service-repo"
    code_repo.mkdir(parents=True, exist_ok=True)

    proj_a = runtime.provision_project_adoption(
        workspace_id=None,
        project_path=str(code_repo),
        project_name="service-repo",
        root_path=str(trainer_root),
    )
    proj_b = runtime.provision_project_adoption(
        workspace_id=None,
        project_path="study://system-design-notes",
        project_name="System Design Notes",
        root_path=str(trainer_root),
        subject_family="research_paper",
    )

    runtime.memory_service.record_learning_outcome(
        workspace_id=proj_a.context_id,
        concepts=["Error-Handling"],
        outcome="tests_passed",
        verified_result="Handled boundary errors cleanly in service repo.",
        summary="Handled boundary errors cleanly in service repo.",
        verified_by_evaluator=True,
        assistance_level="independent",
    )
    state_a = runtime.memory_service._structured_for(proj_a.context_id)._workspace["latest_transfer_state"]
    assert state_a["state"] == "awaiting_second_scene"
    assert state_a["scene_count"] == 1

    runtime.memory_service.record_learning_outcome(
        workspace_id=proj_b.context_id,
        concepts=["error handling"],
        outcome="concept_answered_correctly",
        verified_result="Applied error-handling checklist in study analysis.",
        summary="Applied error-handling checklist in study analysis.",
        verified_by_evaluator=True,
        assistance_level="independent",
    )
    state_b = runtime.memory_service._structured_for(proj_b.context_id)._workspace["latest_transfer_state"]
    assert state_b["state"] == "transferable"
    assert state_b["scene_count"] == 2
    assert set(state_b["workspace_ids"]) == {proj_a.context_id, proj_b.context_id}


def test_thinking_enabled_provider_gets_generation_headroom_while_default_stays_normal() -> None:
    thinking_cfg = ProviderConfig(
        name="live-compat",
        baseUrl="http://example.invalid/v1",
        apiKeyRef="test",
        model="MiniMax-M2.7",
        capabilities=CapabilityFlags(thinking=True),
    )
    plain_cfg = ProviderConfig(
        name="live-compat",
        baseUrl="http://example.invalid/v1",
        apiKeyRef="test",
        model="MiniMax-M2.7",
        capabilities=CapabilityFlags(thinking=False),
    )
    assert ProviderService(config=thinking_cfg).recommended_generation_max_tokens(1024) == 8192
    assert ProviderService(config=plain_cfg).recommended_generation_max_tokens(1024) == 1024
