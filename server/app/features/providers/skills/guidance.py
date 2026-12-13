"""Prompt guidance block + evidence-driven usage feedback.

The guidance block never expands tool authority — the agent keeps exactly
the tools the run already granted. `applied` is proven by declared tool
execution, contract markers or a skill-id citation, never a display-name
substring.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from .registry import SkillRegistry
from .selection import (
    MAX_HIGHLIGHT_CHARS,
    MAX_SKILL_BODY_CHARS,
    SelectedSkill,
)


def build_skill_guidance_block(
    selected: list[SelectedSkill],
    *,
    workspace_id: str = "",
    response_language: str = "",
) -> str:
    """System-prompt block for skills that belong to this workspace."""

    scope = str(workspace_id or "").strip()
    lang = str(response_language or "").strip().lower()
    prefer_english = bool(lang and not lang.startswith("zh"))
    selected = [
        skill
        for skill in selected
        if not skill.workspace_id or (scope and skill.workspace_id == scope)
    ]
    if not selected:
        return ""
    lines = [
        "Active project skills matched this request. Follow their guidance when it "
        "is relevant; skip it when the learner's request conflicts with it.",
    ]
    for skill in selected:
        lines.append("")
        lines.append(f"### Skill: {skill.name} ({skill.kind})")
        if skill.matched_terms:
            lines.append(f"Matched by: {', '.join(skill.matched_terms)}")
        raw_body = skill.body
        if prefer_english and skill.skill_id == "rethinkfun-lecture":
            from .builtin import RETHINKFUN_LECTURE_BODY_EN

            raw_body = RETHINKFUN_LECTURE_BODY_EN
        body = raw_body[:MAX_SKILL_BODY_CHARS]
        if body:
            lines.append(body)
        if skill.permissions:
            lines.append(f"Declared permissions: {', '.join(skill.permissions)} (informational only).")
    lines.append("")
    lines.append(
        "Skill permissions never expand your tool authority: use only the tools "
        "already available in this run, and workspace write/read rules apply "
        "exactly as before. Apply the methodology naturally without leaking internal skill IDs."
    )
    return "\n".join(lines)


def _skill_evidence(
    record: Any,
    skill: SelectedSkill,
    content: str,
    tool_names: list[str],
) -> dict[str, Any]:
    """Evidence-driven applied verdict (v1.5) — never a display-name substring.

    Order of proof:
    1. Declared tools: an action skill counts as applied only when one of the
       tools it declares actually ran this turn (execution evidence).
    2. Declared evidence markers (contract vocabulary from front matter):
       enough markers hit in the final content → the reply followed the
       skill's contract even without naming it.
    3. Citation of the skill id (not the display name) as a weak fallback.
    """

    front_matter = {}
    if isinstance(getattr(record, "metadata", None), dict):
        front_matter = record.metadata.get("front_matter") or {}
    declared_tools = [
        token.strip()
        for token in str(front_matter.get("tools") or "").split(",")
        if token.strip()
    ]
    markers = [
        token.strip()
        for token in str(front_matter.get("evidence_markers") or "").split(",")
        if token.strip()
    ]
    markers_hit = [marker for marker in markers if marker in content]
    if skill.skill_id == "rethinkfun-lecture" and len(markers_hit) < 2:
        lowered = content.lower()
        en_markers = ("gap", "failure", "constraint", "state", "why", "known", "derivation", "example")
        en_hits = [m for m in en_markers if m in lowered]
        if len(en_hits) > len(markers_hit):
            markers = list(en_markers)
            markers_hit = en_hits
    tools_hit = [name for name in tool_names if name in declared_tools]
    cited = skill.skill_id in content

    basis = "none"
    applied = False
    if declared_tools:
        basis = "tool_execution"
        applied = bool(tools_hit)
    elif markers:
        basis = "contract_markers"
        thresholds = max(2, (len(markers) + 1) // 2)
        applied = len(markers_hit) >= min(thresholds, len(markers))
    elif cited:
        basis = "id_citation"
        applied = True
    return {
        "basis": basis,
        "applied": applied,
        "markers_hit": markers_hit[:8],
        "tools_hit": tools_hit[:8],
        "cited": cited,
    }


def record_skill_usage(
    runtime: Any,
    workspace_id: str,
    session_id: str,
    selected: list[SelectedSkill],
    *,
    stop_reason: str = "",
    final_content: str = "",
    tool_events: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Persist usage facts: registry stats + one memory session highlight.

    ``applied`` is evidence-driven (execution tools / contract markers /
    skill-id citation), not a display-name substring match. Returns per-skill
    usage payloads for the turn's diagnostics.
    """

    if not selected:
        return []
    registry: SkillRegistry | None = getattr(runtime, "skill_registry", None)
    failure_reasons = {"provider_error", "timeout"}
    is_failure = str(stop_reason or "") in failure_reasons
    content = str(final_content or "")
    tool_names = [
        str(event.get("name") or "")
        for event in (tool_events or [])
        if isinstance(event, dict)
    ]
    now = datetime.now(UTC).isoformat()
    usages: list[dict[str, Any]] = []
    highlights: list[str] = []
    for skill in selected:
        record = None
        if registry is not None:
            record = registry.list_skills()
            record = next((r for r in record if r.skill_id == skill.skill_id), None)
        if is_failure:
            # 执行失败恢复: record the failure streak; a later success clears it.
            failure_payload = {
                "skill_id": skill.skill_id,
                "failed": True,
                "stop_reason": stop_reason,
                "recorded_at": now,
            }
            usages.append(failure_payload)
            if registry is not None:
                try:
                    registry.record_failure(
                        skill.skill_id,
                        error=f"turn failed: {stop_reason}",
                        workspace_id=workspace_id,
                        session_id=session_id,
                    )
                except KeyError:
                    continue
            highlights.append(f"Skill failed: {skill.name} ({skill.skill_id})")
            continue
        evidence = _skill_evidence(record, skill, content, tool_names)
        applied = bool(evidence["applied"])
        usage = {
            "skill_id": skill.skill_id,
            "applied": applied,
            "evidence": evidence,
            "stop_reason": stop_reason or None,
            "workspace_id": workspace_id,
            "recorded_at": now,
        }
        usages.append(usage)
        if registry is not None:
            try:
                registry.record_usage(
                    skill.skill_id,
                    applied=applied,
                    workspace_id=workspace_id,
                    session_id=session_id,
                    evidence=evidence,
                )
            except KeyError:
                continue
        marker = "applied" if applied else "provided"
        highlights.append(f"Skill {marker}: {skill.name} ({skill.skill_id})")
    if highlights and session_id:
        memory_service = getattr(runtime, "memory_service", None)
        add_highlight = getattr(memory_service, "add_session_highlight", None)
        if callable(add_highlight):
            try:
                add_highlight(session_id, "; ".join(highlights)[:MAX_HIGHLIGHT_CHARS])
            except (KeyError, ValueError, RuntimeError, OSError):
                pass
    return usages
