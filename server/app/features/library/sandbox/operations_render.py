"""Markdown renderers for plans, training cards, evaluation notes and the notes index."""
from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Iterable

from ....core.models import LearningPlan, ResourceRecord, TrainingCardCandidateSnapshot
from ....core.workspace_plan_chrome import leftover_formal_plan_is_live_for_fill
from ....core.workspace_snapshot_overlay import (
    live_plan_snapshot_persist_chrome,
    live_training_card_title,
)
from .operations_layout import TRAINER_SANDBOX_MANAGED_ROOTS
from .operations_resources import _markdown_bullets


def render_plan_markdown(
    plan: LearningPlan,
    *,
    reason: str,
    overlay: dict[str, str] | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    chrome = overlay if isinstance(overlay, dict) else {}
    active_stage = next(
        (stage for stage in plan.stages if stage.id == plan.current_stage_id or stage.status == "active"),
        plan.stages[0] if plan.stages else None,
    )
    if not chrome:
        chrome = live_plan_snapshot_persist_chrome(
            plan=plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            stage_title=str(getattr(active_stage, "title", "") or "") if active_stage is not None else "",
            task_title=leftover_task_title,
        )
    if chrome:
        heading = str(chrome.get("plan_title") or "").strip() or "Trainer Plan"
        current_step = str(chrome.get("current_step") or "").strip()
        why_now = str(chrome.get("why_now") or "").strip()
        next_after_current = str(chrome.get("next_after_current") or "").strip()
        stage_title = str(chrome.get("stage_title") or "").strip()
        summary = str(chrome.get("summary") or "").strip()
        show_stages = str(chrome.get("show_stages") or "").strip() == "1"
        plan_id = str(chrome.get("plan_id") or "").strip()
    else:
        heading = plan.title or "Trainer Plan"
        current_step = plan.current_step
        why_now = plan.why_now
        next_after_current = plan.next_after_current
        stage_title = active_stage.title if active_stage is not None else ""
        summary = plan.summary
        show_stages = True
        plan_id = plan.id or plan.plan_id or "plan"
    lines = [f"# {heading}", ""]
    if plan_id:
        lines.append(f"- Plan ID: {plan_id}")
    lines.extend(
        [
            f"- Persisted reason: {reason}",
            f"- Cadence: {plan.weekly_cadence or plan.cadence or 'not-set'}",
            f"- Frozen: {'yes' if plan.frozen else 'no'}",
            f"- Updated at: {plan.updated_at or plan.created_at or datetime.now(UTC).isoformat()}",
        ]
    )
    if summary:
        lines.extend(["", "## Summary", summary])
    if active_stage is not None and stage_title:
        live_goal = active_stage.goal if not chrome or stage_title == active_stage.title else ""
        lines.extend(
            [
                "",
                "## Current stage",
                f"- Title: {stage_title}",
                *([f"- Goal: {live_goal}"] if live_goal else []),
                f"- Status: {active_stage.status}",
            ]
        )
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    recovered_step = str(runtime_dict.get("current_step") or "").strip()
    leftover_live = leftover_formal_plan_is_live_for_fill(
        plan=plan,
        runtime=runtime_dict,
        existing=runtime_dict,
    )
    if runtime_dict and not recovered_step:
        verify_method: list[str] = []
        blocked_reason = ""
    elif runtime_dict and not leftover_live:
        verify_raw = runtime_dict.get("verify_method") or []
        verify_method = (
            [str(item).strip() for item in verify_raw if str(item).strip()]
            if isinstance(verify_raw, list)
            else []
        )
        blocked_reason = str(runtime_dict.get("blocked_reason") or "").strip()
    elif not runtime_dict and str(chrome.get("show_stages") or "").strip() != "1":
        verify_method = []
        blocked_reason = ""
    else:
        verify_method = [str(item).strip() for item in (plan.verify_method or []) if str(item).strip()]
        blocked_reason = str(plan.blocked_reason or "").strip()
    if current_step:
        lines.extend(["", "## Current step", current_step])
    if why_now:
        lines.extend(["", "## Why now", why_now])
    if verify_method:
        lines.extend(["", "## Verify", *_markdown_bullets(verify_method)])
    if blocked_reason:
        lines.extend(["", "## Blocked by", blocked_reason])
    if next_after_current:
        lines.extend(["", "## Next after current", next_after_current])
    if show_stages and plan.stages:
        lines.extend(["", "## Stages"])
        for index, stage in enumerate(plan.stages, start=1):
            lines.append(f"### {index}. {stage.title} [{stage.status}]")
            lines.append(f"- Goal: {stage.goal}")
            if stage.outcomes:
                lines.extend(_markdown_bullets(stage.outcomes, prefix="  - "))
            else:
                lines.append("  - No outcomes captured yet.")
            if stage.resources:
                lines.append("- Resources:")
                lines.extend(_markdown_bullets(stage.resources, prefix="  - "))
            lines.append("")
        while lines and lines[-1] == "":
            lines.pop()
    return "\n".join(lines) + "\n"

def render_training_card_markdown(
    card: TrainingCardCandidateSnapshot,
    *,
    leftover_plan: Any | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    deliverables = [item for item in card.learner_deliverables if item]
    if card.deliverable and card.deliverable not in deliverables:
        deliverables.insert(0, card.deliverable)
    verification_steps = [item for item in card.verification_steps if item]
    for item in (card.validation_method, card.verification_method):
        cleaned = str(item or "").strip()
        if cleaned and cleaned not in verification_steps:
            verification_steps.append(cleaned)
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    live_title = live_training_card_title(
        plan=leftover_plan,
        runtime=runtime_dict,
        existing=runtime_dict,
        task_title=leftover_task_title,
        card_title=card.title or "",
    )
    lines = [
        f"# {live_title or 'Training Card'}",
        "",
        f"- Card ID: {card.card_id or 'card'}",
        f"- Type: {card.card_type}",
        f"- Status: {card.status}",
        f"- Scenario Pack: {card.scenario_pack or 'general'}",
        f"- Focus area: {card.focus_area or card.target_skill or 'training'}",
        f"- Trust: {card.trust_state or 'unknown'}",
        f"- Updated at: {card.updated_at or card.created_at or datetime.now(UTC).isoformat()}",
    ]
    if card.why_now:
        lines.extend(["", "## Why now", card.why_now])
    if card.target_skill:
        lines.extend(["", "## Target skill", card.target_skill])
    if card.problem_statement or card.question:
        lines.extend(["", "## Problem", card.problem_statement or card.question])
    if deliverables:
        lines.extend(["", "## Learner deliverable", *_markdown_bullets(deliverables)])
    if verification_steps:
        lines.extend(["", "## Verification", *_markdown_bullets(verification_steps)])
    if card.return_with:
        lines.extend(["", "## Return with", card.return_with])
    if card.stuck_recovery:
        lines.extend(["", "## Fallback", card.stuck_recovery])
    if card.next_after_completion:
        lines.extend(["", "## Next after completion", card.next_after_completion])
    evidence_lines: list[str] = []
    if card.resource_id:
        evidence_lines.append(f"Resource ID: {card.resource_id}")
    if card.files_to_touch:
        evidence_lines.extend(f"File: {item}" for item in card.files_to_touch if item)
    if card.source_chain:
        evidence_lines.append(f"Source chain: {' -> '.join(item for item in card.source_chain if item)}")
    if evidence_lines:
        lines.extend(["", "## Evidence anchors", *_markdown_bullets(evidence_lines)])
    return "\n".join(lines) + "\n"

def render_training_evaluation_note_markdown(
    *,
    card: TrainingCardCandidateSnapshot | None,
    passed: bool,
    summary: str,
    next_step: str,
    focus_area: str,
    failed_checks: list[str],
    missing_requirements: list[str],
    evidence_source: str,
    leftover_plan: Any | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    raw_title = (card.title if card is not None else "") or focus_area
    live_title = live_training_card_title(
        plan=leftover_plan,
        runtime=runtime_dict,
        existing=runtime_dict,
        task_title=leftover_task_title,
        card_title=raw_title,
    )
    lines = [
        f"# {live_title or 'Training handoff'}",
        "",
        f"- Card ID: {(card.card_id if card is not None else '') or 'unknown'}",
        f"- Status: {'verified' if passed else 'needs_revision'}",
        f"- Scenario Pack: {(card.scenario_pack if card is not None else '') or 'general'}",
        f"- Evidence source: {evidence_source or 'ide_current_file'}",
        f"- Focus area: {focus_area or (card.focus_area if card is not None else '') or 'training'}",
        f"- Updated at: {datetime.now(UTC).isoformat()}",
    ]
    if summary:
        lines.extend(["", "## Summary", summary])
    if next_step:
        lines.extend(["", "## Next step", next_step])
    if failed_checks:
        lines.extend(["", "## Failed checks", *_markdown_bullets(failed_checks)])
    if missing_requirements:
        lines.extend(["", "## Missing requirements", *_markdown_bullets(missing_requirements)])
    if card is not None and card.return_with:
        lines.extend(["", "## Return with", card.return_with])
    if card is not None and card.next_after_completion:
        lines.extend(["", "## Next after completion", card.next_after_completion])
    return "\n".join(lines) + "\n"

def training_card_directory(card: TrainingCardCandidateSnapshot) -> str:
    if card.card_type == "flash":
        return "flash"
    if card.status in {"reviewed", "fed_back", "archived"}:
        return "review"
    if card.card_type == "transfer" or str(card.scenario_pack or "").strip():
        return "scenario"
    return "practice"

def build_notes(resources: Iterable[ResourceRecord], root: Path, total_files: int) -> list[str]:
    linked = sum(1 for resource in resources if resource.sandbox_path)
    return [
        f"Sandbox root: {root}",
        f"Trainer layout: {' / '.join(TRAINER_SANDBOX_MANAGED_ROOTS)}",
        f"Linked resources: {linked}",
        f"Managed files: {total_files}",
        "Imported materials default to sources/inbox, sources/web, or sources/folders; derived work stays in the Trainer workspace.",
    ]
