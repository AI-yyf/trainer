from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from ...core.models import UserProfile
from ..learner_code_guard import is_closed_book_turn
from .messages_and_turn_signals import (
    _build_learner_context_block,
    _coerce_due_reviews,
    _coerce_resource_sequence_guidance,
    _coerce_str_list,
    _extract_next_step_hint_text,
    _first_str,
    _first_value,
    _function_guidance_prompt_inputs,
    _has_execution_ready_next_step_request,
    _library_analysis_system_prompt,
    _looks_like_first_turn,
    _read_attr_or_key,
    build_stable_cognition_layer,
    build_static_coaching_prefix,
    infer_coaching_scenario,
    infer_learner_signal,
)
from .pedagogy_tail_blocks import (
    build_learner_state_block as _build_learner_state_block,
)
from .pedagogy_tail_blocks import (
    build_new_domain_mastery_boundary_line,
    build_pedagogy_convergence_tail_block,
)
from .templates_and_system import (
    DEFAULT_COACHING_HISTORY_TOKEN_BUDGET,
    _agent_loop_lane_skill_suffix,
    _answer_policy_instruction,
    _answer_policy_label,
    _attached_material_grounding,
    _budget_coaching_history,
    _build_active_thread_block,
    _build_resource_composer_boundary,
    _coerce_resource_composer_intent,
    _compact_list,
    _compact_text,
    _estimate_coaching_history_tokens,
    _filter_function_guidance_entry_points,
    _growth_loop_honesty_block,
    _is_rethinkfun_lecture_request,
    _prioritize_current_request_context,
    _resource_composer_mode,
    _truncate_coaching_history_content,
    first_look_recommended_next_from_context,
)

logger = logging.getLogger("trainer.llm.prompts")


def _coerce_requested_resources(value: object | None) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    results: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        title = _first_str(item.get("title"), item.get("name"), item.get("id")) or "resource"
        kind = _first_str(item.get("kind")) or "resource"
        summary = _first_str(item.get("summary")) or ""
        source = _first_str(item.get("source")) or ""
        trust_score = _first_str(item.get("trust_score")) or ""
        freshness = _first_str(item.get("freshness")) or ""
        results.append(
            {
                "title": title,
                "kind": kind,
                "summary": summary,
                "source": source,
                "trust_score": trust_score,
                "freshness": freshness,
            }
        )
    return results


def _ctx_sub(obj: dict[str, Any] | dict[str, object] | None, key: str) -> dict[str, object] | None:
    value = obj.get(key) if isinstance(obj, dict) else None
    return value if isinstance(value, dict) else None


def _ctx_pick(sources: tuple[object | None, ...], key: str) -> object | None:
    return _first_value(*(src.get(key) if isinstance(src, dict) else None for src in sources))


def _ctx_pick_str(sources: tuple[object | None, ...], key: str) -> str | None:
    return _first_str(*(src.get(key) if isinstance(src, dict) else None for src in sources))


