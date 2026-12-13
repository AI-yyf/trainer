"""Deterministic condition-trigger selection over ACTIVE skills.

Matches SKILL.md front-matter trigger/keyword terms against the learner
message, falling back to description-token overlap. Skills that match
nothing are never injected, and bodies load progressively at selection
time only.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .custom import normalize_custom_skill
from .models import parse_skill_md
from .registry import SkillRegistry

_TRIGGER_KEYS = ("triggers", "trigger", "keywords")

_TOKEN_SPLIT = re.compile(r"[\W_]+", re.UNICODE)
_TOKEN_STOPWORDS = {
    "the", "and", "for", "with", "this", "that", "from", "into", "when",
    "your", "you", "are", "how", "what", "use", "using", "about", "help",
    "please", "project", "understand", "explain",
}

MAX_SELECTED_SKILLS = 2
MAX_SKILL_BODY_CHARS = 1400
MAX_HIGHLIGHT_CHARS = 200


@dataclass(slots=True)
class SelectedSkill:
    """One skill chosen for the current turn (body progressively loaded)."""

    skill_id: str
    name: str
    kind: str
    permissions: list[str]
    body: str
    matched_terms: list[str] = field(default_factory=list)
    workspace_id: str = ""


def _front_matter_terms(record: Any) -> list[str]:
    front_matter = record.metadata.get("front_matter")
    if not isinstance(front_matter, dict):
        return []
    terms: list[str] = []
    for key in _TRIGGER_KEYS:
        raw = front_matter.get(key)
        if not raw:
            continue
        for chunk in re.split(r"[,;、\n]+", str(raw)):
            term = chunk.strip().lower()
            if term and term not in terms:
                terms.append(term)
    return terms


def _description_tokens(record: Any) -> list[str]:
    tokens: list[str] = []
    for token in _TOKEN_SPLIT.split(str(record.description or "").lower()):
        if len(token) >= 4 and token not in _TOKEN_STOPWORDS and token not in tokens:
            tokens.append(token)
    return tokens


def _load_body(record: Any) -> str:
    """Progressive loading: read SKILL.md body only when the skill is selected."""

    source_path = record.source_path
    if source_path:
        try:
            _front, body = parse_skill_md(Path(source_path))
            if body.strip():
                return body.strip()
        except OSError:
            pass
    return str(record.body or record.description or "").strip()


def select_active_skills(
    registry: SkillRegistry,
    user_message: str,
    *,
    workspace_id: str = "",
    limit: int = MAX_SELECTED_SKILLS,
    custom_skills: list[dict[str, Any]] | None = None,
) -> list[SelectedSkill]:
    """Deterministic condition-trigger matching over ACTIVE skills only."""

    message = str(user_message or "").strip().lower()
    if not message:
        return []
    message_tokens = {t for t in _TOKEN_SPLIT.split(message) if len(t) >= 4}
    scope = str(workspace_id or "").strip()
    scored: list[tuple[int, int, str, SelectedSkill]] = []
    for record in registry.list_skills(active_only=True, workspace_id=scope):
        if registry.review_is_stale(record):
            # 审核版本不一致: the approved guidance no longer matches the file.
            continue
        if record.metadata.get("stale"):
            # Project source changed after distillation; re-distill before use.
            continue
        if record.quarantined:
            # 失败恢复: 连续失败达阈值的技能暂停注入, 需人工恢复后才重新参与选择.
            continue
        matched_terms: list[str] = []
        for term in _front_matter_terms(record):
            if term and term in message:
                matched_terms.append(term)
        if matched_terms:
            score = 100 + len(matched_terms)
        elif isinstance(record.metadata, dict) and record.metadata.get("origin") == "builtin":
            # Built-in skills define curated explicit triggers; avoid injecting
            # unrelated turns on generic description words like "resources".
            continue
        else:
            matched_terms = [token for token in _description_tokens(record) if token in message_tokens]
            if not matched_terms:
                continue
            score = len(matched_terms)
        reviewed_rank = 1 if record.reviewed else 0
        scored.append(
            (
                score,
                reviewed_rank,
                record.skill_id,
                SelectedSkill(
                    skill_id=record.skill_id,
                    name=str(record.name or record.skill_id),
                    kind=str(record.kind),
                    permissions=list(record.permissions),
                    body=_load_body(record),
                    matched_terms=matched_terms[:6],
                    workspace_id=str(getattr(record, "workspace_id", "") or ""),
                ),
            )
        )
    seen_ids = {item[2] for item in scored}
    for custom in custom_skills or []:
        normalized = normalize_custom_skill(custom)
        if normalized is None:
            continue
        cid = str(normalized["skill_id"])
        cname = str(normalized["name"])
        if cid in seen_ids:
            continue
        triggers: list[str] = []
        for raw_term in normalized["triggers"]:
            lowered_term = str(raw_term).strip().lower()
            if not lowered_term:
                continue
            if lowered_term not in triggers:
                triggers.append(lowered_term)
            bare_term = lowered_term.lstrip("/$")
            if bare_term and bare_term not in triggers:
                triggers.append(bare_term)
        for shortcut in (f"${cid}".lower(), f"/{cid}".lower()):
            if shortcut not in triggers:
                triggers.append(shortcut)
        if cname and cname.lower() not in triggers:
            triggers.append(cname.lower())
        matched_terms = [term for term in triggers if term and term in message]
        if matched_terms:
            cscore = 100 + len(matched_terms)
        else:
            desc_tokens = [
                t
                for t in _TOKEN_SPLIT.split(str(normalized["description"] or "").lower())
                if len(t) >= 4 and t not in _TOKEN_STOPWORDS
            ]
            matched_terms = [t for t in desc_tokens if t in message_tokens]
            if not matched_terms:
                continue
            cscore = len(matched_terms)
        body_text = str(normalized["prompt"] or normalized["description"] or "").strip()
        if not body_text:
            continue
        seen_ids.add(cid)
        scored.append(
            (
                cscore,
                1,
                cid,
                SelectedSkill(
                    skill_id=cid,
                    name=cname or cid,
                    kind="custom",
                    permissions=[],
                    body=body_text,
                    matched_terms=matched_terms[:6],
                    workspace_id=scope,
                ),
            )
        )
    scored.sort(key=lambda item: (-item[0], -item[1], item[2]))
    return [item[3] for item in scored[: max(1, limit)]]
