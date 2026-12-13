"""SkillRegistry — the composed public entry point.

The chain `SkillRegistryStore -> SkillRegistryLifecycle -> SkillRegistry`
keeps one lock and one state file exactly as the single-class version did,
while each file stays readable. Importing this module is the supported way
to reach the registry type; the intermediate layers are implementation
detail.
"""

from __future__ import annotations

from .lifecycle import SkillRegistryLifecycle
from .models import (
    MAX_CONSECUTIVE_FAILURES,
    SkillRecord,
    parse_skill_md,
    scan_skill_security,
)


class SkillRegistry(SkillRegistryLifecycle):
    """Tutor / Knowledge / Action skills + Learner Competency."""


__all__ = [
    "MAX_CONSECUTIVE_FAILURES",
    "SkillRecord",
    "SkillRegistry",
    "parse_skill_md",
    "scan_skill_security",
]