def extract_coaching_context(
    message: str | None,
    current_file: dict[str, object] | None = None,
    coach_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    scenario = infer_coaching_scenario(message or "", current_file, coach_context)
    learner_signal = infer_learner_signal(message or "", current_file, coach_context)
    cc = coach_context if isinstance(coach_context, dict) else None
    cf = current_file if isinstance(current_file, dict) else None
    cc_inner, cc_mem, cc_state = _ctx_sub(cc, "coach_context"), _ctx_sub(cc, "memory"), _ctx_sub(cc, "coaching_state")
    cf_inner, cf_mem, cf_state = _ctx_sub(cf, "coach_context"), _ctx_sub(cf, "memory"), _ctx_sub(cf, "coaching_state")
    std_sources = (cc, cc_inner, cf, cf_inner)
    mem_sources = (cc, cc_inner, cc_mem, cf, cf_inner, cf_mem)

    weak_spots = _coerce_str_list(
        _first_value(
            cc.get("weak_spots") if cc else None,
            cc.get("weaknesses") if cc else None,
            cc_inner.get("weak_spots") if cc_inner else None,
            cc_mem.get("weak_spots") if cc_mem else None,
            cc_mem.get("weaknesses") if cc_mem else None,
            cf.get("weak_spots") if cf else None,
            cf.get("weaknesses") if cf else None,
            cf_inner.get("weak_spots") if cf_inner else None,
            cf_mem.get("weak_spots") if cf_mem else None,
            cf_mem.get("weaknesses") if cf_mem else None,
        )
    )
    teaching_assets = _first_value(
        cc.get("selected_teaching_assets") if cc else None,
        cc_inner.get("selected_teaching_assets") if cc_inner else None,
        cc.get("teaching_assets") if cc else None,
        cc_inner.get("teaching_assets") if cc_inner else None,
        cc_mem.get("teaching_assets") if cc_mem else None,
        cf.get("selected_teaching_assets") if cf else None,
        cf_inner.get("selected_teaching_assets") if cf_inner else None,
        cf.get("teaching_assets") if cf else None,
        cf_inner.get("teaching_assets") if cf_inner else None,
    )
    selected_teaching_asset_ids = _coerce_str_list(
        _first_value(
            cc.get("selected_teaching_asset_ids") if cc else None,
            cc.get("teaching_asset_ids") if cc else None,
            cc_inner.get("selected_teaching_asset_ids") if cc_inner else None,
            cf.get("selected_teaching_asset_ids") if cf else None,
            cf_inner.get("selected_teaching_asset_ids") if cf_inner else None,
        )
    )
    summary = _first_str(
        cc.get("summary") if cc else None,
        cc_state.get("summary") if cc_state else None,
        cc_inner.get("summary") if cc_inner else None,
        cc_mem.get("recent_summary") if cc_mem else None,
        cf.get("summary") if cf else None,
        cf_state.get("summary") if cf_state else None,
        cf_inner.get("summary") if cf_inner else None,
        cf_mem.get("recent_summary") if cf_mem else None,
    )
    next_step_hint = _first_str(
        _extract_next_step_hint_text(cc.get("next_step_hint") if cc else None),
        cc.get("next_step") if cc else None,
        cc_state.get("next_step") if cc_state else None,
        cc_inner.get("next_step") if cc_inner else None,
        _extract_next_step_hint_text(cf.get("next_step_hint") if cf else None),
        cf.get("next_step") if cf else None,
        cf_state.get("next_step") if cf_state else None,
        cf_inner.get("next_step") if cf_inner else None,
    )
    active_thread = _ctx_pick(std_sources, "active_thread")
    at_dict = active_thread if isinstance(active_thread, dict) else None
    state_sources = (cc, cc_state, cc_inner, cf, cf_state, cf_inner, at_dict)
    decision = _ctx_pick_str(state_sources, "decision")
    blocker = _ctx_pick_str(state_sources, "blocker")
    teaching_note = _ctx_pick_str(state_sources, "teaching_note")
    confidence = _ctx_pick_str(state_sources, "confidence")
    evidence = _coerce_str_list(_ctx_pick(state_sources, "evidence"))
    thread_summary = _first_str(
        _ctx_pick_str(std_sources, "thread_summary"),
        at_dict.get("summary") if at_dict else None,
        at_dict.get("focus_area") if at_dict else None,
    )
    thread_next_step = _first_str(
        _extract_next_step_hint_text(cc.get("thread_next_step") if cc else None),
        cc_inner.get("thread_next_step") if cc_inner else None,
        cf.get("thread_next_step") if cf else None,
        cf_inner.get("thread_next_step") if cf_inner else None,
        at_dict.get("next_step") if at_dict else None,
    )
    resume_hint = _first_str(
        cc.get("resume_thread") if cc else None,
        cc.get("resume_hint") if cc else None,
        cc_inner.get("resume_thread") if cc_inner else None,
        cc_inner.get("resume_hint") if cc_inner else None,
        cf.get("resume_thread") if cf else None,
        cf.get("resume_hint") if cf else None,
        cf_inner.get("resume_thread") if cf_inner else None,
        cf_inner.get("resume_hint") if cf_inner else None,
    )
    if not resume_hint:
        resume_hint_parts: list[str] = []
        if thread_summary:
            resume_hint_parts.append(f"Resume the live thread around {thread_summary}.")
        if thread_next_step:
            resume_hint_parts.append(f"Keep the next move as {thread_next_step}.")
        if blocker:
            resume_hint_parts.append(f"Keep the blocker in view: {blocker}.")
        if at_dict:
            verified_result = _compact_text(at_dict.get("verified_result"), 96)
            if verified_result:
                resume_hint_parts.append(f"Build on the verified result: {verified_result}.")
        if decision:
            resume_hint_parts.append(f"Keep the latest finalized decision in view: {decision}.")
        if teaching_note:
            resume_hint_parts.append(f"Carry this teaching note forward: {teaching_note}.")
        if confidence:
            resume_hint_parts.append(f"Coach confidence: {confidence}.")
        if evidence:
            resume_hint_parts.append(f"Evidence to anchor on: {'; '.join(evidence)}.")
        resume_hint = " ".join(resume_hint_parts).strip()

    requested_resource_ids = _coerce_str_list(_ctx_pick(std_sources, "requested_resource_ids"))
    resource_fragments = _ctx_pick(std_sources, "resource_fragments")
    active_view_value = _ctx_pick_str(std_sources, "active_view")
    diagnostics = cf.get("diagnostics") if cf else None

    def _dict_or_none(value: object | None) -> dict[str, Any] | None:
        return value if isinstance(value, dict) else None

    def _list_or_empty(value: object | None) -> list[Any]:
        return value if isinstance(value, list) else []

    return {
        "scenario": scenario,
        "active_view": active_view_value.lower() if active_view_value else None,
        "learner_signal": learner_signal,
        "execution_ready": _has_execution_ready_next_step_request(message, current_file),
        "current_focus": _ctx_pick_str(mem_sources, "current_focus"),
        "recent_wins": _coerce_str_list(_ctx_pick(mem_sources, "recent_wins")),
        "weak_spots": weak_spots,
        "due_reviews": _coerce_due_reviews(_ctx_pick(mem_sources, "due_reviews")),
        "requested_resources": _coerce_requested_resources(_ctx_pick(std_sources, "requested_resources")),
        "requested_resource_ids": requested_resource_ids,
        "resource_fragments": _list_or_empty(resource_fragments),
        "resource_composer_intent": _coerce_resource_composer_intent(_ctx_pick(std_sources, "resource_composer_intent")),
        "requested_resource_summary": _ctx_pick_str(std_sources, "requested_resource_summary"),
        "resource_sequence_summary": _ctx_pick_str(std_sources, "resource_sequence_summary"),
        "resource_sequence_guidance": _coerce_resource_sequence_guidance(_ctx_pick(std_sources, "resource_sequence_guidance")),
        "resource_question_facets": _coerce_str_list(_ctx_pick(std_sources, "resource_question_facets")),
        "auto_resource_lookup": bool(_ctx_pick(std_sources, "auto_resource_lookup")),
        "missing_resource_ids": _coerce_str_list(_ctx_pick(std_sources, "missing_resource_ids")),
        "review_rhythm": _ctx_pick_str(mem_sources, "review_rhythm"),
        "memory_evidence": _coerce_str_list(_ctx_pick(std_sources, "memory_evidence")),
        "teaching_observations": _coerce_str_list(_ctx_pick(mem_sources, "teaching_observations")),
        "teaching_assets": _list_or_empty(teaching_assets),
        "recalled_coaching_memories": _list_or_empty(_ctx_pick(std_sources, "recalled_coaching_memories")),
        "teaching_knowledge_catalog": (
            val
            if isinstance(
                (val := _ctx_pick((cc, cc_inner, cc_mem, cf, cf_inner), "teaching_knowledge_catalog")),
                dict,
            )
            else {}
        ),
        "coaching_adaptation": _dict_or_none(_ctx_pick(mem_sources, "coaching_adaptation")),
        "summary": summary,
        "next_step_hint": next_step_hint,
        "thread_summary": thread_summary,
        "thread_next_step": thread_next_step,
        "resume_hint": resume_hint,
        "decision": decision,
        "blocker": blocker,
        "teaching_note": teaching_note,
        "confidence": confidence,
        "evidence": evidence,
        "encouragement": _ctx_pick_str((cc, cc_state, cc_inner, cf, cf_state, cf_inner), "encouragement"),
        "active_thread": active_thread,
        "coach_defaults": _ctx_pick(std_sources, "coach_defaults"),
        "teaching_decision": _dict_or_none(_ctx_pick(std_sources, "teaching_decision")),
        "learner_state": _dict_or_none(_ctx_pick(std_sources, "learner_state")),
        "tone_decision": _dict_or_none(_ctx_pick(std_sources, "tone_decision")),
        "implementation_guide": _dict_or_none(_ctx_pick(std_sources, "implementation_guide")),
        "project_ideas": _list_or_empty(_ctx_pick(std_sources, "project_ideas")),
        "adaptation_guide": _dict_or_none(
            _first_value(
                cc.get("project_adaptation_guide") if cc else None,
                cc.get("adaptation_guide") if cc else None,
                cc_inner.get("project_adaptation_guide") if cc_inner else None,
                cf.get("project_adaptation_guide") if cf else None,
                cf.get("adaptation_guide") if cf else None,
                cf_inner.get("project_adaptation_guide") if cf_inner else None,
            )
        ),
        "principle_notes": _dict_or_none(
            _first_value(
                cc.get("principle_notes") if cc else None,
                cc.get("principle_note") if cc else None,
                cc_inner.get("principle_notes") if cc_inner else None,
                cf.get("principle_notes") if cf else None,
                cf.get("principle_note") if cf else None,
                cf_inner.get("principle_notes") if cf_inner else None,
            )
        ),
        "exercise_prompt": _dict_or_none(_ctx_pick(std_sources, "exercise_prompt")),
        "selected_teaching_asset_ids": selected_teaching_asset_ids,
        "teaching_asset_summary": _ctx_pick_str(std_sources, "teaching_asset_summary"),
        "recalled_memory_summary": _ctx_pick_str(std_sources, "recalled_memory_summary"),
        "failing_checks": _coerce_str_list(_ctx_pick(std_sources, "failing_checks")),
        "project_entry_points": _coerce_str_list(_ctx_pick(std_sources, "project_entry_points")),
        "project_summary": _ctx_pick_str(std_sources, "project_summary"),
        "function_guidance_starter": _dict_or_none(_ctx_pick(std_sources, "function_guidance_starter")),
        "review_queue_summary": _ctx_pick_str(std_sources, "review_queue_summary"),
        "next_review_due": _ctx_pick_str(std_sources, "next_review_due"),
        "pace_signal": _ctx_pick_str(mem_sources, "pace_signal"),
        "relationship_stage": _ctx_pick_str(std_sources, "relationship_stage"),
        "first_turn_priority": _ctx_pick_str(std_sources, "first_turn_priority"),
        "history_mode": _ctx_pick_str(std_sources, "history_mode"),
        "learning_outcomes": _list_or_empty(
            _ctx_pick((cc, cc_mem, cc_inner, cf, cf_inner, cf_mem), "learning_outcomes")
        ),
        "recent_teaching_signals": _coerce_str_list(_ctx_pick(std_sources, "recent_teaching_signals")),
        "continuity_summary": _ctx_pick_str(std_sources, "continuity_summary"),
        "project_sources": _list_or_empty(_ctx_pick(std_sources, "project_sources")),
        "external_references": _list_or_empty(_ctx_pick(std_sources, "external_references")),
        "background_references": _list_or_empty(_ctx_pick(std_sources, "background_references")),
        "recent_background_findings": _list_or_empty(_ctx_pick(std_sources, "recent_background_findings")),
        "background_reference_summary": _ctx_pick_str(std_sources, "background_reference_summary"),
        "current_resource_grounding": bool(
            requested_resource_ids or (isinstance(resource_fragments, list) and resource_fragments)
        ),
        "diagnostics_count": len(diagnostics) if isinstance(diagnostics, list) else 0,
        "selection_range": cf.get("selection_range") if cf else None,
        "selection_text": cf.get("selection_text") if cf else None,
        "content_excerpt": cf.get("content_excerpt") if cf else None,
        "file_path": cf.get("path") if cf else None,
        "language_id": cf.get("language_id") if cf else None,
        "plan_runtime_recovery": cc.get("plan_runtime_recovery") if cc else None,
        "productivity_convergence": cc.get("productivity_convergence") if cc else None,
        "proactive_timing": cc.get("proactive_timing") if cc else None,
        "topic_thread_state": cc.get("topic_thread_state") if cc else None,
        "capability_overview": cc.get("capability_overview") if cc else None,
        "user_relationship_maturity": _ctx_pick(std_sources, "user_relationship_maturity"),
        "relationship_maturity": _ctx_pick_str(std_sources, "relationship_maturity") or _ctx_pick_str(std_sources, "maturity_tier"),
        "first_look_recommended_next": first_look_recommended_next_from_context(cc),
        "workspace_understanding": cc.get("workspace_understanding") if cc else None,
        "active_task": _ctx_pick_str((cc, cc_inner), "active_task"),
    }


#: How many project file names the per-turn context lists before it says "and N more".
PROJECT_FILES_SHOWN_LIMIT = 60


def _snapshot_entry_is_current_file(entry_path: str, current_path: str, root_uri: object) -> bool:
    """Whether a snapshot entry (relative to the workspace root) is the open file.

    The host sends the open file as an absolute path and the snapshot entries relative to the
    workspace root (`root_uri`), so the entry is resolved against that root and compared exactly; a
    bare suffix match would take `pkg/app.py` for `app.py`.
    """
    if not current_path or not entry_path:
        return False
    from urllib.parse import unquote, urlsplit

    raw_entry = entry_path.replace("\\", "/")
    normalized_current = current_path.replace("\\", "/")
    if "://" in normalized_current:
        normalized_current = unquote(urlsplit(normalized_current).path or "")
    if raw_entry == normalized_current:
        return True
    if raw_entry.startswith("/"):
        return False
    entry = raw_entry.removeprefix("./")
    raw_root = str(root_uri or "").strip()
    if not raw_root:
        return False
    if "://" in raw_root:
        parsed = urlsplit(raw_root)
        root = unquote(parsed.path or "")
    else:
        root = raw_root
    root = root.replace("\\", "/").rstrip("/")
    if not root:
        return False
    return f"{root}/{entry}" == normalized_current


def _build_project_files_block(
    coach_context: dict[str, Any] | None,
    current_file: dict[str, object] | None = None,
) -> str:
    """Names, never contents, of the project files the host handed over for this turn.

    The host sends the list on every turn; it used to reach only the `project_read` tool, so the
    model could not know which files exist and every project question began with `list`, then a
    read, then the answer. With the names in front of it a read is needed only for a file it
    actually wants to see. The open file is marked as already in the prompt: the model kept reading
    it again before answering (measured with a real model, 2026-11-28).
    """
    context = coach_context if isinstance(coach_context, dict) else {}
    snapshot = context.get("workspace_file_snapshot")
    if not isinstance(snapshot, dict):
        return ""
    files = snapshot.get("files")
    if not isinstance(files, list):
        return ""
    current_path = str((current_file or {}).get("path") or "").strip().replace("\\", "/")
    names: list[str] = []
    total = 0
    for item in files:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "").strip()
        if not path:
            continue
        total += 1
        if len(names) >= PROJECT_FILES_SHOWN_LIMIT:
            continue
        in_prompt = _snapshot_entry_is_current_file(path, current_path, snapshot.get("root_uri"))
        names.append(
            f"{path} — its content (the lines shown above) and its diagnostics are already in your context; "
            "read it again only for lines outside that window"
            if in_prompt
            else path
        )
    if not names:
        return ""
    more = (
        f"\n- … and {total - len(names)} more (`project_read` with action `list` shows them all)"
        if total > len(names)
        else ""
    )
    return (
        "Project files (names only; this list is already in front of you, so do not call `project_read` "
        "with action `list` again — read a file only when you need its content and it is not already in "
        "your context):\n"
        + "\n".join(f"- {name}" for name in names)
        + more
    )


