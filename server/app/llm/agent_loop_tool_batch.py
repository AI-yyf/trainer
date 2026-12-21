"""Read-only parallel and sequential steering-aware tool batch execution."""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING, Any

from .agent_loop_helpers import _tool_message
from .harness import (
    append_steering_messages,
    drain_steering_messages,
    split_tool_result_channels,
    tools_are_read_only,
    truncated_tool_failure,
)
from .tool_handlers.argument_parsing import deduplicate_tool_call_ids
from .tools import ToolContext

if TYPE_CHECKING:
    from .agent_loop import AgentStep


def _terminal_abort_tool_result(exc: BaseException) -> tuple[bool, dict[str, Any]]:
    if isinstance(exc, asyncio.CancelledError):
        return True, {
            "ok": False,
            "cancelled": True,
            "skipped": True,
            "detail": "Cancelled before completion.",
        }
    return False, {
        "ok": False,
        "error": exc.__class__.__name__,
        "detail": str(exc) or f"Tool execution failed ({exc.__class__.__name__}).",
    }


async def stream_tool_batch(
    context: ToolContext,
    invoke_one_tool: Callable[[dict[str, Any], asyncio.Event | None], Awaitable[tuple[str, str, Any, dict[str, Any], int]]],
    tool_calls: list[dict[str, Any]],
    history: list[dict[str, Any]],
    step: AgentStep,
    *,
    truncated: bool,
    cancel_event: asyncio.Event | None = None,
    outcome: dict[str, Any] | None = None,
) -> AsyncIterator[dict[str, Any]]:
    tool_calls = deduplicate_tool_call_ids(tool_calls)
    if tool_calls and not truncated:
        # A boundary in its own right: an interjection typed while the
        # model chose these calls is read before any of them runs — the
        # model hears it first, instead of the calls (a finalize among
        # them) ending the reply without it.
        steered = drain_steering_messages(context)
        if steered:
            # Every call gets its result first, so the model's turn with
            # the calls is still answered on the wire — a message between
            # a tool call and its result is a malformed request — and the
            # interjection follows, as the next thing the model reads.
            for call in tool_calls:
                skipped_name = str(call.get("name") or "")
                skipped_id = str(call.get("id") or skipped_name)
                skipped_result = {
                    "ok": False,
                    "skipped": True,
                    "detail": "Skipped because the learner sent a steering message.",
                }
                yield {
                    "type": "tool_call",
                    "id": skipped_id,
                    "name": skipped_name,
                    "arguments": call.get("arguments"),
                    "step": step.index,
                }
                yield {
                    "type": "tool_result",
                    "id": skipped_id,
                    "name": skipped_name,
                    "ok": False,
                    "result": skipped_result,
                    "step": step.index,
                }
                step.tool_results.append(
                    {
                        "id": skipped_id,
                        "name": skipped_name,
                        "arguments": call.get("arguments"),
                        "result": skipped_result,
                        "duration_ms": 0,
                    }
                )
                history.append(_tool_message(skipped_id, skipped_name, skipped_result))
            append_steering_messages(history, steered)
            return
    if truncated and tool_calls:
        for call in tool_calls:
            tool_name = str(call.get("name") or "")
            tool_id = str(call.get("id") or tool_name)
            tool_result = truncated_tool_failure(tool_name)
            yield {
                "type": "tool_call",
                "id": tool_id,
                "name": tool_name,
                "arguments": call.get("arguments"),
                "step": step.index,
            }
            yield {
                "type": "tool_result",
                "id": tool_id,
                "name": tool_name,
                "ok": False,
                "result": tool_result,
                "step": step.index,
            }
            step.tool_results.append({"id": tool_id, "name": tool_name, "result": tool_result})
            history.append(_tool_message(tool_id, tool_name, tool_result))
        return

    parallel = tools_are_read_only(tool_calls) and len(tool_calls) > 1
    if parallel:
        batch_started_at = time.perf_counter()
        for call in tool_calls:
            tool_name = str(call.get("name") or "")
            tool_id = str(call.get("id") or tool_name)
            yield {
                "type": "tool_call",
                "id": tool_id,
                "name": tool_name,
                "arguments": call.get("arguments"),
                "step": step.index,
            }

        async def _run_indexed(
            pos: int, call: dict[str, Any]
        ) -> tuple[int, str, str, Any, dict[str, Any], int]:
            tid, tname, targs, tres, dur_ms = await invoke_one_tool(call, cancel_event)
            return pos, tid, tname, targs, tres, dur_ms

        tasks = [
            asyncio.create_task(_run_indexed(pos, call))
            for pos, call in enumerate(tool_calls)
        ]
        ordered_results: list[tuple[str, str, Any, Any, dict[str, Any], int] | None] = [
            None
        ] * len(tool_calls)
        yielded_positions: set[int] = set()
        steered_mid: list[str] = []
        try:
            for completed_fut in asyncio.as_completed(tasks):
                pos, tool_id, tool_name, arguments, tool_result, duration_ms = await completed_fut
                llm_content, ui_details = split_tool_result_channels(tool_name, tool_result)
                ordered_results[pos] = (
                    tool_id,
                    tool_name,
                    arguments,
                    llm_content,
                    ui_details,
                    duration_ms,
                )
                yielded_positions.add(pos)
                yield {
                    "type": "tool_result",
                    "id": tool_id,
                    "name": tool_name,
                    "ok": bool(ui_details.get("ok")) if isinstance(ui_details, dict) else True,
                    "result": ui_details,
                    "step": step.index,
                    "duration_ms": duration_ms,
                }
                steered_mid = drain_steering_messages(context)
                if steered_mid:
                    for task in tasks:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    for idx_pos, task in enumerate(tasks):
                        if ordered_results[idx_pos] is not None:
                            continue
                        if task.done() and not task.cancelled() and task.exception() is None:
                            _p, tid, tname, targs, tres, dur = task.result()
                            t_llm, t_ui = split_tool_result_channels(tname, tres)
                            ordered_results[idx_pos] = (tid, tname, targs, t_llm, t_ui, dur)
                            continue
                        call_item = tool_calls[idx_pos]
                        s_name = str(call_item.get("name") or "")
                        s_id = str(call_item.get("id") or s_name)
                        s_res = {
                            "ok": False,
                            "skipped": True,
                            "detail": "Skipped because the learner sent a steering message.",
                        }
                        ordered_results[idx_pos] = (
                            s_id,
                            s_name,
                            call_item.get("arguments"),
                            s_res,
                            s_res,
                            0,
                        )
                    break
        except BaseException as exc:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            is_cancelled, abort_result = _terminal_abort_tool_result(exc)
            elapsed_ms = max(0, int((time.perf_counter() - batch_started_at) * 1000))
            for idx_pos, call_item in enumerate(tool_calls):
                if idx_pos in yielded_positions:
                    prior = ordered_results[idx_pos]
                    if prior is not None:
                        p_id, p_name, p_args, p_llm, p_ui, p_dur = prior
                        step.tool_results.append({"id": p_id, "name": p_name, "arguments": p_args, "result": p_ui, "duration_ms": p_dur})
                        history.append(_tool_message(p_id, p_name, p_llm))
                    continue
                task_item = tasks[idx_pos]
                if task_item.done() and not task_item.cancelled() and task_item.exception() is None:
                    tid, tname, targs, tres, dur = task_item.result()[1:]
                    t_llm, t_ui = split_tool_result_channels(tname, tres)
                    if not isinstance(exc, GeneratorExit):
                        yield {
                            "type": "tool_result",
                            "id": tid,
                            "name": tname,
                            "ok": bool(t_ui.get("ok")) if isinstance(t_ui, dict) else True,
                            "result": t_ui,
                            "step": step.index,
                            "duration_ms": dur,
                        }
                    step.tool_results.append({"id": tid, "name": tname, "arguments": targs, "result": t_ui, "duration_ms": dur})
                    history.append(_tool_message(tid, tname, t_llm))
                    continue
                a_name = str(call_item.get("name") or "")
                a_id = str(call_item.get("id") or a_name)
                if not isinstance(exc, GeneratorExit):
                    yield {
                        "type": "tool_result",
                        "id": a_id,
                        "name": a_name,
                        "ok": False,
                        **({"cancelled": True} if is_cancelled else {}),
                        "result": dict(abort_result),
                        "step": step.index,
                        "duration_ms": elapsed_ms,
                    }
                step.tool_results.append(
                    {
                        "id": a_id,
                        "name": a_name,
                        "arguments": call_item.get("arguments"),
                        "result": dict(abort_result),
                        "duration_ms": elapsed_ms,
                    }
                )
                history.append(_tool_message(a_id, a_name, abort_result))
            raise
        for idx_pos, entry in enumerate(ordered_results):
            if entry is None:
                continue
            tool_id, tool_name, arguments, llm_content, ui_details, duration_ms = entry
            if idx_pos not in yielded_positions:
                yield {
                    "type": "tool_result",
                    "id": tool_id,
                    "name": tool_name,
                    "ok": bool(ui_details.get("ok")) if isinstance(ui_details, dict) else True,
                    "result": ui_details,
                    "step": step.index,
                    "duration_ms": duration_ms,
                }
            step.tool_results.append(
                {
                    "id": tool_id,
                    "name": tool_name,
                    "arguments": arguments,
                    "result": ui_details,
                    "duration_ms": duration_ms,
                }
            )
            history.append(_tool_message(tool_id, tool_name, llm_content))
        if steered_mid:
            append_steering_messages(history, steered_mid)
        return

    for call_idx, call in enumerate(tool_calls):
        tool_name = str(call.get("name") or "")
        tool_id = str(call.get("id") or tool_name)
        arguments = call.get("arguments")
        call_started_at = time.perf_counter()
        yield {
            "type": "tool_call",
            "id": tool_id,
            "name": tool_name,
            "arguments": arguments,
            "step": step.index,
        }
        try:
            _tool_id, _tool_name, _arguments, tool_result, duration_ms = await invoke_one_tool(
                call, cancel_event
            )
        except BaseException as exc:
            is_cancelled, abort_result = _terminal_abort_tool_result(exc)
            elapsed_ms = max(0, int((time.perf_counter() - call_started_at) * 1000))
            if not isinstance(exc, GeneratorExit):
                yield {
                    "type": "tool_result",
                    "id": tool_id,
                    "name": tool_name,
                    "ok": False,
                    **({"cancelled": True} if is_cancelled else {}),
                    "result": dict(abort_result),
                    "step": step.index,
                    "duration_ms": elapsed_ms,
                }
            step.tool_results.append(
                {
                    "id": tool_id,
                    "name": tool_name,
                    "arguments": arguments,
                    "result": dict(abort_result),
                    "duration_ms": elapsed_ms,
                }
            )
            history.append(_tool_message(tool_id, tool_name, abort_result))
            raise
        llm_content, ui_details = split_tool_result_channels(tool_name, tool_result)
        yield {
            "type": "tool_result",
            "id": tool_id,
            "name": tool_name,
            "ok": bool(ui_details.get("ok")) if isinstance(ui_details, dict) else True,
            "result": ui_details,
            "step": step.index,
            "duration_ms": duration_ms,
        }
        step.tool_results.append(
            {
                "id": tool_id,
                "name": tool_name,
                "arguments": arguments,
                "result": ui_details,
                "duration_ms": duration_ms,
            }
        )
        history.append(_tool_message(tool_id, tool_name, llm_content))
        if tool_name == "coach_finalize" and isinstance(ui_details, dict) and ui_details.get("final"):
            if outcome is not None:
                outcome["finalize_payload"] = ui_details
                outcome["finalize_arguments"] = arguments
            for skipped in tool_calls[call_idx + 1 :]:
                skipped_name = str(skipped.get("name") or "")
                skipped_id = str(skipped.get("id") or skipped_name)
                skipped_result = {
                    "ok": False,
                    "skipped": True,
                    "detail": "Skipped because coach_finalize ran earlier in the same batch.",
                }
                history.append(_tool_message(skipped_id, skipped_name, skipped_result))
            break
        mid_steered = drain_steering_messages(context)
        if mid_steered:
            for skipped in tool_calls[call_idx + 1 :]:
                skipped_name = str(skipped.get("name") or "")
                skipped_id = str(skipped.get("id") or skipped_name)
                skipped_result = {
                    "ok": False,
                    "skipped": True,
                    "detail": "Skipped because the learner sent a steering message.",
                }
                yield {
                    "type": "tool_call",
                    "id": skipped_id,
                    "name": skipped_name,
                    "arguments": skipped.get("arguments"),
                    "step": step.index,
                }
                yield {
                    "type": "tool_result",
                    "id": skipped_id,
                    "name": skipped_name,
                    "ok": False,
                    "result": skipped_result,
                    "step": step.index,
                }
                step.tool_results.append(
                    {
                        "id": skipped_id,
                        "name": skipped_name,
                        "arguments": skipped.get("arguments"),
                        "result": skipped_result,
                        "duration_ms": 0,
                    }
                )
                history.append(_tool_message(skipped_id, skipped_name, skipped_result))
            append_steering_messages(history, mid_steered)
            break

