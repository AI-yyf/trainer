from __future__ import annotations

import asyncio
import copy
import logging
import os
import re
import socket
import ssl
import threading
from typing import Any, TypedDict, cast

from ..core.models import (
    CardGenerationRequest,
    ResourceComposerIntent,
    SessionMessageRequest,
    TurnRequest,
)
from ..core.workspace_live_identity import (
    formal_plan_is_live_runtime_identity,
    formal_task_is_live_runtime_identity,
)
from ..core.workspace_plan_chrome import (
    CURRENT_TASK_KEY,
    live_training_mint_anchors,
)
from ..core.workspace_runtime_records import normalize_latest_current_task
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_training_labels,
    select_plan_runtime_for_scope,
)
from ..features.learning.memory.turn_memory import message_requests_lecture_note_save
from ..features.library.resources.research_brief import preparation_requested
from ..learner_state import learner_memory_snapshot
from ..llm.learner_code_guard import is_closed_book_turn
from ..llm.provider_service import (
    ProviderService,
)
from .runtime import TrainerRuntime

logger = logging.getLogger(__name__)


_SCHEMELESS_PROVIDER_HOST_RE = re.compile(
    r"^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})"
    r"(?::\d{1,5})?(?:/\S*)?$",
    re.IGNORECASE,
)
_SCHEMELESS_LOCAL_HOST_WITH_PORT_RE = re.compile(
    r"^[a-z0-9][a-z0-9-]*(?::\d{1,5})(?:/\S*)?$",
    re.IGNORECASE,
)
_LOCAL_PROVIDER_HOST_RE = re.compile(
    r"^(?:localhost|host\.docker\.internal|::1"
    r"|(?:127|10)\.\d{1,3}\.\d{1,3}\.\d{1,3}"
    r"|192\.168\.\d{1,3}\.\d{1,3}"
    r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
    r"|.+\.(?:localhost|local|test))$",
    re.IGNORECASE,
)
# Scheme resolution probes each host once per sidecar process; a relay's TLS
# support does not change mid-session, and every request path
# (test/models/turn) re-normalizes the base URL.
_PROVIDER_SCHEME_CACHE_MAX = 256
_PROVIDER_SCHEME_CACHE_LOCK = threading.RLock()
_PROVIDER_SCHEME_CACHE: dict[str, str] = {}
_PROVIDER_SCHEME_INFLIGHT: set[str] = set()


def looks_like_schemeless_provider_host(value: str) -> bool:
    """True for host-style service addresses a user typed without a scheme."""
    if not value or re.search(r"\s", value):
        return False
    if _SCHEMELESS_PROVIDER_HOST_RE.match(value):
        return True
    return bool(_SCHEMELESS_LOCAL_HOST_WITH_PORT_RE.match(value))


def _probe_provider_url_scheme(host: str, port: int) -> str | None:
    """Connect and attempt a TLS handshake; None when unreachable."""
    try:
        raw_socket = socket.create_connection((host, port), timeout=0.8)
    except OSError:
        return None
    try:
        with raw_socket:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            try:
                with context.wrap_socket(raw_socket, server_hostname=host):
                    return "https"
            except (ssl.SSLError, OSError):
                return "http"
    except OSError:
        return None


def _parse_provider_host_and_port(value: str) -> tuple[str, int | None]:
    authority = value.split("/", 1)[0]
    host = authority.split(":", 1)[0].lower().strip("[]")
    port_part = authority.split(":", 1)[1] if ":" in authority else ""
    try:
        explicit_port = int(port_part) if port_part else None
    except ValueError:
        explicit_port = None
    return host, explicit_port


def _probe_and_cache_provider_scheme(host: str, explicit_port: int | None, cache_key: str) -> str:
    ports = [explicit_port] if explicit_port else [443, 80]
    resolved = "http" if explicit_port == 80 else "https"
    try:
        for port in ports:
            probed = _probe_provider_url_scheme(host, port)
            if probed is not None:
                resolved = probed
                break
        with _PROVIDER_SCHEME_CACHE_LOCK:
            if len(_PROVIDER_SCHEME_CACHE) >= _PROVIDER_SCHEME_CACHE_MAX:
                oldest_key = next(iter(_PROVIDER_SCHEME_CACHE), None)
                if oldest_key is not None:
                    _PROVIDER_SCHEME_CACHE.pop(oldest_key, None)
            _PROVIDER_SCHEME_CACHE[cache_key] = resolved
    finally:
        with _PROVIDER_SCHEME_CACHE_LOCK:
            _PROVIDER_SCHEME_INFLIGHT.discard(cache_key)
    return resolved


def resolve_provider_url_scheme(value: str) -> str:
    """Pick http/https for a scheme-less service address without blocking an active event loop.

    Local and private hosts are http without probing. Public hosts hit a
    thread-safe bounded cache first; on a running asyncio event loop, a cache
    miss schedules the TCP/TLS probe on a background worker thread instead of
    stalling the event loop for 0.8s.
    """
    host, explicit_port = _parse_provider_host_and_port(value)
    if _LOCAL_PROVIDER_HOST_RE.match(host):
        return "http"
    cache_key = f"{host}:{explicit_port or 0}"
    with _PROVIDER_SCHEME_CACHE_LOCK:
        cached = _PROVIDER_SCHEME_CACHE.get(cache_key)
    if cached:
        return cached
    try:
        running_loop = asyncio.get_running_loop()
    except RuntimeError:
        running_loop = None
    if running_loop is not None:
        should_schedule = False
        with _PROVIDER_SCHEME_CACHE_LOCK:
            if cache_key not in _PROVIDER_SCHEME_INFLIGHT:
                _PROVIDER_SCHEME_INFLIGHT.add(cache_key)
                should_schedule = True
        if should_schedule:
            running_loop.run_in_executor(
                None, _probe_and_cache_provider_scheme, host, explicit_port, cache_key
            )
        return "http" if explicit_port == 80 else "https"
    return _probe_and_cache_provider_scheme(host, explicit_port, cache_key)