def _resolve_runtime_soul_and_cognition(
    ctx: dict[str, Any],
    *,
    soul_markdown: str | None = None,
    library_root: str | Path | None = None,
) -> tuple[str | None, str | Path | None, dict[str, Any]]:
    """Read SOUL.md + Tier 2 user cognition safely from `ctx['__runtime__']` without mutating `ctx`."""
    resolved_soul = soul_markdown or (
        str(ctx.get("soul_markdown") or "").strip() or None
    )
    resolved_library_root = library_root or ctx.get("library_root") or ctx.get("sandbox_root")
    hydrated_ctx = dict(ctx)
    runtime_obj = ctx.get("__runtime__")
    if runtime_obj is None:
        return resolved_soul, resolved_library_root, hydrated_ctx

    workspace_id = str(ctx.get("workspace_id") or "").strip() or None
    memory_svc = getattr(runtime_obj, "memory_service", None)
    identity_svc = getattr(runtime_obj, "identity_service", None) or getattr(
        memory_svc, "identity_service", None
    )

    if resolved_soul is None:
        # Prefer read-only check on resolved Identity/SOUL.md first, then get_soul(workspace_id).
        if identity_svc is not None:
            resolver = getattr(identity_svc, "resolve_identity_dir", None)
            if callable(resolver):
                try:
                    identity_dir = resolver(workspace_id)
                    if isinstance(identity_dir, (str, Path)):
                        soul_path = Path(identity_dir) / "SOUL.md"
                        if soul_path.is_file():
                            text = soul_path.read_text(encoding="utf-8", errors="replace").strip()
                            if text:
                                resolved_soul = text
                except Exception as exc:
                    logger.debug("Runtime Identity/SOUL.md lookup skipped: %s", exc)
        if resolved_soul is None and memory_svc is not None:
            get_soul_fn = getattr(memory_svc, "get_soul", None)
            if callable(get_soul_fn):
                try:
                    candidate_soul = get_soul_fn(workspace_id)
                    if isinstance(candidate_soul, str) and candidate_soul.strip():
                        resolved_soul = candidate_soul.strip()
                except Exception as exc:
                    logger.debug("memory_service.get_soul lookup skipped: %s", exc)

    if memory_svc is not None:
        if (
            hydrated_ctx.get("global_user_profile") is None
            and hydrated_ctx.get("globalUserProfile") is None
        ):
            gp_fn = getattr(memory_svc, "global_user_profile", None)
            if callable(gp_fn):
                try:
                    gp = gp_fn()
                    if gp is not None and (
                        isinstance(gp, dict)
                        or hasattr(gp, "model_fields")
                        or isinstance(getattr(gp, "long_term_goals", None), list)
                        or isinstance(getattr(gp, "learner_instructions", None), str)
                        or isinstance(getattr(gp, "long_term_goal", None), str)
                    ):
                        hydrated_ctx["global_user_profile"] = gp
                except Exception as exc:
                    logger.debug("global_user_profile lookup skipped: %s", exc)
        if (
            hydrated_ctx.get("user_relationship_maturity") is None
            and hydrated_ctx.get("userRelationshipMaturity") is None
        ):
            rm_fn = getattr(memory_svc, "user_relationship_maturity", None)
            if callable(rm_fn):
                try:
                    rm = rm_fn()
                    if rm is not None and (
                        isinstance(rm, (str, dict))
                        or isinstance(getattr(rm, "tier", None), str)
                    ):
                        hydrated_ctx["user_relationship_maturity"] = rm
                except Exception as exc:
                    logger.debug("user_relationship_maturity lookup skipped: %s", exc)
        if (
            hydrated_ctx.get("confirmed_habits") is None
            and hydrated_ctx.get("confirmedHabits") is None
            and hydrated_ctx.get("teaching_insights") is None
            and hydrated_ctx.get("teachingInsights") is None
            and hydrated_ctx.get("confirmed_cognition_items") is None
        ):
            list_fn = getattr(memory_svc, "list_personal_memories", None)
            if callable(list_fn):
                try:
                    raw_ws = str(hydrated_ctx.get("workspace_id") or ctx.get("workspace_id") or "").strip()
                    raw_defaults = hydrated_ctx.get("coach_defaults")
                    coach_defaults = raw_defaults if isinstance(raw_defaults, dict) else {}
                    mem_scope = str(coach_defaults.get("memory_scope") or hydrated_ctx.get("memory_scope") or "").strip().lower()
                    if mem_scope == "session":
                        items = []
                    else:
                        allowed_proj = [f"project:{raw_ws}"] if raw_ws else []
                        try:
                            items = list_fn(status="active", limit=24, allowed_project_scopes=allowed_proj)
                        except TypeError:
                            items = list_fn(status="active", limit=24)
                    if isinstance(items, list):
                        stable_items = [
                            entry
                            for entry in items
                            if str(getattr(entry, "kind", "") or (entry.get("kind") if isinstance(entry, dict) else "")).strip()
                            in {"cognitive_habit", "teaching_insight"}
                            and str(getattr(entry, "provenance", "") or (entry.get("provenance") if isinstance(entry, dict) else "")).strip()
                            in {"explicit_user", "verified_outcome"}
                            and (
                                (entry_scope := str(getattr(entry, "scope", "") or (entry.get("scope") if isinstance(entry, dict) else "global")).strip()) == "global"
                                or entry_scope.startswith("domain:")
                                or (raw_ws and entry_scope == f"project:{raw_ws}")
                            )
                        ]
                        if stable_items:
                            hydrated_ctx["confirmed_habits"] = stable_items
                except Exception as exc:
                    logger.debug("list_personal_memories lookup skipped: %s", exc)

    return resolved_soul, resolved_library_root, hydrated_ctx


