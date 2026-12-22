"""Consolidated `stream_ops` domain helpers."""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, Mapping
from inspect import isawaitable
from typing import TYPE_CHECKING, cast
from uuid import uuid4

import anyio
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask
from starlette.responses import ContentStream
from starlette.types import Receive, Scope, Send

from ...core.models import (
    ChatMessage,
    CoachTurnSummary,
    TurnRequest,
)
from ...platform.text import (
    GBK_MOJIBAKE_FRAGMENTS,
    looks_like_mojibake_text,
)
from ..coach_text_sanitizer import (
    sanitize_visible_coach_payload,
)
from ..router_support import (
    _normalize_resource_turn_request,
)
from ..runtime import SessionState
from .common import (
    _STREAM_STATUS_PHASES,
)
from .state import CoachTurnPayload

if TYPE_CHECKING:
    from .state import DomainState

logger = logging.getLogger(__name__)


class ManagedStreamingResponse(StreamingResponse):
    """StreamingResponse that always closes its async iterator and runs on_close."""

    def __init__(
        self,
        content: ContentStream,
        status_code: int = 200,
        headers: Mapping[str, str] | None = None,
        media_type: str | None = None,
        background: BackgroundTask | None = None,
        *,
        on_close: Callable[[], Awaitable[None] | None] | None = None,
    ) -> None:
        super().__init__(
            content=content,
            status_code=status_code,
            headers=headers,
            media_type=media_type,
            background=background,
        )
        self._on_close = on_close

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                aclose = getattr(self.body_iterator, "aclose", None)
                if callable(aclose):
                    try:
                        closed = aclose()
                        if isawaitable(closed):
                            await closed
                    except BaseException as exc:
                        logger.debug("Ignored error closing stream iterator: %s", exc)
                if self._on_close is not None:
                    try:
                        result = self._on_close()
                        if isawaitable(result):
                            await result
                    except BaseException as exc:
                        logger.debug("Ignored error in stream on_close hook: %s", exc)


def resolve_stream_id(payload: object) -> str:
    value = None
    if isinstance(payload, dict):
        value = payload.get("stream_id") or payload.get("streamId")
    normalized = str(value or "").strip()
    if not normalized or len(normalized) > 256:
        return f"stream_{uuid4().hex}"
    return normalized


def extract_coach_turn_payload(value: object) -> CoachTurnPayload:
    """Restore the stable coach-turn contract after legacy recovery helpers."""

    if not isinstance(value, dict):
        raise TypeError("Coach turn payload must be a mapping.")
    scenario = value.get("scenario")
    learner_signal = value.get("learner_signal")
    coach_context = value.get("coach_context")
    suggested_actions = value.get("suggested_actions")
    artifacts = value.get("artifacts")
    coach_turn = value.get("coach_turn")
    stream = value.get("stream")
    if not isinstance(scenario, str) or not isinstance(learner_signal, str):
        raise TypeError("Coach turn payload is missing its text fields.")
    if not isinstance(coach_context, dict) or not isinstance(artifacts, dict):
        raise TypeError("Coach turn payload is missing its mapping fields.")
    if not isinstance(suggested_actions, list) or not all(
        isinstance(action, dict) for action in suggested_actions
    ):
        raise TypeError("Coach turn payload has invalid suggested actions.")
    if not isinstance(coach_turn, CoachTurnSummary) or not isinstance(stream, bool):
        raise TypeError("Coach turn payload is missing its summary fields.")
    return cast(CoachTurnPayload, value)


def coach_turn_mapping(value: CoachTurnPayload) -> dict[str, object]:
    """Adapt the stable payload to existing mutable-dict helper boundaries."""

    return cast(dict[str, object], value)


def streaming_checkpoint_provider_scope(state: SessionState) -> dict[str, str]:
    provider = getattr(state.snapshot, "provider", None)
    return {
        "provider_profile_id": str(getattr(provider, "profile_id", "") or "").strip(),
        "provider_name": str(getattr(provider, "name", "") or "").strip(),
        "base_url": str(getattr(provider, "base_url", "") or "").strip(),
        "model": str(getattr(provider, "model", "") or "").strip(),
    }


def _summarize_message_tool_parts(metadata: dict[str, object] | None) -> str:
    if not isinstance(metadata, dict):
        return ""
    raw_parts = metadata.get("parts")
    if not isinstance(raw_parts, list) or not raw_parts:
        return ""
    entries: list[str] = []
    for part in raw_parts:
        if not isinstance(part, dict) or part.get("type") != "tool_result":
            continue
        name = str(part.get("name") or "").strip()
        if not name:
            continue
        result = part.get("result")
        if isinstance(result, dict):
            action = str(result.get("action") or "").strip()
            target = str(
                result.get("path")
                or result.get("sandbox_path")
                or result.get("resource_id")
                or result.get("query")
                or result.get("url")
                or ""
            ).strip()
            status = "ok" if result.get("ok") is not False else "err"
            label = f"{name}({action})" if action else name
            detail = f"{label}:{target[:48]}[{status}]" if target else f"{label}[{status}]"
        else:
            detail = name
        if detail and detail not in entries:
            entries.append(detail)
        if len(entries) >= 4:
            break
    if not entries:
        return ""
    return f"[Prior turn tool trace: {'; '.join(entries)}]"


