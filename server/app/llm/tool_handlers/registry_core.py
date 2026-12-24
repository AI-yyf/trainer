"""Trainer coach tool registry.

This module turns Trainer's existing services (memory, planner, training cards,
resources, evaluator) into first-class **tools** the LLM can call inside an
agent loop. Each tool is described by a JSON Schema (so we can format it for
OpenAI / Anthropic / Gemini protocols) and a handler that executes against the
shared :class:`~app.api.runtime.TrainerRuntime` instance.

Design goals:

* **Coach-first**: tools surface evidence, propose plans, generate cards. They
  do **not** edit user code; that stays the learner's job.
* **Read-mostly with audit-friendly writes**: every write tool returns the
  delta it persisted so the agent loop can describe it back to the learner.
* **Resilient**: handlers convert exceptions into structured error payloads so
  one failing tool never aborts the loop.
* **Schema-driven**: each tool publishes a JSON Schema usable for
  ``response_format`` / ``tools=`` injection.

The registry stays focused: gather evidence, work the managed resource sandbox,
and commit explicit plan/library writes — never the learner's project code.
"""

from __future__ import annotations

import fnmatch
import inspect
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, cast

from .argument_parsing import (
    coerce_arguments_for_schema,
    coerce_tool_arguments_dict,
    normalize_relative_posix_path,
)

logger = logging.getLogger("trainer.llm.tools")

_CARD_AND_REVIEW_TASK_ACTIONS: frozenset[str] = frozenset({
    "create_review_card", "generate_review_card", "create_flashcard", "generate_flashcard", "create_quiz", "generate_quiz",
    "create_practice_card", "generate_practice_card", "schedule_review", "enqueue_review", "record_review", "update_review",
    "clear_learning_state", "clear_plan", "clear_training", "clear_reviews", "archive_card", "skip_card", "forget_memory", "update_goal", "clear_goal",
})




PROJECT_WRITE_TOOL_NAMES: frozenset[str] = frozenset({
    "write_file",
    "apply_patch",
    "edit_file",
    "insert_code",
    "execute_command",
    "run_command",
})


JsonSchema = dict[str, Any]


ToolHandler = Callable[["ToolContext", dict[str, Any]], Any]


@dataclass
class ToolContext:
    """Runtime context handed to every tool invocation.

    ``runtime`` is the live :class:`TrainerRuntime` (typed loosely to avoid an
    import cycle). ``workspace_id`` / ``session_id`` scope side effects.
    """

    runtime: Any
    workspace_id: str
    session_id: str | None = None
    profile: Any = None
    response_language: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class ToolDefinition:
    """A single LLM-callable tool."""

    name: str
    description: str
    parameters: JsonSchema
    handler: ToolHandler
    coach_only: bool = False
    """If True, this tool may only run when the learner has explicitly opted in
    (e.g. coach mode, not a hands-off run). The agent loop is responsible for
    enforcing this."""

    def schema_for(self, protocol: str) -> dict[str, Any]:
        """Return the tool definition formatted for the requested protocol."""
        if protocol in {"openai_chat_completions", "openai_chat_completions_compatible"}:
            return {
                "type": "function",
                "function": {
                    "name": self.name,
                    "description": self.description,
                    "parameters": self.parameters,
                },
            }
        if protocol == "openai_responses":
            return {
                "type": "function",
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            }
        if protocol == "anthropic_messages":
            return {
                "name": self.name,
                "description": self.description,
                "input_schema": self.parameters,
            }
        if protocol == "gemini_generate_content":
            return {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            }
        # Fallback: OpenAI chat shape works for most compatible providers.
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