async def resolve_provider_url_scheme_async(value: str) -> str:
    """Await scheme probing off the event loop via a worker thread."""
    host, explicit_port = _parse_provider_host_and_port(value)
    if _LOCAL_PROVIDER_HOST_RE.match(host):
        return "http"
    cache_key = f"{host}:{explicit_port or 0}"
    with _PROVIDER_SCHEME_CACHE_LOCK:
        cached = _PROVIDER_SCHEME_CACHE.get(cache_key)
    if cached:
        return cached
    return await asyncio.to_thread(_probe_and_cache_provider_scheme, host, explicit_port, cache_key)


def reset_provider_scheme_cache() -> None:
    """Clear memoized scheme resolutions (test isolation)."""
    with _PROVIDER_SCHEME_CACHE_LOCK:
        _PROVIDER_SCHEME_CACHE.clear()
        _PROVIDER_SCHEME_INFLIGHT.clear()


def provider_recovery_resumed_summary_text(response_language: str | None) -> str:
    if response_language and response_language.lower().startswith("zh"):
        return "Provider 连接已恢复。继续当前学习主线，只完成一个小而可验证的动作。"
    return "Provider connection recovered. Continue the current learning lane with one small, verifiable action."


def provider_recovery_resumed_next_step_text(
    scenario: str,
    response_language: str | None,
) -> str:
    normalized = str(scenario or "").strip().lower()
    if normalized == "remote_workspace":
        return (
            "在你当前的 VS Code 窗口里，带回一个能证明工作区落点的真实信号，比如 Explorer 里的路径、终端里的 `pwd`，"
            "或者左下角的 remote host 标签。"
            if response_language and response_language.lower().startswith("zh")
            else "Return one real boundary signal from the current VS Code window, such as an Explorer path, `pwd`, or the remote host label."
        )
    if normalized == "debug_loop":
        return (
            "告诉我你会先停在哪个断点，以及准备先检查哪一个值、分支或 stack frame。"
            if response_language and response_language.lower().startswith("zh")
            else "Tell me where you will pause first and which single value, branch, or stack frame you expect to inspect."
        )
    if normalized == "function_guidance":
        return (
            "给我函数名，以及你现在就能打开的一个 call site。"
            if response_language and response_language.lower().startswith("zh")
            else "Give me the function name and one call site you can open right now."
        )
    if normalized == "project_adaptation":
        return (
            "告诉我什么必须保持稳定、什么必须改变，以及你想先适配的第一条边界。"
            if response_language and response_language.lower().startswith("zh")
            else "Tell me what must stay stable, what must change, and the first boundary you want to adapt."
        )
    if response_language and response_language.lower().startswith("zh"):
        return "从最近的说明里选一个最小可验证动作，然后带着结果回来。"
    return "Take the smallest verifiable action from the latest explanation, then return with what happened."


def _pedagogy_controls_for_workspace(runtime: TrainerRuntime, workspace_id: str):
    from ..features.learning.pedagogy.evidence_controls import controls_from_profile

    memory = learner_memory_snapshot(runtime, workspace_id)
    return controls_from_profile(getattr(memory, "coaching_adaptation", None))


class _TrainingMintOverlay(TypedDict):
    anchors: dict[str, str]
    leftover: set[str]
    recovered_step: str


def _workspace_training_mint_overlay(
    runtime: TrainerRuntime,
    workspace_id: str,
    request_payload: CardGenerationRequest,
) -> _TrainingMintOverlay:
    """Strip leftover formal title/summary from card mint anchors."""

    repository = getattr(runtime, "repository", None)
    plan = repository.get_latest_plan(workspace_id) if repository is not None else None
    memory = learner_memory_snapshot(runtime, workspace_id)
    workspace = memory.workspace if isinstance(memory.workspace, dict) else {}
    plan_runtime = select_plan_runtime_for_scope(
        workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
        workspace_id,
    ) or {}
    task = normalize_latest_current_task(
        workspace.get(CURRENT_TASK_KEY)
        or workspace.get("current_task")
        or workspace.get("currentTask"),
        workspace_id,
    ) or {}
    task_title = str(task.get("title") or "").strip()
    recovered_step = str(plan_runtime.get("current_step") or "").strip()
    live_plan = formal_plan_is_live_runtime_identity(
        plan=plan,
        runtime=plan_runtime,
        existing=plan_runtime,
        current_step=recovered_step,
    )
    live_task = formal_task_is_live_runtime_identity(
        recovered=bool(plan_runtime),
        runtime_current_step=recovered_step,
        task_title=task_title,
    )
    anchors = live_training_mint_anchors(
        plan=plan,
        runtime=plan_runtime,
        existing=plan_runtime,
        task_title=task_title,
        why_now=request_payload.why_now,
        target_skill=request_payload.target_skill,
        focus_area=request_payload.focus_area,
    )
    leftover = leftover_formal_training_labels(
        plan=plan,
        task_title=task_title,
        live_plan=live_plan,
        live_task=live_task,
    )
    return {
        "anchors": anchors,
        "leftover": leftover,
        "recovered_step": recovered_step,
    }


