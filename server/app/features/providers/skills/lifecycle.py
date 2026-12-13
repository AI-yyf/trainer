"""SkillRegistryLifecycle — registration, review, staleness and usage.

Extends the store with every state transition a skill can go through:
registration from code or SKILL.md, the human review gate, content-hash
staleness, project-distilled knowledge upserts, failure streaks and usage
feedback.
"""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .models import SkillRecord, parse_skill_md, scan_skill_security
from .store import SkillRegistryStore


class SkillRegistryLifecycle(SkillRegistryStore):
    """State transitions on top of the persisted record map."""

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