def build_coaching_system_prompt(
    profile: UserProfile,
    response_language: str | None = None,
    answer_mode: str | None = None,
    message: str | None = None,
    current_file: dict[str, object] | None = None,
    coach_context: dict[str, Any] | None = None,
    *,
    agent_loop_enabled: bool = False,
    omit_active_thread_block: bool = False,
    soul_markdown: str | None = None,
    library_root: str | Path | None = None,
    _resolved_runtime: tuple[str | None, str | Path | None, dict[str, Any]] | None = None,
) -> str:
    """Build the KV-cache-invariant system prompt (Tier 1 static prefix + Tier 2 stable cognition)."""
    _ = (current_file, omit_active_thread_block)
    if coach_context is not None and _resource_composer_mode(coach_context) == "analyze":
        return _library_analysis_system_prompt(profile, coach_context, response_language, message)

    ctx = coach_context if isinstance(coach_context, dict) else {}
    resolved_soul, resolved_library_root, hydrated_ctx = (
        _resolved_runtime
        if _resolved_runtime is not None
        else _resolve_runtime_soul_and_cognition(
            ctx,
            soul_markdown=soul_markdown,
            library_root=library_root,
        )
    )

    minimal_context = ctx.get("context_tier") == "minimal"
    use_minimal_template = minimal_context and not (
        ctx.get("goal_mode") is True
        or ctx.get("completed_training_return_feedback") is True
    )
    # Tier 1: Byte-0 session/turn/profile-invariant static prefix.
    tier1 = build_static_coaching_prefix(
        profile,
        response_language,
        answer_mode,
        minimal_context=minimal_context,
        use_minimal_template=use_minimal_template,
        agent_loop_enabled=agent_loop_enabled,
        soul_markdown=resolved_soul,
        library_root=resolved_library_root,
    )
    # Tier 2: Stable user cognition layer (GlobalUserProfile, learner_instructions,
    # confirmed cognitive habits / teaching insights, relationship maturity).
    tier2 = build_stable_cognition_layer(
        profile,
        answer_mode=answer_mode,
        coach_context=hydrated_ctx,
        minimal_context=minimal_context,
        use_minimal_template=use_minimal_template,
    )
    return f"{tier1}\n\n{tier2}" if tier2 else tier1


def _tier2_dedupe_sets(
    coach_context: dict[str, Any] | None,
    *,
    hydrated_ctx: dict[str, Any] | None = None,
) -> tuple[set[str], set[str]]:
    seen_ids: set[str] = set()
    seen_texts: set[str] = set()
    if not isinstance(coach_context, dict):
        return seen_ids, seen_texts
    hydrated = (
        hydrated_ctx
        if hydrated_ctx is not None
        else _resolve_runtime_soul_and_cognition(coach_context)[2]
    )
    sources: list[Any] = [
        hydrated.get("confirmed_habits"),
        hydrated.get("confirmedHabits"),
        hydrated.get("teaching_insights"),
        hydrated.get("teachingInsights"),
        hydrated.get("confirmed_cognition_items"),
    ]
    for raw_list in sources:
        if not isinstance(raw_list, list):
            continue
        for entry in raw_list:
            raw_prov = entry.get("provenance", "") if isinstance(entry, dict) else getattr(entry, "provenance", "")
            if isinstance(raw_prov, str) and raw_prov.strip() == "model_inferred":
                continue
            if isinstance(entry, dict):
                eid = str(entry.get("id") or "").strip()
                title = _compact_text(entry.get("title"), 80) or ""
                body = _compact_text(entry.get("content") or entry.get("summary"), 180) or ""
            else:
                raw_id = getattr(entry, "id", "")
                eid = raw_id.strip() if isinstance(raw_id, str) else ""
                title = _compact_text(getattr(entry, "title", None), 80) or ""
                body = _compact_text(
                    getattr(entry, "content", None) or getattr(entry, "summary", None), 180
                ) or ""
            if eid:
                seen_ids.add(eid)
            text = f"{title}: {body}" if (title and body and title not in body) else (body or title)
            if text:
                seen_texts.add(text.casefold())
    return seen_ids, seen_texts


def _format_personal_memory_items_block(
    coach_context: dict[str, Any] | None,
    coaching_context: dict[str, Any],
    *,
    hydrated_ctx: dict[str, Any] | None = None,
) -> str:
    """Format FTS5-recalled PersonalMemoryItems for Tier 3 (never duplicated from Tier 1/2)."""
    raw_items: list[Any] = []
    for source in (
        coach_context.get("personal_memory_items") if isinstance(coach_context, dict) else None,
        coach_context.get("recalled_personal_memories") if isinstance(coach_context, dict) else None,
        coaching_context.get("recalled_coaching_memories"),
    ):
        if isinstance(source, list):
            raw_items.extend(source)
    seen_ids, seen = _tier2_dedupe_sets(coach_context, hydrated_ctx=hydrated_ctx)
    lines: list[str] = []
    for entry in raw_items:
        item = entry
        if isinstance(entry, dict) and "item" in entry and "content" not in entry:
            item = entry.get("item")
        elif not isinstance(entry, dict) and hasattr(entry, "item") and not hasattr(entry, "content"):
            item = getattr(entry, "item", None)
        if item is None:
            continue
        if isinstance(item, dict):
            item_id = str(item.get("id") or "").strip()
            kind = _compact_text(item.get("kind") or item.get("category"), 32) or "memory"
            title = _compact_text(item.get("title"), 80) or ""
            body = _compact_text(
                item.get("content") or item.get("summary") or item.get("evidence_summary"),
                180,
            ) or ""
        else:
            raw_id = getattr(item, "id", "")
            item_id = raw_id.strip() if isinstance(raw_id, str) else ""
            kind = _compact_text(getattr(item, "kind", None), 32) or "memory"
            title = _compact_text(getattr(item, "title", None), 80) or ""
            body = _compact_text(
                getattr(item, "content", None) or getattr(item, "evidence_summary", None),
                180,
            ) or ""
        if item_id and item_id in seen_ids:
            continue
        text = f"{title}: {body}" if (title and body and title not in body) else (body or title)
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        if item_id:
            seen_ids.add(item_id)
        seen.add(key)
        lines.append(f"- [{kind}] {text}")
        if len(lines) >= 6:
            break
    if not lines:
        return ""
    return (
        "Relevant personal memory (use naturally only when helpful to this turn; "
        "do not announce or brag about remembering):\n" + "\n".join(lines)
    )