def _apply_pedagogy_controls_to_card_request(request_payload: CardGenerationRequest, runtime: TrainerRuntime):
    from ..features.learning.pedagogy.evidence_controls import apply_controls_to_context

    controls = _pedagogy_controls_for_workspace(runtime, request_payload.workspace_id)
    if controls is None:
        return request_payload
    difficulty = str(request_payload.difficulty or "").strip().lower()
    if difficulty in {"", "medium"}:
        return apply_controls_to_context(request_payload, controls)
    return request_payload.model_copy(
        update={
            "hint_count": request_payload.hint_count or controls.hint_count,
            "code_reveal": request_payload.code_reveal or controls.code_reveal,
            "practice_type": request_payload.practice_type or controls.practice_type,
            "review_frequency": request_payload.review_frequency or controls.review_frequency,
            "material_recommendation": request_payload.material_recommendation
            or controls.material_recommendation,
            "next_plan_step": request_payload.next_plan_step or controls.next_plan_step,
            "should_reveal_code": (
                request_payload.should_reveal_code
                if request_payload.should_reveal_code is not None
                else controls.should_reveal_code
            ),
            "pedagogy_mode": request_payload.pedagogy_mode or controls.pedagogy_mode,
        }
    )


def _request_is_plan_agent_turn(
    request: TurnRequest | SessionMessageRequest,
    payload: dict | None = None,
) -> bool:
    """Plan discussion and revision share the executable planning loop."""

    if str(getattr(request, "active_view", "") or "").strip().lower() == "plan":
        return True
    if str(getattr(request, "intent", "") or "").strip().lower() == "plan":
        return True
    if not isinstance(payload, dict):
        return False
    raw_intent = str(payload.get("intent") or "").strip().lower()
    if raw_intent == "plan":
        return True
    raw_view = str(payload.get("active_view") or payload.get("activeView") or "").strip().lower()
    return raw_view == "plan"


def _request_is_library_agent_turn(
    request: TurnRequest | SessionMessageRequest,
    payload: dict | None = None,
) -> bool:
    """Resources library work uses the same executable agent loop as formal-plan turns."""

    if str(getattr(request, "active_view", "") or "").strip().lower() == "resources":
        return True
    if str(getattr(request, "intent", "") or "").strip().lower() == "resources":
        return True
    if getattr(request, "resource_composer_intent", None) is not None:
        return True
    if not isinstance(payload, dict):
        return False
    raw_intent = str(payload.get("intent") or "").strip().lower()
    if raw_intent == "resources":
        return True
    raw_view = str(payload.get("active_view") or payload.get("activeView") or "").strip().lower()
    return raw_view == "resources"


def _workspace_snapshot_from_payload(payload: dict | None) -> dict | None:
    if not isinstance(payload, dict):
        return None
    snapshot = payload.get("workspace_file_snapshot") or payload.get("workspaceFileSnapshot")
    return snapshot if isinstance(snapshot, dict) and snapshot else None


def _attach_requested_workspace_files(
    payload: dict[str, object],
    runtime: object,
    workspace_id: str | None,
) -> dict[str, object]:
    getter = getattr(runtime, "requested_workspace_file_paths", None)
    files = cast("list[str]", getter(workspace_id)) if callable(getter) else []
    if not files:
        return payload
    payload["requested_workspace_files"] = list(files)
    payload["requestedWorkspaceFiles"] = list(files)
    return payload


def register_request_workspace_path(
    runtime: object,
    workspace_id: str | None,
    payload: dict | None = None,
    request: object | None = None,
) -> str | None:
    """Register the workspace directory from a chat/turn payload if present.

    A chat/turn payload may introduce a root the sidecar does not know yet, or
    repeat the one it already has. It can never *move* an existing root: roots
    change only through host-authenticated routes (``/session/start``, workspace
    adoption and provisioning). Otherwise any caller that reaches a chat route
    could point the coach's file tools at another directory.
    """
    remember_request_provider(runtime, workspace_id, payload)
    candidates: list[object] = []
    if request is not None:
        candidates.append(getattr(request, "workspace_path", None))
    if isinstance(payload, dict):
        candidates.extend(
            [
                payload.get("workspace_path"),
                payload.get("workspacePath"),
            ]
        )
        ws_ctx = payload.get("workspace_context") or payload.get("workspaceContext")
        if isinstance(ws_ctx, dict):
            candidates.extend([ws_ctx.get("root_path"), ws_ctx.get("rootPath"), ws_ctx.get("workspace_path")])
        ws_snap = payload.get("workspace_file_snapshot") or payload.get("workspaceFileSnapshot")
        if isinstance(ws_snap, dict):
            candidates.extend([ws_snap.get("root_path"), ws_snap.get("rootPath")])
    resolved = next((str(item).strip() for item in candidates if isinstance(item, str) and item.strip()), None)
    if resolved and workspace_id and not _root_already_registered(runtime, workspace_id, resolved):
        register = getattr(runtime, "register_workspace_path", None)
        if callable(register):
            register(workspace_id, resolved)
    return resolved


def remember_request_provider(runtime: object, workspace_id: str | None, payload: dict | None) -> None:
    """Record the provider the UI host named for this workspace, if it named one.

    The sidecar has no provider of its own: the host sends config and key with
    each request. A lane that by design cannot carry them (the browser side
    panel, which must never see a provider key) resolves the workspace's provider
    from this memory. Nothing is recorded for a payload without a provider.
    """
    if not isinstance(payload, dict):
        return
    remember = getattr(runtime, "remember_workspace_provider", None)
    if not callable(remember):
        return
    # Local import: provider_payload imports this module for its URL helpers.
    from .provider_payload import provider_api_key_from_payload, provider_config_from_payload

    provider_config = provider_config_from_payload(payload)
    if provider_config is None:
        return
    remember(workspace_id, provider_config, provider_api_key_from_payload(payload))


def _same_directory(left: str, right: str) -> bool:
    def key(value: str) -> str:
        absolute = os.path.abspath(os.path.expanduser(value))
        try:
            return os.path.normcase(os.path.realpath(absolute))
        except OSError:
            return os.path.normcase(absolute)

    return key(left) == key(right)


