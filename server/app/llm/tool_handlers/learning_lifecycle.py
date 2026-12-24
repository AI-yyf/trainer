"""Learning lifecycle write handlers for ``manage_learning_task``.

Provides safe, non-destructive plan, training-card, due-review, personal-memory,
and learning-goal cleanup/update mutations for both VS Code and Browser Side
Panel turns. Never modifies ``<ProjectRoot>`` or deletes ``<LibraryRoot>`` files.
"""

from __future__ import annotations

import logging
from typing import Any

from .personal_memory import _resolve_personal_memory_scope_policy
from .registry_core import ToolContext

logger = logging.getLogger("trainer.llm.tools")

LEARNING_LIFECYCLE_ACTIONS = frozenset(
    {
        "clear_learning_state",
        "clear_plan",
        "clear_training",
        "clear_reviews",
        "archive_card",
        "skip_card",
        "forget_memory",
        "update_goal",
        "clear_goal",
    }
)


def _loc(context: ToolContext, en: str, zh: str) -> str:
    lang = str(context.response_language or "").strip().lower()
    return zh if (not lang or lang.startswith("zh")) else en


def _is_read_only_workspace(context: ToolContext) -> bool:
    extra = context.extra if isinstance(context.extra, dict) else {}
    mode = str(extra.get("admission_mode") or extra.get("workspace_admission_mode") or "").strip().lower()
    if mode in {"browse", "ignored"} or extra.get("workspace_read_only") is True:
        return True
    runtime = context.runtime
    getter = getattr(runtime, "get_workspace_admission_mode", None) if runtime is not None else None
    ws = str(context.workspace_id or "").strip()
    if callable(getter) and ws:
        resolved = str(getter(ws) or "").strip().lower()
        if resolved in {"browse", "ignored"}:
            return True
    return False


def _blocked_read_only(context: ToolContext, action: str) -> dict[str, Any]:
    return {
        "ok": False,
        "action": action,
        "blocked": True,
        "message": _loc(
            context,
            "This workspace is in read-only browse mode, so project plans and training items won't be changed here. Switch it to a managed workspace first if you want to clear or save study progress.",
            "当前工作区处于只读浏览模式，暂时不会改动这个项目的学习计划或训练内容。如果想在这里清理或保存学习进度，先在工作区里切换为可管理项目即可。",
        ),
    }


def _sync_after_mutation(runtime: Any, workspace_id: str, *, action: str, session_id: str | None = "") -> None:
    sid = str(session_id or "").strip()
    for fn, args, kwargs in (
        (getattr(runtime, "refresh_workspace_sessions", None), (workspace_id,), {}),
        (getattr(runtime, "publish_goal", None) if action in {"update_goal", "clear_goal"} else None, (workspace_id,), {}),
        (getattr(getattr(runtime, "browser_bridge", None), "notify_learning_state_changed", None), (workspace_id,), {"action": action, "session_id": sid}),
    ):
        if callable(fn):
            try:
                fn(*args, **kwargs)
            except Exception as exc:
                logger.debug("Post-mutation sync hook failed after %s: %s", action, exc)


def _remove_plan_stage(runtime: Any, workspace_id: str, stage_ref: str, context: ToolContext) -> dict[str, Any]:
    plan = runtime.repository.get_latest_plan(workspace_id)
    if plan is None:
        return {
            "ok": True,
            "action": "clear_plan",
            "already_empty": True,
            "summary": _loc(context, "There is no active learning plan right now, so there is no stage to remove.", "当前没有生效的学习计划，没有可删除的阶段。"),
        }
    target = stage_ref.strip().lower()
    stages = list(getattr(plan, "stages", None) or [])
    matched = [
        st for st in stages
        if str(getattr(st, "id", "") or "").strip().lower() == target
        or str(getattr(st, "title", "") or "").strip().lower() == target
    ]
    if not matched:
        return {
            "ok": False,
            "action": "clear_plan",
            "message": _loc(context, f"Couldn't find a stage matching '{stage_ref}' in the current plan.", f"当前学习计划里没有找到匹配「{stage_ref}」的阶段。"),
        }
    removed = matched[0]
    removed_id = str(getattr(removed, "id", "") or "")
    removed_title = str(getattr(removed, "title", "") or removed_id)
    remaining = [st for st in stages if getattr(st, "id", "") != removed_id]
    if not remaining:
        runtime.memory_service.clear_workspace_plan(workspace_id, reason=f"stage_removed:{removed_id}", delete_persisted=True)
        _sync_after_mutation(runtime, workspace_id, action="clear_plan", session_id=context.session_id)
        return {
            "ok": True,
            "action": "clear_plan",
            "removed_stage": removed_title,
            "plan_cleared": True,
            "summary": _loc(
                context,
                f"Removed the last stage ('{removed_title}') and cleared the learning plan. Your code and library files were not touched.",
                f"已移除最后一个阶段「{removed_title}」并清空当前学习计划。你的项目代码和资料库文件未受影响。",
            ),
        }
    next_stage = next((st for st in remaining if getattr(st, "status", "") == "active"), remaining[0])
    updated_stages = [
        st.model_copy(update={"status": "active"})
        if getattr(st, "id", "") == getattr(next_stage, "id", "") and getattr(st, "status", "") not in {"active", "completed"}
        else st
        for st in remaining
    ]
    updated_plan = plan.model_copy(
        update={
            "stages": updated_stages,
            "current_stage_id": getattr(next_stage, "id", None),
            "current_step": str(getattr(next_stage, "title", "") or plan.current_step),
        }
    )
    runtime.repository.save_plan(workspace_id, updated_plan)
    runtime.memory_service.bind_explicit_generated_plan(workspace_id, updated_plan)
    _sync_after_mutation(runtime, workspace_id, action="clear_plan", session_id=context.session_id)
    return {
        "ok": True,
        "action": "clear_plan",
        "removed_stage": removed_title,
        "remaining_stages": len(updated_stages),
        "summary": _loc(
            context,
            f"Removed stage '{removed_title}' from the learning plan ({len(updated_stages)} stage(s) left).",
            f"已从学习计划中移除阶段「{removed_title}」，目前还剩 {len(updated_stages)} 个阶段。",
        ),
    }


