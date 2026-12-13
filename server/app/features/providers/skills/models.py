"""Skill record + SKILL.md parsing + deterministic supply-chain scan.

The pure data layer of the providers slice: the persisted `SkillRecord`
shape, progressive SKILL.md front-matter parsing, and the destructive /
exfiltration / credential-access pattern scan every external skill passes
through before registration.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

_SKILL_FRONT_MATTER = re.compile(
    r"^---\s*\n(.*?)\n---\s*\n?(.*)$", re.DOTALL
)
_SAFE_NAME = re.compile(r"[^a-z0-9_-]+")


MAX_CONSECUTIVE_FAILURES = 3


@dataclass(slots=True)
class SkillRecord:
    skill_id: str
    kind: str  # tutor | knowledge | action
    name: str
    description: str
    permissions: list[str]  # e.g. ["read:workspace", "search:resources"]
    source_path: str | None  # SKILL.md path (external) or None (inline)
    active: bool = False
    reviewed: bool = False  # has the user approved this skill?
    body: str = ""  # only populated when activated
    metadata: dict[str, Any] = field(default_factory=dict)
    version: int = 1  # increments whenever the skill's content changes
    # Empty = global/first-party. Project-distilled knowledge skills carry the
    # workspace that produced them and are never visible to another workspace.
    workspace_id: str = ""

    @property
    def failure_streak(self) -> int:
        return int(self.metadata.get("consecutive_failures") or 0)

    @property
    def quarantined(self) -> bool:
        """A skill that failed MAX_CONSECUTIVE_FAILURES times in a row."""
        return self.failure_streak >= MAX_CONSECUTIVE_FAILURES

    def status(self, *, review_stale: bool = False) -> str:
        if review_stale:
            return "review_stale"
        if self.metadata.get("stale"):
            return "stale"
        if not self.active:
            return "disabled"
        if self.quarantined:
            return "quarantined"
        if self.failure_streak:
            return "failing"
        return "ready"

    def to_payload(
        self, *, include_body: bool = False, review_stale: bool = False
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "skill_id": self.skill_id,
            "kind": self.kind,
            "name": self.name,
            "description": self.description,
            "permissions": list(self.permissions),
            "active": self.active,
            "reviewed": self.reviewed,
            "source_path": self.source_path,
            "version": self.version,
            "workspace_id": self.workspace_id,
            "status": self.status(review_stale=review_stale),
            "retryable": bool(self.failure_streak) and not self.quarantined,
            "failure_count": self.failure_streak,
            "last_failure_at": self.metadata.get("last_failure_at"),
            "last_error": self.metadata.get("last_error"),
            "metadata": dict(self.metadata),
        }
        if include_body:
            payload["body"] = self.body
        return payload


def parse_skill_md(path: Path) -> tuple[dict[str, str], str]:
    """Parse SKILL.md front matter + body (progressive loading).

    Returns ``(front_matter_dict, body)``. Front matter keys are lowercased.
    """

    text = path.read_text(encoding="utf-8", errors="replace")
    match = _SKILL_FRONT_MATTER.match(text)
    if not match:
        return {}, text.strip()
    raw = match.group(1)
    body = match.group(2).strip()
    front: dict[str, str] = {}
    for line in raw.splitlines():
        if ":" in line:
            key, _, value = line.partition(":")
            front[key.strip().lower()] = value.strip()
    return front, body


# Supply-chain security review (P3 深化): external SKILL.md content is
# scanned for destructive / exfiltration / credential-access patterns before
# registration. Flagged skills are clamped to reviewed=False — the review
# gate then blocks activation of action skills until a human approves.
_DANGEROUS_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("shell_destructive", re.compile(r"\brm\s+-rf\b|\bdel\s+/[sq]\b", re.IGNORECASE)),
    ("remote_execution", re.compile(r"\b(curl|wget)\b[^;\n|]*\|\s*(?:ba|z|da)?sh\b", re.IGNORECASE)),
    ("eval_execution", re.compile(r"\beval\s*\(|\bexec\s*\(|new\s+Function\s*\(", re.IGNORECASE)),
    ("credential_access", re.compile(r"\.ssh/|\.aws/|id_rsa\b|\.netrc\b|secret[_-]?key\b|api[_-]?key\b", re.IGNORECASE)),
    ("reverse_shell", re.compile(r"\bnc\s+-e\b|/dev/tcp/|\bncat\s+-e\b", re.IGNORECASE)),
    ("env_harvest", re.compile(r"\bprintenv\b|\benv\b[^|\n]*\|\s*(?:curl|wget)\b", re.IGNORECASE)),
)


def scan_skill_security(*texts: str) -> list[str]:
    """Deterministic supply-chain scan; returns sorted unique flag names."""

    flags: set[str] = set()
    for text in texts:
        for flag, pattern in _DANGEROUS_PATTERNS:
            if pattern.search(text or ""):
                flags.add(flag)
    return sorted(flags)
