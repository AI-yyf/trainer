"""Session lifecycle, snapshot, checkpoints, synchronous turn, and stream control routes."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError

from ...core.models import (
    AgentCheckpointAccessRequest,
    ChatMessage,
    SessionMessageRequest,
    SessionMessageResponse,
    SessionRenameRequest,
    SessionStartRequest,
    TurnRequest,
    UserProfile,
)
from ...core.workspace_state_projector import resolve_and_apply_workspace_projection
from ...llm.provider_service import ProviderService
from ...memory.personal_memory import collect_turn_memory_updates
from ...resources.research_brief import preparation_requested
from .._helpers import localized_text
from ..domains.coach_context import with_runtime_coach_context
from ..domains.common import describe_request_attachment_delivery
from ..domains.guided_focus import repair_guided_lane_memory_snapshot_for_response
from ..domains.provider_recovery import (
    build_coaching_service,
    ensure_agent_tools_ready,
    provider_is_live_usable,
    reject_blank_coach_message,
)
from ..domains.resources import (
    apply_auto_resource_agent_evidence,
    auto_resource_lookup_tool_events,
    maybe_persist_first_look_from_path,
    should_attach_auto_resource_events,
)
from ..domains.session_snapshot import current_snapshot, hydrate_snapshot
from ..domains.session_turn import (
    apply_coach_reply_overrides_and_repairs,
    build_session_response,
    execute_turn,
    persist_and_build_coach_turn,
    prepare_request_defaults_and_profile,
    resolve_and_prepare_coach_turn,
    run_agentic_coach_attempt,
)
from ..domains.state import CoachTurnPayload, scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.stream_ops import (
    attach_operation_reliability,
    build_conversation_history,
    coach_turn_mapping,
    extract_coach_turn_payload,
    json_object_payload,
    reliability_outcome_from_payload,
    resolve_stream_id,
    turn_request_from_stream_payload,
)
from ..domains.training import (
    effective_response_language,
    persist_requested_response_language,
)
from ..domains.turn_metadata import (
    apply_guided_training_visible_fallback,
    build_user_message_metadata,
)
from ..domains.workspace import (
    adopt_workspace_learning_project_folder,
    apply_host_workspace_trust_attestation,
    current_workspace_id,
    force_new_session_requested,
    fork_session,
    message_confirms_learning_project_folder,
    message_rejects_learning_project_folder,
    normalize_trainer_root_path,
    read_agent_checkpoint_or_raise,
    resolve_session_history_state,
    summarize_session_list_payload,
    summarize_session_state,
    validate_project_provisioning_or_repair,
    workspace_learning_project_prompt_needed,
    workspace_learning_project_prompt_text,
    workspace_learning_project_state,
)
from ..router_support import (
    _attach_requested_workspace_files,
    _normalize_resource_turn_request,
    _resolve_agent_loop_enabled,
    _workspace_snapshot_from_payload,
)
from ..routes.resources import PrepareResearchTurn
from ..runtime import SessionState, TrainerRuntime
from ..turn_runtime import TurnRuntime
from .core_shared import (
    finish_research_preparation,
    observe_goal_for_request,
    overlay_completed_session_or_turn_response,
    trigger_memory_distillation,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

SessionMessageHandler = Callable[[dict[str, Any]], Awaitable[object]]


def _make_owner_task_cleanup(
    core: CoreRouteDeps,
    *,
    owner_future: asyncio.Future[dict[str, object]] | None,
    request_key: tuple[str, str, str],
    missing_payload_message: str,
) -> Callable[[asyncio.Task[Any]], None]:
    def _cleanup(task: asyncio.Task[Any]) -> None:
        if owner_future is None or owner_future.done():
            return
        with core.domain.completed_session_requests_guard:
            core.domain.inflight_session_requests.pop(request_key, None)
            cached = core.domain.completed_session_requests.get(request_key)
        if cached is not None:
            owner_future.set_result(cached)
            return
        if task.cancelled():
            owner_future.set_exception(asyncio.CancelledError())
            return
        try:
            exc = task.exception()
        except asyncio.CancelledError as cancelled:
            owner_future.set_exception(cancelled)
            return
        if exc is not None:
            owner_future.set_exception(exc)
            return
        owner_future.set_exception(RuntimeError(missing_payload_message))

    return _cleanup


def _maybe_seed_learning_project_prompt(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    workspace_path: object,
    response_language: str | None,
) -> ChatMessage | None:
    # Never greet a brand-new user with "Reply use this folder" while no model
    # provider is configured and the chat composer is locked.
    if runtime.provider_config is None and runtime.workspace_provider_service(workspace_id) is None:
        return None
    if not workspace_learning_project_prompt_needed(runtime, workspace_id):
        return None
    runtime.memory_service.update_workspace_state(
        workspace_id,
        learning_project_prompt_status="pending",
        learning_project_source_path=str(workspace_path or ""),
    )
    return ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="assistant",
        content=workspace_learning_project_prompt_text(
            workspace_path=str(workspace_path or ""),
            response_language=response_language,
        ),
        timestamp=datetime.now(UTC),
    )


def _restore_requested_session(
    runtime: TrainerRuntime,
    workspace_id: str,
    requested_session_id: str,
) -> SessionState | None:
    """Restore the session the caller named; an unnamed start resumes the latest.

    The browser history depends on this: it asks for one session and must not
    be handed another one.
    """
    if requested_session_id:
        restored = runtime.restore_session_for_workspace(workspace_id, requested_session_id)
        if restored is not None:
            return restored
    return runtime.restore_latest_session_for_workspace(workspace_id)


def _handle_intake_profile_session_start(
    runtime: TrainerRuntime,
    *,
    payload: dict[str, Any],
    requested_response_language: str | None,
) -> dict[str, object]:
    workspace_context = payload.get("workspace_context", {})
    workspace_id = current_workspace_id(
        runtime,
        workspace_id=str(workspace_context.get("workspace_id") or "workspace-default"),
    )
    workspace_name = workspace_context.get("name", "Trainer")
    workspace_path = workspace_context.get("root_path") or workspace_context.get("workspace_path")
    remote_name = str(
        workspace_context.get("remote_name")
        or workspace_context.get("remoteName")
        or payload.get("remote_name")
        or payload.get("remoteName")
        or ""
    ).strip()
    project_provisioning = validate_project_provisioning_or_repair(
        runtime,
        workspace_id,
        requested_response_language,
    )
    profile_payload = payload.get("user_profile", {})
    profile = UserProfile(
        long_term_goals=profile_payload.get("long_term_goals", []),
        weekly_hours=profile_payload.get("weekly_hours", 4),
        teaching_style=profile_payload.get("teaching_style", "auto"),
        answer_policy="direct" if profile_payload.get("allow_direct_answers") else "auto",
        preferred_libraries=profile_payload.get("focus_libraries", []),
    )
    runtime.memory_service.record_profile(workspace_id, profile)
    if workspace_path is None and project_provisioning is not None:
        workspace_path = project_provisioning.project_path
    runtime.register_workspace_path(workspace_id, workspace_path)
    runtime.memory_service.update_workspace_state(
        workspace_id,
        remote_name=remote_name,
        is_remote_workspace=bool(remote_name),
        workspace_trusted=bool(
            workspace_context.get("workspace_trusted")
            if "workspace_trusted" in workspace_context
            else workspace_context.get("trusted")
            if "trusted" in workspace_context
            else payload.get("workspace_trusted", payload.get("trusted", False))
        ),
    )
    persist_requested_response_language(runtime, workspace_id, requested_response_language)
    start_response_language = effective_response_language(
        runtime,
        workspace_id,
        requested_response_language,
        str(payload.get("initial_message") or "").strip() or None,
    )
    state = runtime.start_session(workspace_id, workspace_name)
    if workspace_path:
        maybe_persist_first_look_from_path(
            runtime,
            workspace_id,
            str(workspace_path),
            response_language=start_response_language,
            workspace_file_snapshot=_workspace_snapshot_from_payload(payload),
            remote_name=str(remote_name or "").strip() or None,
        )
    user_message = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="user",
        content=payload.get("initial_message", "Let's begin."),
        timestamp=datetime.now(UTC),
    )
    assistant_message = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="assistant",
        content=(
            "We have a starting profile. Next, we should lock the target outcome, "
            "decide the answer policy, and pick the first narrow exercise."
        ),
        timestamp=datetime.now(UTC),
    )
    seeded_messages = [user_message, assistant_message]
    prompt_msg = _maybe_seed_learning_project_prompt(
        runtime,
        workspace_id=workspace_id,
        workspace_path=workspace_path,
        response_language=start_response_language,
    )
    if prompt_msg is not None:
        seeded_messages.append(prompt_msg)
    state.snapshot.messages.extend(seeded_messages)
    return {
        "session_id": state.session_id,
        "stage": "intake",
        "summary": f"Learning session for {workspace_name}; goals: {', '.join(profile.long_term_goals)}.",
        "messages": [message.model_dump() for message in seeded_messages],
    }


def _maybe_handle_pending_learning_project_prompt(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    state: SessionState,
    request: SessionMessageRequest,
    profile: UserProfile | None,
    attachment_delivery: dict[str, object] | None,
) -> dict[str, object] | None:
    learning_project_state = workspace_learning_project_state(runtime, state.workspace_id)
    if learning_project_state.get("prompt_status") != "pending":
        return None
    handled_reply: str | None = None
    if message_confirms_learning_project_folder(request.message):
        _linked_root, handled_reply = adopt_workspace_learning_project_folder(
            runtime,
            workspace_id=state.workspace_id,
            workspace_name=state.workspace_name,
            response_language=request.response_language,
        )
    elif message_rejects_learning_project_folder(request.message):
        runtime.memory_service.update_workspace_state(
            state.workspace_id,
            learning_project_prompt_status="dismissed",
        )
        handled_reply = localized_text(
            "Okay. Trainer will keep the current sandbox arrangement for now and will not create a learning project folder yet.",
            "好。Trainer 先保留当前的 sandbox 方式，暂时不创建学习项目文件夹。",
            request.response_language,
        )
    if not handled_reply:
        return None
    state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id, refresh=True)
    state.snapshot.profile = profile
    hydrate_snapshot(
        core.domain,
        state.snapshot,
        response_language=request.response_language,
        answer_mode=request.answer_mode or (profile.answer_policy if profile else None),
        scenario="general",
        learner_signal="steady",
        message=request.message,
        active_view=request.active_view,
    )
    response = build_session_response(
        core.domain,
        state=state,
        request=request,
        reply_content=handled_reply,
        artifacts={},
        suggested_actions=[],
        scenario="general",
        learner_signal="steady",
        coach_turn_data=None,
        agent_meta=None,
        attachment_delivery=attachment_delivery,
    )
    runtime.save_session_state(state.session_id)
    return json_object_payload(response)


async def _generate_session_assistant_reply(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    payload: dict[str, Any],
    request: SessionMessageRequest,
    workspace_id: str,
    state: SessionState,
    profile: UserProfile | None,
    coaching_service: ProviderService,
    coach_turn: CoachTurnPayload,
    scenario: str,
    use_agent_loop: bool,
    guided_training_prefers_local_reply: bool,
    guided_training_local_reply: dict[str, str] | None,
    attachments_payload: list[dict[str, Any]],
) -> tuple[str, CoachTurnPayload, str, dict[str, Any]]:
    agent_meta: dict[str, Any] = {}

    if guided_training_local_reply is not None:
        assistant_content, updated_coach_turn, agent_meta = apply_guided_training_visible_fallback(
            coach_turn=coach_turn_mapping(coach_turn),
            fallback=guided_training_local_reply,
        )
        coach_turn = extract_coach_turn_payload(updated_coach_turn)
        return assistant_content, coach_turn, scenario, dict(agent_meta)

    if use_agent_loop and not guided_training_prefers_local_reply:
        assistant_content, coach_turn, agent_meta, agent_outcome = await run_agentic_coach_attempt(
            core.domain,
            state=state,
            coaching_service=coaching_service,
            request=request,
            payload=payload,
            profile=profile,
            coach_turn=coach_turn,
            workspace_id=workspace_id,
            attachments_payload=attachments_payload,
        )
        TurnRuntime(runtime, core).record_turn_cost(
            workspace_id=workspace_id,
            session_id=state.session_id,
            outcome=agent_outcome,
            model=getattr(coaching_service._config, "model", None)
            if coaching_service._config
            else None,
        )
        return assistant_content, coach_turn, scenario, agent_meta

    assistant_content = await coaching_service.coaching_reply(
        profile,
        request.message,
        request.current_file.model_dump() if request.current_file else None,
        response_language=request.response_language,
        answer_mode=request.answer_mode,
        coach_context=with_runtime_coach_context(
            runtime,
            coach_turn["coach_context"],
            workspace_id=workspace_id,
            session_id=state.session_id,
        ),
        history=build_conversation_history(
            state.snapshot.messages,
            active_view=request.active_view,
            drop_latest_user=True,
        ),
    )
    if coaching_service.peek_last_reply_failure() is None:
        TurnRuntime(runtime, core).record_turn_cost(
            workspace_id=workspace_id,
            session_id=state.session_id,
            stop_reason="completed",
            prompt_text=request.message,
            reply_text=assistant_content,
            model=getattr(coaching_service._config, "model", None)
            if coaching_service._config
            else None,
        )
    return assistant_content, coach_turn, scenario, agent_meta


async def _run_session_message_locked(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    payload: dict[str, Any],
    request: SessionMessageRequest,
    workspace_id: str,
    state: SessionState,
    finish_session_response: Callable[[dict[str, object]], dict[str, object]],
) -> object:
    with scoped_turn_memory_cache(), collect_turn_memory_updates():
        return await _run_session_message_scoped(
            runtime,
            core,
            payload=payload,
            request=request,
            workspace_id=workspace_id,
            state=state,
            finish_session_response=finish_session_response,
        )


async def _run_session_message_scoped(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    payload: dict[str, Any],
    request: SessionMessageRequest,
    workspace_id: str,
    state: SessionState,
    finish_session_response: Callable[[dict[str, object]], dict[str, object]],
) -> object:
    request, profile, raw_requested_answer_mode, saved_answer_mode = (
        prepare_request_defaults_and_profile(
            runtime, request, payload, workspace_id=state.workspace_id
        )
    )

    turn_rt = TurnRuntime(runtime, core)
    coaching_service = turn_rt.resolve_coaching_service(
        payload,
        workspace_id=state.workspace_id,
        request=request,
        prefer_session_provider=True,
        ensure_ready=True,
    )
    provider_live_usable = provider_is_live_usable(runtime, coaching_service, payload)
    if not provider_live_usable:
        turn_request = turn_request_from_stream_payload(payload, intent="coach")
        response, artifacts, _ = await execute_turn(
            core.domain,
            turn_request,
            payload,
            stream=False,
        )
        response_payload = json_object_payload(response)
        if artifacts:
            response_payload["artifacts"] = artifacts
        return finish_session_response(
            attach_operation_reliability(
                response_payload,
                phase="acked",
                outcome="failure",
                request_id=str(request.request_id or "").strip() or None,
            )
        )

    ensure_agent_tools_ready(runtime, request, coaching_service)
    use_agent_loop = _resolve_agent_loop_enabled(
        request, coaching_service, payload=payload, state=state
    )
    attachments_payload = [a.model_dump() for a in request.attachments]
    attachment_delivery = describe_request_attachment_delivery(
        request,
        coaching_service,
        use_agent_loop=use_agent_loop,
    )

    user_message = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="user",
        content=request.message,
        timestamp=datetime.now(UTC),
        metadata=build_user_message_metadata(request, profile, attachment_delivery),
    )
    state.snapshot.messages.append(user_message)
    state.snapshot.profile = profile
    runtime.memory_service.record_session_message(
        state.session_id,
        f"user: {request.message}",
        workspace_id=state.workspace_id,
    )
    state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id)

    prompt_response = _maybe_handle_pending_learning_project_prompt(
        runtime,
        core,
        state=state,
        request=request,
        profile=profile,
        attachment_delivery=attachment_delivery,
    )
    if prompt_response is not None:
        return finish_session_response(prompt_response)

    def _resolve_session_coach_turn_sync() -> tuple[
        CoachTurnPayload,
        str,
        list[dict[str, object]],
        bool,
        dict[str, str] | None,
    ]:
        resolved_turn, resolved_scenario, prefers_local, local_reply = (
            resolve_and_prepare_coach_turn(
                core.domain,
                state=state,
                profile=profile,
                request=request,
                coaching_service=coaching_service,
                raw_requested_answer_mode=raw_requested_answer_mode,
                saved_answer_mode=saved_answer_mode,
            )
        )
        res_events = auto_resource_lookup_tool_events(
            dict(resolved_turn["coach_context"]),
            request.message,
        )
        return resolved_turn, resolved_scenario, res_events, prefers_local, local_reply

    (
        coach_turn,
        scenario,
        auto_resource_events,
        guided_training_prefers_local_reply,
        guided_training_local_reply,
    ) = await asyncio.to_thread(_resolve_session_coach_turn_sync)

    (
        assistant_content,
        coach_turn,
        scenario,
        agent_meta,
    ) = await _generate_session_assistant_reply(
        runtime,
        core,
        payload=payload,
        request=request,
        workspace_id=workspace_id,
        state=state,
        profile=profile,
        coaching_service=coaching_service,
        coach_turn=coach_turn,
        scenario=scenario,
        use_agent_loop=use_agent_loop,
        guided_training_prefers_local_reply=guided_training_prefers_local_reply,
        guided_training_local_reply=guided_training_local_reply,
        attachments_payload=attachments_payload,
    )

    (
        assistant_content,
        coach_turn,
        agent_meta,
        provider_failure_detected,
    ) = apply_coach_reply_overrides_and_repairs(
        core.domain,
        state=state,
        coaching_service=coaching_service,
        request=request,
        profile=profile,
        coach_turn=coach_turn,
        assistant_content=assistant_content,
        agent_meta=agent_meta,
        scenario=scenario,
        raw_requested_answer_mode=raw_requested_answer_mode,
        saved_answer_mode=saved_answer_mode,
    )

    if should_attach_auto_resource_events(agent_meta):
        agent_meta = dict(
            apply_auto_resource_agent_evidence(agent_meta, auto_resource_events) or agent_meta
        )
    if not use_agent_loop and agent_meta:
        agent_meta["agentic"] = False

    built = await persist_and_build_coach_turn(
        core.domain,
        state=state,
        request=request,
        profile=profile,
        coaching_service=coaching_service,
        coach_turn_payload=coach_turn_mapping(coach_turn),
        assistant_content=assistant_content,
        agent_meta=agent_meta,
        scenario=str(coach_turn["scenario"]),
        learner_signal=str(coach_turn["learner_signal"]),
        artifacts=dict(coach_turn["artifacts"]),
        suggested_actions=list(coach_turn["suggested_actions"]),
        raw_requested_answer_mode=raw_requested_answer_mode,
        saved_answer_mode=saved_answer_mode,
        provider_failure_detected=provider_failure_detected,
        provider_live_usable=provider_live_usable,
        attachment_delivery=attachment_delivery,
        response_snapshot=state.snapshot,
    )
    await asyncio.to_thread(runtime.save_session_state, state.session_id)
    response_payload = json_object_payload(built)
    if isinstance(built.agent_meta, dict) and built.agent_meta:
        response_payload.setdefault("agent_meta", built.agent_meta)
    return finish_session_response(response_payload)


def _register_snapshot_and_session_lifecycle_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> SessionMessageHandler:
    """Register snapshot, health, and session lifecycle routes."""

    @router.get("/snapshot")
    def get_snapshot(
        session_id: str | None = None,
        workspace_id: str | None = None,
        since_revision: int = -1,
        fields: str | None = None,
    ) -> dict[str, object]:
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=session_id,
            workspace_id=workspace_id,
        )
        revision = runtime.snapshot_revision(resolved_workspace_id)
        if since_revision == revision and fields != "full":
            return {"snapshot_revision": revision, "unchanged": True}
        snapshot = current_snapshot(
            core.domain, session_id=session_id, workspace_id=resolved_workspace_id
        )
        snapshot.snapshot_revision = max(revision, snapshot.snapshot_revision)
        snapshot_dict = snapshot.model_dump(mode="json", by_alias=False)
        response: dict[str, object] = {
            "snapshot_revision": snapshot.snapshot_revision,
            "unchanged": False,
            "snapshot": snapshot_dict,
        }
        projection_dict = resolve_and_apply_workspace_projection(
            runtime.event_ledger,
            resolved_workspace_id,
            snapshot_dict,
        )
        if projection_dict is not None:
            response["workspace_projection"] = projection_dict
        return response

    @router.get("/health")
    def health(request: Request) -> dict[str, object]:
        database_path = str(runtime.repository.database_path)
        provider_config = runtime.provider_service._config  # noqa: SLF001
        provider_name = provider_config.name if provider_config else None
        provider_model = provider_config.model if provider_config else None
        provider_base_url = provider_config.base_url if provider_config else None
        return {
            "status": "ok",
            "initialized": True,
            "database_path": database_path,
            "provider": {
                "configured": provider_config is not None,
                "name": provider_name,
                "model": provider_model,
                "base_url": provider_base_url,
                "has_api_key": runtime.provider_service.has_api_key,
            },
            "research": {
                "provider_attached": True,
            },
            "resource_fetch": {
                "network_enabled": bool(
                    getattr(runtime.resource_service, "enable_network_fetch", False)
                ),
            },
        }

    def _session_start_scoped(payload: dict) -> object:
        requested_response_language = (
            str(payload.get("response_language") or payload.get("responseLanguage") or "").strip()
            or None
        )
        if "user_profile" in payload:
            return _handle_intake_profile_session_start(
                runtime,
                payload=payload,
                requested_response_language=requested_response_language,
            )

        try:
            request = SessionStartRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=422,
                detail=exc.errors(include_context=False),
            ) from exc
        workspace_id = current_workspace_id(runtime, workspace_id=request.workspace_id)
        project_provisioning = validate_project_provisioning_or_repair(
            runtime,
            workspace_id,
            requested_response_language,
        )
        workspace_path = request.workspace_path
        if request.root_path:
            normalized_root_path = normalize_trainer_root_path(request.root_path)
            root = runtime.repository.get_trainer_root(request.root_id) if request.root_id else None
            if root is None:
                root = runtime.repository.get_trainer_root_by_path(normalized_root_path)
            if root is None or root.root_path != normalized_root_path:
                raise HTTPException(
                    status_code=409,
                    detail="The selected Trainer workspace root is not registered.",
                )
            if project_provisioning is not None and project_provisioning.root_id != root.root_id:
                raise HTTPException(
                    status_code=409,
                    detail="The session project does not belong to the selected Trainer root.",
                )
        if workspace_path is None and project_provisioning is not None:
            workspace_path = project_provisioning.project_path
        if request.profile:
            runtime.memory_service.record_profile(workspace_id, request.profile)
        if workspace_path is not None:
            runtime.register_workspace_path(workspace_id, workspace_path)
        if "remote_name" in payload or "remoteName" in payload:
            remote_name = str(request.remote_name or "").strip()
            trusted_patch: dict[str, object] = {
                "remote_name": remote_name,
                "is_remote_workspace": bool(remote_name),
            }
            if (
                "workspace_trusted" in payload
                or "trusted" in payload
                or "workspaceTrusted" in payload
            ):
                trusted_patch["workspace_trusted"] = bool(
                    payload.get(
                        "workspace_trusted",
                        payload.get("workspaceTrusted", payload.get("trusted", False)),
                    )
                )
            runtime.memory_service.update_workspace_state(workspace_id, **trusted_patch)
        elif "workspace_trusted" in payload or "trusted" in payload or "workspaceTrusted" in payload:
            runtime.memory_service.update_workspace_state(
                workspace_id,
                workspace_trusted=bool(
                    payload.get(
                        "workspace_trusted",
                        payload.get("workspaceTrusted", payload.get("trusted", False)),
                    )
                ),
            )
        persist_requested_response_language(runtime, workspace_id, requested_response_language)
        start_response_language = effective_response_language(
            runtime,
            workspace_id,
            requested_response_language,
            None,
        )

        initial_message = str(payload.get("initial_message") or "").strip()
        can_resume = (
            request.profile is None
            and not initial_message
            and not force_new_session_requested(payload)
        )
        if can_resume:
            restored = _restore_requested_session(
                runtime, workspace_id, str(request.session_id or "").strip()
            )
            if restored is not None:
                restored.workspace_name = request.workspace_name
                restored.snapshot.context_id = workspace_id
                restored.snapshot.profile = runtime.memory_service.effective_profile(workspace_id)
                restored.snapshot.memory = turn_memory_snapshot(runtime, workspace_id, refresh=True)
                restored_workspace_memory = (
                    restored.snapshot.memory.workspace
                    if isinstance(restored.snapshot.memory.workspace, dict)
                    else {}
                )
                saved_response_language = (
                    str(restored_workspace_memory.get("response_language") or "").strip()
                    or start_response_language
                    or None
                )
                saved_answer_mode = (
                    str(restored_workspace_memory.get("answer_mode") or "").strip()
                    or (
                        restored.snapshot.profile.answer_policy
                        if restored.snapshot.profile
                        else None
                    )
                )
                hydrate_snapshot(
                    core.domain,
                    restored.snapshot,
                    response_language=saved_response_language,
                    answer_mode=saved_answer_mode,
                    preserve_session_history=True,
                )
                runtime.save_session_state(restored.session_id)
                snapshot_payload = restored.snapshot.model_dump(by_alias=True)
                snapshot_payload["session_id"] = restored.session_id
                if runtime.event_ledger is not None:
                    projection_dict = runtime.event_ledger.project_workspace_state(workspace_id).to_dict()
                    snapshot_payload["workspaceProjection"] = projection_dict
                    snapshot_payload["workspace_projection"] = projection_dict
                return snapshot_payload

        for previous_session in reversed(list(runtime.sessions.values())):
            if (
                previous_session.workspace_id == workspace_id
                and len(previous_session.snapshot.messages) >= 2
            ):
                trigger_memory_distillation(
                    runtime,
                    messages=list(previous_session.snapshot.messages),
                    workspace_id=workspace_id,
                    session_id=previous_session.session_id,
                    reason="session_wrap_up",
                )
                break
        state = runtime.start_session(workspace_id, request.workspace_name)
        if workspace_path:
            maybe_persist_first_look_from_path(
                runtime,
                workspace_id,
                workspace_path,
                response_language=start_response_language,
                workspace_file_snapshot=_workspace_snapshot_from_payload(payload),
                remote_name=str(request.remote_name or "").strip() or None,
            )
        prompt_msg = _maybe_seed_learning_project_prompt(
            runtime,
            workspace_id=workspace_id,
            workspace_path=workspace_path,
            response_language=start_response_language,
        )
        if prompt_msg is not None:
            state.snapshot.messages.append(prompt_msg)
        state.snapshot.profile = runtime.memory_service.effective_profile(workspace_id)
        state.snapshot.memory = turn_memory_snapshot(runtime, workspace_id, refresh=True)
        hydrate_snapshot(
            core.domain,
            state.snapshot,
            response_language=None,
            answer_mode=state.snapshot.profile.answer_policy if state.snapshot.profile else None,
        )
        runtime.save_session_state(state.session_id)
        snapshot_payload = state.snapshot.model_dump(by_alias=True)
        snapshot_payload["session_id"] = state.session_id
        if runtime.event_ledger is not None:
            projection_dict = runtime.event_ledger.project_workspace_state(workspace_id).to_dict()
            snapshot_payload["workspaceProjection"] = projection_dict
            snapshot_payload["workspace_projection"] = projection_dict
        return snapshot_payload

    @router.post("/session/start", response_model=None)
    def session_start(payload: dict) -> object:
        with scoped_turn_memory_cache():
            return _session_start_scoped(payload)

    @router.post("/session/message", response_model=None)
    async def session_message(payload: dict) -> object:
        request = SessionMessageRequest.model_validate(payload)
        workspace_id = current_workspace_id(
            runtime,
            session_id=request.session_id,
            workspace_id=request.workspace_id,
        )
        apply_host_workspace_trust_attestation(runtime, workspace_id, payload)
        observe_goal_for_request(runtime, request, workspace_id)
        request_id = str(request.request_id or "").strip()
        skip_singleflight_claim = bool(payload.get("_skip_singleflight_claim"))
        request_key = (workspace_id, str(request.session_id or "").strip(), request_id)
        turn_rt = TurnRuntime(runtime, core)

        def _finish_session_response(payload_map: dict[str, object]) -> dict[str, object]:
            return turn_rt.publish_singleflight(
                request_key,
                payload_map,
                workspace_id=workspace_id,
                session_id=str(request.session_id or ""),
                request_id=request_id,
                message=request.message,
                skip_publish=skip_singleflight_claim,
                attach_files=True,
            )

        if request_id and not skip_singleflight_claim:
            kind, cached_response, shared_future = turn_rt.claim_singleflight(request_key)
            if kind == "wait":
                assert shared_future is not None
                shared_payload = await shared_future
                return overlay_completed_session_or_turn_response(
                    runtime,
                    core,
                    workspace_id=workspace_id,
                    session_id=request.session_id,
                    message=request.message,
                    request_key=request_key,
                    cached_response=shared_payload,
                )
            if kind == "cached":
                assert cached_response is not None
                return overlay_completed_session_or_turn_response(
                    runtime,
                    core,
                    workspace_id=workspace_id,
                    session_id=request.session_id,
                    message=request.message,
                    request_key=request_key,
                    cached_response=cached_response,
                )
            current_task = asyncio.current_task()
            if current_task is not None:
                current_task.add_done_callback(
                    _make_owner_task_cleanup(
                        core,
                        owner_future=shared_future,
                        request_key=request_key,
                        missing_payload_message="session request completed without publishing a payload",
                    )
                )

        state = await asyncio.to_thread(
            runtime.ensure_session,
            request.session_id,
            workspace_id=workspace_id,
        )
        async with runtime.acquire_session_lock(state.session_id):
            return await _run_session_message_locked(
                runtime,
                core,
                payload=payload,
                request=request,
                workspace_id=workspace_id,
                state=state,
                finish_session_response=_finish_session_response,
            )

    @router.get("/session/history", response_model=None)
    def session_history(
        session_id: str | None = None,
        workspace_id: str | None = None,
        limit: int = 12,
    ) -> list[dict[str, object]]:
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=session_id,
            workspace_id=workspace_id,
        )
        _, state = resolve_session_history_state(
            runtime,
            session_id=session_id,
            workspace_id=resolved_workspace_id,
        )
        if state is None:
            return []

        snapshot = getattr(state, "snapshot", None)
        messages = list(getattr(snapshot, "messages", []) or [])
        message_count = len(messages)
        latest_user_message = next(
            (
                message
                for message in reversed(messages)
                if getattr(message, "role", "") == "user"
                and str(getattr(message, "content", "") or "").strip()
            ),
            None,
        )
        latest_assistant_message = next(
            (
                message
                for message in reversed(messages)
                if getattr(message, "role", "") == "assistant"
                and str(getattr(message, "content", "") or "").strip()
            ),
            None,
        )
        session_memory = turn_memory_snapshot(runtime, resolved_workspace_id)
        workspace_memory = (
            session_memory.workspace if isinstance(session_memory.workspace, dict) else {}
        )
        rolling_summary = str(
            workspace_memory.get("recent_summary") or session_memory.recent_summary or ""
        ).strip()
        summary = summarize_session_state(runtime, state) or rolling_summary
        if not summary:
            summary = (
                rolling_summary
                or str(getattr(latest_assistant_message, "content", "") or "").strip()
            )
        updated_at: str | None = None
        if messages:
            last_message = messages[-1]
            updated_at = str(getattr(last_message, "created_at", "") or "").strip()
            if not updated_at:
                timestamp = getattr(last_message, "timestamp", None)
                timestamp_isoformat = getattr(timestamp, "isoformat", None)
                if callable(timestamp_isoformat):
                    updated_at = str(timestamp_isoformat())
                elif timestamp is not None:
                    updated_at = str(timestamp)
        history_item: dict[str, object] = {
            "session_id": getattr(state, "session_id", session_id or ""),
            "workspace_id": getattr(state, "workspace_id", resolved_workspace_id),
            "workspace_name": getattr(state, "workspace_name", "") or "",
            "title": str(getattr(state, "title", "") or "").strip() or summary,
            "summary": summary,
            "message_count": message_count,
            "updated_at": updated_at,
        }
        if latest_user_message is not None:
            history_item["latest_user_message"] = str(
                getattr(latest_user_message, "content", "") or ""
            ).strip()
        if latest_assistant_message is not None:
            history_item["latest_assistant_message"] = str(
                getattr(latest_assistant_message, "content", "") or ""
            ).strip()
        return [history_item][: max(1, min(limit, 50))]

    @router.get("/session/list", response_model=None)
    def session_list(
        workspace_id: str,
        session_id: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, object]]:
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=session_id,
            workspace_id=workspace_id,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        payloads = runtime.repository.list_sessions_for_workspace(
            resolved_workspace_id,
            limit=max(1, min(limit, 100)),
        )
        items: list[dict[str, object]] = []
        active_session_id = str(session_id or "").strip() or getattr(
            runtime.latest_session(),
            "session_id",
            None,
        )
        for payload in payloads:
            item = summarize_session_list_payload(payload)
            if item is None:
                continue
            item["is_active"] = bool(
                active_session_id and item.get("session_id") == active_session_id
            )
            items.append(item)
        return items

    @router.post("/session/activate", response_model=None)
    def session_activate(payload: dict) -> dict[str, object]:
        requested_session_id = str(
            payload.get("session_id") or payload.get("sessionId") or ""
        ).strip()
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=requested_session_id,
            workspace_id=str(
                payload.get("workspace_id") or payload.get("workspaceId") or ""
            ).strip()
            or None,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        resolved_session_id, state = resolve_session_history_state(
            runtime,
            session_id=requested_session_id,
            workspace_id=resolved_workspace_id,
        )
        if state is None or not resolved_session_id:
            raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
        if requested_session_id and resolved_session_id != requested_session_id:
            raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
        snapshot = current_snapshot(
            core.domain,
            session_id=resolved_session_id,
            workspace_id=resolved_workspace_id,
        )
        snapshot_dict = snapshot.model_dump(mode="json")
        projection_dict = resolve_and_apply_workspace_projection(
            runtime.event_ledger,
            resolved_workspace_id,
            snapshot_dict,
        )
        return {
            "session_id": resolved_session_id,
            "workspace_id": resolved_workspace_id,
            "snapshot": snapshot_dict,
            **({"workspace_projection": projection_dict} if projection_dict is not None else {}),
        }

    return session_message


def _register_session_management_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
) -> None:
    """Register session rename (PATCH) and delete (DELETE) endpoints."""

    def _workspace_session_list_items(
        workspace_id: str,
        *,
        active_session_id: str | None = None,
        limit: int = 30,
    ) -> list[dict[str, object]]:
        canonical_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        payloads = runtime.repository.list_sessions_for_workspace(
            canonical_ws,
            limit=max(1, min(limit, 100)),
        )
        items: list[dict[str, object]] = []
        for entry in payloads:
            summarized = summarize_session_list_payload(entry)
            if summarized is None:
                continue
            summarized["is_active"] = bool(
                active_session_id and summarized.get("session_id") == active_session_id
            )
            items.append(summarized)
        return items

    @router.patch("/session/{session_id}", response_model=None)
    async def rename_session(
        session_id: str,
        body: SessionRenameRequest,
        workspace_id: str | None = None,
    ) -> dict[str, object]:
        cleaned_session_id = str(session_id or "").strip()
        resolved_ws = str(body.workspace_id or workspace_id or "").strip() or None
        async with runtime.acquire_session_lock(cleaned_session_id):
            try:
                state = await asyncio.to_thread(
                    runtime.rename_session,
                    cleaned_session_id,
                    workspace_id=resolved_ws,
                    title=body.title,
                    summary=body.summary,
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            if state is None:
                raise HTTPException(
                    status_code=404, detail="Session was not found for this workspace."
                )
            sessions = await asyncio.to_thread(
                _workspace_session_list_items,
                state.workspace_id,
                active_session_id=state.session_id,
            )
            session_item = next(
                (item for item in sessions if item.get("session_id") == state.session_id),
                {
                    "session_id": state.session_id,
                    "workspace_id": state.workspace_id,
                    "workspace_name": state.workspace_name,
                    "title": state.title,
                    "summary": state.summary,
                    "message_count": len(state.snapshot.messages),
                    "is_active": True,
                },
            )
            return {
                "ok": True,
                "session_id": state.session_id,
                "workspace_id": state.workspace_id,
                "title": state.title,
                "summary": state.summary,
                "session": session_item,
                "sessions": sessions,
            }

    @router.delete("/session/{session_id}", response_model=None)
    async def delete_session(
        session_id: str,
        workspace_id: str | None = None,
        active_session_id: str | None = None,
    ) -> dict[str, object]:
        cleaned_session_id = str(session_id or "").strip()
        if runtime.is_turn_in_flight(cleaned_session_id):
            raise HTTPException(
                status_code=409,
                detail="Cannot delete a session while a turn is currently running.",
            )
        async with runtime.acquire_session_lock(cleaned_session_id):
            try:
                deleted, resolved_ws, next_active_session_id = await asyncio.to_thread(
                    runtime.delete_session,
                    cleaned_session_id,
                    workspace_id=workspace_id,
                    active_session_id=active_session_id,
                    lock_held=True,
                )
            except RuntimeError as exc:
                if str(exc) == "session_in_flight":
                    raise HTTPException(
                        status_code=409,
                        detail="Cannot delete a session while a turn is currently running.",
                    ) from exc
                raise
            if not deleted or not resolved_ws:
                raise HTTPException(
                    status_code=404, detail="Session was not found for this workspace."
                )
            sessions = await asyncio.to_thread(
                _workspace_session_list_items,
                resolved_ws,
                active_session_id=next_active_session_id,
            )
            return {
                "ok": True,
                "deleted_session_id": cleaned_session_id,
                "active_session_id": next_active_session_id,
                "sessions": sessions,
            }


def _register_checkpoint_turn_and_control_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    prepare_research_turn: PrepareResearchTurn,
) -> None:
    """Register session checkpoints, synchronous /turn, cancel, and steer routes."""

    @router.get("/session/checkpoints", response_model=None)
    def list_session_checkpoints(
        workspace_id: str,
        session_id: str | None = None,
        limit: int = 20,
    ) -> dict[str, object]:
        try:
            checkpoints = runtime.list_agent_turn_checkpoints(
                workspace_id=workspace_id,
                session_id=session_id,
                limit=limit,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return {"checkpoints": checkpoints}

    @router.post("/session/checkpoints/{checkpoint_id}/read", response_model=None)
    def read_session_checkpoint(
        checkpoint_id: str,
        scope: AgentCheckpointAccessRequest,
    ) -> dict[str, object]:
        return read_agent_checkpoint_or_raise(runtime, checkpoint_id=checkpoint_id, scope=scope)

    @router.post("/session/checkpoints/{checkpoint_id}/replay", response_model=None)
    def replay_session_checkpoint(
        checkpoint_id: str,
        scope: AgentCheckpointAccessRequest,
    ) -> dict[str, object]:
        read_agent_checkpoint_or_raise(runtime, checkpoint_id=checkpoint_id, scope=scope)
        try:
            replay = runtime.replay_agent_turn_checkpoint(
                checkpoint_id=checkpoint_id,
                workspace_id=scope.workspace_id,
                session_id=scope.session_id,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail="Checkpoint access was denied.") from exc
        if replay is None:
            raise HTTPException(
                status_code=404,
                detail="Checkpoint was not found for this workspace.",
            )
        return replay

    @router.post("/session/checkpoints/{checkpoint_id}/resume", response_model=None)
    def resume_session_checkpoint(
        checkpoint_id: str,
        scope: AgentCheckpointAccessRequest,
    ) -> dict[str, object]:
        read_agent_checkpoint_or_raise(runtime, checkpoint_id=checkpoint_id, scope=scope)
        try:
            resume = runtime.prepare_agent_turn_resume(
                checkpoint_id=checkpoint_id,
                workspace_id=scope.workspace_id,
                session_id=scope.session_id,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail="Checkpoint access was denied.") from exc
        if resume is None:
            raise HTTPException(
                status_code=404,
                detail="Checkpoint was not found for this workspace.",
            )
        return resume

    @router.post("/turn", response_model=None)
    async def turn(payload: dict) -> object:
        try:
            request = TurnRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=422,
                detail=exc.errors(include_context=False),
            ) from exc
        reject_blank_coach_message(request)
        original_intent = request.intent
        request = _normalize_resource_turn_request(request)
        workspace_id = current_workspace_id(
            runtime,
            session_id=request.session_id,
            workspace_id=request.workspace_id,
        )
        apply_host_workspace_trust_attestation(runtime, workspace_id, payload)
        observe_goal_for_request(runtime, request, workspace_id)
        request_id = str(request.request_id or "").strip()
        request_key = (workspace_id, str(request.session_id or "").strip(), request_id)
        turn_rt = TurnRuntime(runtime, core)

        def _finish_turn_response(payload_map: dict[str, object]) -> dict[str, object]:
            return turn_rt.publish_singleflight(
                request_key,
                payload_map,
                workspace_id=workspace_id,
                session_id=str(request.session_id or ""),
                request_id=request_id,
                message=request.message,
            )

        if request_id:
            kind, cached_response, shared_future = turn_rt.claim_singleflight(request_key)
            if kind == "wait":
                assert shared_future is not None
                shared_payload = await shared_future
                return overlay_completed_session_or_turn_response(
                    runtime,
                    core,
                    workspace_id=workspace_id,
                    session_id=request.session_id,
                    message=request.message,
                    request_key=request_key,
                    cached_response=shared_payload,
                )
            if kind == "cached":
                assert cached_response is not None
                return overlay_completed_session_or_turn_response(
                    runtime,
                    core,
                    workspace_id=workspace_id,
                    session_id=request.session_id,
                    message=request.message,
                    request_key=request_key,
                    cached_response=cached_response,
                )
            current_task = asyncio.current_task()
            if current_task is not None:
                current_task.add_done_callback(
                    _make_owner_task_cleanup(
                        core,
                        owner_future=shared_future,
                        request_key=request_key,
                        missing_payload_message="turn request completed without publishing a payload",
                    )
                )

        lock_session_id = runtime.ensure_session(
            request.session_id,
            workspace_id=workspace_id,
        ).session_id
        async with runtime.acquire_session_lock(lock_session_id):
            response, artifacts, _ = await execute_turn(
                core.domain,
                request,
                payload,
            )
            if (
                isinstance(response, SessionMessageResponse)
                and preparation_requested(request.message)
                and await finish_research_preparation(
                    runtime,
                    prepare_research_turn,
                    request,
                    response,
                    workspace_id,
                    build_coaching_service(runtime, payload),
                )
            ):
                response.snapshot.memory = repair_guided_lane_memory_snapshot_for_response(
                    turn_memory_snapshot(runtime, workspace_id, refresh=True),
                    scenario=response.coach_turn.scenario if response.coach_turn else None,
                    response_language=request.response_language,
                    learner_message=request.message,
                )
                workspace_memory = (
                    response.snapshot.memory.workspace
                    if isinstance(response.snapshot.memory.workspace, dict)
                    else {}
                )
                hydrate_snapshot(
                    core.domain,
                    response.snapshot,
                    preserve_turn_coaching_state=True,
                    response_language=request.response_language
                    or str(workspace_memory.get("response_language") or "").strip()
                    or None,
                    answer_mode=(
                        str(workspace_memory.get("answer_mode") or "").strip()
                        or (
                            response.snapshot.profile.answer_policy
                            if response.snapshot.profile is not None
                            else None
                        )
                    ),
                    message=request.message,
                    session_workspace_id=workspace_id,
                )
            response_data = json_object_payload(response)
            response_data["artifacts"] = artifacts
            response_data["intent"] = original_intent
            response_data = _attach_requested_workspace_files(
                response_data,
                runtime,
                workspace_id,
            )
            if isinstance(response, SessionMessageResponse):
                reply_text = str(getattr(response.reply, "content", "") or "")
                outcome = reliability_outcome_from_payload(response_data)
                if outcome != "failure" and reply_text.strip():
                    meta = response.agent_meta if isinstance(response.agent_meta, dict) else {}
                    turn_rt.record_turn_cost(
                        workspace_id=workspace_id,
                        session_id=response.session_id,
                        stop_reason=str(meta.get("stop_reason") or "completed"),
                        prompt_text=request.message,
                        reply_text=reply_text,
                        tool_call_count=len(meta.get("tool_events") or [])
                        if isinstance(meta.get("tool_events"), list)
                        else 0,
                    )
            return _finish_turn_response(
                attach_operation_reliability(
                    response_data,
                    phase="acked",
                    outcome=reliability_outcome_from_payload(response_data),
                    request_id=request_id or None,
                )
            )

    @router.post("/stream/cancel")
    async def cancel_stream(payload: dict) -> dict[str, object]:
        stream_id = resolve_stream_id(payload)
        requested = core.domain.request_stream_cancellation(stream_id)
        return {
            "ok": requested,
            "stream_id": stream_id,
            "status": "cancellation_requested" if requested else "not_found",
        }

    @router.post("/session/steer")
    async def session_steer(payload: dict) -> dict[str, object]:
        """Hand a learner interjection to the turn running in ``session_id``.

        The agent loop reads the queue inside a running tool batch — at the next
        tool boundary or right before its next model call — so a reply can
        change direction without being cancelled. An interjection is accepted
        only in that window, and the turn that reads it writes it to the
        transcript at that moment, from its own thread: it is never recorded
        ahead of a reply that did not see it. Outside the window nothing is
        queued, and the caller sends the text as an ordinary message instead.
        """
        session_id = str(payload.get("session_id") or payload.get("sessionId") or "").strip()
        text = str(payload.get("message") or payload.get("text") or "").strip()
        if not session_id or not text:
            raise HTTPException(status_code=400, detail="session_id and message are required.")
        # The credential names the workspace; a session of another project is
        # not reachable through it, whatever session id it is given.
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=session_id,
            workspace_id=str(
                payload.get("workspace_id") or payload.get("workspaceId") or ""
            ).strip()
            or None,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        state = runtime.sessions.get(session_id)
        if state is None or state.workspace_id != resolved_workspace_id:
            raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
        if not runtime.accepts_steer(session_id):
            return {
                "ok": False,
                "session_id": session_id,
                "queued": False,
                "reason": (
                    "turn_cannot_take_an_interjection"
                    if runtime.is_turn_in_flight(session_id)
                    else "no_turn_in_flight"
                ),
            }
        stream_id = payload.get("stream_id") or payload.get("streamId")
        if isinstance(stream_id, str) and stream_id.strip():
            runtime.note_steer_stream(session_id, stream_id)
        queued = runtime.enqueue_steer_message(session_id, text)
        return {"ok": queued, "session_id": session_id, "queued": queued}


def _register_session_branch_route(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Branch a conversation for a side question (``POST /session/fork``)."""

    @router.post("/session/fork", response_model=None)
    async def session_fork(payload: dict) -> dict[str, object]:
        """Branch a conversation at one of its messages, for a side question.

        On the event loop, where a turn also writes the transcript: the
        in-flight check and the copy of the snapshot are then one step, and a
        reply cannot be half-written into the branch between the two.
        """
        requested_session_id = str(
            payload.get("session_id") or payload.get("sessionId") or ""
        ).strip()
        if not requested_session_id:
            raise HTTPException(
                status_code=422,
                detail="session_id is required to branch a conversation.",
            )
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=requested_session_id,
            workspace_id=str(
                payload.get("workspace_id") or payload.get("workspaceId") or ""
            ).strip()
            or None,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        if runtime.is_turn_in_flight(requested_session_id):
            raise HTTPException(
                status_code=409,
                detail="Wait for the reply to finish before branching the conversation.",
            )
        anchor_message_id = str(
            payload.get("anchor_message_id") or payload.get("anchorMessageId") or ""
        ).strip() or None
        state = fork_session(
            runtime,
            session_id=requested_session_id,
            workspace_id=resolved_workspace_id,
            anchor_message_id=anchor_message_id,
        )
        if state is None:
            raise HTTPException(
                status_code=404,
                detail="The conversation or the message to branch from was not found.",
            )
        snapshot = current_snapshot(
            core.domain,
            session_id=state.session_id,
            workspace_id=resolved_workspace_id,
        )
        snapshot_dict = snapshot.model_dump(mode="json")
        projection_dict = resolve_and_apply_workspace_projection(
            runtime.event_ledger,
            resolved_workspace_id,
            snapshot_dict,
        )
        return {
            "session_id": state.session_id,
            "workspace_id": resolved_workspace_id,
            "snapshot": snapshot_dict,
            **({"workspace_projection": projection_dict} if projection_dict is not None else {}),
        }

def register_core_session_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    prepare_research_turn: PrepareResearchTurn,
) -> SessionMessageHandler:
    """Register snapshot, health, session, checkpoint, turn, cancel, and steer routes."""
    session_message = _register_snapshot_and_session_lifecycle_routes(router, runtime, core)
    _register_session_management_routes(router, runtime)
    _register_session_branch_route(router, runtime, core)
    _register_checkpoint_turn_and_control_routes(
        router,
        runtime,
        core,
        prepare_research_turn,
    )
    return session_message