def _image_previews_note(metadata: dict[str, object] | None) -> str:
    raw = metadata.get("image_previews") if isinstance(metadata, dict) else None
    if not isinstance(raw, list) or not raw:
        return ""
    names = [str(p.get("name") or p.get("id") or "image").strip()[:48] for p in raw[:4] if isinstance(p, dict)]
    return f"[Attached image(s): {', '.join(names)}]" if names else ""


def build_conversation_history(
    messages: list[ChatMessage],
    *,
    drop_latest_user: bool = False,
    active_view: str | None = None,
) -> list[dict[str, str]]:
    _ = active_view
    history_source = list(messages)
    if drop_latest_user and history_source and history_source[-1].role == "user":
        history_source = history_source[:-1]

    history: list[dict[str, str]] = []
    for item in history_source:
        if item.role not in {"user", "assistant"}:
            continue
        content = str(item.content or "").strip()
        img_note = _image_previews_note(item.metadata)
        if not content and not img_note:
            continue
        if item.role == "assistant" and looks_like_mojibake_text(content):
            continue
        if img_note and img_note not in content:
            content = f"{content}\n{img_note}".strip()
        if item.role == "assistant":
            tool_trace = _summarize_message_tool_parts(item.metadata)
            if tool_trace and tool_trace not in content:
                content = f"{content}\n{tool_trace}"
        history.append({"role": item.role, "content": content})
    return history


def completion_stream_delta(streamed_content: str, final_content: str) -> str:
    if not final_content:
        return ""
    if not streamed_content:
        return final_content
    if final_content.startswith(streamed_content):
        return final_content[len(streamed_content) :]
    return ""


def operation_reliability_record(
    *,
    phase: str,
    outcome: str,
    request_id: str | None = None,
) -> dict[str, object]:
    record: dict[str, object] = {"phase": phase, "outcome": outcome}
    if request_id:
        record["request_id"] = request_id
    return record


def attach_operation_reliability(
    payload: dict[str, object],
    *,
    phase: str,
    outcome: str,
    request_id: str | None = None,
) -> dict[str, object]:
    record = operation_reliability_record(
        phase=phase,
        outcome=outcome,
        request_id=request_id,
    )
    attached = dict(payload)
    attached["reliability"] = record
    agent_meta = attached.get("agent_meta")
    if isinstance(agent_meta, dict):
        attached["agent_meta"] = {**agent_meta, "reliability": record}
    agent = attached.get("agent")
    if isinstance(agent, dict):
        attached["agent"] = {**agent, "reliability": record}
    return attached


def reliability_outcome_from_payload(
    payload: dict[str, object],
    *,
    provider_live_usable: bool = True,
    provider_failure_detected: bool = False,
) -> str:
    if not provider_live_usable or provider_failure_detected:
        return "failure"
    existing = payload.get("reliability")
    if isinstance(existing, dict):
        outcome = str(existing.get("outcome") or "").strip().lower()
        if outcome in {"success", "failure", "cancelled"}:
            return outcome
    agent_meta = payload.get("agent_meta")
    if not isinstance(agent_meta, dict):
        agent_meta = payload.get("agent")
    if isinstance(agent_meta, dict):
        nested = agent_meta.get("reliability")
        if isinstance(nested, dict):
            outcome = str(nested.get("outcome") or "").strip().lower()
            if outcome in {"success", "failure", "cancelled"}:
                return outcome
        stop_reason = str(agent_meta.get("stop_reason") or "").strip().lower()
        if stop_reason in {
            "empty_response",
            "truncated",
            "reasoning_only",
            "truncated_or_empty",
        }:
            return "failure"
    return "success"


