"""Skill registry: Tutor / Knowledge / Action skills + Learner Competency.

Three skill kinds (§八 Skill 生态):
- ``tutor``     — how to teach: explanations, exercises, knowledge transfer
- ``knowledge`` — what the project/domain knows: architecture, patterns
- ``action``    — how to do: analysis flows, external tools, automation

Plus ``learner_competency`` — what the user has actually mastered, tracked
separately from skill installation (§八: Skill 使用成功 ≠ 掌握).

SKILL.md progressive loading: front matter is parsed at registration,
the body is only loaded when the skill is activated.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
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


class SkillRegistry:
    """In-memory skill registry with file-backed SKILL.md progressive loading.

    Skills are registered but only activated after explicit user action.
    Unreviewed external skills default to read-only and cannot execute.
    """

    def __init__(self, storage_dir: Path) -> None:
        self._storage_dir = Path(storage_dir)
        self._skills: dict[str, SkillRecord] = {}
        self._lock = threading.RLock()
        self._load_persisted()
        self._seed_builtin_skills()

    def _seed_builtin_skills(self) -> None:
        """Install first-party tutor skills once; auto-upgrade unmodified builtins, never override user records."""

        from .builtin import BUILTIN_TUTOR_SKILLS, LEGACY_BUILTIN_BODY_HASHES, builtin_front_matter

        for skill in BUILTIN_TUTOR_SKILLS:
            skill_id = str(skill["skill_id"])
            new_body = str(skill.get("body") or "")
            new_hash = hashlib.sha256(new_body.strip().encode("utf-8")).hexdigest() if new_body.strip() else ""
            new_front_matter = builtin_front_matter(skill)
            if skill_id in self._skills:
                existing = self._skills[skill_id]
                # Refresh unmodified first-party builtins (empty body, exact prior
                # builtin hash, or recorded builtin_body_hash), never a user override.
                if existing.metadata.get("origin") == "builtin":
                    existing_body_stripped = existing.body.strip()
                    existing_hash = (
                        hashlib.sha256(existing_body_stripped.encode("utf-8")).hexdigest()
                        if existing_body_stripped
                        else ""
                    )
                    recorded_hash = str(existing.metadata.get("builtin_body_hash") or "")
                    legacy_hashes = LEGACY_BUILTIN_BODY_HASHES.get(skill_id, frozenset())
                    is_unmodified_builtin = (
                        not existing_body_stripped
                        or (bool(recorded_hash) and existing_hash == recorded_hash)
                        or existing_hash in legacy_hashes
                        or existing_hash == new_hash
                    )
                    if is_unmodified_builtin:
                        changed = False
                        if new_body and existing.body != new_body:
                            existing.body = new_body
                            changed = True
                        new_desc = str(skill.get("description") or "")
                        if new_desc and existing.description != new_desc:
                            existing.description = new_desc
                            changed = True
                        if existing.metadata.get("front_matter") != new_front_matter:
                            existing.metadata["front_matter"] = new_front_matter
                            changed = True
                        if new_hash and existing.metadata.get("builtin_body_hash") != new_hash:
                            existing.metadata["builtin_body_hash"] = new_hash
                            changed = True
                        if not existing_body_stripped and new_body:
                            existing.active = True
                            existing.reviewed = True
                            changed = True
                        if changed:
                            self._persist()
                continue
            self._skills[skill_id] = SkillRecord(
                skill_id=skill_id,
                kind=str(skill["kind"]),
                name=str(skill["name"]),
                description=str(skill.get("description") or ""),
                permissions=["read:workspace", "search:resources"],
                source_path=None,
                active=True,
                reviewed=True,
                body=new_body,
                metadata={
                    "front_matter": new_front_matter,
                    "origin": "builtin",
                    "origin_note": str(skill.get("origin_note") or ""),
                    **({"builtin_body_hash": new_hash} if new_hash else {}),
                },
            )
            self._persist()

    def _persist(self) -> None:
        with self._lock:
            self._storage_dir.mkdir(parents=True, exist_ok=True)
            payload = {
                sid: record.to_payload(
                    # Inline/builtin skills have no SKILL.md to re-read on load, so
                    # their body must live in the registry file itself; file-backed
                    # skills stay progressive (body loaded from disk at activation).
                    include_body=record.source_path is None,
                )
                for sid, record in self._skills.items()
            }
            target = self._storage_dir / "skill-registry.json"
            tmp_path = self._storage_dir / f".skill-registry.{threading.get_ident()}.tmp"
            tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(tmp_path, target)

    def _load_persisted(self) -> None:
        path = self._storage_dir / "skill-registry.json"
        if not path.is_file():
            return
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        for sid, data in payload.items():
            if isinstance(data, dict):
                self._skills[sid] = SkillRecord(
                    skill_id=sid,
                    kind=str(data.get("kind") or "knowledge"),
                    name=str(data.get("name") or sid),
                    description=str(data.get("description") or ""),
                    permissions=list(data.get("permissions") or []),
                    source_path=data.get("source_path"),
                    active=bool(data.get("active")),
                    reviewed=bool(data.get("reviewed")),
                    body=str(data.get("body") or ""),
                    metadata=dict(data.get("metadata") or {}),
                    version=int(data.get("version") or 1),
                    workspace_id=str(data.get("workspace_id") or ""),
                )

    @staticmethod
    def _make_id(name: str) -> str:
        return _SAFE_NAME.sub("-", name.lower()).strip("-")[:60] or "skill"

    def register(
        self,
        *,
        skill_id: str,
        kind: str,
        name: str,
        description: str = "",
        permissions: list[str] | None = None,
        source_path: str | None = None,
        reviewed: bool = False,
        metadata: dict[str, Any] | None = None,
        workspace_id: str = "",
    ) -> SkillRecord:
        scope = str(workspace_id or "").strip()
        if kind not in {"tutor", "knowledge", "action"}:
            raise ValueError(f"Invalid skill kind: {kind!r}. Must be tutor, knowledge, or action.")
        # 审核绕过修复 (v1.5 P0): an action skill may never arrive pre-approved
        # through registration — the only review path is mark_reviewed(), which
        # records who/when/what-hash. First-party builtin seeding constructs
        # its record directly and is not affected.
        effective_reviewed = reviewed and kind != "action"
        previous = self._skills.get(skill_id)
        if previous is not None and previous.workspace_id != scope:
            raise ValueError(
                f"Skill id {skill_id!r} is already owned by another workspace."
            )
        content_changed = previous is not None and (
            previous.description != description
            or previous.name != name
            or list(previous.permissions) != list(permissions or [])
        )
        record = SkillRecord(
            skill_id=skill_id,
            kind=kind,
            name=name,
            description=description,
            permissions=list(permissions or []),
            source_path=source_path,
            active=False,
            reviewed=effective_reviewed,
            metadata=dict(metadata or {}),
            version=((previous.version + 1) if previous is not None and content_changed else 1),
            workspace_id=scope,
        )
        self._skills[skill_id] = record
        self._persist()
        return record

    def register_from_skill_md(
        self,
        path: Path,
        *,
        kind: str = "knowledge",
        reviewed: bool = False,
        workspace_id: str = "",
    ) -> SkillRecord:
        """Register a skill from a SKILL.md file (progressive loading).

        External supply chain: the front matter + body pass through the
        deterministic security scan first; any flag clamps ``reviewed`` to
        False so the human review gate cannot be skipped by the importer.
        """

        front, body = parse_skill_md(path)
        security_flags = scan_skill_security(json.dumps(front, ensure_ascii=False), body)
        skill_id = self._make_id(front.get("name") or path.stem)
        permissions = [
            p.strip()
            for p in front.get("permissions", "").split(",")
            if p.strip()
        ]
        return self.register(
            skill_id=skill_id,
            kind=kind,
            name=front.get("name") or path.stem,
            description=front.get("description") or "",
            permissions=permissions,
            source_path=str(path),
            reviewed=reviewed and not security_flags,
            workspace_id=workspace_id,
            metadata={
                "front_matter": front,
                "skill_md_path": str(path),
                "security_flags": security_flags,
            },
        )

    def mark_reviewed(
        self,
        skill_id: str,
        *,
        reviewed: bool = True,
        note: str = "",
        workspace_id: str = "",
    ) -> SkillRecord:
        """Human review decision (审核) — the only path to review a skill.

        Persists the note (previously written post-persist and lost on
        restart) and pins the reviewed SKILL.md content hash so a later file
        change is detected as stale instead of silently staying approved.
        """

        record = self._require_for_workspace(skill_id, workspace_id)
        record.reviewed = reviewed
        if note:
            record.metadata["review_note"] = note
        if reviewed:
            record.metadata["reviewed_content_hash"] = self._content_hash(record)
            record.metadata["reviewed_at"] = datetime.now(UTC).isoformat()
        else:
            record.metadata.pop("reviewed_content_hash", None)
            record.metadata.pop("reviewed_at", None)
        self._persist()
        return record

    def _content_hash(self, record: SkillRecord) -> str:
        if record.source_path:
            try:
                return hashlib.sha256(Path(record.source_path).read_bytes()).hexdigest()
            except OSError:
                return ""
        return hashlib.sha256(record.body.encode("utf-8")).hexdigest()

    def review_is_stale(self, record: SkillRecord) -> bool:
        """True when the reviewed file/body changed after the review."""

        pinned = str(record.metadata.get("reviewed_content_hash") or "")
        if not pinned:
            return False
        return self._content_hash(record) != pinned

    def upsert_knowledge_skill(
        self,
        *,
        skill_id: str,
        name: str,
        description: str,
        body: str,
        metadata: dict[str, Any],
        permissions: list[str] | None = None,
        workspace_id: str = "",
    ) -> tuple[SkillRecord, bool]:
        """Register/refresh a derived project Knowledge Skill idempotently.

        Same body+commit metadata → no-op (version unchanged). Content change
        (new commit, new structure) → version +1, activation preserved. Derived
        knowledge skills are first-party and auto-reviewed (read-only kind).
        """

        scope = str(workspace_id or "").strip()
        scoped_skill_id = skill_id
        existing = self._skills.get(scoped_skill_id)
        if existing is not None and existing.workspace_id not in {"", scope}:
            if not scope:
                raise ValueError(
                    f"Skill id {skill_id!r} is workspace-scoped; workspace_id is required."
                )
            # Same project name in another workspace: keep both records.
            suffix = hashlib.sha256(scope.encode("utf-8")).hexdigest()[:8]
            scoped_skill_id = f"{skill_id}--{suffix}"
            existing = self._skills.get(scoped_skill_id)
        if existing is None:
            record = SkillRecord(
                skill_id=scoped_skill_id,
                kind="knowledge",
                name=name,
                description=description,
                permissions=list(permissions or []),
                source_path=None,
                active=True,
                reviewed=True,
                body=body,
                metadata=dict(metadata),
                version=1,
                workspace_id=scope,
            )
            self._skills[scoped_skill_id] = record
            self._persist()
            return record, True
        if not existing.workspace_id and scope:
            # Legacy distilled skills were global before workspace scoping;
            # the first workspace that refreshes one claims it.
            existing.workspace_id = scope
        unchanged = (
            existing.body == body
            and str(existing.metadata.get("commit_sha") or "")
            == str(metadata.get("commit_sha") or "")
        )
        if unchanged:
            existing.workspace_id = scope or existing.workspace_id
            existing.metadata.update(metadata)
            for key in ("stale", "stale_reason", "stale_at"):
                existing.metadata.pop(key, None)
            existing.active = True
            self._persist()
            return existing, False
        existing.name = name
        existing.description = description
        existing.permissions = list(permissions or existing.permissions)
        existing.body = body
        existing.metadata.update(metadata)
        existing.workspace_id = scope or existing.workspace_id
        existing.version += 1
        existing.active = True
        existing.reviewed = True
        for key in ("stale", "stale_reason", "stale_at"):
            existing.metadata.pop(key, None)
        self._persist()
        return existing, False

    def mark_project_skill_stale_for_content(
        self,
        *,
        workspace_id: str,
        resource_id: str,
        current_content_hash: str,
    ) -> int:
        """Mark a distilled project skill stale only when its source content changed."""
        scope = str(workspace_id or "").strip()
        rid = str(resource_id or "").strip()
        current = str(current_content_hash or "").strip()
        if not rid or not current:
            return 0
        with self._lock:
            updated = 0
            now = datetime.now(UTC).isoformat()
            for record in self._skills.values():
                if record.kind != "knowledge":
                    continue
                if scope and record.workspace_id not in {"", scope}:
                    continue
                metadata = record.metadata
                if str(metadata.get("origin") or "") != "project-analysis":
                    continue
                if str(metadata.get("source_resource_id") or "") != rid:
                    continue
                distilled_hash = str(metadata.get("source_content_hash") or "").strip()
                if not distilled_hash or distilled_hash == current or metadata.get("stale"):
                    continue
                metadata["stale"] = True
                metadata["stale_reason"] = "resource_version_changed"
                metadata["stale_at"] = now
                record.active = False
                updated += 1
            if updated:
                self._persist()
            return updated

    def record_failure(
        self,
        skill_id: str,
        *,
        error: str,
        workspace_id: str = "",
        session_id: str = "",
    ) -> SkillRecord:
        """执行失败记录: consecutive streak drives failing/quarantined state."""
        with self._lock:
            record = self._require_for_workspace(skill_id, workspace_id)
            record.metadata["consecutive_failures"] = record.failure_streak + 1
            record.metadata["last_failure_at"] = datetime.now(UTC).isoformat()
            record.metadata["last_error"] = str(error or "")[:240]
            if workspace_id:
                record.metadata["last_failed_workspace"] = workspace_id
            if session_id:
                record.metadata["last_failed_session"] = session_id
            self._persist()
            return record

    def retry(self, skill_id: str, *, workspace_id: str = "") -> SkillRecord:
        """可重试: clear the failure streak so the skill can be selected again."""
        with self._lock:
            record = self._require_for_workspace(skill_id, workspace_id)
            record.metadata["consecutive_failures"] = 0
            record.metadata.pop("last_error", None)
            record.metadata.pop("last_failure_at", None)
            record.metadata["last_retry_at"] = datetime.now(UTC).isoformat()
            self._persist()
            return record

    def record_usage(
        self,
        skill_id: str,
        *,
        applied: bool,
        workspace_id: str = "",
        session_id: str = "",
        evidence: dict[str, Any] | None = None,
    ) -> SkillRecord:
        """Persist one usage fact (执行结果回流). Skill 使用成功 ≠ 掌握."""
        with self._lock:
            record = self._require_for_workspace(skill_id, workspace_id)
            metadata = record.metadata
            metadata["usage_count"] = int(metadata.get("usage_count") or 0) + 1
            if applied:
                metadata["applied_count"] = int(metadata.get("applied_count") or 0) + 1
            metadata["last_used_at"] = datetime.now(UTC).isoformat()
            if workspace_id:
                metadata["last_used_workspace"] = workspace_id
            if session_id:
                metadata["last_used_session"] = session_id
            metadata["last_applied"] = bool(applied)
            if evidence:
                metadata["last_evidence"] = dict(evidence)
            # Only an actually applied skill clears the failure streak. Being
            # selected but unused is neither success nor a new failure.
            if applied:
                metadata["consecutive_failures"] = 0
                metadata.pop("last_error", None)
                metadata.pop("last_failure_at", None)
            self._persist()
            return record

    def activate(self, skill_id: str, *, workspace_id: str = "") -> SkillRecord:
        with self._lock:
            record = self._require_for_workspace(skill_id, workspace_id)
            if record.kind == "action" and (
                not record.reviewed or self.review_is_stale(record)
            ):
                reason = (
                    "changed on disk after review; review it again"
                    if record.reviewed
                    else "not been reviewed by the user. Review it first"
                )
                raise ValueError(
                    f"Action skill {skill_id!r} has {reason} before activation."
                )
            record.active = True
            record.body = self._load_body(record)
            self._persist()
            return record

    def deactivate(self, skill_id: str, *, workspace_id: str = "") -> SkillRecord:
        with self._lock:
            record = self._require_for_workspace(skill_id, workspace_id)
            record.active = False
            record.body = ""
            self._persist()
            return record

    def _load_body(self, record: SkillRecord) -> str:
        if record.source_path and Path(record.source_path).is_file():
            _front, body = parse_skill_md(Path(record.source_path))
            return body
        if record.body and str(record.body).strip():
            return str(record.body)
        return record.description

    def _require(self, skill_id: str) -> SkillRecord:
        record = self._skills.get(skill_id)
        if record is None:
            raise KeyError(f"Skill not found: {skill_id!r}")
        return record

    def _require_for_workspace(self, skill_id: str, workspace_id: str = "") -> SkillRecord:
        """Reject a workspace-scoped skill from another workspace.

        An empty request scope keeps internal/global callers working, but a
        scoped skill is never returned for a different explicit workspace.
        """
        record = self._require(skill_id)
        scope = str(workspace_id or "").strip()
        if record.workspace_id and record.workspace_id != scope:
            raise KeyError(f"Skill not found in workspace {scope!r}: {skill_id!r}")
        return record

    def list_skills(
        self,
        *,
        kind: str | None = None,
        active_only: bool = False,
        workspace_id: str | None = None,
    ) -> list[SkillRecord]:
        scope = str(workspace_id or "").strip()
        return [
            record
            for record in self._skills.values()
            if (kind is None or record.kind == kind)
            and (not active_only or record.active)
            and (
                workspace_id is None
                or not record.workspace_id
                or record.workspace_id == scope
            )
        ]

    def has_permission(self, skill_id: str, permission: str) -> bool:
        record = self._require(skill_id)
        if not record.active:
            return False
        return permission in record.permissions or "*" in record.permissions

    def to_payload(
        self,
        *,
        include_body: bool = False,
        workspace_id: str | None = None,
    ) -> list[dict[str, Any]]:
        return [
            record.to_payload(
                include_body=include_body,
                review_stale=self.review_is_stale(record),
            )
            for record in self.list_skills(workspace_id=workspace_id)
        ]
