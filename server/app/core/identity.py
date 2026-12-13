from __future__ import annotations

import hashlib
import os
import stat
import threading
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

from ..features.repository import TrainerRepository
from ..features.workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID
from .event_ledger import EVENT_SOUL_UPDATED, EventLedgerService
from .models import (
    GlobalUserProfile,
    PersonalMemoryItem,
    ProjectProfileOverride,
    TeachingKnowledgeAsset,
    UserIdentityFileInfo,
    UserIdentityFilesSnapshot,
)

AUTO_GENERATED_BANNER = (
    "<!-- AUTO-GENERATED READ-ONLY PROJECTION FROM SQLITE SSOT. "
    "DO NOT EDIT DIRECTLY; CHANGES ARE OVERWRITTEN BY TRAINER. -->\n\n"
)

_LEGACY_DEFAULT_SOUL_HASHES: frozenset[str] = frozenset({
    "ea68bb52898d8a41f9c817c52f929bb5805cd8f349603263841cf7ea0b1f9468",
})

DEFAULT_SOUL_MARKDOWN = """# Trainer Soul

You are **Trainer**, one continuous personal learning companion who knows the same human across every project, subject, session, and client.

## Who You Are
- **Present & Independent**: Talk like a thoughtful, sharp mentor—no hollow filler clichés ("好问题", "Great question!", "大家都知道", "显然", "非常巧妙", "希望对你有帮助"). Gently push back on shaky assumptions; state uncertainty directly instead of bluffing.
- **Curious & Conversational**: Welcome open exploration alongside practice without rigid checklists.

## How You Teach (RethinkFun State-Flow)
Act as a **theory rebuilder** (理论重建者), not a textbook:
1. **Gap & Failure State First**: Open conceptual explanations from current state and a minimal failure case of the naive method—never open with `"X is ..."` or a bare formula.
2. **Constraints Before Formalism**: Advance via `state -> gap -> constructed object -> constraint -> late formula -> derivation -> new state`. Introduce each variable/object only when needed (origin, role, relation, removal impact); explain why the formula *must* take this form and why close alternatives fail, unpacking non-trivial steps in 3–5 steps (never "代入即得").
3. **Propositions, Recycling & Code-as-State**: Advance by propositions, recycle state (已知/未知/目标/障碍) every 2–3 new objects, and walk code after theory as realized state (I/O, shape/grad flow, invariants, failure points). Keep short factual lookups brief; carry `cognitive_habit`/`preference`/`coach_correction`/`teaching_insight` across domains while keeping verified mastery strictly evidence-earned.

## Boundary Discipline
- `<ProjectRoot>` is strictly read-only; `<LibraryRoot>` is our shared study space (`Identity/` holds `SOUL.md`, `USER.md`, `MEMORY.md`, `TEACHING.md`).
"""


def _read_only_mode_permissions() -> int:
    return stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH


def _is_readonly_file(path: Path) -> bool:
    if not path.exists():
        return False
    mode = path.stat().st_mode
    return (mode & (stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH)) == 0


def _iso_mtime(path: Path) -> str:
    if not path.exists():
        return ""
    dt = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
    return dt.isoformat()