def sse_complete_frame(domain: DomainState, *, tokens: int, response_data: dict[str, object], stream_id: str, outcome: str | None = None, request_id: str | None = None, provider_live_usable: bool = True, provider_failure_detected: bool = False, snapshot_fields: str = "slim", repository: object | None = None, workspace_id: str = "", session_id: str = "") -> str:
    resolved_outcome = outcome or reliability_outcome_from_payload(
        response_data,
        provider_live_usable=provider_live_usable,
        provider_failure_detected=provider_failure_detected,
    )
    attached = attach_operation_reliability(
        response_data,
        phase="acked",
        outcome=resolved_outcome,
        request_id=request_id,
    )
    # Snapshot slimming (F3): the stream frame carries only the snapshot
    # revision pointer; callers needing the full snapshot set
    # response_data["_snapshot_fields"] = "full" before calling.
    snapshot_fields = str(response_data.get("_snapshot_fields") or domain.stream_snapshot_fields.get())
    attached = {
        key: value
        for key, value in attached.items()
        if key != "_snapshot_fields"
    }
    if snapshot_fields != "full" and isinstance(attached, dict) and "snapshot" in attached:
        slim_snapshot = attached.get("snapshot")
        slim_revision = 0
        if isinstance(slim_snapshot, dict):
            slim_revision = int(
                slim_snapshot.get("snapshotRevision")
                or slim_snapshot.get("snapshot_revision")
                or 0
            )
        slim_keep = (
            "reply",
            "session_id",
            "suggested_actions",
            "reliability",
            "timings",
            "agent",
            "agent_meta",
            "coach_turn",
            "next_step_requires_confirmation",
            "provider_failure_detected",
            "requested_workspace_files",
            "latest_token_usage",
            "memory_updates",
            "reasoning_duration_ms",
        )
        if attached.get("agent_meta") == attached.get("agent"):
            attached.pop("agent_meta", None)
        from ...features.coach.storage_engine import strip_heavy_fields_for_transport
        attached = {key: (strip_heavy_fields_for_transport(val, repository=repository, workspace_id=workspace_id, session_id=session_id) if key in {"agent", "agent_meta"} else val) for key, val in attached.items() if key in slim_keep}
        attached["snapshot_revision"], attached["snapshot_dirty"] = slim_revision, ["snapshot"]
    frame_data = json.dumps({'tokens': tokens, 'response': attached, 'stream_id': stream_id, 'reliability': attached.get('reliability')}, ensure_ascii=False)
    from ...features.coach.telemetry import emit_turn_telemetry
    emit_turn_telemetry(stream_id=stream_id, outcome=resolved_outcome, sse_bytes=len(frame_data.encode("utf-8")), attached=attached)
    return f"event: complete\ndata: {frame_data}\n\n"


def turn_request_from_stream_payload(
    payload: dict,
    *,
    intent: str = "coach",
) -> TurnRequest:
    turn_payload = dict(payload)
    turn_payload.setdefault("intent", intent)
    parsed = TurnRequest.model_validate(turn_payload)
    if not isinstance(parsed, TurnRequest):
        raise TypeError("Stream payload did not produce a TurnRequest.")
    return _normalize_resource_turn_request(parsed)


def stream_status_event(
    phase: str,
    stream_id: str | None = None,
    *,
    detail: dict[str, object] | None = None,
) -> str:
    if phase not in _STREAM_STATUS_PHASES:
        raise ValueError(f"Unsupported stream status phase: {phase}")
    payload: dict[str, object] = {"phase": phase}
    if stream_id:
        payload["stream_id"] = stream_id
    if isinstance(detail, dict):
        for key, value in detail.items():
            if key not in {"phase", "stream_id"} and value is not None:
                payload[key] = value
    return f"event: status\ndata: {json.dumps(payload)}\n\n"


def stream_event_payload(value: object, stream_id: str) -> object:
    """Attach the transport identity without mutating agent event objects."""

    if not isinstance(value, dict):
        return value
    return {**value, "stream_id": stream_id}


def stream_frame(event: str, value: object, stream_id: str) -> str:
    return (
        f"event: {event}\n"
        f"data: {json.dumps(stream_event_payload(value, stream_id))}\n\n"
    )


def safe_stream_delta(
    pending_content: str,
    delta: str,
    full_content: str,
) -> tuple[str, str]:
    if looks_like_mojibake_text(full_content[-256:]):
        return "", "" 

    candidate = f"{pending_content}{delta}"
    if looks_like_mojibake_text(candidate):
        return "", ""

    held_suffix_length = max(
        (
            suffix_length
            for fragment in GBK_MOJIBAKE_FRAGMENTS
            for suffix_length in range(1, min(len(candidate), len(fragment) - 1) + 1)
            if candidate.endswith(fragment[:suffix_length])
        ),
        default=0,
    )
    if held_suffix_length:
        return candidate[:-held_suffix_length], candidate[-held_suffix_length:]
    return candidate, ""


def to_json_payload(value: object) -> object:
    return sanitize_visible_coach_payload(jsonable_encoder(value))


def json_object_payload(value: object) -> dict[str, object]:
    encoded_value = to_json_payload(value)
    if not isinstance(encoded_value, dict):
        raise TypeError("Response payload must be a mapping.")
    return {str(key): item for key, item in encoded_value.items()}