def _root_already_registered(runtime: object, workspace_id: str, candidate: str) -> bool:
    """True when a chat/turn payload names a root the sidecar already has.

    Only an *explicitly registered* root counts. The provisioning fallback that
    ``resolve_workspace_path`` offers is not a registration, so the first chat
    payload for a provisioned project still lands as before. Once a root is
    registered a chat payload never rewrites it — not even with another spelling
    of the same directory — so the registered root only ever changes through
    the host-authenticated routes.
    """
    registered = getattr(runtime, "workspace_paths", None)
    if not isinstance(registered, dict):
        return False
    resolve_context_id = getattr(getattr(runtime, "repository", None), "resolve_context_id", None)
    resolved_workspace_id = workspace_id
    if callable(resolve_context_id):
        resolved_workspace_id = resolve_context_id(workspace_id) or workspace_id
    current_text = str(registered.get(resolved_workspace_id) or "").strip()
    if not current_text:
        return False
    if not _same_directory(current_text, candidate):
        logger.warning(
            "Ignored a chat payload that tried to move an already registered workspace root."
        )
    return True


_READONLY_REFUSAL_CLAUSE_RE = re.compile(
    r"^(?:(?:请(?:你)?|请问|帮我|麻烦(?:你)?|能不能|能否|可以|please|(?:can|could|would)\s+you)\s*)*"
    r"(?:我(?:现在|暂时|目前)?(?:不想|不需要|不要|不用)|不要|不用|无需|别|先别|暂不|不想|不需要|"
    r"do\s+not\b|don['’]t\b|never\b|i\s+(?:do\s+not|don['’]t)\s+(?:want|need)\b)",
    re.IGNORECASE,
)
_READONLY_DIRECTIVE_CLAUSE_RE = re.compile(
    r"^(?:(?:请(?:你)?|请问|帮我|麻烦(?:你)?|please|(?:can|could|would)\s+you)\s*)*"
    r"(?:只(?:想|需|要)?(?:解释|说明|讲解|比较|对比|分析|总结|讨论)|"
    r"(?:only|just)\s+(?:explain|compare|analy[sz]e|summari[sz]e|discuss)\b)",
    re.IGNORECASE,
)
_COMPARATIVE_ANALYSIS_RE = re.compile(
    r"比较|对比(?!表)|分析.{0,24}(?:区别|差异|异同)|\b(?:compare|contrast)\b",
    re.IGNORECASE,
)
_CLAUSE_SPLIT_RE = re.compile(r"[，,;；。!?！？\n]+")
_LEADING_CONNECTOR_RE = re.compile(
    r"^(?:(?:然后|再|并且?|但是|而是)|(?:and\s+then|then|and|but|instead)\b)\s*",
    re.IGNORECASE,
)
_QUOTED_INLINE_SPAN_RE = re.compile(
    r"[「『“][^\n]*?[」』”]|\"[^\"\n]*\"|(?<![A-Za-z0-9])'[^'\n]*'(?![A-Za-z0-9])|`[^`\n]+`"
)


def _extract_learner_clauses(message: str) -> list[str]:
    """Return learner-authored clauses, excluding fenced/indented code and block quotes."""
    text = str(message or "").strip()
    if not text:
        return []
    in_fence = False
    learner_lines: list[str] = []
    for line in text.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(("```", "~~~")):
            in_fence = not in_fence
            continue
        if in_fence or stripped.startswith(">") or line.startswith(("    ", "\t")):
            continue
        learner_lines.append(line)
    active_text = _QUOTED_INLINE_SPAN_RE.sub("", "\n".join(learner_lines))
    clauses: list[str] = []
    for raw_clause in _CLAUSE_SPLIT_RE.split(active_text):
        clause = _LEADING_CONNECTOR_RE.sub("", raw_clause.strip()).strip()
        if clause:
            clauses.append(clause)
    return clauses


def _is_readonly_resource_analysis(message: str) -> bool:
    """True only for pure comparative synthesis or explicit read-only refusals."""
    clauses = _extract_learner_clauses(message)
    if not clauses:
        return False
    has_refusal = any(_READONLY_REFUSAL_CLAUSE_RE.match(clause) for clause in clauses)
    has_readonly_directive = any(_READONLY_DIRECTIVE_CLAUSE_RE.match(clause) for clause in clauses)
    non_refusal = [clause for clause in clauses if not _READONLY_REFUSAL_CLAUSE_RE.match(clause)]
    if has_refusal and not non_refusal:
        return True
    if (
        (has_refusal or has_readonly_directive)
        and non_refusal
        and all(_READONLY_DIRECTIVE_CLAUSE_RE.match(clause) for clause in non_refusal)
    ):
        return True
    return bool(non_refusal) and bool(_COMPARATIVE_ANALYSIS_RE.search(", ".join(non_refusal)))


def _request_is_closed_book(
    request: TurnRequest | SessionMessageRequest,
    payload: dict | None = None,
    coach_context: dict[str, object] | None = None,
) -> bool:
    if is_closed_book_turn(coach_context):
        return True
    if isinstance(payload, dict):
        closed_book = (
            payload.get("closed_book_assessment") is True
            or payload.get("closedBookAssessment") is True
        )
        revealed = (
            payload.get("assessment_revealed_answer") is True
            or payload.get("assessmentRevealedAnswer") is True
        )
        if closed_book and not revealed:
            return True
    return bool(getattr(request, "closed_book_assessment", False) is True) and bool(
        getattr(request, "assessment_revealed_answer", False) is not True
    )