class ToolRegistry:
    """Container of available tools, keyed by name."""

    def __init__(self, tools: Iterable[ToolDefinition] | None = None) -> None:
        self._tools: dict[str, ToolDefinition] = {}
        for tool in tools or ():
            self.register(tool)

    def register(self, tool: ToolDefinition) -> None:
        if tool.name in self._tools:
            raise ValueError(f"Duplicate tool name: {tool.name}")
        self._tools[tool.name] = tool

    def get(self, name: str) -> ToolDefinition | None:
        return self._tools.get(name)

    def names(self) -> list[str]:
        return list(self._tools.keys())

    def as_protocol_schemas(
        self,
        protocol: str,
        *,
        allow_coach_only: bool = False,
        allowed_tool_names: Iterable[str] | None = None,
        denied_tool_names: Iterable[str] | None = None,
        explicit_training_card_request: bool = False,
        formal_plan_mutation: bool = False,
        explicit_learning_note_request: bool = False,
        explicit_lecture_note_save_request: bool = False,
        explicit_resource_import: bool = False,
        explicit_resource_organize: bool = False,
        live_formal_plan_for_task_mint: bool = False,
        orthogonal_only: bool = False,
        stabilize_orthogonal_schema: bool = False,
        closed_book_assessment: bool = False,
    ) -> list[dict[str, Any]]:
        allowed = _tool_name_allowlist(allowed_tool_names)
        if allowed is not None and len(allowed) == 0:
            return []
        if orthogonal_only and allowed is None:
            from ..tool_primitives import ORTHOGONAL_PRIMITIVE_SET

            allowed = set(ORTHOGONAL_PRIMITIVE_SET)
        denied = _tool_name_allowlist(denied_tool_names) or set()
        # Learning OS: never expose project/business-code writers to the coach agent.
        denied.update(PROJECT_WRITE_TOOL_NAMES)
        # Composer chat / ReAct never mints; POST /training/generate-card binds ids.
        denied.add("generate_training_card")
        _ = (
            explicit_training_card_request,
            explicit_resource_import,
            explicit_resource_organize,
            formal_plan_mutation,
            explicit_learning_note_request,
            explicit_lecture_note_save_request,
            live_formal_plan_for_task_mint,
        )

        if stabilize_orthogonal_schema and allowed:
            from ..tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES, ORTHOGONAL_PRIMITIVE_SET

            if allowed.issubset(ORTHOGONAL_PRIMITIVE_SET) and all(
                self._tools.get(prim) is not None for prim in ORTHOGONAL_PRIMITIVE_NAMES
            ):
                # Keep the byte-invariant 15-tool array on full turns (KV-cache warm),
                # while narrowed / closed-book turns expose ONLY the allowed subset so
                # we never advertise tools that invoke() immediately rejects.
                use_lean_profile = closed_book_assessment or allowed < ORTHOGONAL_PRIMITIVE_SET
                selected_prims = (
                    [p for p in ORTHOGONAL_PRIMITIVE_NAMES if p in allowed and p not in denied]
                    if use_lean_profile
                    else list(ORTHOGONAL_PRIMITIVE_NAMES)
                )
                stable_schemas = [self._tools[p].schema_for(protocol) for p in selected_prims]
                if not closed_book_assessment and not use_lean_profile:
                    for tool in self._tools.values():
                        if tool.name.startswith("mcp_") and (allow_coach_only or not tool.coach_only) and tool.name not in denied:
                            stable_schemas.append(tool.schema_for(protocol))
                return stable_schemas

        return [
            tool.schema_for(protocol)
            for tool in self._tools.values()
            if (allow_coach_only or not tool.coach_only)
            and (
                allowed is None
                or tool.name in allowed
                or (bool(allowed) and not closed_book_assessment and tool.name.startswith("mcp_"))
            )
            and tool.name not in denied
        ]

    async def invoke(
        self,
        context: ToolContext,
        name: str,
        arguments: dict[str, Any] | str | None,
    ) -> dict[str, Any]:
        if name in PROJECT_WRITE_TOOL_NAMES:
            return _refusal(
                "tool_not_available",
                "Coach tools must not silently write learner project or business code.",
            )
        parsed_arguments = _coerce_arguments(arguments)
        # Backward-compatible internal alias routing for legacy `learning_action`
        # callers/tests; the schema is never advertised to models.
        legacy_learning_action_target: str | None = None
        if name == "learning_action" and self._tools.get("learning_action") is None:
            action_key = str(parsed_arguments.get("action") or "").strip().lower()
            action_map = {
                "save_formal_plan": "save_formal_plan",
                "record_note": "record_learning_note",
                "specify_task": "manage_learning_task",
                "next_task": "manage_learning_task",
                "invoke_skill": "invoke_skill",
                "remember_personal_memory": "remember_personal_memory",
                "generate_image": "generate_image",
            }
            legacy_learning_action_target = action_map.get(action_key)
        allowed = _tool_name_allowlist(context.extra.get("allowed_tool_names"))
        if allowed is not None:
            alias_ok = (
                legacy_learning_action_target is not None
                and legacy_learning_action_target in allowed
            ) or (
                name == "save_formal_plan" and "learning_action" in allowed
            )
            closed_book_active = bool(context.extra.get("closed_book_assessment")) and not bool(context.extra.get("assessment_revealed_answer"))
            conceptual_allowed = (
                name in {"generate_image", "invoke_skill", "remember_personal_memory"}
                and bool(allowed)
                and (
                    len(allowed) >= 4
                    or bool(allowed & {"learning_inspect", "project_read", "library_read"})
                )
                and not closed_book_active
                and not bool(context.extra.get("stabilize_orthogonal_schema") is False)
            )
            from ..tool_primitives import ORTHOGONAL_PRIMITIVE_SET as _ORTHO_SET

            narrow_lean = context.extra.get("stabilize_orthogonal_schema") is not False and allowed < _ORTHO_SET
            mcp_ok = bool(allowed) and not closed_book_active and not narrow_lean and name.startswith("mcp_")
            if name not in allowed and not alias_ok and not conceptual_allowed and not mcp_ok:
                return _refusal(
                    "tool_not_available",
                    "This tool is not available for the current coaching turn.",
                )
        if name == "learning_action" and self._tools.get("learning_action") is None:
            if legacy_learning_action_target is not None and self._tools.get(legacy_learning_action_target) is not None:
                forwarded_args = dict(parsed_arguments)
                if legacy_learning_action_target != "manage_learning_task":
                    forwarded_args.pop("action", None)
                res = await self.invoke(context, legacy_learning_action_target, forwarded_args)
                if isinstance(res, dict):
                    res = dict(res)
                    res["action"] = str(parsed_arguments.get("action") or "").strip().lower()
                return res
            from ..tool_primitives import _handle_learning_action

            return await _handle_learning_action(context, parsed_arguments)

        denied = _tool_name_allowlist(context.extra.get("denied_tool_names")) or set()
        denied.update(PROJECT_WRITE_TOOL_NAMES)
        if name == "generate_training_card" and not _explicit_training_card_request_allowed(context):
            return _refusal(
                "explicit_training_card_request_required",
                "generate_training_card is only available when the learner "
                "explicitly asked to create or generate a training card.",
            )
        task_action = str(parsed_arguments.get("action") or "").strip().lower()
        needs_live_plan = name in {"specify_task", "next_task"} or (
            name == "manage_learning_task" and task_action not in _CARD_AND_REVIEW_TASK_ACTIONS
        )
        if needs_live_plan and not _task_mint_tool_allowed(context):
            return _refusal(
                "live_formal_plan_required",
                f"{name} requires a live-bound formal plan and must not invent "
                "a TaskSpec, second plan, or training card.",
            )
        if name == "save_formal_plan" and not _formal_plan_mutation_allowed(context):
            return _refusal(
                "formal_plan_mutation_required",
                "This write is only available during an explicit formal plan turn.",
            )
        if name == "run_rubric_review" and not _rubric_review_allowed(context):
            return _refusal(
                "rubric_review_not_allowed",
                "run_rubric_review is only available in a host-gated practice "
                "turn with a card rubric attached; it never runs speculatively.",
            )
        organize_action = str(parsed_arguments.get("action") or "").strip().lower()
        if (
            name in denied
            or (
                name == "library_organize"
                and "organize_resources" in denied
                and organize_action in {"", "organize", "organize_resources"}
            )
        ) and not (
            name == "save_formal_plan" and _formal_plan_mutation_allowed(context)
        ) and not (
            name == "record_learning_note" and _explicit_learning_note_request_allowed(context)
        ) and not (
            name == "save_lecture_note" and _explicit_lecture_note_save_allowed(context)
        ):
            return _refusal("tool_not_available", "This tool is not available for the current coaching turn.")
        tool = self._tools.get(name)
        if tool is None:
            return _refusal(
                "unknown_tool",
                f"Tool {name!r} is not registered.",
                available=list(self._tools.keys()),
            )
        parsed_arguments = coerce_arguments_for_schema(parsed_arguments, tool.parameters)
        if tool.coach_only and not _coach_only_tools_allowed(context):
            return _refusal(
                "coach_only_tool_not_allowed",
                f"Tool {name!r} changes coach memory or training state and is only "
                "available in an explicit coach-enabled turn.",
            )
        if name == "record_learning_note" and not _explicit_learning_note_request_allowed(context):
            return {
                "ok": False,
                "error": "explicit_learning_note_request_required",
                "detail": (
                    "record_learning_note is only available when the learner "
                    "explicitly asked to record or save a learning note."
                ),
            }
        from ..harness import (
            invalidate_sandbox_operations,
            lookup_sandbox_operation,
            sandbox_operation_key,
            store_sandbox_operation,
        )

        operation_key = sandbox_operation_key(context.workspace_id, name, parsed_arguments)
        stateful_research_tool = name in {
            "search_learning_materials",
            "assess_research_evidence",
        } or (
            name == "web_fetch"
            and str(parsed_arguments.get("action") or "").strip().lower()
            in {"learning_materials", "assess_evidence"}
        )
        expected_path = (
            str(parsed_arguments.get("path") or "").strip() or None
            if isinstance(parsed_arguments, dict)
            else None
        )
        raw_expected_content = (
            parsed_arguments.get("content") if isinstance(parsed_arguments, dict) else None
        )
        expected_content = (
            raw_expected_content if isinstance(raw_expected_content, str) else None
        )
        if not stateful_research_tool:
            cached = lookup_sandbox_operation(
                context.runtime,
                operation_key,
                workspace_id=context.workspace_id,
                expected_path=expected_path,
                expected_content=expected_content,
            )
            if cached is not None:
                replayed = dict(cached)
                replayed["replayed"] = True
                replayed.setdefault("ok", True)
                return replayed
        try:
            result = tool.handler(context, parsed_arguments)
            if inspect.isawaitable(result):
                result = await result
            if not isinstance(result, dict):
                result = {"ok": True, "value": result}
            else:
                result = dict(result)
                result.setdefault("ok", True)
            if not stateful_research_tool:
                if operation_key is not None:
                    store_sandbox_operation(context.runtime, operation_key, result)
                elif result.get("ok") is True and name in {
                    "library_write",
                    "library_exec",
                    "library_organize",
                    "web_fetch",
                    "generate_image",
                    "organize_resources",
                    "curate_library_resources",
                    "delete_resource",
                    "restore_resource",
                    "save_lecture_note",
                    "import_resource_url",
                    "import_workspace_file",
                    "index_sandbox_file",
                }:
                    invalidate_sandbox_operations(context.runtime, context.workspace_id)
            return _mark_refusal(result)
        except Exception as exc:  # pragma: no cover - belt and braces
            logger.exception("tool_invocation_failed", extra={"tool": name})
            return {
                "ok": False,
                "error": exc.__class__.__name__,
                "detail": str(exc),
            }