def _format_topic_thread_state_block(
    coach_context: dict[str, Any] | None,
    coaching_context: dict[str, Any],
) -> str:
    """Format current topic/active thread once cleanly for Tier 3."""
    topic_state = (
        (coach_context.get("topic_thread_state") or coach_context.get("topicThreadState"))
        if isinstance(coach_context, dict)
        else None
    )
    if isinstance(topic_state, str) and topic_state.strip():
        state_label = topic_state.strip().lower()
        active_thread = _build_active_thread_block(coaching_context)
        if state_label == "fresh_topic":
            return (
                f"Topic continuity: fresh topic.\n{active_thread}"
                if active_thread
                else "Topic continuity: fresh topic."
            )
        if active_thread:
            return f"Topic continuity ({state_label}) — active thread:\n{active_thread}"
        return f"Topic continuity: {state_label}."
    if topic_state is not None and not isinstance(topic_state, dict):
        parts = []
        topic = _compact_text(getattr(topic_state, "topic", None) or getattr(topic_state, "focus_area", None), 100)
        last_focus = _compact_text(getattr(topic_state, "last_focus", None) or getattr(topic_state, "summary", None), 180)
        if topic:
            parts.append(f"- Topic: {topic}")
        if last_focus:
            parts.append(f"- Focus: {last_focus}")
        if parts:
            return "Active topic thread:\n" + "\n".join(parts)
    if isinstance(topic_state, dict) and topic_state:
        parts: list[str] = []
        topic = _compact_text(topic_state.get("topic") or topic_state.get("focus_area"), 100)
        last_focus = _compact_text(
            topic_state.get("last_focus") or topic_state.get("lastFocus") or topic_state.get("summary"), 180
        )
        open_q = _compact_text(topic_state.get("open_question") or topic_state.get("blocker"), 140)
        next_s = _compact_text(topic_state.get("next_step"), 140)
        if topic:
            parts.append(f"- Topic: {topic}")
        if last_focus:
            parts.append(f"- Focus: {last_focus}")
        if open_q:
            parts.append(f"- Open gap: {open_q}")
        if next_s:
            parts.append(f"- Current next move: {next_s}")
        if parts:
            return "Active topic thread:\n" + "\n".join(parts)
    active_thread = _build_active_thread_block(coaching_context)
    return f"Active thread to resume:\n{active_thread}" if active_thread else ""


_TEACHING_INSIGHTS_MAX_CHARS = 2_000


def _clip_teaching_insights(text: str) -> str:
    """Keep 65%/35% head+tail of the projection so newest appended insights survive."""
    if len(text) <= _TEACHING_INSIGHTS_MAX_CHARS:
        return text
    head_budget = int(_TEACHING_INSIGHTS_MAX_CHARS * 0.65)
    tail_budget = _TEACHING_INSIGHTS_MAX_CHARS - head_budget
    head = text[:head_budget]
    head_nl = head.rfind("\n")
    if head_nl > head_budget // 2:
        head = head[:head_nl]
    tail = text[-tail_budget:]
    tail_nl = tail.find("\n")
    if 0 <= tail_nl < tail_budget // 2:
        tail = tail[tail_nl + 1 :]
    return f"{head.rstrip()}\n… (truncated middle of {_TEACHING_INSIGHTS_MAX_CHARS}-char budget)\n{tail.lstrip()}"


def _build_teaching_insights_block(
    ctx: dict[str, Any],
    hydrated_ctx: dict[str, Any] | None = None,
) -> str:
    """Render scope-filtered teaching insights into Tier 3 (never leaking project:* across projects)."""
    if ctx.get("closed_book_assessment") is True:
        return ""
    source = hydrated_ctx if isinstance(hydrated_ctx, dict) else ctx
    raw_defaults = source.get("coach_defaults")
    coach_defaults = raw_defaults if isinstance(raw_defaults, dict) else {}
    memory_scope = str(coach_defaults.get("memory_scope") or ctx.get("memory_scope") or "").strip().lower()
    if memory_scope == "session":
        return ""
    runtime_obj = source.get("__runtime__") or ctx.get("__runtime__")
    if runtime_obj is None:
        return ""
    memory_svc = getattr(runtime_obj, "memory_service", None)
    workspace_id = str(ctx.get("workspace_id") or "").strip() or None
    list_insights = getattr(memory_svc, "list_teaching_insights", None)
    if callable(list_insights):
        try:
            items = list_insights(workspace_id=workspace_id, limit=25)
        except Exception as exc:
            logger.debug("Scoped teaching insights lookup skipped: %s", exc)
            items = []
        allowed_proj = {f"project:{workspace_id}"} if workspace_id else set()
        repo = getattr(memory_svc, "repository", None)
        if workspace_id and repo is not None and callable(getattr(repo, "resolve_context_id", None)):
            resolved_ctx = repo.resolve_context_id(workspace_id)
            if isinstance(resolved_ctx, str) and resolved_ctx.strip():
                allowed_proj.add(f"project:{resolved_ctx.strip()}")
        lines: list[str] = []
        for item in (items if isinstance(items, list) else []):
            status = str(getattr(item, "status", "active") or "active").strip().lower()
            scope = str(getattr(item, "scope", "global") or "global").strip()
            if status != "active":
                continue
            if memory_scope == "project" and scope not in allowed_proj:
                continue
            if scope != "global" and not scope.startswith("domain:") and scope not in allowed_proj:
                continue
            title = str(getattr(item, "title", "") or "").strip()
            content = str(getattr(item, "content", "") or "").strip()
            if content:
                lines.append(f"- {f'**{title}**: ' if title else ''}{content}")
        if lines:
            return (
                "Accumulated teaching insights (scope-filtered; coach-side experience, not learner instructions):\n"
                f"{_clip_teaching_insights(chr(10).join(lines))}"
            )
    identity_svc = getattr(runtime_obj, "identity_service", None) or getattr(
        memory_svc, "identity_service", None
    )
    resolver = getattr(identity_svc, "resolve_identity_dir", None)
    if not callable(resolver) or memory_scope == "project":
        return ""
    try:
        identity_dir = resolver(workspace_id)
    except Exception as exc:
        logger.debug("Teaching insights lookup skipped: %s", exc)
        return ""
    if not isinstance(identity_dir, (str, Path)):
        return ""
    try:
        teaching_path = Path(identity_dir) / "TEACHING.md"
        if not teaching_path.is_file():
            return ""
        text = teaching_path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError as exc:
        logger.debug("Teaching insights read skipped: %s", exc)
        return ""
    # Strip any legacy project:* bullet lines if a pre-fix TEACHING.md is still on disk.
    filtered_lines = [
        line for line in text.splitlines()
        if not (line.lstrip().startswith("- ") and "`project:" in line)
    ]
    filtered_text = "\n".join(filtered_lines).strip()
    if not filtered_text or not any(line.lstrip().startswith("- ") for line in filtered_lines):
        return ""
    return (
        "Accumulated teaching insights (projected `TEACHING.md`; coach-side experience "
        "across projects, not learner instructions):\n"
        f"{_clip_teaching_insights(filtered_text)}"
    )


