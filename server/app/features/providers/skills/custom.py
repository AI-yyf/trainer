"""Profile / coach-context custom skills.

Custom skills never touch the on-disk registry: they arrive with the
learner profile or the coach context and are normalized into the same
canonical shape the registry records use, so selection can score them
alongside registered skills.
"""

from __future__ import annotations

import re
from typing import Any


def normalize_custom_skill(item: Any) -> dict[str, Any] | None:
    """Normalize a profile/context custom skill entry into canonical registry shape."""
    if not isinstance(item, dict) or item.get("enabled") is False:
        return None
    raw_triggers = item.get("triggers")
    triggers: list[str] = []
    if isinstance(raw_triggers, list):
        triggers.extend(str(t).strip() for t in raw_triggers if str(t).strip())
    elif isinstance(raw_triggers, str):
        triggers.extend(t.strip() for t in re.split(r"[,;、\n]+", raw_triggers) if t.strip())
    single_trigger = str(item.get("trigger") or "").strip()
    if single_trigger and single_trigger not in triggers:
        triggers.append(single_trigger)
    cid = str(
        item.get("id")
        or item.get("skill_id")
        or (single_trigger.lstrip("/$") if single_trigger else "")
        or (triggers[0].lstrip("/$") if triggers else "")
    ).strip()
    if not cid:
        return None
    cname = str(item.get("name") or item.get("title") or cid).strip() or cid
    detail = str(item.get("detail") or item.get("description") or "").strip()
    prompt = str(item.get("prompt") or detail or "").strip()
    return {
        "skill_id": cid,
        "kind": "custom",
        "name": cname,
        "description": detail or prompt,
        "triggers": triggers,
        "prompt": prompt,
        "active": True,
        "reviewed": True,
        "source": "custom",
    }


def extract_custom_skills(
    *,
    profile: Any = None,
    coach_context: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Collect deduplicated custom skills from global profile and coach context."""
    raw_lists: list[Any] = []
    if isinstance(coach_context, dict):
        raw_lists.append(coach_context.get("custom_skills") or coach_context.get("customSkills"))
        global_profile = coach_context.get("global_user_profile") or coach_context.get("globalUserProfile")
        if isinstance(global_profile, dict):
            raw_lists.append(global_profile.get("custom_skills") or global_profile.get("customSkills"))
        elif global_profile is not None:
            raw_lists.append(getattr(global_profile, "custom_skills", None))
        coach_defaults = coach_context.get("coach_defaults")
        if isinstance(coach_defaults, dict):
            raw_lists.append(coach_defaults.get("custom_skills") or coach_defaults.get("customSkills"))
    if profile is not None:
        if isinstance(profile, dict):
            raw_lists.append(profile.get("custom_skills") or profile.get("customSkills"))
        else:
            raw_lists.append(getattr(profile, "custom_skills", None))

    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for raw in raw_lists:
        if not isinstance(raw, list):
            continue
        for item in raw:
            normalized = normalize_custom_skill(item)
            if normalized is None:
                continue
            sid = str(normalized["skill_id"]).strip().lower()
            if not sid or sid in seen_ids:
                continue
            seen_ids.add(sid)
            out.append(normalized)
    return out