def _stamp_library_sandbox_work(
    coach_context: dict[str, object] | None,
    request: TurnRequest | SessionMessageRequest,
    payload: dict | None = None,
) -> None:
    if not isinstance(coach_context, dict):
        return
    snapshot = getattr(request, "workspace_file_snapshot", None)
    if snapshot is None and isinstance(payload, dict):
        snapshot = payload.get("workspace_file_snapshot") or payload.get("workspaceFileSnapshot")
    if isinstance(snapshot, dict) and snapshot:
        coach_context["workspace_file_snapshot"] = snapshot
        if snapshot.get("is_remote") is True:
            coach_context["library_sandbox_work"] = True
    composer = getattr(request, "resource_composer_intent", None)
    mode = str(getattr(composer, "mode", "") or "").strip().lower() if composer is not None else ""
    message_text = str(getattr(request, "message", "") or "")
    is_readonly_analyze = (
        mode == "analyze"
        and not preparation_requested(message_text)
        and _is_readonly_resource_analysis(message_text)
    )
    is_closed_book = _request_is_closed_book(request, payload, coach_context)
    is_library_turn = _request_is_library_agent_turn(request, payload)
    if is_library_turn and not is_readonly_analyze and not is_closed_book:
        coach_context["library_sandbox_work"] = True
        coach_context["explicit_resource_organize"] = True
        coach_context["explicit_learning_note_request"] = True
        coach_context["explicit_lecture_note_save_request"] = True
    if composer is None:
        return
    coach_context["resource_composer_intent"] = {
        "mode": mode,
        "resource_ids": list(getattr(composer, "resource_ids", []) or []),
    }
    if mode == "download" and not is_closed_book:
        coach_context["explicit_resource_import"] = True


def _resolve_agent_loop_enabled(
    request: TurnRequest | SessionMessageRequest,
    coaching_service: ProviderService,
    *,
    stream: bool = False,
    payload: dict | None = None,
    state: Any | None = None,
) -> bool:
    """Choose the tool loop only for requests that need executable tool authority."""
    composer = request.resource_composer_intent
    message_text = str(getattr(request, "message", "") or "")
    attachments = list(getattr(request, "attachments", None) or [])
    has_non_image_attachments = any(getattr(a, "kind", "image") != "image" for a in attachments)
    has_image_only_attachments = bool(attachments) and not has_non_image_attachments
    if has_image_only_attachments and bool(coaching_service.has_usable_credential()):
        return True
    if (
        composer is not None
        and composer.mode == "analyze"
        and not preparation_requested(message_text)
        and _is_readonly_resource_analysis(message_text)
    ):
        return False
    if getattr(request, "use_agent_loop", None) is False:
        return False
    if isinstance(payload, dict) and (
        payload.get("use_agent_loop") is False or payload.get("useAgentLoop") is False
    ):
        return False
    config = getattr(coaching_service, "_config", None)
    capabilities = getattr(config, "capabilities", None) if config is not None else None
    supports_tools = getattr(coaching_service, "supports_executable_tools", None)
    provider_supports_tools = (
        bool(supports_tools())
        if callable(supports_tools)
        else bool(
            coaching_service.has_api_key
            and capabilities is not None
            and bool(getattr(capabilities, "tools", False))
        )
    )
    can_attempt_tools = provider_supports_tools or _provider_can_attempt_autonomous_tools(
        coaching_service
    )
    formal_plan_turn = bool(
        isinstance(request, TurnRequest)
        and request.intent == "plan"
        and request.formal_plan_mutation
    )
    snapshot = getattr(request, "workspace_file_snapshot", None)
    if snapshot is None and isinstance(payload, dict):
        snapshot = payload.get("workspace_file_snapshot") or payload.get("workspaceFileSnapshot")
    remote_workspace_turn = isinstance(snapshot, dict) and snapshot.get("is_remote") is True
    if remote_workspace_turn and can_attempt_tools:
        return True
    if formal_plan_turn:
        # A formal plan is a model-authored mutation. Never silently downgrade
        # it to the local planner when the caller omitted useAgentLoop.
        return provider_supports_tools
    if _request_is_plan_agent_turn(request, payload):
        explicit_flag = request.use_agent_loop
        if explicit_flag is None and isinstance(payload, dict):
            if "use_agent_loop" in payload:
                explicit_flag = payload.get("use_agent_loop")
            elif "useAgentLoop" in payload:
                explicit_flag = payload.get("useAgentLoop")
        if explicit_flag is False:
            return False
        return provider_supports_tools
    if _request_is_library_agent_turn(request, payload):
        if _request_is_closed_book(request, payload):
            return False
        # Resources/library turns run on the unified executable tool lane so
        # the coach can read, edit, reformat, organize, and index `<LibraryRoot>`
        # directly instead of talking about it — including keyed, known
        # tool-capable models before an optional Settings -> Test probe.
        return can_attempt_tools
    if attachments:
        return can_attempt_tools if has_non_image_attachments else bool(coaching_service.has_usable_credential())
    if request.use_agent_loop is not None:
        # Explicit Agent requests must have a verified tools capability in both
        # buffered and streaming paths. The previous non-streaming branch
        # accepted any keyed provider, then failed later inside tool binding.
        return bool(request.use_agent_loop) and provider_supports_tools
    message_text = str(getattr(request, "message", "") or "")
    has_current_file = getattr(request, "current_file", None) is not None
    if can_attempt_tools:
        if (
            _message_requests_single_composer_truth_or_note(message_text)
            or _message_benefits_from_autonomous_tools(
                message_text,
                has_current_file=has_current_file,
            )
            or _session_continuation_benefits_from_tools(message_text, state)
        ):
            return True
        if not provider_supports_tools:
            from ..features.learning.pedagogy.turn_decision import is_exploratory_or_research_query

            if is_exploratory_or_research_query(message_text):
                return True
    # Plan discussion and Training feedback stay on the model stream unless the
    # host asked for tools. Resources/library work is handled above.
    return False


