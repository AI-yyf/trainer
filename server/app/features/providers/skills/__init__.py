"""Custom skills lane of the providers vertical slice.

Tutor / Knowledge / Action skills plus the learner-profile custom skills
the coach selects per turn.
"""

from .builtin import BUILTIN_TUTOR_SKILLS, LEGACY_BUILTIN_BODY_HASHES, builtin_front_matter
from .custom import extract_custom_skills, normalize_custom_skill
from .guidance import build_skill_guidance_block, record_skill_usage
from .models import (
    MAX_CONSECUTIVE_FAILURES,
    SkillRecord,
    parse_skill_md,
    scan_skill_security,
)
from .registry import SkillRegistry
from .selection import SelectedSkill, select_active_skills

__all__ = [
    "BUILTIN_TUTOR_SKILLS",
    "LEGACY_BUILTIN_BODY_HASHES",
    "MAX_CONSECUTIVE_FAILURES",
    "SelectedSkill",
    "SkillRecord",
    "SkillRegistry",
    "build_skill_guidance_block",
    "builtin_front_matter",
    "extract_custom_skills",
    "normalize_custom_skill",
    "parse_skill_md",
    "record_skill_usage",
    "scan_skill_security",
    "select_active_skills",
]
