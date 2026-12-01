from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

from fastapi import APIRouter, HTTPException

from ...core.models import TeachingKnowledgeAsset
from ...evidence.contract import pinned_card_resource
from ...pedagogy.stage_material_state import stage_material_payload, stage_material_state
from ...training.reliability import busy_marker
from ...workspace.remote_identity import validate_remote_verification_artifact
from ..domains.session_snapshot import current_snapshot
from ..domains.state import DomainState, turn_memory_snapshot
from ..domains.workspace import current_workspace_id, trusted_write_workspace_id
from ..provider_payload import provider_api_key_from_payload, provider_config_from_payload
from ..runtime import TrainerRuntime
from .core_shared import session_messages_for_workspace, trigger_memory_distillation


def build_learning_router(runtime: TrainerRuntime, domain: DomainState) -> APIRouter:
    router = APIRouter(tags=["learning"])

    from ...api.training_skill_evidence import persist_skill_projection

    def _stage_material_payload(asset: TeachingKnowledgeAsset) -> dict[str, object]:
        return stage_material_payload(asset).model_dump(by_alias=True)

    def _resolve_stage(workspace: str, plan_id: str, stage_id: str):
        plan = runtime.repository.get_latest_plan(workspace)
        if plan is None or plan_id not in {plan.id, plan.plan_id}:
            raise HTTPException(status_code=404, detail="Plan not found for this workspace.")
        stage = next((item for item in plan.stages if item.id == stage_id), None)
        if stage is None:
            raise HTTPException(status_code=404, detail="Plan stage not found.")
        return plan, stage

    @router.get("/plan/{plan_id}/stages/{stage_id}/materials")
    def list_stage_materials(
        plan_id: str,
        stage_id: str,
        session_id: str | None = None,
        workspace_id: str | None = None,
    ) -> dict[str, object]:
        resolved_workspace_id = current_workspace_id(
            runtime, session_id=session_id, workspace_id=workspace_id
        )
        plan, _ = _resolve_stage(resolved_workspace_id, plan_id, stage_id)
        materials = stage_material_state(plan, runtime.memory_service.list_teaching_assets(
            resolved_workspace_id, scope=None, limit=10000,
        )).get(stage_id, [])
        return {
            "plan_id": plan_id,
            "stage_id": stage_id,
            "materials": [item.model_dump(by_alias=True) for item in materials],
        }

    @router.post("/plan/{plan_id}/stages/{stage_id}/material/generate")
    async def generate_stage_materials(
        plan_id: str,
        stage_id: str,
        payload: dict | None = None,
    ) -> dict[str, object]:
        payload = payload or {}
        resolved_workspace_id = trusted_write_workspace_id(
            runtime, session_id=payload.get("session_id"), workspace_id=payload.get("workspace_id")
        )
        plan, stage = _resolve_stage(resolved_workspace_id, plan_id, stage_id)
        stage_exercises = list(getattr(stage, "exercises", None) or [])
        if not stage_exercises:
            stage_exercises = [
                exercise
                for phase in (plan.phases or [])
                for exercise in (phase.exercises or [])
            ][:6]
        provider_config = provider_config_from_payload(payload)
        api_key = provider_api_key_from_payload(payload)
        provider_service = runtime.provider_service_for(provider_config, api_key)
        profile = runtime.memory_service.effective_profile(resolved_workspace_id)
        profile_summary = "; ".join(
            item
            for item in (
                getattr(profile, "long_term_goal", "") if profile else "",
                getattr(profile, "background", "") if profile else "",
            )
            if str(item or "").strip()
        )
        hints = [
            asset.title
            for asset in runtime.memory_service.list_teaching_assets(
                resolved_workspace_id, scope=None, limit=12
            )
            if asset.title
        ]
        from ...pedagogy.research_hints import collect_research_hints
        from ...pedagogy.stage_material_composer import StageMaterialComposer

        focus_area = str(payload.get("focus_area") or payload.get("focusArea") or "")
        # P1 #13 (§5): the preparation engine's background references for this
        # focus area become stage-material grounding hints. Read-only; an
        # empty result only means the research lane has nothing relevant yet.
        research_hints = collect_research_hints(
            research_service=getattr(runtime, "research_service", None),
            workspace_id=resolved_workspace_id,
            topic=stage.title,
            focus_area=focus_area,
        )
        composer = StageMaterialComposer(provider_service=provider_service)
        response_language = str(
            payload.get("response_language") or payload.get("responseLanguage") or "zh-CN"
        )
        try:
            materials = await asyncio.wait_for(composer.compose_stage_materials(
                workspace_id=resolved_workspace_id,
                plan_title=plan.title,
                stage_id=stage_id,
                stage_title=stage.title,
                stage_goal=stage.goal,
                stage_outcomes=list(stage.outcomes or []),
                stage_exercises=stage_exercises,
                focus_area=focus_area,
                profile_summary=profile_summary,
                teaching_asset_hints=hints,
                research_hints=research_hints or None,
                response_language=response_language,
            ), timeout=90)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail="Stage material generation timed out. Retry.") from exc
        # A plan can change while the model is running. Never persist against its replacement.
        _resolve_stage(resolved_workspace_id, plan_id, stage_id)
        batch = f"stage-batch:{datetime.now(UTC).isoformat()}:{uuid4().hex}"
        persisted: list[TeachingKnowledgeAsset] = []
        for asset in materials:
            asset = asset.model_copy(update={"tags": [*asset.tags, f"plan:{plan_id}", batch]})
            persisted.append(
                runtime.memory_service.record_teaching_asset(resolved_workspace_id, asset)
            )
        return {
            "plan_id": plan_id,
            "stage_id": stage_id,
            "materials": [_stage_material_payload(asset) for asset in persisted],
            "snapshot": current_snapshot(
                domain, session_id=payload.get("session_id"), workspace_id=resolved_workspace_id
            ),
        }

    @router.post("/pedagogy/explain")
    def explain_principle(payload: dict) -> dict[str, object]:
        principle = str(payload.get("principle") or "").strip()
        if not principle:
            raise HTTPException(status_code=422, detail="principle is required.")
        resolved_workspace_id = trusted_write_workspace_id(
            runtime, session_id=payload.get("session_id"), workspace_id=payload.get("workspace_id")
        )
        from ...pedagogy.stage_material_composer import compose_principle_explainer_asset

        asset = compose_principle_explainer_asset(
            workspace_id=resolved_workspace_id,
            principle=principle,
            context=str(payload.get("context") or ""),
            focus_area=str(payload.get("focus_area") or payload.get("focusArea") or ""),
            response_language=str(payload.get("response_language") or payload.get("responseLanguage") or "zh-CN"),
        )
        saved = runtime.memory_service.record_teaching_asset(resolved_workspace_id, asset)
        return {"ok": True, "asset": _stage_material_payload(saved)}

    @router.post("/training/handoff/rebind")
    def rebind_training_handoff(payload: dict) -> dict[str, object]:
        card_id = str(payload.get("card_id") or payload.get("cardId") or "").strip()
        if not card_id:
            raise HTTPException(status_code=422, detail="card_id is required.")
        resolved_workspace_id = trusted_write_workspace_id(
            runtime, session_id=payload.get("session_id"), workspace_id=payload.get("workspace_id")
        )
        try:
            result = runtime.memory_service.rebind_training_handoff(resolved_workspace_id, card_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"ok": True, **result}

    _HOST_TRUSTED_VERIFICATION_SOURCES = frozenset(
        {
            "automated_test",
            "deterministic_hook",
            "evaluator",
            "ide_current_file",
            "rubric_dual_review",
            "server_evaluator",
            "test_runner",
            "verification_service",
        }
    )

    @router.post("/training/verification/attest")
    def attest_training_verification(payload: dict) -> dict[str, object]:
        """Host test-controller attestation of a real dynamic verification run.

        The local host (VS Code test runner / task pipeline) is the designated
        verifier: it executes the learner's tests in the real workspace and
        posts the outcome here. Learner-supplied success flags stay untrusted —
        only this host channel may attest with a trusted evidence source.
        """
        card_id = str(payload.get("card_id") or payload.get("cardId") or "").strip()
        if not card_id:
            raise HTTPException(status_code=422, detail="card_id is required.")
        evidence_source = str(payload.get("evidence_source") or payload.get("evidenceSource") or "").strip()
        if evidence_source not in _HOST_TRUSTED_VERIFICATION_SOURCES:
            raise HTTPException(
                status_code=422,
                detail=f"evidence_source must be one of: {', '.join(sorted(_HOST_TRUSTED_VERIFICATION_SOURCES))}.",
            )
        tests_output = str(payload.get("tests_output") or payload.get("testsOutput") or "").strip()
        # Evidence honesty: only a JSON boolean certifies a verdict. A truthy
        # string such as "false" must never be read as a pass.
        raw_passed = payload.get("passed")
        if not isinstance(raw_passed, bool):
            raise HTTPException(
                status_code=422,
                detail={"code": "passed_must_be_boolean", "message": "passed must be a JSON boolean."},
            )
        passed = raw_passed
        # A stable per-run key lets an authorized resend replay through the
        # training-reliability ledger instead of double-recording.
        idempotency_key = str(payload.get("idempotency_key") or payload.get("idempotencyKey") or "").strip()
        resolved_workspace_id = trusted_write_workspace_id(
            runtime, session_id=payload.get("session_id"), workspace_id=payload.get("workspace_id")
        )
        verification_artifact = payload.get("verification_artifact")
        provisioning = runtime.get_project_provisioning(resolved_workspace_id)
        project_path = provisioning.project_path if provisioning is not None else runtime.resolve_workspace_path(resolved_workspace_id) or ""
        workspace = turn_memory_snapshot(runtime, resolved_workspace_id).workspace
        remote = project_path.startswith("vscode-remote://") or bool(workspace.get("remote_name"))
        if remote or verification_artifact is not None:
            try:
                if provisioning is None:
                    raise ValueError("Remote evidence requires a provisioned project context.")
                verification_artifact = validate_remote_verification_artifact(verification_artifact, provisioning.project_path)
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
        # T-0013: an attested run may only certify the card it belongs to. When
        # the card declares target files and the host bound an artifact file,
        # the artifact must be one of those targets (canonical comparison);
        # otherwise an unrelated passing test could mark this practice verified.
        attest_card = runtime.memory_service.get_card(resolved_workspace_id, card_id)
        if attest_card is None:
            raise HTTPException(
                status_code=404,
                detail={
                    "code": "training_card_not_found",
                    "message": f"Training card '{card_id}' was not found in workspace '{resolved_workspace_id}'.",
                },
            )
        if verification_artifact is not None:
            artifact_path = str(verification_artifact.get("artifact_path") or verification_artifact.get("artifact_uri") or "")
            card_targets = list(getattr(attest_card, "files_to_touch", []) or [])
            if artifact_path and card_targets:
                from urllib.parse import unquote as _unquote
                from urllib.parse import urlsplit as _urlsplit

                artifact_name = _unquote(_urlsplit(artifact_path).path).rsplit("/", 1)[-1].lower()
                target_names = {
                    str(item).replace("\\", "/").rstrip("/").rsplit("/", 1)[-1].lower()
                    for item in card_targets
                    if str(item).strip()
                }
                if target_names and artifact_name not in target_names:
                    raise HTTPException(
                        status_code=409,
                        detail={
                            "code": "artifact_not_card_target",
                            "message": "This verification ran against a file that is not a target of the current training card.",
                        },
                    )

        from ...training.assistance import (
            is_independent_mastery_eligible,
            merge_assistance_level,
            normalize_assistance_level,
        )
        from ...training.attempt_store import content_hash as _content_hash

        raw_assistance = payload.get("assistance_level") or payload.get("assistanceLevel")
        store = getattr(runtime, "attempt_store", None)
        resolved_assistance = (
            normalize_assistance_level(raw_assistance)
            if raw_assistance is not None
            else "independent"
        )
        active_attempt = (
            store.find_active_attempt(resolved_workspace_id, card_id)
            if store is not None
            else None
        )
        if active_attempt is not None:
            resolved_assistance = merge_assistance_level(
                active_attempt.get("assistance_level"), resolved_assistance
            )

        try:
            updated = runtime.memory_service.record_training_practice_evaluation_result(
                workspace_id=resolved_workspace_id,
                card_id=card_id,
                card_title=str(payload.get("card_title") or payload.get("cardTitle") or ""),
                passed=passed,
                summary=str(payload.get("summary") or tests_output or "Host test runner attestation."),
                next_step=str(payload.get("next_step") or payload.get("nextStep") or "Record a reflection, then return the card."),
                focus_area=str(payload.get("focus_area") or payload.get("focusArea") or ""),
                evidence_source=evidence_source,
                verified_by_evaluator=passed,
                idempotency_key=idempotency_key,
                verification_artifact=verification_artifact,
                assistance_level=resolved_assistance,
            )
        except ValueError as exc:
            detail_text = str(exc)
            if "not found" in detail_text.lower():
                raise HTTPException(
                    status_code=404,
                    detail={
                        "code": "training_card_not_found",
                        "message": detail_text,
                    },
                ) from exc
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "invalid_attestation_request",
                    "message": detail_text,
                },
            ) from exc

        # Another training save held this workspace's slot for the whole
        # bounded wait, so the attestation body never ran. Answer busy: a 200
        # here would tell the host the evidence was delivered when it was not.
        busy = busy_marker(updated)
        if busy is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "training_reliability_busy",
                    "message": (
                        "Another training save is still running in this workspace. "
                        "The attestation was not recorded; retry once it finishes."
                    ),
                    **busy,
                },
            )

        # Contract v3 / T-0015: both remote and local verification write the
        # SAME unified evidence through AttemptStore + skill_projection, preserving
        # canonical assistance_level so assisted passes never fake mastery.
        evidence_recorded = False
        if store is not None:
            is_remote = verification_artifact is not None
            artifact_hash = (
                str(verification_artifact.get("sha256") or "")
                if verification_artifact is not None
                else _content_hash(tests_output or str(payload.get("summary") or "") or card_id)
            )
            artifact_path = (
                str(verification_artifact.get("artifact_path") or "")
                if verification_artifact is not None
                else ""
            )
            runner_version = (
                f"companion-remote:{verification_artifact.get('companion_session_id', '')}"
                if verification_artifact is not None
                else f"host-local:{idempotency_key or evidence_source}"
            )
            attempt = active_attempt
            if attempt is None:
                attempt = store.start_attempt(
                    workspace_id=resolved_workspace_id,
                    card_id=card_id,
                    file_path=artifact_path or None,
                    file_hash=artifact_hash,
                    assistance_level=resolved_assistance,
                )
            else:
                store.update_attempt_for_workspace(
                    attempt["attempt_id"],
                    workspace_id=resolved_workspace_id,
                    file_path=artifact_path or None,
                    file_hash=artifact_hash,
                    assistance_level=resolved_assistance,
                )
            # Replay-safe: the same run (hash/idempotency + runner version)
            # records once inside AttemptStore's IMMEDIATE transaction.
            recorded = store.record_evidence(
                attempt_id=attempt["attempt_id"],
                caller_workspace_id=resolved_workspace_id,
                artifact_hash=artifact_hash,
                result="passed" if passed else "failed",
                trust_level="controlled_check",
                runner_version=runner_version,
                execution_location="remote" if is_remote else "workspace",
                skip_if=lambda items: any(
                    item.get("runner_version") == runner_version
                    and (not is_remote or item.get("artifact_hash") == artifact_hash)
                    for item in items
                ),
                **pinned_card_resource(attest_card),
            )
            if recorded is not None:
                persist_skill_projection(runtime, resolved_workspace_id, attempt["attempt_id"])
                evidence_recorded = True
        updated = {
            **updated,
            "assistance_level": resolved_assistance,
            "engineering_passed": bool(passed),
            "independent_mastery_recorded": bool(
                passed and is_independent_mastery_eligible(resolved_assistance)
            ),
        }

        runtime.goals().record_activity(
            workspace_id=resolved_workspace_id,
            kind="verification",
            summary=str(payload.get("summary") or tests_output or "Host verification attested."),
            result="passed" if passed else "failed",
            concept=str(payload.get("card_title") or card_id),
            evidence_refs=[f"training_card:{card_id}"],
            event_key=(
                f"{card_id}:{idempotency_key}"
                if idempotency_key
                else f"{card_id}:{passed}:{tests_output[:120]}"
            ),
        )
        runtime.publish_goal(resolved_workspace_id)

        if evidence_recorded:
            # The response must carry the growth state this run produced, so a
            # replay of the same attestation returns an identical workspace.
            # Only the projection key is folded in: the reliability wrapper's
            # replay contract returns the plain internal workspace dict.
            fresh = runtime.memory_service.snapshot(resolved_workspace_id).workspace
            if isinstance(fresh.get("training_skill_projection"), dict):
                updated = {
                    **updated,
                    "training_skill_projection": fresh["training_skill_projection"],
                }
        trigger_memory_distillation(
            runtime,
            messages=session_messages_for_workspace(
                runtime,
                resolved_workspace_id,
                milestone_note=str(payload.get("summary") or tests_output or "").strip(),
            ),
            workspace_id=resolved_workspace_id,
            reason="milestone:verification",
        )
        return {"ok": True, "workspace": updated}
    return router