_TOOL_CAPABLE_FAMILY_HINTS = (
    "minimax",
    "deepseek",
    "claude",
    "anthropic",
    "glm",
    "zhipu",
    "bigmodel",
    "qwen",
    "qianwen",
    "dashscope",
    "tongyi",
    "gemini",
    "google",
    "kimi",
    "moonshot",
    "gpt-",
    "chatgpt",
    "o1",
    "o3",
    "o4",
)


def _provider_can_attempt_autonomous_tools(coaching_service: ProviderService) -> bool:
    """Allow read-only workspace/web tools on keyed known-capable profiles before a live probe.

    Legacy OpenAI-compatible profiles saved before v1.5.0 defaulted
    ``capabilities.tools = False`` even for tool-capable models (e.g. MiniMax,
    DeepSeek, Qwen, GLM, Kimi, GPT, Claude, Gemini). Unless a live probe
    explicitly marked tools ``unsupported`` or ``disabled``, let general
    autonomous Chat turns bind read-only tools (and fall back cleanly on HTTP
    400 if an upstream relay rejects tool specs).
    """
    has_cred = getattr(coaching_service, "has_usable_credential", None)
    if callable(has_cred):
        if not has_cred():
            return False
    elif not getattr(coaching_service, "has_api_key", False):
        return False

    truth_map = getattr(coaching_service, "_capability_truth", None)
    if isinstance(truth_map, dict):
        tools_truth = str(truth_map.get("tools") or "").strip().lower()
        if tools_truth in {"unsupported", "disabled"}:
            return False

    config = getattr(coaching_service, "_config", None)
    if config is None:
        return False
    if getattr(getattr(config, "capabilities", None), "tools_override", None) is False:
        return False
    haystack = " ".join(
        str(part or "")
        for part in (
            getattr(config, "model", ""),
            getattr(config, "name", ""),
            getattr(config, "base_url", ""),
        )
    ).lower()
    return any(hint in haystack for hint in _TOOL_CAPABLE_FAMILY_HINTS)


_WORKSPACE_DIR_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_./-])[A-Za-z0-9_.-]{2,}/(?![A-Za-z0-9_./-])"
)
_WORKSPACE_NESTED_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_./-])(?:\.\.?/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]*[_.-][A-Za-z0-9_.-]*/[A-Za-z0-9_./-]+|[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+)(?![A-Za-z0-9_./-])"
)
_URL_IN_MESSAGE_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_CODE_FILE_EXTENSION_RE = re.compile(
    r"(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]+\.(?:"
    r"py|pyi|ts|tsx|js|jsx|mjs|cjs|go|rs|c|cc|cpp|cxx|h|hpp|java|kt|swift|rb|php|"
    r"sh|zsh|bash|md|mdx|json|yaml|yml|toml|ini|cfg|sql|html|css|scss|vue|svelte|"
    r"ipynb|pdf|txt|csv|xml|proto|dockerfile"
    r")(?![A-Za-z0-9_.-])",
    re.IGNORECASE,
)
_CURRENT_FILE_REF_MARKERS = (
    "当前文件",
    "这个文件",
    "这段代码",
    "当前代码",
    "选区",
    "选中代码",
    "this file",
    "current file",
    "this code",
    "selected code",
)
_CONTINUATION_EDGE_RE = re.compile(
    r"[\s`~!@#$%^&*()\-_=+\[\]{};:'\",.<>/?\\|，。！？、；：“”‘’（）【】《》~～·]+"
)
_CONTINUATION_FOLLOWUP_EXACT = frozenset({
    "继续", "继续吧", "继续讲", "继续看", "继续读", "继续走", "继续推进",
    "好", "好的", "好呀", "好啊", "行", "行吧", "可以", "可以的", "嗯", "嗯嗯",
    "是的", "对", "没错", "开始", "开始吧", "来吧", "走起", "上吧",
    "下一步", "然后呢", "接着", "接着来", "接着讲", "接着看", "接着读",
    "展开讲", "展开讲讲", "展开看看", "详细讲讲", "细讲", "具体讲讲",
    "读吧", "读一下", "查吧", "查一下", "看吧", "看一下", "看看吧", "做吧", "执行吧", "按你说的来", "就按这个来",
    "continue", "go ahead", "proceed", "yes", "yeah", "yep", "ok", "okay", "sure",
    "do it", "keep going", "next", "next step", "go on", "start", "let's go", "lets go",
    "read it", "check it", "show me", "elaborate",
})
_CONTINUATION_FOLLOWUP_RE = re.compile(
    r"^(?:好(?:的)?|行|可以|嗯+|对|是的|来吧|开始吧|继续|接着|那就|那我们|按(?:这个|你说的))?"
    r"[，,\s]*(?:继续|接着|开始|来吧|下一步|展开|详细|具体|只追|追一条|先读|先看|读一下|看一下|查一下|执行|往下|"
    r"continue|go\s+ahead|proceed|keep\s+going|next\s+step|read\s+it|check\s+it)",
    re.IGNORECASE,
)


def _is_continuation_or_followup_message(message: str) -> bool:
    cleaned = " ".join(str(message or "").split()).strip()
    if not cleaned or len(cleaned) > 60:
        return False
    stripped = _CONTINUATION_EDGE_RE.sub(" ", cleaned.lower()).strip()
    if not stripped:
        return False
    if stripped in _CONTINUATION_FOLLOWUP_EXACT:
        return True
    return bool(_CONTINUATION_FOLLOWUP_RE.search(cleaned))


