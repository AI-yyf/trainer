"""Consolidated `provider_recovery` domain helpers."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Literal, cast

from fastapi import HTTPException

from ...core.models import (
    CoachScenario,
    CoachTurnSummary,
    EvaluationReport,
    LearningPlan,
    ProviderConfig,
    SessionMessageRequest,
    TaskSpec,
    TurnRequest,
    WorkbenchSnapshot,
)
from ...llm.provider.capability import _is_loopback_provider_url
from ...llm.provider_gateway import (
    NEWAPI_CONNECTION_TYPE,
)
from ...llm.provider_protocols import (
    normalize_provider_protocol,
)
from ...llm.provider_service import ProviderService
from ...platform.text import localized_text
from ..provider_payload import (
    provider_api_key_from_payload,
    provider_config_from_payload,
    provider_connection_type_from_payload,
    provider_protocol_from_payload,
)
from ..router_support import (
    _provider_can_attempt_autonomous_tools,
    _request_requires_agent_tools,
    provider_recovery_resumed_next_step_text,
    provider_recovery_resumed_summary_text,
)
from .common import (
    NON_LEARNING_RECOVERY_STOP_REASONS,
    stateful_focus_area,
    structured_suggested_actions,
)
from .state import CoachTurnPayload

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime
    from .state import DomainState

logger = logging.getLogger(__name__)

def recovery_turn_has_no_learning_evidence(
    *,
    stop_reason: str | None,
    recovered_stop_reason: str | None = None,
    local_sequence_fallback: bool = False,
) -> bool:
    reasons = (
        str(stop_reason or "").strip(),
        str(recovered_stop_reason or "").strip(),
    )
    # A local sequence can still be a successful, evidence-bearing lesson.
    # Only the underlying provider/recovery reason makes the turn non-learning.
    return any(
        reason in NON_LEARNING_RECOVERY_STOP_REASONS or reason.startswith("agent_error")
        for reason in reasons
        if reason
    )


def is_provider_recovery_thread_payload(active_thread: object | None) -> bool:
    """Identify a saved provider-recovery lane before it is normalized away."""
    if not isinstance(active_thread, dict):
        return False
    recovery_state = str(active_thread.get("recovery_state") or "").strip().lower()
    if recovery_state == "provider_or_local":
        return True
    combined = " ".join(
        str(active_thread.get(key) or "").strip().lower()
        for key in ("blocker", "next_step", "teaching_note")
    )
    return "provider" in combined and any(
        marker in combined
        for marker in (
            "gateway",
            "question mark",
            "question marks",
            "english",
        )
    )


def provider_recovery_resumed_summary(response_language: str | None) -> str:
    return provider_recovery_resumed_summary_text(response_language)


def provider_recovery_resumed_next_step(
    scenario: str,
    response_language: str | None,
) -> str:
    return provider_recovery_resumed_next_step_text(
        scenario,
        response_language,
    )


def ensure_coach_provider_ready(
    coaching_service: ProviderService,
    *,
    response_language: str | None,
) -> None:
    provider = getattr(coaching_service, "_config", None)
    if isinstance(provider, ProviderConfig):
        policy_violation = provider_model_policy_violation(provider)
        if policy_violation is not None:
            raise HTTPException(
                status_code=400,
                detail=provider_model_policy_detail(
                    provider,
                    policy_violation,
                    response_language,
                ),
            )
    config = getattr(coaching_service, "_config", None)
    local_without_key = not coaching_service.has_api_key and _is_loopback_provider_url(
        getattr(config, "base_url", None)
    )
    if coaching_service.has_api_key or local_without_key:
        return
    detail = localized_text(
        "Trainer needs a saved model provider and API key before a coaching turn can start.",
        "Trainer \u9700\u8981\u5148\u4fdd\u5b58\u53ef\u7528\u7684 model provider \u548c API key\uff0c\u6559\u7ec3\u5bf9\u8bdd\u624d\u80fd\u5f00\u59cb\u3002",
        response_language,
    )
    raise HTTPException(status_code=400, detail=detail)


def ensure_agent_tools_ready(runtime: TrainerRuntime, 
    request: TurnRequest | SessionMessageRequest,
    coaching_service: ProviderService,
) -> None:
    """Allow verified or attemptable tool lanes; reject only disabled/unsupported."""
    if not _request_requires_agent_tools(request):
        return
    config = getattr(coaching_service, "_config", None)
    local_without_key = not coaching_service.has_api_key and _is_loopback_provider_url(
        getattr(config, "base_url", None)
    )
    if coaching_service.has_api_key or local_without_key:
        from ...llm.provider.capability_resolution import resolve_capability
        tools_override = getattr(getattr(config, "capabilities", None), "tools_override", None)
        state = runtime.provider_capability_state_for(coaching_service, "tools")
        if tools_override is not False and state not in {"unsupported", "disabled"} and (
            resolve_capability(config, "tools", observed_state=state)
            or (runtime.provider_connection_verified(coaching_service) and state == "verified")
            or coaching_service.supports_executable_tools()
            or _provider_can_attempt_autonomous_tools(coaching_service)
        ):
            return
    raise HTTPException(
        status_code=409,
        detail=localized_text(
            "This action needs a verified tools-capable provider. Test a provider with tool calls in Settings before continuing.",
            "\u8fd9\u4e2a\u52a8\u4f5c\u9700\u8981\u5df2\u9a8c\u8bc1\u652f\u6301\u5de5\u5177\u8c03\u7528\u7684 Provider\u3002\u8bf7\u5148\u5728\u8bbe\u7f6e\u4e2d\u6d4b\u8bd5\u652f\u6301 tools \u7684 Provider\u3002",
            request.response_language,
        ),
    )


def ensure_streaming_ready(runtime: TrainerRuntime, 
    coaching_service: ProviderService,
    response_language: str | None,
) -> None:
    """Block only an explicitly unsupported stream, never an unverified one.

    The first real send is the live confirmation. Requiring a prior test
    made a saved connection unusable until the learner ran Settings > Test.
    If the provider explicitly reported streaming as unsupported, fail
    closed; otherwise let the actual stream attempt produce the truth.
    """

    config = getattr(coaching_service, "_config", None)
    loopback_without_key = not coaching_service.has_api_key and _is_loopback_provider_url(
        getattr(config, "base_url", None)
    )
    if not coaching_service.has_api_key and not loopback_without_key:
        raise HTTPException(
            status_code=409,
            detail=localized_text(
                "Add the API key before continuing.",
                "请先补上 API 密钥再继续。",
                response_language,
            ),
        )
    state = runtime.provider_capability_state_for(coaching_service, "streaming")
    if state in {"unsupported", "disabled"}:
        raise HTTPException(
            status_code=409,
            detail=localized_text(
                "This provider reports that streaming is unsupported. Choose a streaming-capable provider or protocol.",
                "这个 Provider 明确不支持流式输出。请换一个支持流式的 Provider 或协议。",
                response_language,
            ),
        )


def provider_payload_declares_unknown_protocol(payload: dict) -> bool:
    provider_payload = payload.get("provider")
    if not isinstance(provider_payload, dict):
        return False
    provider_protocol = provider_protocol_from_payload(provider_payload)
    connection_type = provider_connection_type_from_payload(provider_payload)
    declared_protocol_raw = provider_payload.get("protocol") or provider_payload.get("api")
    declared_unknown = (
        isinstance(declared_protocol_raw, str)
        and bool(str(declared_protocol_raw).strip())
        and provider_protocol is None
    )
    return declared_unknown or (
        provider_protocol is None and connection_type == NEWAPI_CONNECTION_TYPE
    )


def provider_transport_is_configured(
    name: object = "",
    base_url: object = "",
    model: object = "",
) -> bool:
    return bool(str(name or "").strip() and str(base_url or "").strip() and str(model or "").strip())


def provider_is_live_usable(runtime: TrainerRuntime, coaching_service: ProviderService, payload: dict) -> bool:
    if provider_payload_declares_unknown_protocol(payload):
        return False
    provider_payload = payload.get("provider") if isinstance(payload, dict) else None
    if isinstance(provider_payload, dict) and provider_payload:
        if not provider_transport_is_configured(
            provider_payload.get("name") or provider_payload.get("label"),
            provider_payload.get("base_url") or provider_payload.get("baseUrl"),
            provider_payload.get("model"),
        ):
            return False
    config = getattr(coaching_service, "_config", None)
    if isinstance(config, ProviderConfig):
        if not provider_transport_is_configured(config.name, config.base_url, config.model):
            return False
        raw_protocol = getattr(config, "protocol", None)
        if raw_protocol and normalize_provider_protocol(raw_protocol) is None:
            return False
    # A caller-supplied API key is an explicit one-request provider override;
    # the request itself is the connectivity probe, so requiring a prior
    # Settings test would reject valid preview and integration callers.
    if isinstance(payload, dict) and provider_api_key_from_payload(payload):
        return bool(getattr(coaching_service, "has_api_key", False))
    return runtime.provider_connection_verified(coaching_service)


def provider_service_allows_object_minting(runtime: TrainerRuntime, 
    provider_service: ProviderService | None = None,
) -> bool:
    service = provider_service or runtime.provider_service
    return provider_is_live_usable(runtime, service, {})


def honest_suggested_actions_without_usable_provider(domain: DomainState, 
    actions: list[dict[str, object]],
    *,
    response_language: str | None,
    snapshot: WorkbenchSnapshot | None = None,
    current_task: TaskSpec | None = None,
    current_plan: LearningPlan | None = None,
    current_evaluation: EvaluationReport | None = None,
) -> list[dict[str, object]]:
    kept = list(actions)
    if kept:
        return kept
    return structured_suggested_actions(domain, 
        [
            {
                "label": localized_text(
                    "Repair the provider in Settings, then resend this turn.",
                    "先在设置里修好连接，再重发这一轮。",
                    response_language,
                ),
                "action": "hint",
            }
        ],
        response_language=response_language,
        scenario="general",
        focus_area=stateful_focus_area(
            current_task,
            current_plan,
            current_evaluation,
            snapshot=snapshot,
        ),
    )


def honest_unusable_provider_coach_turn(domain: DomainState, 
    *,
    response_language: str | None,
    snapshot: WorkbenchSnapshot,
    coaching_service: ProviderService,
    object_kind: Literal["task", "plan", "coach"] = "coach",
    scenario: CoachScenario = "general",
) -> CoachTurnPayload:
    if object_kind == "plan":
        summary = localized_text(
            "This connection is not ready. Test it in Settings, then resend this turn. Trainer did not invent a plan.",
            "当前连接还不能用。请先在设置里测试，再重发这一轮。Trainer 没有生成新计划。",
            response_language,
        )
    elif object_kind == "task":
        summary = localized_text(
            "This connection is not ready. Test it in Settings, then resend this turn. Trainer did not invent a task.",
            "当前连接还不能用。请先在设置里测试，再重发这一轮。Trainer 没有生成新任务。",
            response_language,
        )
    else:
        summary = localized_text(
            "This connection is not ready. Test it in Settings, then resend this turn.",
            "当前连接还不能用。请先在设置里测试，再重发这一轮。",
            response_language,
        )
    next_step = coaching_service.provider_failure_next_step("unknown", response_language)
    actions = honest_suggested_actions_without_usable_provider(domain, 
        [],
        response_language=response_language,
        snapshot=snapshot,
        current_task=snapshot.current_task,
        current_plan=snapshot.plan,
        current_evaluation=snapshot.evaluation,
    )
    return {
        "scenario": scenario,
        "learner_signal": "steady",
        "coach_context": {},
        "suggested_actions": actions,
        "artifacts": {},
        "coach_turn": CoachTurnSummary(
            scenario=scenario,
            learner_signal="steady",
            summary=summary,
            next_step=next_step,
        ),
        "stream": False,
    }


def normalized_provider_model_names(values: object) -> set[str]:
    if not isinstance(values, list):
        return set()
    return {
        str(value).strip().casefold()
        for value in values
        if str(value).strip()
    }


def provider_model_policy_violation(provider: ProviderConfig) -> str | None:
    selected_model = str(provider.model or "").strip()
    if not selected_model:
        return None
    normalized_model = selected_model.casefold()
    denied_models = normalized_provider_model_names(provider.denied_models)
    if normalized_model in denied_models:
        return "model_denied"
    allowed_models = normalized_provider_model_names(provider.allowed_models)
    if allowed_models and normalized_model not in allowed_models:
        return "model_not_allowed"
    return None


def provider_model_policy_detail(
    provider: ProviderConfig,
    policy_violation: str,
    response_language: str | None,
) -> str:
    model = str(provider.model or "").strip()
    if policy_violation == "model_denied":
        return localized_text(
            f"The selected model '{model}' is blocked for this connection. Choose a different model and try again.",
            f"\u5f53\u524d\u8fde\u63a5\u5df2\u7981\u6b62\u4f7f\u7528\u6a21\u578b\u300c{model}\u300d\u3002\u8bf7\u4ece\u6a21\u578b\u5217\u8868\u4e2d\u66f4\u6362\u4e00\u4e2a\u540e\u518d\u8bd5\u3002",
            response_language,
        )
    return localized_text(
        f"The selected model '{model}' is not in this connection's allowed model list. Choose a model from the list and try again.",
        f"\u5f53\u524d\u9009\u62e9\u7684\u6a21\u578b\u300c{model}\u300d\u4e0d\u5728\u6b64\u8fde\u63a5\u5141\u8bb8\u4f7f\u7528\u7684\u6a21\u578b\u5217\u8868\u4e2d\u3002\u8bf7\u4ece\u5217\u8868\u4e2d\u9009\u62e9\u4e00\u4e2a\u6a21\u578b\u540e\u518d\u8bd5\u3002",
        response_language,
    )


def build_coaching_service(runtime: TrainerRuntime, payload: dict) -> ProviderService:
    override_config = provider_config_from_payload(payload)
    api_key_override = provider_api_key_from_payload(payload)
    workspace_id = str(payload.get("workspace_id") or payload.get("workspaceId") or "").strip()
    last_test = payload.get("last_test_result") or payload.get("lastTestResult")
    last_test_payload = last_test if isinstance(last_test, dict) else None
    if override_config is not None or api_key_override is not None:
        service = runtime.provider_service_for(override_config, api_key_override)
        runtime.rehydrate_last_test(
            override_config or getattr(service, "_config", None),
            api_key_override if api_key_override is not None else getattr(service, "_api_key", None),
            last_test=last_test_payload,
            workspace_id=workspace_id,
        )
        return runtime.overlay_last_test_on_service(service)
    # No inline provider. The browser side panel — which must never see a
    # provider key — reaches the chat routes this way; it uses the provider
    # the UI host last named for this workspace, when the host named one.
    # Without that the sidecar's own (unconfigured) default answered 400.
    workspace_service = runtime.workspace_provider_service(workspace_id)
    if workspace_service is not None:
        return runtime.overlay_last_test_on_service(workspace_service)
    runtime.rehydrate_last_test(
        getattr(runtime.provider_service, "_config", None),
        getattr(runtime.provider_service, "_api_key", None),
        last_test=last_test_payload,
        workspace_id=workspace_id,
    )
    return runtime.overlay_last_test_on_service(runtime.provider_service)


def reject_blank_coach_message(request: TurnRequest) -> None:
    """Coach turns cost a live model call; a blank message is always a mistake."""
    if not request.message.strip():
        raise HTTPException(
            status_code=422,
            detail="Please type a message before sending. | 请输入消息内容后再发送。",
        )


def reject_if_provider_not_live_usable(runtime: TrainerRuntime, 
    coaching_service: ProviderService,
    payload: dict,
    response_language: str | None,
) -> None:
    overlay = getattr(runtime, "overlay_last_test_on_service", None)
    if callable(overlay):
        coaching_service = cast(ProviderService, overlay(coaching_service))
    if provider_is_live_usable(runtime, coaching_service, payload):
        return
    raise HTTPException(
        status_code=400,
        detail=localized_text(
            "This connection is not ready. Test it in Settings, then resend this turn.",
            "当前连接还不能用。请先在设置里测试，再重发这一轮。",
            response_language,
        ),
    )
