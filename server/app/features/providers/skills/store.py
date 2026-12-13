"""SkillRegistryStore — persistence, lookup and payload projection.

Owns the storage directory, the in-memory record map and the re-entrant
lock. Every later layer in the chain mutates records through these
primitives, so persistence stays in exactly one place.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Any

from .models import _SAFE_NAME, SkillRecord, parse_skill_md


class SkillRegistryStore:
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