def _resolve_target_card(runtime: Any, workspace_id: str, args: dict[str, Any]) -> Any:
    card_id = str(args.get("card_id") or "").strip()
    if card_id:
        return runtime.memory_service.get_card(workspace_id, card_id)
    selected_id = str(runtime.memory_service.live_selected_training_card_id(workspace_id) or "").strip()
    if selected_id:
        card = runtime.memory_service.get_card(workspace_id, selected_id)
        if card is not None:
            return card
    query = str(args.get("query") or args.get("title") or args.get("concept") or "").strip().lower()
    active_cards = [
        c for c in (runtime.memory_service.get_cards(workspace_id) or [])
        if getattr(c, "status", "") not in {"archived", "skipped"}
    ]
    if query:
        for card in active_cards:
            haystack = f"{getattr(card, 'title', '')} {getattr(card, 'concept', '')} {getattr(card, 'focus_area', '')}".lower()
            if query in haystack:
                return card
    return active_cards[0] if len(active_cards) == 1 else None


def _archive_or_skip_card(runtime: Any, workspace_id: str, context: ToolContext, args: dict[str, Any], *, target_status: str) -> dict[str, Any]:
    action_name = "archive_card" if target_status == "archived" else "skip_card"
    card = _resolve_target_card(runtime, workspace_id, args)
    if card is None:
        return {
            "ok": False,
            "action": action_name,
            "message": _loc(
                context,
                "I couldn't tell which training card to update. Open the card or mention its title and I'll handle it.",
                "没找到要处理的训练卡片。可以告诉我卡片标题，或先选中那张卡再让我处理。",
            ),
        }
    reason = str(args.get("reason") or f"coach_{action_name}").strip()
    card_id = str(card.card_id)
    card_title = str(card.title or card.concept or card_id)
    try:
        runtime.memory_service.transition_card_status(
            workspace_id, card_id, target_status, reason=reason, archive_from_library=(target_status == "archived"),
        )
    except ValueError:
        structured = runtime.memory_service._structured_for(workspace_id)
        now_iso = runtime.memory_service._now().isoformat()
        structured._training_cards[card_id] = card.model_copy(update={"status": target_status, "updated_at": now_iso})
        if str(structured._workspace.get("selected_card_id") or "").strip() == card_id:
            structured._active_training_card_routing = None
            structured.update_workspace(
                selected_card_id="", selected_card_status="", latest_training_next_hop={},
                live_training_selection={}, latest_training_handoff={},
            )
        runtime.memory_service._persist_structured(workspace_id)
        runtime.memory_service._invalidate_snapshot_cache()
    _sync_after_mutation(runtime, workspace_id, action=action_name, session_id=context.session_id)
    verb_en, verb_zh = ("Archived", "已归档") if target_status == "archived" else ("Skipped", "已跳过")
    return {
        "ok": True,
        "action": action_name,
        "card_id": card_id,
        "title": card_title,
        "status": target_status,
        "summary": _loc(context, f"{verb_en} training card '{card_title}'.", f"{verb_zh}训练卡片「{card_title}」。"),
    }