_REFUSAL_ERROR_PATTERN = re.compile(r"(_required|_not_allowed|_not_available|_disabled)$|^unknown_tool$")


def _refusal(error: str, detail: str, **extra: Any) -> dict[str, Any]:
    """A step the turn was not allowed to run: the gate said no, and will again."""

    return {"ok": False, "error": error, "detail": detail, "skipped": True, **extra}


def _mark_refusal(result: dict[str, Any]) -> dict[str, Any]:
    """Say of a handler's own gate result that the step was not run.

    The trail tells a refusal apart from a step that ran and failed: the
    learner is never asked to try again what the turn was not permitted to do.
    """

    if result.get("ok") is False and "skipped" not in result:
        error = str(result.get("error") or "")
        if _REFUSAL_ERROR_PATTERN.search(error):
            result["skipped"] = True
    return result


def _tool_name_allowlist(value: object) -> set[str] | None:
    if not isinstance(value, (list, tuple, set, frozenset)):
        return None
    return {item.strip() for item in value if isinstance(item, str) and item.strip()}


def _coach_only_tools_allowed(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    return extra.get("allow_coach_only_tools") is True


def _explicit_training_card_request_allowed(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    if extra.get("explicit_training_card_request") is True:
        return True
    from ...features.learning.training.card_request import message_requests_explicit_training_card

    return message_requests_explicit_training_card(extra.get("learner_message"))


def _formal_plan_mutation_allowed(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    return extra.get("formal_plan_mutation") is True


def _rubric_review_allowed(context: ToolContext) -> bool:
    """Host-gated rubric review (P2 #15): same explicit-flag pattern as the
    formal-plan write gate. The host sets this only when the turn carries a
    practice verification context with a card rubric, so the coach cannot run
    rubric reviews speculatively in ordinary chat."""
    extra = context.extra if isinstance(context.extra, dict) else {}
    return extra.get("rubric_review_allowed") is True


def _task_mint_tool_allowed(context: ToolContext) -> bool:
    """Fail-closed: same live-plan identity as HTTP /task/next and /task/specify."""
    extra = context.extra if isinstance(context.extra, dict) else {}
    if extra.get("pressure_blocks_live_object_mint") is True:
        return False
    if extra.get("streak_blocks_live_object_mint") is True:
        return False
    if extra.get("closed_loop_return_blocks_task_mint") is True:
        return False
    live_plan = _live_formal_plan_for_task_mint(context)
    return live_plan is not None


def _live_formal_plan_for_task_mint(context: ToolContext) -> Any | None:
    leftover_plan, leftover_runtime, _leftover_task = _leftover_training_persist_identity(context)
    if leftover_plan is None or not leftover_runtime:
        return None
    from ...core.workspace_scope_runtime import leftover_formal_plan_is_live_for_fill

    if not leftover_formal_plan_is_live_for_fill(
        plan=leftover_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
    ):
        return None
    return leftover_plan


def _persist_minted_task_on_sessions(context: ToolContext, task: Any, live_plan: Any) -> None:
    runtime = context.runtime
    if runtime is None:
        return
    workspace_id = context.workspace_id
    from ...core.workspace_scope_runtime import stamp_produced_workspace_record

    stamped_task = stamp_produced_workspace_record(task, workspace_id)
    stamped_plan = stamp_produced_workspace_record(live_plan, workspace_id)
    memory_service = getattr(runtime, "memory_service", None)
    if memory_service is not None:
        persist = getattr(memory_service, "persist_turn_context_pressure", None)
        if callable(persist):
            persist(workspace_id, current_task=stamped_task)
    for session_state in getattr(runtime, "sessions", {}).values():
        if getattr(session_state, "workspace_id", None) != workspace_id:
            continue
        session_state.snapshot.current_task = stamped_task
        if session_state.snapshot.plan is None:
            session_state.snapshot.plan = stamped_plan.model_copy(deep=True) if hasattr(stamped_plan, "model_copy") else stamped_plan
        save = getattr(runtime, "save_session_state", None)
        if callable(save):
            save(session_state.session_id)


def _explicit_learning_note_request_allowed(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    if extra.get("explicit_learning_note_request") is True:
        return True
    from ...features.learning.memory.turn_memory import message_requests_explicit_learning_note

    return message_requests_explicit_learning_note(extra.get("learner_message"))


def _explicit_lecture_note_save_allowed(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    if extra.get("explicit_lecture_note_save_request") is True or extra.get("explicit_learning_note_request") is True:
        return True
    from ...features.learning.memory.turn_memory import (
        message_requests_explicit_learning_note,
        message_requests_lecture_note_save,
    )

    learner_message = extra.get("learner_message")
    return message_requests_lecture_note_save(learner_message) or message_requests_explicit_learning_note(
        learner_message
    )


def resource_write_explicitly_requested(extra: dict[str, Any] | None, *, mode: str) -> bool:
    payload = extra if isinstance(extra, dict) else {}
    active_view = str(payload.get("active_view") or "").strip().lower()
    intent = payload.get("resource_composer_intent")
    model_dump = getattr(intent, "model_dump", None)
    if callable(model_dump):
        try:
            intent = model_dump()
        except Exception as exc:
            logger.debug("Suppressed exception in registry_core: %s", exc)
            intent = None
    if not isinstance(intent, dict):
        return False
    intent_mode = str(intent.get("mode") or "").strip().lower()
    if intent_mode != mode:
        return False
    msg = str(payload.get("learner_message") or "")
    return active_view == "resources" or payload.get("library_sandbox_work") is True or bool(
        re.search(r"资料库|资源库|\b(?:my|the)\s+library\b", msg, re.IGNORECASE)
    )


def _coerce_arguments(arguments: dict[str, Any] | str | None) -> dict[str, Any]:
    return coerce_tool_arguments_dict(arguments)


def _string(prop_description: str, *, default: Any = None) -> JsonSchema:
    return {"type": "string", **({"description": prop_description} if prop_description else {}), **({"default": default} if default is not None else {})}


def _enum(prop_description: str, values: list[str]) -> JsonSchema:
    return {"type": "string", **({"description": prop_description} if prop_description else {}), "enum": values}


def _resolve_workspace_root(context: ToolContext) -> Path | None:
    runtime = context.runtime
    if runtime is None:
        return None
    workspace_path = None
    try:
        workspace_path = runtime.resolve_workspace_path(context.workspace_id)
    except Exception as exc:
        logger.debug("Suppressed exception in registry_core: %s", exc)
        workspace_path = None
    if workspace_path is None:
        return None
    raw = str(workspace_path).strip()
    if not raw or "://" in raw:
        return None
    try:
        root = Path(raw).expanduser().resolve()
    except Exception as exc:
        logger.debug("Suppressed exception in registry_core: %s", exc)
        return None
    if not root.exists() or not root.is_dir():
        return None
    return root


def _safe_path_under(root: Path | None, candidate: str) -> Path | None:
    if not candidate:
        return None
    try:
        target = Path(candidate).expanduser()
    except Exception as exc:
        logger.debug("Suppressed exception in registry_core: %s", exc)
        return None
    if not target.is_absolute() and root is not None:
        target = root / target
    try:
        target = target.resolve()
    except Exception as exc:
        logger.debug("Suppressed exception in registry_core: %s", exc)
        return None
    if root is None:
        return target
    try:
        target.relative_to(root)
    except ValueError:
        return None
    return target


def _workspace_file_snapshot(context: ToolContext) -> dict[str, Any]:
    extra = context.extra if isinstance(context.extra, dict) else {}
    snapshot = extra.get("workspace_file_snapshot")
    payload = dict(snapshot) if isinstance(snapshot, dict) else {}
    contents = payload.get("contents")
    fulfill = getattr(context.runtime, "fulfill_requested_workspace_files", None) if context.runtime is not None else None
    if callable(fulfill) and isinstance(contents, dict):
        fulfill(context.workspace_id, contents.keys())
    return payload


def _normalize_workspace_relpath(path_raw: str) -> str:
    return normalize_relative_posix_path(path_raw)


def _snapshot_file_record(context: ToolContext, path_raw: str) -> dict[str, Any] | None:
    from urllib.parse import unquote, urlsplit

    wanted = _normalize_workspace_relpath(path_raw)
    if not wanted:
        return None
    snapshot = _workspace_file_snapshot(context)
    raw_root_uri = str(snapshot.get("root_uri") or "").strip()
    root_path = ""
    if raw_root_uri:
        root_path = (
            unquote(urlsplit(raw_root_uri).path or "")
            if "://" in raw_root_uri
            else raw_root_uri
        ).replace("\\", "/").rstrip("/")
    wanted_norm = "/" + wanted.lstrip("/") if path_raw.startswith("/") else wanted
    if root_path and wanted_norm.startswith(root_path + "/"):
        wanted_rel = wanted_norm[len(root_path) + 1 :]
    else:
        wanted_rel = wanted
    contents = snapshot.get("contents")
    suffix_candidate: dict[str, Any] | None = None
    if isinstance(contents, dict):
        for key, record in contents.items():
            if not isinstance(record, dict):
                continue
            content_str = str(record.get("content") or "")
            b64_str = raw_b64 if isinstance(raw_b64 := record.get("content_base64"), str) else ""
            if not content_str and not b64_str.strip():
                continue
            relative = _normalize_workspace_relpath(str(key))
            is_exact = relative == wanted_rel or relative == wanted
            is_suffix = suffix_candidate is None and (
                relative.endswith("/" + wanted_rel) or wanted_rel.endswith("/" + relative)
            )
            if not is_exact and not is_suffix:
                continue
            entry: dict[str, Any] = {"path": relative, "content": content_str, "language_id": record.get("language_id")}
            if (enc := record.get("content_encoding") or record.get("contentEncoding")) is not None:
                entry["content_encoding"] = enc
            if b64_str.strip():
                entry["content_base64"] = b64_str
            if (bl := record.get("byte_length")) is not None:
                entry["byte_length"] = bl
            if is_exact:
                return entry
            suffix_candidate = entry
    if suffix_candidate is not None:
        return suffix_candidate
    current = extra_current_file(context)
    if current is not None:
        raw_current_path = str(current.get("path") or "").replace("\\", "/")
        current_path = _normalize_workspace_relpath(raw_current_path)
        current_rel = (
            raw_current_path[len(root_path) + 1 :]
            if root_path and raw_current_path.startswith(root_path + "/")
            else current_path
        )
        if (
            current_rel == wanted_rel
            or current_path == wanted
            or current_path.endswith("/" + wanted_rel)
            or wanted_rel.endswith("/" + current_rel)
        ):
            content = str(current.get("content") or current.get("content_excerpt") or "")
            if content:
                return {
                    "path": current_rel or current_path or wanted,
                    "content": content,
                    "language_id": current.get("language_id"),
                }
        related = current.get("related_files")
        if isinstance(related, list):
            for item in related:
                if not isinstance(item, dict):
                    continue
                rel = _normalize_workspace_relpath(str(item.get("path") or ""))
                excerpt = str(item.get("excerpt") or "")
                if excerpt and (
                    rel == wanted_rel
                    or rel == wanted
                    or rel.endswith("/" + wanted_rel)
                    or wanted_rel.endswith("/" + rel)
                ):
                    return {"path": rel or wanted, "content": excerpt}
    return None


def extra_current_file(context: ToolContext) -> dict[str, Any] | None:
    extra = context.extra if isinstance(context.extra, dict) else {}
    current = extra.get("current_file")
    return dict(current) if isinstance(current, dict) else None


def _snapshot_file_list(context: ToolContext) -> list[dict[str, Any]]:
    snapshot = _workspace_file_snapshot(context)
    files = snapshot.get("files")
    items: list[dict[str, Any]] = []
    if isinstance(files, list):
        for item in files:
            if isinstance(item, dict) and str(item.get("path") or "").strip():
                items.append(
                    {
                        "path": _normalize_workspace_relpath(str(item.get("path"))),
                        "is_dir": False,
                        "size": item.get("size"),
                    }
                )
    contents = snapshot.get("contents")
    if isinstance(contents, dict):
        existing = {str(item.get("path") or "") for item in items}
        for key in contents:
            relative = _normalize_workspace_relpath(str(key))
            if relative and relative not in existing:
                items.append({"path": relative, "is_dir": False})
                existing.add(relative)
    if items:
        return items
    current = extra_current_file(context)
    if current is None:
        return []
    path = _normalize_workspace_relpath(str(current.get("path") or ""))
    if path:
        items.append({"path": path, "is_dir": False})
    related = current.get("related_files")
    if isinstance(related, list):
        for item in related:
            if not isinstance(item, dict):
                continue
            rel = _normalize_workspace_relpath(str(item.get("path") or ""))
            if rel:
                items.append({"path": rel, "is_dir": False})
    return items


def _snapshot_path_matches(path_raw: str, pattern: str) -> bool:
    relative = _normalize_workspace_relpath(path_raw)
    pat = str(pattern or "**/*").replace("\\", "/").strip() or "**/*"
    if pat in {"*", "**", "**/*", "."}:
        return True
    if fnmatch.fnmatch(relative, pat):
        return True
    if pat.startswith("**/") and fnmatch.fnmatch(relative, pat[3:]):
        return True
    return fnmatch.fnmatch(Path(relative).name, pat)


def _snapshot_file_listed(context: ToolContext, path_raw: str) -> bool:
    wanted = _normalize_workspace_relpath(path_raw)
    if not wanted:
        return False
    for item in _snapshot_file_list(context):
        relative = _normalize_workspace_relpath(str(item.get("path") or ""))
        if relative == wanted or relative.endswith("/" + wanted) or wanted.endswith("/" + relative):
            return True
    return False


def _leftover_training_persist_identity(
    context: ToolContext,
) -> tuple[Any, dict[str, Any], str]:
    runtime = context.runtime
    if runtime is None:
        return None, {}, ""
    memory_service = getattr(runtime, "memory_service", None)
    leftover_ctx = getattr(memory_service, "_leftover_persist_context", None) if memory_service is not None else None
    if callable(leftover_ctx):
        try:
            leftover_plan, leftover_runtime, leftover_task_title = cast(
                "tuple[Any, dict[str, Any], str]", leftover_ctx(context.workspace_id)
            )
        except Exception as exc:
            logger.debug("Suppressed exception in registry_core: %s", exc)
            leftover_plan, leftover_runtime, leftover_task_title = None, {}, ""
        else:
            return (
                leftover_plan,
                leftover_runtime if isinstance(leftover_runtime, dict) else {},
                str(leftover_task_title or "").strip(),
            )
    from ...core.workspace_plan_chrome import CURRENT_TASK_KEY
    from ...core.workspace_runtime_records import normalize_latest_current_task
    from ...core.workspace_scope_runtime import (
        PLAN_RUNTIME_KEY,
        select_plan_runtime_for_scope,
    )

    leftover_plan = None
    leftover_runtime: dict[str, Any] = {}
    leftover_task_title = ""
    try:
        repository = getattr(runtime, "repository", None)
        leftover_plan = repository.get_latest_plan(context.workspace_id) if repository is not None else None
        if memory_service is None:
            return leftover_plan, leftover_runtime, leftover_task_title
        snapshot = memory_service.snapshot(context.workspace_id)
        workspace = snapshot.workspace if isinstance(getattr(snapshot, "workspace", None), dict) else {}
        recovered = select_plan_runtime_for_scope(
            workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
            context.workspace_id,
        )
        leftover_runtime = recovered if isinstance(recovered, dict) else {}
        task = normalize_latest_current_task(
            workspace.get(CURRENT_TASK_KEY)
            or workspace.get("current_task")
            or workspace.get("currentTask"),
            context.workspace_id,
        ) or {}
        leftover_task_title = str(task.get("title") or "").strip()
    except Exception as exc:
        logger.debug("Suppressed exception in registry_core: %s", exc)
        return leftover_plan, leftover_runtime, leftover_task_title
    return leftover_plan, leftover_runtime, leftover_task_title