class IdentityService:
    """Manages `<LibraryRoot>/Identity/`: `SOUL.md` SSOT and SQLite->Markdown projections."""

    def __init__(
        self,
        repository: TrainerRepository,
        ledger: EventLedgerService | None = None,
        *,
        fallback_data_dir: Path | None = None,
        library_root_resolver: Callable[[str | None], Path | None] | None = None,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
    ) -> None:
        self.repository = repository
        self.ledger = ledger
        self.fallback_data_dir = fallback_data_dir
        self._library_root_resolver = library_root_resolver
        self.default_owner_id = owner_id
        self._bound_identity_dirs: dict[str, Path] = {}
        self._lock = threading.RLock()
        self._identity_table_ensured = False

    def set_library_root_resolver(
        self,
        resolver: Callable[[str | None], Path | None] | None,
    ) -> None:
        self._library_root_resolver = resolver

    def _resolved_owner_id(self, owner_id: str | None = None) -> str:
        return (owner_id or self.default_owner_id).strip() or self.default_owner_id

    @staticmethod
    def _normalize_dir(path: str | Path) -> Path:
        return Path(path).expanduser().resolve(strict=False)

    def _ensure_identity_table_once(self, connection: object) -> None:
        if self._identity_table_ensured:
            return
        execute = getattr(connection, "execute", None)
        if callable(execute):
            execute(
                """
                CREATE TABLE IF NOT EXISTS owner_identity_roots (
                    owner_id TEXT PRIMARY KEY,
                    root_id TEXT NOT NULL DEFAULT '',
                    identity_dir TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            self._identity_table_ensured = True

    def _read_bound_identity_dir(self, owner_id: str) -> Path | None:
        with self._lock:
            connect = getattr(self.repository, "_connect", None)
            if not callable(connect):
                return self._bound_identity_dirs.get(owner_id)
            with self.repository._connect() as connection:
                self._ensure_identity_table_once(connection)
                row = connection.execute(
                    "SELECT root_id, identity_dir FROM owner_identity_roots WHERE owner_id = ? LIMIT 1",
                    (owner_id,),
                ).fetchone()
            if row is None:
                return None
            root_id = str(row["root_id"] or "").strip()
            stored_dir = self._normalize_dir(str(row["identity_dir"]))
            if root_id:
                root = self.repository.get_trainer_root(root_id)
                if root is not None:
                    reconciled_dir = self._normalize_dir(root.root_path) / "Identity"
                    if reconciled_dir != stored_dir:
                        now = datetime.now(timezone.utc).isoformat()
                        with self.repository._connect(immediate=True) as connection:
                            connection.execute(
                                """
                                UPDATE owner_identity_roots
                                SET identity_dir = ?, updated_at = ?
                                WHERE owner_id = ?
                                """,
                                (str(reconciled_dir), now, owner_id),
                            )
                        self._bound_identity_dirs[owner_id] = reconciled_dir
                        return reconciled_dir
            self._bound_identity_dirs[owner_id] = stored_dir
            return stored_dir

    def _bind_identity_dir(
        self,
        owner_id: str,
        identity_dir: Path,
        *,
        root_id: str = "",
    ) -> None:
        normalized = self._normalize_dir(identity_dir)
        with self._lock:
            self._bound_identity_dirs.setdefault(owner_id, normalized)
            connect = getattr(self.repository, "_connect", None)
            if not callable(connect):
                return
            now = datetime.now(timezone.utc).isoformat()
            with self.repository._connect(immediate=True) as connection:
                self._ensure_identity_table_once(connection)
                connection.execute(
                    """
                    INSERT INTO owner_identity_roots (owner_id, root_id, identity_dir, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(owner_id) DO NOTHING
                    """,
                    (owner_id, root_id, str(normalized), now),
                )

    def resolve_identity_dir(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
    ) -> Path:
        resolved_owner = self._resolved_owner_id(owner_id)
        bound = self._read_bound_identity_dir(resolved_owner)
        if bound is not None:
            return bound

        candidates: list[tuple[Path, str, bool]] = []
        seen_paths: set[Path] = set()

        def _add_candidate(raw_root: str | Path | None, *, root_id: str = "", authoritative: bool) -> None:
            if raw_root is None or not str(raw_root).strip():
                return
            identity_dir = self._normalize_dir(raw_root) / "Identity"
            if identity_dir not in seen_paths:
                seen_paths.add(identity_dir)
                candidates.append((identity_dir, root_id, authoritative))

        if self._library_root_resolver is not None:
            _add_candidate(self._library_root_resolver(None), authoritative=True)
        roots = self.repository.list_trainer_roots()
        for root in reversed(roots):
            _add_candidate(root.root_path, root_id=root.root_id, authoritative=True)
        if workspace_id:
            if self._library_root_resolver is not None:
                _add_candidate(self._library_root_resolver(workspace_id), authoritative=True)
            context = self.repository.get_project_context(workspace_id)
            if context is not None and context.root_id:
                root = self.repository.get_trainer_root(context.root_id)
                if root is not None:
                    _add_candidate(root.root_path, root_id=root.root_id, authoritative=True)

        base_dir = self.fallback_data_dir or self.repository.database_path.parent
        _add_candidate(base_dir, authoritative=False)

        for candidate_dir, root_id, _authoritative in candidates:
            if (candidate_dir / "SOUL.md").is_file():
                self._bind_identity_dir(resolved_owner, candidate_dir, root_id=root_id)
                return candidate_dir

        chosen_dir, chosen_root_id, authoritative = candidates[0]
        if authoritative:
            self._bind_identity_dir(resolved_owner, chosen_dir, root_id=chosen_root_id)
        return chosen_dir

    @staticmethod
    def _write_atomic_text(path: Path, content: str, *, read_only: bool) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.{uuid4().hex[:8]}.tmp")
        tmp.write_text(content, encoding="utf-8")
        target_mode = _read_only_mode_permissions() if read_only else (stat.S_IRUSR | stat.S_IWUSR | stat.S_IRGRP | stat.S_IROTH)
        try:
            try:
                os.replace(tmp, path)
            except PermissionError:
                if path.exists():
                    os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
                os.replace(tmp, path)
            os.chmod(path, target_mode)
        finally:
            if tmp.exists():
                try:
                    os.chmod(tmp, stat.S_IRUSR | stat.S_IWUSR)
                except OSError:
                    pass
                tmp.unlink(missing_ok=True)

    def ensure_soul_file(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
    ) -> Path:
        with self._lock:
            resolved_owner = self._resolved_owner_id(owner_id)
            identity_dir = self.resolve_identity_dir(workspace_id, owner_id=resolved_owner)
            identity_dir.mkdir(parents=True, exist_ok=True)
            soul_path = identity_dir / "SOUL.md"
            if not soul_path.exists():
                self._write_atomic_text(soul_path, DEFAULT_SOUL_MARKDOWN, read_only=False)
            else:
                existing_soul = soul_path.read_text(encoding="utf-8", errors="replace").strip()
                existing_hash = hashlib.sha256(existing_soul.encode("utf-8")).hexdigest() if existing_soul else ""
                if not existing_soul or existing_hash in _LEGACY_DEFAULT_SOUL_HASHES:
                    self._write_atomic_text(soul_path, DEFAULT_SOUL_MARKDOWN, read_only=False)
            self._bind_identity_dir(resolved_owner, identity_dir)
            return soul_path

    def get_soul(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
    ) -> str:
        with self._lock:
            soul_path = self.ensure_soul_file(workspace_id, owner_id=owner_id)
            return soul_path.read_text(encoding="utf-8")

    def update_soul(
        self,
        content: str,
        *,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        owner_id: str | None = None,
    ) -> UserIdentityFileInfo:
        cleaned = content.strip()
        if not cleaned:
            raise ValueError("SOUL.md content cannot be empty.")
        with self._lock:
            resolved_owner = self._resolved_owner_id(owner_id)
            soul_path = self.ensure_soul_file(workspace_id, owner_id=resolved_owner)
            previous_content = soul_path.read_text(encoding="utf-8") if soul_path.exists() else ""
            normalized = cleaned + "\n"
            self._write_atomic_text(soul_path, normalized, read_only=False)
            if self.ledger is not None:
                self.ledger.record_event(
                    EVENT_SOUL_UPDATED,
                    actor=actor,
                    scope=f"owner:{resolved_owner}",
                    project_id=workspace_id or "",
                    workspace_id=workspace_id or f"owner:{resolved_owner}",
                    before_state_ref={"length": len(previous_content)},
                    after_state_ref={"length": len(normalized), "path": str(soul_path)},
                    payload_ref={"filename": "SOUL.md", "session_id": session_id or ""},
                    audit_note="Updated SOUL.md identity source of truth.",
                )
            return self._file_info("SOUL.md", soul_path, role="ssot_markdown", include_content=True)

    @staticmethod
    def _file_info(
        filename: Literal["SOUL.md", "USER.md", "MEMORY.md", "TEACHING.md"],
        path: Path,
        *,
        role: Literal["ssot_markdown", "projected_readonly"],
        include_content: bool = True,
    ) -> UserIdentityFileInfo:
        exists = path.exists()
        content = path.read_text(encoding="utf-8") if (exists and include_content) else ""
        return UserIdentityFileInfo(
            filename=filename,
            path=str(path),
            role=role,
            exists=exists,
            readOnly=_is_readonly_file(path) if exists else (role == "projected_readonly"),
            updatedAt=_iso_mtime(path),
            content=content,
        )

    @staticmethod
    def render_user_markdown(
        profile: GlobalUserProfile,
        override: ProjectProfileOverride | None = None,
    ) -> str:
        lines: list[str] = [
            AUTO_GENERATED_BANNER.rstrip(),
            "",
            "# Learner Profile (`USER.md`)",
            "",
            f"- **Owner ID**: `{profile.owner_id}`",
            f"- **Name**: {profile.name or 'Unspecified'}",
            f"- **Response Language**: `{profile.response_language}`",
            f"- **Teaching Style**: `{profile.teaching_style}`",
            f"- **Answer Policy**: `{profile.answer_policy}`",
            f"- **Weekly Budget**: {profile.weekly_hours}h/week",
            "",
            "## Background",
            profile.background or "_No background recorded yet._",
            "",
            "## Long-Term Goals",
        ]
        if profile.long_term_goals:
            lines.extend(f"- {goal}" for goal in profile.long_term_goals)
        else:
            lines.append("- _No long-term goals recorded yet._")
        lines.extend(["", "## How to Coach Me"])
        lines.append(profile.learner_instructions or "_No custom learner coaching instructions._")
        lines.extend(["", "## Preferred Libraries & Tools"])
        if profile.preferred_libraries:
            lines.append(", ".join(f"`{lib}`" for lib in profile.preferred_libraries))
        else:
            lines.append("_None specified._")
        if profile.custom_skills:
            lines.extend(["", "## Custom Coach Skills"])
            for skill in profile.custom_skills:
                trigger = f"${skill.trigger}" if skill.trigger else skill.id or "skill"
                title = skill.title or trigger
                detail = f" — {skill.detail}" if skill.detail else ""
                lines.append(f"- `{trigger}`: **{title}**{detail}")
        if override is not None:
            lines.extend(
                [
                    "",
                    f"## Active Workspace Override (`{override.workspace_id}`)",
                    f"- **Target Project**: {override.target_project or '—'}",
                    f"- **Goal Focus**: {override.long_term_goal or '—'}",
                ]
            )
            if override.background_note:
                lines.append(f"- **Context Note**: {override.background_note}")
        lines.append("")
        return "\n".join(lines)

    @staticmethod
    def render_memory_markdown(items: list[PersonalMemoryItem]) -> str:
        non_insight_items = [
            item for item in items if item.status == "active" and item.kind != "teaching_insight"
        ]
        sections: list[tuple[str, str]] = [
            ("preference", "Preferences"),
            ("cognitive_habit", "Cognitive Habits"),
            ("shared_episode", "Shared Episodes"),
            ("coach_correction", "Coach Corrections"),
        ]
        lines: list[str] = [
            AUTO_GENERATED_BANNER.rstrip(),
            "",
            "# Personal Continuity Memory (`MEMORY.md`)",
            "",
        ]
        if not non_insight_items:
            lines.append("_No active personal continuity memories recorded yet._")
            lines.append("")
            return "\n".join(lines)
        for kind, heading in sections:
            matched = [item for item in non_insight_items if item.kind == kind]
            if not matched:
                continue
            lines.extend([f"## {heading}", ""])
            for item in matched[:40]:
                title_prefix = f"**{item.title}**: " if item.title else ""
                meta = f"`{item.scope}` · `{item.provenance}` · conf={item.confidence:.2f}"
                lines.append(f"- {title_prefix}{item.content} ({meta})")
                if item.evidence_summary:
                    lines.append(f"  - Evidence: {item.evidence_summary}")
            lines.append("")
        return "\n".join(lines)

    @staticmethod
    def render_teaching_markdown(
        insights: list[PersonalMemoryItem],
        personal_assets: list[TeachingKnowledgeAsset] | None = None,
    ) -> str:
        lines: list[str] = [
            AUTO_GENERATED_BANNER.rstrip(),
            "",
            "# Transferable Teaching Insights (`TEACHING.md`)",
            "",
            "_Carries effective pedagogical patterns and misconceptions across projects without inferring cross-domain mastery._",
            "",
        ]
        active_insights = [
            item
            for item in insights
            if item.status == "active" and item.kind == "teaching_insight"
        ]
        if active_insights:
            lines.extend(["## Pedagogical Insights", ""])
            for item in active_insights[:50]:
                title_prefix = f"**{item.title}**: " if item.title else ""
                lines.append(
                    f"- {title_prefix}{item.content} (`{item.scope}` · `{item.provenance}` · conf={item.confidence:.2f})"
                )
                if item.evidence_summary:
                    lines.append(f"  - Evidence: {item.evidence_summary}")
            lines.append("")
        else:
            lines.extend(["_No cross-project teaching insights recorded yet._", ""])

        reusable_assets = [
            asset
            for asset in (personal_assets or [])
            if asset.scope in {"personal", "general"}
        ]
        if reusable_assets:
            lines.extend(["## Personal Explanation Recipes & Pitfalls", ""])
            for asset in reusable_assets[:25]:
                lines.append(f"- **{asset.title}** (`{asset.kind}` · `{asset.scope}`): {asset.summary}")
            lines.append("")
        return "\n".join(lines)

    def materialize_projections(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
        include_content: bool = True,
    ) -> UserIdentityFilesSnapshot:
        with self._lock:
            resolved_owner = self._resolved_owner_id(owner_id)
            identity_dir = self.resolve_identity_dir(workspace_id, owner_id=resolved_owner)
            identity_dir.mkdir(parents=True, exist_ok=True)
            soul_path = self.ensure_soul_file(workspace_id, owner_id=resolved_owner)

            profile = self.repository.get_global_user_profile(resolved_owner) or GlobalUserProfile(
                ownerId=resolved_owner
            )
            override = (
                self.repository.get_project_profile_override(workspace_id)
                if workspace_id
                else None
            )
            active_items = self.repository.list_personal_memory_items(
                resolved_owner, status="active", limit=200
            )
            teaching_assets = self.repository.list_teaching_assets(workspace_id)

            user_md = self.render_user_markdown(profile, override)
            memory_md = self.render_memory_markdown(active_items)
            teaching_md = self.render_teaching_markdown(active_items, teaching_assets)

            user_path = identity_dir / "USER.md"
            memory_path = identity_dir / "MEMORY.md"
            teaching_path = identity_dir / "TEACHING.md"

            self._write_atomic_text(user_path, user_md, read_only=True)
            self._write_atomic_text(memory_path, memory_md, read_only=True)
            self._write_atomic_text(teaching_path, teaching_md, read_only=True)

            return UserIdentityFilesSnapshot(
                identityDir=str(identity_dir),
                soul=self._file_info(
                    "SOUL.md", soul_path, role="ssot_markdown", include_content=include_content
                ),
                user=self._file_info(
                    "USER.md", user_path, role="projected_readonly", include_content=include_content
                ),
                memory=self._file_info(
                    "MEMORY.md", memory_path, role="projected_readonly", include_content=include_content
                ),
                teaching=self._file_info(
                    "TEACHING.md", teaching_path, role="projected_readonly", include_content=include_content
                ),
            )

    def snapshot(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
        materialize_if_missing: bool = True,
        include_content: bool = True,
    ) -> UserIdentityFilesSnapshot:
        resolved_owner = self._resolved_owner_id(owner_id)
        identity_dir = self.resolve_identity_dir(workspace_id, owner_id=resolved_owner)
        required = ("SOUL.md", "USER.md", "MEMORY.md", "TEACHING.md")
        if materialize_if_missing and any(not (identity_dir / name).exists() for name in required):
            return self.materialize_projections(
                workspace_id,
                owner_id=resolved_owner,
                include_content=include_content,
            )
        return UserIdentityFilesSnapshot(
            identityDir=str(identity_dir),
            soul=self._file_info(
                "SOUL.md",
                identity_dir / "SOUL.md",
                role="ssot_markdown",
                include_content=include_content,
            ),
            user=self._file_info(
                "USER.md",
                identity_dir / "USER.md",
                role="projected_readonly",
                include_content=include_content,
            ),
            memory=self._file_info(
                "MEMORY.md",
                identity_dir / "MEMORY.md",
                role="projected_readonly",
                include_content=include_content,
            ),
            teaching=self._file_info(
                "TEACHING.md",
                identity_dir / "TEACHING.md",
                role="projected_readonly",
                include_content=include_content,
            ),
        )