def _forget_personal_memory(runtime: Any, workspace_id: str, context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    memory_scope, allowed_project_scopes = _resolve_personal_memory_scope_policy(context)
    read_only = _is_read_only_workspace(context)
    domain_scopes = [item.scope for item in runtime.memory_service.list_personal_memories(status="active", limit=200) if str(getattr(item, "scope", "") or "").startswith("domain:")]
    allowed_scopes = (
        ["global"] if read_only
        else (sorted(allowed_project_scopes) if memory_scope == "project" else list(dict.fromkeys(["global", *sorted(allowed_project_scopes), *domain_scopes])))
    )
    memory_id = str(args.get("memory_id") or "").strip()
    query = str(args.get("query") or args.get("title") or args.get("concept") or "").strip()
    reason = str(args.get("reason") or "learner_requested_forget").strip()
    items = runtime.memory_service.list_personal_memories(allowed_scopes=allowed_scopes, status="active", limit=200)
    target = None
    if memory_id:
        target = next((item for item in items if item.id == memory_id), None)
        if target is None:
            if read_only:
                return _blocked_read_only(context, "forget_memory")
            return {
                "ok": False,
                "action": "forget_memory",
                "message": _loc(context, "That memory entry isn't available in this workspace's scope.", "在当前工作区范围内没有找到这条个人记忆。"),
            }
    elif query:
        hits = runtime.memory_service.search_personal_memories(query, allowed_scopes=allowed_scopes, workspace_id=workspace_id, limit=5)
        target = hits[0].item if hits else next((i for i in items if query.lower() in f"{i.title} {i.content}".lower()), None)
    if target is None:
        return {
            "ok": False,
            "action": "forget_memory",
            "message": _loc(
                context,
                "I couldn't find a matching saved memory to forget. Tell me a keyword or inspect your saved memories first.",
                "没有找到匹配的已保存记忆。可以告诉我关键词，我先帮你核对再删掉。",
            ),
        }
    deleted = runtime.memory_service.delete_personal_memory(
        target.id, reason=reason, workspace_id=workspace_id, session_id=context.session_id, actor="coach",
    )
    if deleted.scope == "global" or deleted.scope.startswith("domain:"):
        for sid, st in list(getattr(runtime, "sessions", {}).items()):
            ws = str(getattr(st, "workspace_id", "") or "")
            if ws:
                _sync_after_mutation(runtime, ws, action="forget_memory", session_id=sid)
    else:
        _sync_after_mutation(runtime, workspace_id, action="forget_memory", session_id=context.session_id)
    label = (deleted.title or deleted.content or deleted.id).strip()[:80]
    return {
        "ok": True,
        "action": "forget_memory",
        "memory_id": deleted.id,
        "scope": deleted.scope,
        "summary": _loc(context, f"Forgot saved memory: '{label}'.", f"已移除这条个人记忆：「{label}」。"),
    }


async def handle_learning_lifecycle_action(context: ToolContext, action: str, args: dict[str, Any]) -> dict[str, Any]:
    """Execute a non-destructive learning-management write action."""
    runtime = context.runtime
    if runtime is None:
        return {"ok": False, "action": action, "message": _loc(context, "Trainer's study service isn't ready yet. Reopen the workspace and try again.", "本地学习服务暂时未就绪，重新打开工作区后再试一次。")}
    workspace_id = str(context.workspace_id or "").strip()
    if not workspace_id:
        return {"ok": False, "action": action, "message": _loc(context, "Open a workspace or standalone study space first so I know which plan to update.", "请先打开一个项目工作区或个人学习空间，我才知道要更新哪里的学习内容。")}
    if action == "forget_memory":
        return _forget_personal_memory(runtime, workspace_id, context, args)
    if _is_read_only_workspace(context):
        return _blocked_read_only(context, action)

    reason = str(args.get("reason") or f"learner_{action}").strip()
    if action == "clear_learning_state":
        had_plan = runtime.repository.get_latest_plan(workspace_id) is not None
        runtime.memory_service.clear_workspace_plan(workspace_id, reason=reason, delete_persisted=True)
        cleared_cards = int(runtime.memory_service.reset_workspace_training_state(workspace_id).get("cleared_cards") or 0)
        cleared_reviews = int(runtime.memory_service.clear_workspace_due_reviews(workspace_id, reason=reason).get("cleared_reviews") or 0)
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        parts_en = [*(["current learning plan"] if had_plan else []), *([f"{cleared_cards} training card(s)"] if cleared_cards else []), *([f"{cleared_reviews} due review item(s)"] if cleared_reviews else [])]
        parts_zh = [*(["当前学习计划"] if had_plan else []), *([f"{cleared_cards} 张训练卡片"] if cleared_cards else []), *([f"{cleared_reviews} 条待复习内容"] if cleared_reviews else [])]
        summary_en = (f"Cleared {', '.join(parts_en)}. Your project code and library files were not touched." if parts_en else "Your learning plan, training cards, and due review queue are already empty — nothing needed clearing.")
        summary_zh = (f"已清理{'、'.join(parts_zh)}。你的项目代码和资料库文件均未受影响。" if parts_zh else "当前没有生效的学习计划、训练卡片或待复习内容，已经处于干净状态。")
        return {
            "ok": True,
            "action": action,
            "already_empty": not parts_en,
            "cleared": {"plan": had_plan, "cards": cleared_cards, "reviews": cleared_reviews},
            "summary": _loc(context, summary_en, summary_zh),
        }

    if action == "clear_plan":
        stage_ref = str(args.get("stage_id") or "").strip()
        if stage_ref:
            return _remove_plan_stage(runtime, workspace_id, stage_ref, context)
        had_plan = runtime.repository.get_latest_plan(workspace_id) is not None
        runtime.memory_service.clear_workspace_plan(workspace_id, reason=reason, delete_persisted=True)
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        return {
            "ok": True,
            "action": action,
            "had_plan": had_plan,
            "already_empty": not had_plan,
            "summary": _loc(
                context,
                "Cleared your current learning plan. Your project code and library files were not touched." if had_plan else "There was no active learning plan to clear.",
                "已清空当前学习计划。你的项目代码和资料库文件均未受影响。" if had_plan else "当前没有生效的学习计划，无需重复清理。",
            ),
        }

    if action == "clear_training":
        cleared_cards = int(runtime.memory_service.reset_workspace_training_state(workspace_id).get("cleared_cards") or 0)
        cleared_reviews = int(runtime.memory_service.clear_workspace_due_reviews(workspace_id, reason=reason).get("cleared_reviews") or 0) if args.get("include_reviews") is True else 0
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        return {
            "ok": True,
            "action": action,
            "cleared_cards": cleared_cards,
            "cleared_reviews": cleared_reviews,
            "summary": _loc(
                context,
                f"Cleared {cleared_cards} training card(s) and reset active practice state. Your project code and library files were not touched.",
                f"已清理 {cleared_cards} 张训练卡片并重置当前练习状态。你的项目代码和资料库文件均未受影响。",
            ),
        }

    if action == "clear_reviews":
        cleared_reviews = int(runtime.memory_service.clear_workspace_due_reviews(workspace_id, reason=reason).get("cleared_reviews") or 0)
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        return {
            "ok": True,
            "action": action,
            "cleared_reviews": cleared_reviews,
            "summary": _loc(
                context,
                f"Cleared {cleared_reviews} due review item(s). Your mastery history and library files remain intact.",
                f"已清空 {cleared_reviews} 条待复习队列项。你的历史掌握记录和资料库文件均保留。",
            ),
        }

    if action == "archive_card":
        return _archive_or_skip_card(runtime, workspace_id, context, args, target_status="archived")
    if action == "skip_card":
        return _archive_or_skip_card(runtime, workspace_id, context, args, target_status="skipped")

    if action == "update_goal":
        title = str(
            args.get("title")
            or args.get("natural_language_goal")
            or args.get("focus_area")
            or args.get("concept")
            or args.get("focus")
            or ""
        ).strip()
        if not title:
            return {"ok": False, "action": action, "message": _loc(context, "Tell me the new learning goal you want to focus on.", "请告诉我你想设定的新学习目标。")}
        plan = runtime.repository.get_latest_plan(workspace_id)
        updated_goal = runtime.goals().start(workspace_id=workspace_id, title=title, session_id=context.session_id, source="user_explicit", plan=plan)
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        return {"ok": True, "action": action, "goal_id": updated_goal.goal_id, "title": updated_goal.title, "summary": _loc(context, f"Updated your active learning goal to '{updated_goal.title}'.", f"已将当前学习目标更新为「{updated_goal.title}」。")}

    if action == "clear_goal":
        goals_svc = runtime.goals()
        cleared_count = 0
        for item in goals_svc.list(workspace_id):
            if item.status in {"active", "paused"}:
                goals_svc.complete(workspace_id, item.goal_id)
                cleared_count += 1
        _sync_after_mutation(runtime, workspace_id, action=action, session_id=context.session_id)
        return {
            "ok": True,
            "action": action,
            "cleared_goals": cleared_count,
            "summary": _loc(
                context,
                "Cleared your current learning goal." if cleared_count else "There was no active learning goal to clear.",
                "已清空当前学习目标。" if cleared_count else "当前没有生效的学习目标。",
            ),
        }

    return {"ok": False, "action": action, "message": _loc(context, "That learning management action isn't recognized.", "暂不支持这项学习管理操作。")}