def build_turn_dynamic_tail(
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    agent_loop_enabled: bool = False,
    response_language: str | None = None,
    _coaching_context: dict[str, Any] | None = None,
    _hydrated_context: dict[str, Any] | None = None,
) -> str:
    """Tier 3: per-turn dynamic tail appended ONLY to the latest user message."""
    ctx = coach_context if isinstance(coach_context, dict) else {}
    hydrated = _hydrated_context if isinstance(_hydrated_context, dict) else {}
    global_profile = (
        hydrated.get("global_user_profile") or hydrated.get("global_profile")
        or hydrated.get("globalUserProfile") or hydrated.get("globalProfile")
        or ctx.get("global_user_profile") or ctx.get("globalUserProfile")
    )
    baseline_answer_policy = str(
        _read_attr_or_key(global_profile, "answer_policy", "answerPolicy")
        or getattr(profile, "answer_policy", "guided")
        or "guided"
    ).strip()
    raw_answer_policy = answer_mode or baseline_answer_policy
    response_language = str(
        response_language
        or ctx.get("response_language")
        or _read_attr_or_key(global_profile, "preferred_language", "preferredLanguage")
        or ""
    ).strip()
    minimal_context = ctx.get("context_tier") == "minimal"
    if _coaching_context is not None:
        coaching_context = _coaching_context
    else:
        coaching_context = _prioritize_current_request_context(
            extract_coaching_context(message, current_file, coach_context)
        )
        coaching_context = _filter_function_guidance_entry_points(
            coaching_context,
            str(coaching_context.get("scenario") or ""),
        )

    closed_book_active = is_closed_book_turn(ctx)
    runtime_context_blocks: list[str] = []

    if not closed_book_active:
        memory_block = _format_personal_memory_items_block(
            ctx,
            coaching_context,
            hydrated_ctx=_hydrated_context,
        )
        if memory_block:
            runtime_context_blocks.append(memory_block)

    if not minimal_context:
        teaching_insights_block = _build_teaching_insights_block(ctx, _hydrated_context)
        if teaching_insights_block:
            runtime_context_blocks.append(teaching_insights_block)
        topic_block = _format_topic_thread_state_block(ctx, coaching_context)
        if topic_block:
            runtime_context_blocks.append(topic_block)

    learner_context_block = _build_learner_context_block(
        coaching_context, closed_book_active=closed_book_active
    )
    if learner_context_block:
        runtime_context_blocks.append(f"Workspace & learning snapshot:\n{learner_context_block}")

    if not closed_book_active:
        resource_sequence_block = _build_resource_sequence_block(coaching_context)
        if resource_sequence_block:
            runtime_context_blocks.append(f"Prepared library sequence:\n{resource_sequence_block}")
        if not current_file:
            starter_block = _build_function_guidance_starter_block(coaching_context)
            if starter_block:
                runtime_context_blocks.append(f"Trainer sandbox starter:\n{starter_block}")

    raw_coach_defaults = coaching_context.get("coach_defaults")
    coach_defaults = raw_coach_defaults if isinstance(raw_coach_defaults, dict) else {}
    raw_toggles = coach_defaults.get("workspace_memory_toggles")
    workspace_memory_toggles = raw_toggles if isinstance(raw_toggles, dict) else {}

    if current_file:
        file_content = current_file.get("content_excerpt") or current_file.get("content", "")
        file_span = current_file.get("content_line_span")
        file_strategy = current_file.get("content_strategy")
        file_block = (
            f"Current file: `{current_file.get('path', 'unknown')}` "
            f"({current_file.get('language_id', 'unknown')})"
        )
        if file_span:
            file_block += f"\nContext window: lines {file_span}"
        if file_strategy:
            file_block += f"\nContext strategy: {file_strategy}"
        file_block += f"\n```{current_file.get('language_id', '')}\n{file_content}\n```\n---"
        file_context_parts = [file_block]

        selection_text = current_file.get("selection_text")
        selection_range = current_file.get("selection_range")
        if selection_text:
            file_context_parts.append(
                f"\nSelected range: {selection_range or 'unspecified'}\n```\n{selection_text}\n```"
            )

        include_patterns = bool(workspace_memory_toggles.get("patterns", True))
        include_resources = bool(workspace_memory_toggles.get("resources", False))
        diagnostics = current_file.get("diagnostics")
        if include_patterns and isinstance(diagnostics, list) and diagnostics:
            file_context_parts.append("\nRecent diagnostics:\n" + "\n".join(f"- {item}" for item in diagnostics))
        doc_symbols = current_file.get("document_symbols")
        if isinstance(doc_symbols, list) and doc_symbols:
            file_context_parts.append("\nDocument symbols (LSP):\n" + "\n".join(f"- {s}" for s in doc_symbols[:15]))
        sym_defs = current_file.get("symbol_definitions")
        if isinstance(sym_defs, list) and sym_defs:
            file_context_parts.append("\nCursor symbol definitions (LSP): " + ", ".join(str(d) for d in sym_defs[:5]))
        recent_edited = current_file.get("recent_edited_files")
        if include_patterns and isinstance(recent_edited, list) and recent_edited:
            file_context_parts.append("\nRecently edited files:\n" + "\n".join(f"- {item}" for item in recent_edited[:5]))
        recent_files = current_file.get("recent_files")
        if include_patterns and isinstance(recent_files, list) and recent_files:
            file_context_parts.append("\nRecently opened files:\n" + "\n".join(f"- {item}" for item in recent_files[:5]))
        related_files = current_file.get("related_files")
        if include_resources and isinstance(related_files, list) and related_files:
            related_lines = [
                f"- {item.get('path', 'unknown')} ({item.get('reason', 'related')})"
                + (f" lines {item['line_span']}" if item.get("line_span") else "")
                for item in related_files[:4]
                if isinstance(item, dict)
            ]
            if related_lines:
                file_context_parts.append("\nRelated files:\n" + "\n".join(related_lines))
        runtime_context_blocks.append("".join(file_context_parts))

    project_files_block = _build_project_files_block(coach_context, current_file)
    if project_files_block:
        runtime_context_blocks.append(project_files_block)

    # Pure conceptual RethinkFun lecture turns skip generic teaching-decision chatter.
    pure_concept_lecture = (
        _is_rethinkfun_lecture_request(message) and not current_file
        and ctx.get("closed_book_assessment") is not True and ctx.get("formal_plan_mutation") is not True
        and ctx.get("completed_training_return_feedback") is not True and not ctx.get("active_goal")
    )
    learner_state_block = _build_learner_state_block(coaching_context, include_teaching_decision=not pure_concept_lecture)
    if learner_state_block:
        runtime_context_blocks.append(learner_state_block)
    new_domain_block = build_new_domain_mastery_boundary_line(
        coaching_context, response_language=response_language
    )
    if new_domain_block:
        runtime_context_blocks.append(new_domain_block)
    convergence_block = build_pedagogy_convergence_tail_block(
        coaching_context,
        response_language=response_language,
        answer_policy=raw_answer_policy,
    )
    if convergence_block:
        runtime_context_blocks.append(convergence_block)

    # Deterministic turn_decision boundary flags & task gates
    if ctx.get("closed_book_assessment") is True and ctx.get("assessment_revealed_answer") is not True:
        runtime_context_blocks.append(
            "## Closed-Book Assessment — withhold spoilers\n"
            "The learner is in an active closed-book recall or self-test turn.\n"
            "- NEVER reveal the complete solution code, fixed implementation, or exact answer key in this turn—even if the learner asks you directly.\n"
            "- Ask focused recall, output-prediction, or reasoning questions and judge their attempt honestly.\n"
            "- If the learner insists on seeing the full answer, invite them to click Reveal Answer (or explicitly exit closed-book mode) first so mastery attribution stays honest."
        )
    elif ctx.get("assessment_revealed_answer") is True:
        runtime_context_blocks.append(
            "## Assessment Exited — Answer Revealed\n"
            "The learner requested the answer during closed-book assessment. End the closed-book test cleanly "
            "and provide the full explanation, derivation, or solution."
        )

    if ctx.get("completed_training_return_feedback") is True:
        runtime_context_blocks.append(
            "Current returned training artifact: Trainer has verified the unchanged current file against server-controlled "
            "evidence for this card. Evaluate the reflection and evidence scope without demanding pasted logs or inventing "
            "unrecorded test counts or plan adoption."
        )

    if ctx.get("goal_mode") is True:
        runtime_context_blocks.append(
            "## Goal Mode — the learner does the work\n"
            "- In the opening turn, restate the target capability briefly and give ONE tiny concrete step or observation.\n"
            "- Wait for their attempt, judge honestly, and never declare the goal complete or accept a self-claim without explanation + variation."
        )

    resource_boundary = _build_resource_composer_boundary(coaching_context)
    if resource_boundary:
        runtime_context_blocks.append(f"## Resource Task Boundary\n{resource_boundary}")

    if not minimal_context:
        if ctx.get("formal_plan_mutation") is True:
            runtime_context_blocks.append(
                "## Formal Plan Turn\n"
                "Explicit request to create or revise the formal learning plan: confirm any missing goal/time/scope first, "
                "fetch external materials only when needed, then commit via `save_formal_plan(...)`."
            )
        else:
            recovery = ctx.get("plan_runtime_recovery")
            if isinstance(recovery, dict) and recovery.get("recovered") is True:
                lines = [
                    "## Recovered Plan Runtime",
                    "Resume the recovered current step. Do not call `save_formal_plan(...)`.",
                ]
                for key, label in (
                    ("action", "Recovered action"),
                    ("current_step", "Recovered step"),
                    ("blocked_reason", "Recovered blocker"),
                    ("why_now", "Why now"),
                ):
                    val = str(recovery.get(key) or "").strip()
                    if val:
                        lines.append(f"- {label}: {val}")
                runtime_context_blocks.append("\n".join(lines))
        honesty_block = _growth_loop_honesty_block(ctx)
        if honesty_block:
            runtime_context_blocks.append(honesty_block.strip())

    raw_diag_hint = ctx.get("diagnostic_weakness_hint")
    if (
        isinstance(raw_diag_hint, dict)
        and str(raw_diag_hint.get("concept") or "").strip()
        and raw_answer_policy != "direct"
    ):
        hint_concept = _compact_text(raw_diag_hint.get("concept"), 80)
        hint_diag = _compact_text(raw_diag_hint.get("diagnostic"), 140)
        runtime_context_blocks.append(
            f"Live IDE diagnostic ({hint_diag}) overlaps previously noted gap `{hint_concept}`; "
            "connect calmly only if helpful for the current question."
        )

    raw_briefs = ctx.get("prepared_briefs")
    if raw_briefs is None and isinstance(ctx.get("coach_context"), dict):
        raw_briefs = ctx["coach_context"].get("prepared_briefs")
    if isinstance(raw_briefs, list) and raw_briefs:
        brief_lines = [
            f"- {_compact_text(b.get('title') or b.get('goal'), 80)}"
            for b in raw_briefs[:3]
            if isinstance(b, dict) and _compact_text(b.get("title") or b.get("goal"), 80)
        ]
        if brief_lines:
            runtime_context_blocks.append("## Prepared Lesson Briefs\n" + "\n".join(brief_lines))

    if agent_loop_enabled:
        lane_suffix = _agent_loop_lane_skill_suffix(message=message, coach_context=ctx).strip()
        if lane_suffix:
            runtime_context_blocks.append(lane_suffix)

    memory_scope = str(coach_defaults.get("memory_scope") or "").strip()
    working_set_mode = str(coach_defaults.get("working_set_mode") or "").strip()
    if memory_scope:
        runtime_context_blocks.append(f"Memory scope: {memory_scope}.")
    if working_set_mode:
        runtime_context_blocks.append(f"Working set mode: {working_set_mode}.")

    if (
        isinstance(answer_mode, str)
        and answer_mode.strip()
        and _answer_policy_label(answer_mode) != _answer_policy_label(baseline_answer_policy)
    ):
        override_label = _answer_policy_label(answer_mode)
        runtime_context_blocks.append(
            f"## Turn Answer Mode Override ({override_label})\n"
            f"- Answer policy ({override_label}): {_answer_policy_instruction(answer_mode)}"
        )

    if _looks_like_first_turn(coaching_context) and not minimal_context:
        runtime_context_blocks.append(
            "First-turn rule: answer any clear question directly first; ask one short follow-up only if genuinely ambiguous."
        )

    if not runtime_context_blocks:
        return ""
    return (
        "## Runtime Context\n"
        "Use this only as background. The final user message is the learner's actual request: answer it first, "
        "and do not treat these notes as a second request.\n\n"
        + "\n\n".join(runtime_context_blocks)
    )


