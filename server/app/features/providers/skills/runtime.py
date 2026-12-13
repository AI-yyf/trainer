"""Runtime facade for the providers skill lane.

Keeps the historical `...skills.runtime` import surface stable while the
implementation lives in `custom`, `selection` and `guidance`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .custom import extract_custom_skills, normalize_custom_skill
from .guidance import build_skill_guidance_block, record_skill_usage
from .registry import SkillRegistry
from .selection import (
    MAX_HIGHLIGHT_CHARS,
    MAX_SELECTED_SKILLS,
    MAX_SKILL_BODY_CHARS,
    SelectedSkill,
    select_active_skills,
)


def runtime_skill_registry(runtime: Any) -> SkillRegistry | None:
    """The runtime's skill registry, created lazily when missing.

    The agentic turn path and the /skill routes must see the SAME registry:
    routes used to create it lazily while the agentic injection silently read
    None on a fresh sidecar (builtin teaching skill never selected, no usage
    fed back). Creating it here keeps one source of truth under data_root.
    """

    registry = getattr(runtime, "skill_registry", None)
    if registry is not None:
        return registry
    resource_service = getattr(runtime, "resource_service", None)
    data_root = getattr(resource_service, "data_root", None)
    if data_root is None:
        return None
    try:
        registry = SkillRegistry(Path(str(data_root)) / "skills")
    except (OSError, ValueError):
        return None
    runtime.skill_registry = registry
    return registry


__all__ = [
    "MAX_HIGHLIGHT_CHARS",
    "MAX_SELECTED_SKILLS",
    "MAX_SKILL_BODY_CHARS",
    "SelectedSkill",
    "SkillRegistry",
    "build_skill_guidance_block",
    "extract_custom_skills",
    "normalize_custom_skill",
    "record_skill_usage",
    "runtime_skill_registry",
    "select_active_skills",
]