def _session_context_signals_tool_work(state: Any) -> bool:
    snapshot = getattr(state, "snapshot", None)
    if snapshot is None:
        return False
    messages = getattr(snapshot, "messages", None) or []
    recent_assistants = [
        msg for msg in messages if str(getattr(msg, "role", "") or "") == "assistant"
    ][-2:]
    for msg in reversed(recent_assistants):
        meta = getattr(msg, "metadata", None)
        if isinstance(meta, dict):
            if meta.get("agent_loop") or meta.get("agentLoop"):
                return True
            parts = meta.get("parts")
            if isinstance(parts, list) and any(
                isinstance(part, dict) and str(part.get("type") or "") in {"tool_call", "tool_result"}
                for part in parts
            ):
                return True
            for meta_key in ("coach_focus", "next_step_hint", "coach_turn"):
                block = meta.get(meta_key)
                if isinstance(block, dict):
                    for text_key in ("current_focus", "next_step", "summary", "prompt", "resume_thread", "focus_area"):
                        snippet = str(block.get(text_key) or "").strip()
                        if snippet and _message_benefits_from_autonomous_tools(snippet):
                            return True
        content = str(getattr(msg, "content", "") or "").strip()
        if content and _message_benefits_from_autonomous_tools(content):
            return True
    memory = getattr(snapshot, "memory", None)
    active_thread = getattr(memory, "active_thread", None) if memory is not None else None
    if active_thread is not None:
        for attr in ("current_focus", "next_step", "summary", "focus_area", "topic", "title"):
            val = (
                active_thread.get(attr)
                if isinstance(active_thread, dict)
                else getattr(active_thread, attr, None)
            )
            snippet = str(val or "").strip()
            if snippet and _message_benefits_from_autonomous_tools(snippet):
                return True
    return False


def _session_continuation_benefits_from_tools(message: str, state: Any | None) -> bool:
    """Keep executable tools bound when the learner confirms or continues an active code/library/research step."""
    if state is None:
        return False
    if not _is_continuation_or_followup_message(message):
        return False
    return _session_context_signals_tool_work(state)


def _message_benefits_from_autonomous_tools(
    message: str,
    *,
    has_current_file: bool = False,
) -> bool:
    """Enable read-only workspace/web tools for codebase, debugging, verification, and research turns."""
    from ..features.learning.pedagogy.turn_decision import (
        is_casual_greeting_or_smalltalk,
        is_exploratory_or_research_query,
    )
    from ..llm.learning_intent_cues import message_requests_learning_management

    cleaned = " ".join(str(message or "").split()).strip()
    if not cleaned or is_casual_greeting_or_smalltalk(cleaned):
        return False
    if is_exploratory_or_research_query(cleaned) or message_requests_learning_management(cleaned):
        return True
    if _URL_IN_MESSAGE_RE.search(cleaned):
        return True
    if _CODE_FILE_EXTENSION_RE.search(cleaned):
        return True
    if _WORKSPACE_DIR_PATH_RE.search(cleaned) or _WORKSPACE_NESTED_PATH_RE.search(cleaned):
        return True
    lowered = cleaned.lower()
    if has_current_file and any(marker in lowered for marker in _CURRENT_FILE_REF_MARKERS):
        return True
    autonomous_markers = (
        # Workspace / repo / code structure & inspection
        "这个项目",
        "当前项目",
        "这个文件夹",
        "当前文件夹",
        "工作区",
        "当前目录",
        "项目目录",
        "代码库",
        "仓库",
        "源码",
        "文件结构",
        "项目结构",
        "项目架构",
        "仓库架构",
        "代码架构",
        "哪些文件",
        "哪个文件",
        "哪一行",
        "定义在哪",
        "调用链",
        "依赖关系",
        "看一下代码",
        "看看代码",
        "查一下代码",
        "读一下",
        "所属分支",
        "当前分支",
        "git ",
        "readme",
        "makefile",
        "dockerfile",
        "pyproject",
        "package.json",
        "cargo.toml",
        "go.mod",
        "this project",
        "this folder",
        "this repo",
        "this repository",
        "workspace",
        "directory",
        "codebase",
        "file tree",
        "which file",
        "read the file",
        "check the code",
        "inspect the code",
        # Debugging, errors, testing & verification
        "报错",
        "traceback",
        "stack trace",
        "排查",
        "定位问题",
        "调试一下",
        "跑不通",
        "编译失败",
        "类型报错",
        "跑测试",
        "跑一下测试",
        "运行测试",
        "验证一下代码",
        "检查一下代码",
        "pytest",
        "vitest",
        "cargo test",
        "go test",
        "run test",
        "run tests",
        "debug this",
        # Library, lesson prep, notes & learning truth
        "备课",
        "讲稿",
        "备课简报",
        "资料库",
        "导出",
        "写个笔记",
        "记个笔记",
        "存到笔记",
        "保存到笔记",
        "我的笔记",
        "我的资料",
        "lesson prep",
        "lesson plan",
        "save a note",
        "my notes",
        "my library",
    )
    return any(marker in lowered for marker in autonomous_markers)


_SINGLE_COMPOSER_TRUTH_QUERY_RE = re.compile(
    r"完整(?:学习)?(?:计划|路线)|哪些阶段|完成了哪些|掌握(?:度|进度).{0,8}(?:证据|依据)"
    r"|具体(?:验证)?证据|复习依据"
    r"|(?:all|completed)\s+stages|learning\s+roadmap|mastery\s+evidence|review\s+(?:reason|basis)"
    r"|etapas?\s+(?:completadas?|del\s+plan)|ruta\s+de\s+aprendizaje|evidencia\s+de\s+dominio"
    r"|étapes?\s+(?:terminées?|complètes?|du\s+plan)|feuille\s+de\s+route|preuve\s+de\s+maîtrise"
    r"|abgeschlossene\s+phasen|alle\s+phasen|lernplan|beherrschungsnachweis|verifikationsnachweis"
    r"|全ステージ|完了した(?:段階|ステージ)|学習(?:ロードマップ|計画全体)|習得の(?:根拠|証拠)"
    r"|전체\s*(?:단계|학습\s*계획)|완료한\s*단계|숙달\s*(?:근거|증거)"
    r"|etapas?\s+(?:concluídas|do\s+plano)|trilha\s+de\s+aprendizado|evidência\s+de\s+domínio",
    re.IGNORECASE,
)