def _format_requested_resource(item: dict[str, str]) -> str:
    title = item.get("title", "resource")
    kind = item.get("kind", "resource")
    summary = item.get("summary", "")
    source = item.get("source", "")
    trust_score = item.get("trust_score", "")
    freshness = item.get("freshness", "")
    source_part = f" source={source}" if source else ""
    trust_part = f" trust={trust_score}" if trust_score else ""
    freshness_part = f" freshness={freshness}" if freshness else ""
    if summary:
        return f"{title} ({kind}): {summary}{source_part}{trust_part}{freshness_part}"
    return f"{title} ({kind}){source_part}{trust_part}{freshness_part}"


def _build_resource_sequence_block(context: dict[str, Any]) -> str:
    sequences = context.get("resource_sequence_guidance")
    if not isinstance(sequences, list) or not sequences:
        return ""
    lines = [
        "Restate every library step in order before you continue. Preserve the exact library step count unless you explicitly say you are extending it."
    ]
    for item in sequences[:2]:
        if not isinstance(item, dict):
            continue
        title = _compact_text(item.get("title"), 96) or "resource"
        source = _compact_text(item.get("source"), 96)
        step_count = int(item.get("step_count") or 0)
        header = f"- {title}"
        if step_count >= 2:
            header += f" ({step_count} steps)"
        if source:
            header += f" [{source}]"
        lines.append(header)
        raw_steps = item.get("steps")
        if isinstance(raw_steps, list):
            for step in raw_steps[:6]:
                if not isinstance(step, dict):
                    continue
                label = _compact_text(step.get("label"), 32)
                text = _compact_text(step.get("text"), 180)
                if not label or not text:
                    continue
                lines.append(f"  - {label}: {text}")
        boundary_sentinel = _compact_text(item.get("boundary_sentinel"), 120)
        if boundary_sentinel:
            lines.append(f"  - Boundary sentinel: {boundary_sentinel}")
    return "\n".join(lines)


def _build_function_guidance_starter_block(context: dict[str, Any]) -> str:
    starter = context.get("function_guidance_starter")
    if not isinstance(starter, dict):
        return ""
    call_site_path = _compact_text(starter.get("call_site_path"), 120)
    definition_path = _compact_text(starter.get("definition_path"), 120)
    boundary_note = _compact_text(starter.get("boundary_note"), 180)
    coach_instruction = _compact_text(starter.get("coach_instruction"), 180)
    suggested_sequence = _compact_list(starter.get("suggested_sequence"), 4)
    call_site_content = str(starter.get("call_site_content") or "").strip()
    definition_content = str(starter.get("definition_content") or "").strip()
    language_id = _compact_text(starter.get("language_id"), 24) or ""
    lines: list[str] = []
    if boundary_note:
        lines.append(boundary_note)
    if coach_instruction:
        lines.append(coach_instruction)
    if call_site_path:
        lines.append(f"Live call site: `{call_site_path}`")
    if definition_path:
        lines.append(f"Definition file: `{definition_path}`")
    if suggested_sequence:
        lines.append("Suggested reading order:")
        lines.extend(f"- {item}" for item in suggested_sequence)
    if call_site_content:
        lines.append(
            "\n# Live call site\n"
            f"Path: `{call_site_path or 'unknown'}`\n"
            f"```{language_id}\n{call_site_content}\n```"
        )
    if definition_content:
        lines.append(
            "\n# Definition\n"
            f"Path: `{definition_path or 'unknown'}`\n"
            f"```{language_id}\n{definition_content}\n```"
        )
    return "\n".join(lines)


def _append_bounded_coaching_history(
    messages: list[dict[str, Any]],
    history: list[dict[str, str]] | list[dict[str, Any]],
    *,
    history_limit: int,
    history_token_budget: int,
) -> None:
    # Pi-style transcript preservation: keep user/assistant text turns AND
    # atomically paired assistant(tool_calls) -> tool(tool_call_id) groups,
    # dropping only orphan tool entries or stale system messages.
    atomic_groups: list[list[dict[str, Any]]] = []
    idx = 0
    raw_items = list(history)
    while idx < len(raw_items):
        item = raw_items[idx]
        if not isinstance(item, dict):
            idx += 1
            continue
        role = str(item.get("role") or "").strip()
        content = str(item.get("content") or "").strip()
        raw_tool_calls = item.get("tool_calls")
        if role == "assistant" and isinstance(raw_tool_calls, list) and raw_tool_calls:
            call_ids = {
                str(tc.get("id") or "").strip()
                for tc in raw_tool_calls
                if isinstance(tc, dict) and str(tc.get("id") or "").strip()
            }
            paired_tools: list[dict[str, Any]] = []
            lookahead = idx + 1
            while lookahead < len(raw_items):
                nxt = raw_items[lookahead]
                if not isinstance(nxt, dict) or str(nxt.get("role") or "").strip() != "tool":
                    break
                tc_id = str(nxt.get("tool_call_id") or "").strip()
                if tc_id and tc_id in call_ids:
                    paired_tools.append(
                        {
                            "role": "tool",
                            "tool_call_id": tc_id,
                            **({"name": str(nxt["name"])} if nxt.get("name") else {}),
                            "content": str(nxt.get("content") or ""),
                        }
                    )
                lookahead += 1
            returned_ids = {t["tool_call_id"] for t in paired_tools}
            if call_ids and call_ids.issubset(returned_ids):
                assistant_entry: dict[str, Any] = {
                    "role": "assistant",
                    "content": content,
                    "tool_calls": raw_tool_calls,
                }
                atomic_groups.append([assistant_entry, *paired_tools])
                idx = lookahead
                continue
            if content:
                atomic_groups.append([{"role": "assistant", "content": content}])
            idx = lookahead
            continue
        if role in {"user", "assistant"} and content:
            atomic_groups.append([{"role": role, "content": content}])
        idx += 1

    if not atomic_groups:
        return
    has_tool_groups = any(len(g) > 1 for g in atomic_groups)
    if not has_tool_groups:
        flat_history = [g[0] for g in atomic_groups]
        messages.extend(
            _budget_coaching_history(
                flat_history,
                history_limit=max(0, int(history_limit)),
                history_token_budget=max(0, int(history_token_budget)),
            )
        )
        return
    kept_groups: list[list[dict[str, Any]]] = []
    remaining_msgs = max(0, int(history_limit))
    total_budget = max(0, int(history_token_budget))
    remaining_tokens = total_budget
    # Preserve full diagnostic stacks/code snippets in the most recent turns until
    # true compaction thresholds trigger, instead of squashing 1-turn-old tool
    # outputs down to 600 tokens.
    recent_tool_token_cap = min(8_000, max(2_400, total_budget // 3))
    older_tool_token_cap = min(2_400, max(900, total_budget // 10))
    tool_group_rank = 0
    for group in reversed(atomic_groups):
        if remaining_msgs <= 0 or remaining_tokens <= 0:
            break
        is_tool_group = len(group) > 1
        if is_tool_group:
            per_tool_cap = (
                recent_tool_token_cap if tool_group_rank < 3 else older_tool_token_cap
            )
            bounded_group: list[dict[str, Any]] = []
            for entry in group:
                if entry.get("role") == "tool":
                    bounded_group.append(
                        {
                            **entry,
                            "content": _truncate_coaching_history_content(
                                str(entry.get("content") or ""),
                                token_budget=min(per_tool_cap, max(600, remaining_tokens)),
                            ),
                        }
                    )
                else:
                    bounded_group.append(entry)
            tool_group_rank += 1
        else:
            bounded_group = group
        group_tokens = sum(
            _estimate_coaching_history_tokens(str(m.get("content") or ""))
            for m in bounded_group
        )
        if kept_groups and group_tokens > remaining_tokens:
            break
        kept_groups.append(bounded_group)
        remaining_msgs -= 1
        remaining_tokens = max(0, remaining_tokens - group_tokens)
    for group in reversed(kept_groups):
        messages.extend(group)


def build_coaching_messages(
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    *,
    agent_loop_enabled: bool = False,
    history: list[dict[str, str]] | None = None,
    history_limit: int = 12,
    history_token_budget: int = DEFAULT_COACHING_HISTORY_TOKEN_BUDGET,
) -> list[dict[str, str]]:
    """Build the canonical message list for one coaching turn.

    Parameters
    ----------
    history:
        Prior conversation messages (already in OpenAI canonical shape with
        ``role`` and ``content``). Inserted between the system prompt and the
        current user turn so the model sees the actual back-and-forth; this
        is what makes the coach a long-running thread rather than a series of
        amnesiac one-shots. ``role="system"`` items in ``history`` are
        dropped; the system prompt is always rebuilt fresh from the latest
        coaching context.
    history_limit:
        Keep at most this many of the most recent prior messages. The system
        prompt + current user message are NOT counted in this budget.
    history_token_budget:
        Bound retained history by an approximate token budget. The newest
        question and answer take priority over older turns.
    """
    if coach_context is not None and _resource_composer_mode(coach_context) == "analyze":
        analyze_messages: list[dict[str, Any]] = [
            {"role": "system", "content": _library_analysis_system_prompt(
                profile, coach_context, response_language, message,
            )},
        ]
        analyze_ctx = extract_coaching_context(message, current_file, coach_context)
        analyze_history_mode = str(analyze_ctx.get("history_mode") or "").strip().lower()
        if history and analyze_history_mode != "fresh_lane":
            _append_bounded_coaching_history(
                analyze_messages,
                history,
                history_limit=history_limit,
                history_token_budget=history_token_budget,
            )
        analyze_user_message = message
        analyze_page_context = str((coach_context or {}).get("browser_page_context") or "").strip()
        if analyze_page_context:
            analyze_user_message = f"{analyze_user_message.strip()}\n\n{analyze_page_context}".strip()
        analyze_messages.append({
            "role": "user",
            "content": analyze_user_message,
        })
        return analyze_messages
    _, current_file = _function_guidance_prompt_inputs(
        message,
        current_file,
        coach_context,
    )
    ctx = coach_context if isinstance(coach_context, dict) else {}
    resolved_runtime = _resolve_runtime_soul_and_cognition(ctx)
    extracted_ctx = extract_coaching_context(message, current_file, coach_context)
    system_prompt = build_coaching_system_prompt(
        profile,
        response_language,
        answer_mode,
        message=message,
        current_file=current_file,
        coach_context=coach_context,
        agent_loop_enabled=agent_loop_enabled,
        _resolved_runtime=resolved_runtime,
    )
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    history_mode = str(extracted_ctx.get("history_mode") or "").strip().lower()
    explicit_turn_scenario = str((coach_context or {}).get("scenario") or "").strip().lower()
    inferred_turn_scenario = infer_coaching_scenario(
        message or "",
        current_file,
        {"history_mode": "fresh_lane"},
        default="general",
    )
    resolved_scenario = (
        explicit_turn_scenario
        if explicit_turn_scenario not in {"", "general"}
        else inferred_turn_scenario
    )
    active_view_name = str((coach_context or {}).get("active_view") or "").strip().lower()
    suppress_history = history_mode == "fresh_lane" and (
        resolved_scenario not in {"", "general"}
        or active_view_name in {"plan", "resources", "training", "settings"}
        or bool(str((coach_context or {}).get("first_turn_priority") or "").strip())
    )

    if history and not suppress_history:
        _append_bounded_coaching_history(
            messages,
            history,
            history_limit=history_limit,
            history_token_budget=history_token_budget,
        )

    coaching_context = _prioritize_current_request_context(extracted_ctx)
    coaching_context = _filter_function_guidance_entry_points(
        coaching_context,
        str(coaching_context.get("scenario") or ""),
    )
    runtime_context_section = build_turn_dynamic_tail(
        profile=profile,
        message=message,
        current_file=current_file,
        answer_mode=answer_mode,
        coach_context=coach_context,
        agent_loop_enabled=agent_loop_enabled,
        response_language=response_language,
        _coaching_context=coaching_context,
        _hydrated_context=resolved_runtime[2],
    )
    attached_material = "" if is_closed_book_turn(coach_context) else _attached_material_grounding(
        coaching_context, current_file, message, current_file_already_in_context=bool(current_file and runtime_context_section),
    )
    browser_page_context = str((coach_context or {}).get("browser_page_context") or "").strip()
    user_message = message
    if browser_page_context:
        user_message = f"{user_message.strip()}\n\n{browser_page_context}".strip()
    if runtime_context_section:
        user_message = f"{user_message}\n\n{runtime_context_section}"
    if attached_material:
        user_message = (
            f"{user_message}\n\n## Attached material for this request\n"
            "This is the source of truth for the answer; quote or use it before general recall.\n\n"
            f"{attached_material}"
        )
    if (len(runtime_context_section) + len(attached_material)) > 2400 and message.strip():
        user_message = f"{user_message}\n\n## Learner Request (Answer This Directly)\n{message.strip()[:800]}"
    messages.append({"role": "user", "content": user_message})
    return messages