def _message_requests_single_composer_truth_or_note(message: str) -> bool:
    text = str(message or "").strip()
    if not text:
        return False
    return bool(
        message_requests_lecture_note_save(text)
        or _SINGLE_COMPOSER_TRUTH_QUERY_RE.search(text)
    )


def _request_requires_agent_tools(request: TurnRequest | SessionMessageRequest) -> bool:
    """Return whether a request needs verified executable tool authority."""
    formal_plan_turn = bool(
        isinstance(request, TurnRequest)
        and request.intent == "plan"
        and request.formal_plan_mutation
    )
    # Image attachments use the independent vision gate; file attachments
    # require verified tools because they need grounded file access.
    if formal_plan_turn:
        return True
    if request.attachments:
        return any(getattr(attachment, "kind", "image") == "file" for attachment in request.attachments)
    return request.use_agent_loop is True


def _normalize_resource_turn_request(request: TurnRequest) -> TurnRequest:
    """Treat the Resources composer lane as a grounded coach turn internally."""
    composer = request.resource_composer_intent
    is_prep = preparation_requested(request.message)
    if (
        not request.formal_plan_mutation
        and request.intent in {"coach", "resources"}
        and request.active_view in {None, "coach", "plan", "progress", "resources"}
        and (composer is None or composer.mode in {"locate", "analyze"})
        and is_prep
    ):
        request = request.model_copy(update={
            "resource_composer_intent": ResourceComposerIntent(
                mode="analyze", resourceIds=composer.resource_ids if composer else request.resource_ids,
            ),
            # Autonomous lesson prep needs web_fetch + library tools instead of failing
            # closed with needs_sources when the library is not pre-populated.
            "intent": "coach",
            "formal_plan_mutation": False,
            "use_agent_loop": True if request.use_agent_loop is None else request.use_agent_loop,
        })
        return request
    if composer is not None and composer.mode == "analyze":
        if not _is_readonly_resource_analysis(request.message):
            return request.model_copy(update={
                "resource_composer_intent": ResourceComposerIntent(
                    mode="organize",
                    resourceIds=composer.resource_ids or request.resource_ids,
                ),
                "intent": "coach",
                "formal_plan_mutation": False,
                "use_agent_loop": True if request.use_agent_loop is None else request.use_agent_loop,
            })
        return request.model_copy(update={
            "intent": "coach",
            "formal_plan_mutation": False,
            "use_agent_loop": False if request.use_agent_loop is None else request.use_agent_loop,
        })
    if request.intent != "resources":
        return request
    return request.model_copy(update={"intent": "coach"})


def overlay_session_response_honesty_stamps(
    payload: dict[str, object],
    *,
    pressure_blocks: bool = False,
    streak_blocks: bool = False,
    recovered_leftover: bool = False,
) -> dict[str, object]:
    """Fail-closed: ensure honesty stamps on a (possibly cached) session payload.

    Completed-session request dedup must not serve an older snapshot that dropped
    pressure/streak mint-blocks or leftover-not-live recovered after a later hydrate.
    Stamps are additive only (never cleared).
    """
    if not pressure_blocks and not streak_blocks and not recovered_leftover:
        return payload

    out = copy.deepcopy(payload)

    def _stamp_mapping(target: dict[str, object]) -> None:
        if pressure_blocks:
            target["pressure_blocks_live_object_mint"] = True
        if streak_blocks:
            target["streak_blocks_live_object_mint"] = True

    if pressure_blocks or streak_blocks:
        raw_agent_meta = out.get("agent_meta")
        if not isinstance(raw_agent_meta, dict):
            raw_agent_meta = out.get("agent")
        agent_meta: dict[str, object] = (
            dict(raw_agent_meta) if isinstance(raw_agent_meta, dict) else {"agentic": False}
        )
        _stamp_mapping(agent_meta)
        out["agent_meta"] = agent_meta
        out["agent"] = agent_meta

        coach_turn = out.get("coach_turn")
        if isinstance(coach_turn, dict):
            coach_turn = dict(coach_turn)
            out["coach_turn"] = coach_turn
            ctx = coach_turn.get("coach_context") or coach_turn.get("coachContext")
            if not isinstance(ctx, dict):
                ctx = {}
            else:
                ctx = dict(ctx)
            coach_turn["coach_context"] = ctx
            _stamp_mapping(ctx)

        reply = out.get("reply")
        if isinstance(reply, dict):
            reply = dict(reply)
            out["reply"] = reply
            meta = reply.get("metadata")
            if not isinstance(meta, dict):
                meta = {}
            else:
                meta = dict(meta)
            reply["metadata"] = meta
            focus = meta.get("coach_focus") or meta.get("coachFocus")
            if not isinstance(focus, dict):
                focus = {}
            else:
                focus = dict(focus)
            meta["coach_focus"] = focus
            _stamp_mapping(focus)

    if recovered_leftover:
        snapshot = out.get("snapshot")
        if isinstance(snapshot, dict):
            snapshot = dict(snapshot)
            out["snapshot"] = snapshot
            status = snapshot.get("plan_runtime_status") or snapshot.get("planRuntimeStatus")
            if not isinstance(status, dict):
                status = {}
            else:
                status = dict(status)
            snapshot["plan_runtime_status"] = status
            status["recovered"] = True

    return out


