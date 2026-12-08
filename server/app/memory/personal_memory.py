from __future__ import annotations

import re
import sqlite3
import threading
import unicodedata
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from ..core.event_ledger import (
    EVENT_GLOBAL_PROFILE_UPDATED,
    EVENT_PERSONAL_MEMORY_CONFIRMED,
    EVENT_PERSONAL_MEMORY_CREATED,
    EVENT_PERSONAL_MEMORY_DELETED,
    EVENT_PERSONAL_MEMORY_SUPERSEDED,
    EVENT_PERSONAL_MEMORY_UPDATED,
    EventLedgerService,
)
from ..core.identity import IdentityService
from ..core.model_domains.memory_and_coach import _normalize_answer_policy_value
from ..core.models import (
    GlobalUserProfile,
    GlobalUserProfileUpdateRequest,
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    PersonalMemorySearchHit,
    PersonalMemoryStatus,
    ProjectProfileOverride,
    ProjectProfileOverrideUpdateRequest,
    RelationshipMaturityTier,
    UserProfile,
    UserRelationshipMaturity,
    utc_now_iso,
)
from ..db.repository import TrainerRepository
from ..db.repository_types import DEFAULT_LOCAL_OWNER_ID

_TURN_MEMORY_UPDATES_COLLECTOR: ContextVar[list[dict[str, str]] | None] = ContextVar(
    "trainer_turn_memory_updates_collector",
    default=None,
)
_MAX_TURN_MEMORY_UPDATES = 12
_MAX_TURN_MEMORY_UPDATE_CONTENT_CHARS = 240


@contextmanager
def collect_turn_memory_updates() -> Iterator[list[dict[str, str]]]:
    """Collect compact PersonalMemoryItem add/update records within a coaching turn."""
    bucket: list[dict[str, str]] = []
    token = _TURN_MEMORY_UPDATES_COLLECTOR.set(bucket)
    try:
        yield bucket
    finally:
        _TURN_MEMORY_UPDATES_COLLECTOR.reset(token)


def current_turn_memory_updates() -> list[dict[str, str]]:
    bucket = _TURN_MEMORY_UPDATES_COLLECTOR.get()
    return [dict(item) for item in bucket] if isinstance(bucket, list) else []


def _record_turn_memory_update(
    item: PersonalMemoryItem,
    action: Literal["added", "updated"],
) -> None:
    bucket = _TURN_MEMORY_UPDATES_COLLECTOR.get()
    if not isinstance(bucket, list):
        return
    item_id = str(item.id or "").strip()
    content = " ".join(str(item.content or "").split()).strip()[:_MAX_TURN_MEMORY_UPDATE_CONTENT_CHARS]
    if not item_id or not content:
        return
    kind = str(item.kind or "preference").strip() or "preference"
    for existing in bucket:
        if existing.get("id") == item_id:
            existing["kind"] = kind
            existing["content"] = content
            # Keep "added" if the item was created in this same turn.
            if existing.get("action") != "added":
                existing["action"] = action
            return
    if len(bucket) < _MAX_TURN_MEMORY_UPDATES:
        bucket.append(
            {
                "id": item_id,
                "kind": kind,
                "content": content,
                "action": action,
            }
        )


def _make_memory_id() -> str:
    return f"pmem-{uuid4().hex[:16]}"


_PROVENANCE_RANK: dict[PersonalMemoryProvenance, int] = {
    "model_inferred": 1,
    "verified_outcome": 2,
    "explicit_user": 3,
}
_MEMORY_WORD_RE = re.compile(r"[a-z0-9_]+|[\u4e00-\u9fff]+")


def _normalize_memory_text(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text or "").casefold()
    return re.sub(r"\s+", " ", normalized).strip()


def _memory_tokens(text: str) -> set[str]:
    """Bilingual lexical tokens (ASCII words + CJK character bigrams) for consolidation."""
    normalized = _normalize_memory_text(text)
    tokens: set[str] = set()
    for seg in _MEMORY_WORD_RE.findall(normalized):
        if seg.isascii():
            if len(seg) >= 2:
                tokens.add(seg)
        else:
            if len(seg) <= 2:
                tokens.add(seg)
            else:
                for idx in range(len(seg) - 1):
                    tokens.add(seg[idx : idx + 2])
    return tokens


def _memory_jaccard(left: str, right: str) -> float:
    a = _memory_tokens(left)
    b = _memory_tokens(right)
    if not a or not b:
        return 0.0
    union = a | b
    return len(a & b) / len(union)


def _merge_evidence_summary(existing: str, incoming: str) -> str:
    old = existing.strip()
    new = incoming.strip()
    if not new:
        return old
    if not old or new in old:
        return old or new
    if old in new:
        return new[:160]
    return f"{old}; {new}"[:160]


class PersonalMemoryService:
    """Owner-scoped SQLite + EventLedger SSOT service for global profile and personal memory."""

    def __init__(
        self,
        repository: TrainerRepository,
        ledger: EventLedgerService | None = None,
        identity_service: IdentityService | None = None,
        *,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
    ) -> None:
        self.repository = repository
        self.ledger = ledger
        self.identity_service = identity_service
        self.default_owner_id = owner_id
        self._write_lock = threading.RLock()

    def _resolve_owner(self, owner_id: str | None) -> str:
        cleaned = str(owner_id or self.default_owner_id).strip()
        return cleaned or self.default_owner_id

    def _require_active_item(self, memory_id: str, *, owner_id: str) -> PersonalMemoryItem:
        item = self.repository.get_personal_memory_item(memory_id, owner_id=owner_id)
        if item is None or item.status != "active":
            raise KeyError(f"Unknown active personal memory item: {memory_id}")
        return item

    def _ledger_transaction_for(
        self,
        connection: sqlite3.Connection | None,
    ) -> sqlite3.Connection | None:
        if connection is None or self.ledger is None:
            return None
        store = getattr(self.ledger, "_store", None)
        if store is None:
            return None
        store_path = getattr(store, "_path", None)
        repo_path = getattr(self.repository, "database_path", None)
        if store_path is None or repo_path is None:
            return None
        if str(store_path) == ":memory:" or str(repo_path) == ":memory:":
            return None
        try:
            if Path(store_path).resolve() == Path(repo_path).resolve():
                return connection
        except OSError:
            return None
        return None

    def _audit(
        self,
        event_type: str,
        *,
        owner_id: str,
        actor: str = "system",
        workspace_id: str = "",
        payload_ref: dict[str, Any] | None = None,
        before_state_ref: dict[str, Any] | None = None,
        after_state_ref: dict[str, Any] | None = None,
        audit_note: str = "",
        transaction: sqlite3.Connection | None = None,
    ) -> None:
        if self.ledger is None:
            return
        self.ledger.record_event(
            event_type,
            actor=actor,
            scope=f"owner:{owner_id}",
            project_id=workspace_id,
            workspace_id=workspace_id or f"owner:{owner_id}",
            payload_ref=payload_ref,
            before_state_ref=before_state_ref,
            after_state_ref=after_state_ref,
            audit_note=audit_note,
            transaction=self._ledger_transaction_for(transaction),
        )

    def _materialize(self, *, owner_id: str, workspace_id: str = "") -> None:
        if self.identity_service is None:
            return
        self.identity_service.materialize_projections(
            workspace_id or None,
            owner_id=owner_id,
            include_content=False,
        )

    # -- Global Profile & Project Override ---------------------------------

    def get_profile(self, *, owner_id: str | None = None) -> GlobalUserProfile:
        resolved_owner = self._resolve_owner(owner_id)
        existing = self.repository.get_global_user_profile(resolved_owner)
        if existing is not None:
            return existing
        return GlobalUserProfile(ownerId=resolved_owner)

    def update_profile(
        self,
        request: GlobalUserProfileUpdateRequest | dict[str, Any] | None = None,
        *,
        owner_id: str | None = None,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        **fields: Any,
    ) -> GlobalUserProfile:
        merged_payload: dict[str, Any] = {}
        if isinstance(request, GlobalUserProfileUpdateRequest):
            merged_payload.update(
                request.model_dump(exclude_none=True, by_alias=False)
            )
        elif isinstance(request, dict):
            merged_payload.update(request)
        merged_payload.update({k: v for k, v in fields.items() if v is not None})

        resolved_owner = self._resolve_owner(
            owner_id or str(merged_payload.get("owner_id") or "")
        )
        ws_id = str(
            workspace_id
            or merged_payload.get("workspace_id")
            or merged_payload.get("workspaceId")
            or ""
        ).strip()
        sess_id = str(
            session_id
            or merged_payload.get("session_id")
            or merged_payload.get("sessionId")
            or ""
        ).strip()

        current = self.get_profile(owner_id=resolved_owner)
        updates: dict[str, Any] = {"updated_at": utc_now_iso()}

        field_aliases = {
            "name": ("name",),
            "background": ("background",),
            "long_term_goals": ("long_term_goals", "longTermGoals"),
            "weekly_hours": ("weekly_hours", "weeklyHours"),
            "teaching_style": ("teaching_style", "teachingStyle"),
            "answer_policy": ("answer_policy", "answerPolicy"),
            "response_language": ("response_language", "responseLanguage"),
            "learner_instructions": ("learner_instructions", "learnerInstructions"),
            "preferred_libraries": ("preferred_libraries", "preferredLibraries"),
            "custom_skills": ("custom_skills", "customSkills"),
        }
        for target_field, keys in field_aliases.items():
            for key in keys:
                if key in merged_payload and merged_payload[key] is not None:
                    value = merged_payload[key]
                    if target_field == "answer_policy":
                        value = _normalize_answer_policy_value(value)
                    updates[target_field] = value
                    break

        updated = GlobalUserProfile.model_validate(
            {
                **current.model_dump(by_alias=False),
                **updates,
                "owner_id": resolved_owner,
            }
        )
        saved = self.repository.save_global_user_profile(updated)
        self._audit(
            EVENT_GLOBAL_PROFILE_UPDATED,
            owner_id=resolved_owner,
            actor=actor,
            workspace_id=ws_id,
            before_state_ref=current.model_dump(mode="json", by_alias=False),
            after_state_ref=saved.model_dump(mode="json", by_alias=False),
            payload_ref={"session_id": sess_id, "fields": sorted(updates.keys())},
            audit_note="Updated global learner profile.",
        )
        self._materialize(owner_id=resolved_owner, workspace_id=ws_id)
        return saved

    def get_project_override(self, workspace_id: str) -> ProjectProfileOverride | None:
        return self.repository.get_project_profile_override(workspace_id)

    def update_project_override(
        self,
        workspace_id: str,
        request: ProjectProfileOverrideUpdateRequest | dict[str, Any] | None = None,
        *,
        owner_id: str | None = None,
        **fields: Any,
    ) -> ProjectProfileOverride:
        cleaned_ws = workspace_id.strip()
        if not cleaned_ws:
            raise ValueError("workspace_id is required for project profile override.")
        merged: dict[str, Any] = {}
        if isinstance(request, ProjectProfileOverrideUpdateRequest):
            merged.update(request.model_dump(exclude_none=True, by_alias=False))
        elif isinstance(request, dict):
            merged.update(request)
        merged.update({k: v for k, v in fields.items() if v is not None})

        resolved_owner = self._resolve_owner(owner_id)
        current = self.repository.get_project_profile_override(cleaned_ws) or ProjectProfileOverride(
            workspaceId=cleaned_ws,
            ownerId=resolved_owner,
        )
        updates: dict[str, Any] = {"updated_at": utc_now_iso()}
        for target_field, keys in {
            "target_project": ("target_project", "targetProject"),
            "background_note": ("background_note", "backgroundNote"),
            "long_term_goal": ("long_term_goal", "longTermGoal"),
            "teaching_style": ("teaching_style", "teachingStyle"),
            "answer_policy": ("answer_policy", "answerPolicy"),
            "weekly_hours": ("weekly_hours", "weeklyHours"),
            "preferred_libraries": ("preferred_libraries", "preferredLibraries"),
        }.items():
            for key in keys:
                if key in merged and merged[key] is not None:
                    updates[target_field] = merged[key]
                    break
        updated = ProjectProfileOverride.model_validate(
            {
                **current.model_dump(by_alias=False),
                **updates,
                "workspace_id": cleaned_ws,
                "owner_id": resolved_owner,
            }
        )
        saved = self.repository.save_project_profile_override(updated)
        self._materialize(owner_id=resolved_owner, workspace_id=cleaned_ws)
        return saved

    def effective_user_profile(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
        global_row: GlobalUserProfile | None = None,
        override: ProjectProfileOverride | None = None,
        has_preloaded_override: bool = False,
    ) -> UserProfile | None:
        resolved_owner = self._resolve_owner(owner_id)
        if global_row is None:
            global_row = self.repository.get_global_user_profile(resolved_owner)
        if not has_preloaded_override:
            override = (
                self.repository.get_project_profile_override(workspace_id)
                if workspace_id
                else None
            )
        legacy = self.repository.get_profile(workspace_id) if workspace_id else None
        if (
            (global_row is None or not global_row.has_meaningful_fields())
            and override is None
            and legacy is None
        ):
            return None
        base = global_row or GlobalUserProfile(ownerId=resolved_owner)
        return base.to_user_profile(override=override, legacy_profile=legacy)

    # -- Personal Memory Items ---------------------------------------------

    def get(
        self,
        memory_id: str,
        *,
        owner_id: str | None = None,
    ) -> PersonalMemoryItem | None:
        resolved_owner = self._resolve_owner(owner_id)
        return self.repository.get_personal_memory_item(memory_id, owner_id=resolved_owner)

    def list_items(
        self,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        resolved_owner = self._resolve_owner(owner_id)
        return self.repository.list_personal_memory_items(
            resolved_owner,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status=status,
            include_inactive=include_inactive,
            limit=limit,
        )

    def _allowed_project_scopes_for_workspace(self, workspace_id: str) -> list[str]:
        cleaned_ws = workspace_id.strip()
        if not cleaned_ws:
            return []
        scopes: list[str] = [f"project:{cleaned_ws}"]
        resolve_ctx = getattr(self.repository, "resolve_context_id", None)
        if callable(resolve_ctx):
            resolved_ctx = resolve_ctx(cleaned_ws)
            if isinstance(resolved_ctx, str) and resolved_ctx.strip():
                candidate = f"project:{resolved_ctx.strip()}"
                if candidate not in scopes:
                    scopes.append(candidate)
        return scopes

    def list_teaching_insights(
        self,
        *,
        domain: str | None = None,
        workspace_id: str | None = None,
        limit: int = 50,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        domain_scope = f"domain:{domain.strip()}" if domain and domain.strip() else None
        project_scopes = (
            self._allowed_project_scopes_for_workspace(workspace_id)
            if workspace_id and workspace_id.strip()
            else []
        )
        if not domain_scope and not project_scopes:
            return self.list_items(
                kind="teaching_insight",
                status="active",
                limit=limit,
                owner_id=owner_id,
            )[:limit]

        if domain_scope:
            allowed_scopes = ["global", domain_scope, *project_scopes]
            items = self.list_items(
                kind="teaching_insight",
                allowed_scopes=allowed_scopes,
                status="active",
                limit=limit,
                owner_id=owner_id,
            )
        else:
            items = self.list_items(
                kind="teaching_insight",
                allowed_project_scopes=project_scopes,
                status="active",
                limit=limit,
                owner_id=owner_id,
            )

        project_scope_set = set(project_scopes)
        filtered: list[PersonalMemoryItem] = []
        for item in items:
            if item.scope == "global":
                filtered.append(item)
            elif domain_scope and item.scope == domain_scope:
                filtered.append(item)
            elif project_scope_set and item.scope in project_scope_set:
                filtered.append(item)
            elif not domain_scope and not item.scope.startswith("project:"):
                filtered.append(item)
        return filtered[:limit]

    def search(
        self,
        query: str,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        workspace_id: str = "",
        limit: int = 12,
        owner_id: str | None = None,
    ) -> list[PersonalMemorySearchHit]:
        resolved_owner = self._resolve_owner(owner_id)
        cleaned_ws = workspace_id.strip()
        effective_allowed_project_scopes = allowed_project_scopes
        if (
            scope is None
            and allowed_scopes is None
            and effective_allowed_project_scopes is None
            and cleaned_ws
        ):
            effective_allowed_project_scopes = self._allowed_project_scopes_for_workspace(cleaned_ws)

        hits = self.repository.search_personal_memory_items(
            query,
            owner_id=resolved_owner,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=effective_allowed_project_scopes,
            workspace_id=cleaned_ws,
            limit=limit,
        )
        if effective_allowed_project_scopes is not None and scope is None and allowed_scopes is None:
            allowed_set = set(effective_allowed_project_scopes)
            hits = [
                hit
                for hit in hits
                if not hit.item.scope.startswith("project:")
                or hit.item.scope in allowed_set
            ]
        return hits[:limit]

    def remember(
        self,
        *,
        kind: PersonalMemoryKind,
        content: str,
        title: str = "",
        scope: str = "global",
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        supersede_id: str | None = None,
        owner_id: str | None = None,
        actor: str = "coach",
        memory_id: str | None = None,
    ) -> PersonalMemoryItem:
        resolved_owner = self._resolve_owner(owner_id)
        cleaned_content = content.strip()
        if not cleaned_content:
            raise ValueError("Personal memory content cannot be empty.")
        cleaned_title = title.strip()
        cleaned_scope = (scope or "global").strip() or "global"
        now = utc_now_iso()

        with self._write_lock, self.repository._connect(immediate=True) as connection:
            # Consolidate exact or near-duplicate active items and supersede stale
            # inferred memories when explicit/correction guidance updates the same topic.
            if not supersede_id:
                existing_items = self.repository.list_personal_memory_items(
                    resolved_owner,
                    kind=kind,
                    scope=cleaned_scope,
                    status="active",
                    limit=5000,
                )
                norm_incoming_content = _normalize_memory_text(cleaned_content)
                norm_incoming_title = _normalize_memory_text(cleaned_title)
                incoming_rank = _PROVENANCE_RANK.get(provenance, 1)
                for existing in existing_items:
                    norm_existing_content = _normalize_memory_text(existing.content)
                    norm_existing_title = _normalize_memory_text(existing.title)
                    exact_match = norm_existing_content == norm_incoming_content
                    similarity = 1.0 if exact_match else _memory_jaccard(cleaned_content, existing.content)
                    same_title = bool(norm_incoming_title and norm_incoming_title == norm_existing_title)
                    distinct_explicit_titles = bool(
                        provenance == "explicit_user"
                        and norm_incoming_title
                        and norm_existing_title
                        and norm_incoming_title != norm_existing_title
                    )
                    containment = (
                        (norm_existing_content in norm_incoming_content or norm_incoming_content in norm_existing_content)
                        and min(len(norm_existing_content), len(norm_incoming_content))
                        >= 0.6 * max(len(norm_existing_content), len(norm_incoming_content), 1)
                    )
                    if exact_match or (
                        not distinct_explicit_titles
                        and (similarity >= 0.65 or (same_title and similarity >= 0.40) or containment)
                    ):
                        existing_rank = _PROVENANCE_RANK.get(existing.provenance, 1)
                        merged_provenance: PersonalMemoryProvenance = (
                            provenance if incoming_rank > existing_rank else existing.provenance
                        )
                        max_cap = 0.95 if merged_provenance == "model_inferred" else 1.0
                        reinforced_conf = min(max_cap, max(existing.confidence, float(confidence)) + 0.05)
                        merged_evidence = _merge_evidence_summary(
                            existing.evidence_summary, evidence_summary
                        )
                        # Upgrade content in-place if the incoming statement is strictly richer
                        # and comes from equal or stronger provenance.
                        if (
                            not exact_match
                            and incoming_rank >= existing_rank
                            and len(cleaned_content) > len(existing.content.strip())
                        ):
                            self.update(
                                existing.id,
                                title=cleaned_title or existing.title,
                                content=cleaned_content,
                                evidence_summary=merged_evidence,
                                confidence=reinforced_conf,
                                workspace_id=source_workspace_id,
                                session_id=source_session_id,
                                owner_id=resolved_owner,
                                actor=actor,
                            )
                        return self.confirm(
                            existing.id,
                            confidence=reinforced_conf,
                            evidence_summary=merged_evidence,
                            provenance=merged_provenance,
                            workspace_id=source_workspace_id,
                            session_id=source_session_id,
                            owner_id=resolved_owner,
                            actor=actor,
                        )
                    # Conflict superseding: explicit/verified guidance or a coach correction
                    # with the same topic title replaces an older model-inferred guess.
                    if (
                        same_title
                        and existing.provenance == "model_inferred"
                        and (incoming_rank >= 2 or kind == "coach_correction")
                    ):
                        supersede_id = existing.id
                        break

            item = PersonalMemoryItem(
                id=memory_id or _make_memory_id(),
                ownerId=resolved_owner,
                kind=kind,
                scope=cleaned_scope,
                title=cleaned_title,
                content=cleaned_content,
                evidenceSummary=evidence_summary.strip(),
                provenance=provenance,
                confidence=max(0.0, min(1.0, float(confidence))),
                status="active",
                sourceWorkspaceId=source_workspace_id.strip(),
                sourceSessionId=source_session_id.strip(),
                createdAt=now,
                updatedAt=now,
            )

            if supersede_id:
                prior = self._require_active_item(supersede_id, owner_id=resolved_owner)
                superseded_prior = prior.model_copy(
                    update={
                        "status": "superseded",
                        "superseded_by_id": item.id,
                        "updated_at": now,
                    }
                )
                self.repository.save_personal_memory_item(superseded_prior)
                self._audit(
                    EVENT_PERSONAL_MEMORY_SUPERSEDED,
                    owner_id=resolved_owner,
                    actor=actor,
                    workspace_id=source_workspace_id,
                    before_state_ref=prior.model_dump(mode="json", by_alias=False),
                    after_state_ref=superseded_prior.model_dump(mode="json", by_alias=False),
                    payload_ref={"superseded_by_id": item.id},
                    audit_note=f"Superseded personal memory {prior.id} with {item.id}.",
                    transaction=connection,
                )

            saved = self.repository.save_personal_memory_item(item)
            self._audit(
                EVENT_PERSONAL_MEMORY_CREATED,
                owner_id=resolved_owner,
                actor=actor,
                workspace_id=source_workspace_id,
                after_state_ref=saved.model_dump(mode="json", by_alias=False),
                payload_ref={"memory_id": saved.id, "kind": saved.kind, "scope": saved.scope},
                audit_note=f"Created personal memory item ({saved.kind}).",
                transaction=connection,
            )
            self._materialize(owner_id=resolved_owner, workspace_id=source_workspace_id)
            _record_turn_memory_update(saved, "updated" if supersede_id else "added")
            return saved

    def confirm(
        self,
        memory_id: str,
        *,
        confidence: float | None = None,
        evidence_summary: str | None = None,
        provenance: PersonalMemoryProvenance | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> PersonalMemoryItem:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True) as connection:
            current = self._require_active_item(memory_id, owner_id=resolved_owner)
            next_conf = (
                max(0.0, min(1.0, float(confidence)))
                if confidence is not None
                else min(1.0, max(current.confidence, 0.9))
            )
            updated = current.model_copy(
                update={
                    "confidence": next_conf,
                    "evidence_summary": (
                        evidence_summary.strip()
                        if evidence_summary is not None and evidence_summary.strip()
                        else current.evidence_summary
                    ),
                    "provenance": provenance or current.provenance,
                    "updated_at": utc_now_iso(),
                }
            )
            saved = self.repository.save_personal_memory_item(updated)
            self._audit(
                EVENT_PERSONAL_MEMORY_CONFIRMED,
                owner_id=resolved_owner,
                actor=actor,
                workspace_id=workspace_id or saved.source_workspace_id,
                before_state_ref=current.model_dump(mode="json", by_alias=False),
                after_state_ref=saved.model_dump(mode="json", by_alias=False),
                payload_ref={"memory_id": saved.id, "session_id": session_id},
                audit_note=f"Confirmed personal memory {saved.id}.",
                transaction=connection,
            )
            self._materialize(
                owner_id=resolved_owner,
                workspace_id=workspace_id or saved.source_workspace_id,
            )
            _record_turn_memory_update(saved, "updated")
            return saved

    def update(
        self,
        memory_id: str,
        *,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        title: str | None = None,
        content: str | None = None,
        evidence_summary: str | None = None,
        confidence: float | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True) as connection:
            current = self._require_active_item(memory_id, owner_id=resolved_owner)
            updates: dict[str, Any] = {"updated_at": utc_now_iso()}
            if kind is not None:
                updates["kind"] = kind
            if scope is not None:
                updates["scope"] = scope
            if title is not None:
                updates["title"] = title.strip()
            if content is not None:
                cleaned_content = content.strip()
                if not cleaned_content:
                    raise ValueError("Personal memory content cannot be empty.")
                updates["content"] = cleaned_content
            if evidence_summary is not None:
                updates["evidence_summary"] = evidence_summary.strip()
            if confidence is not None:
                updates["confidence"] = max(0.0, min(1.0, float(confidence)))

            updated = PersonalMemoryItem.model_validate(
                {**current.model_dump(by_alias=False), **updates}
            )
            saved = self.repository.save_personal_memory_item(updated)
            self._audit(
                EVENT_PERSONAL_MEMORY_UPDATED,
                owner_id=resolved_owner,
                actor=actor,
                workspace_id=workspace_id or saved.source_workspace_id,
                before_state_ref=current.model_dump(mode="json", by_alias=False),
                after_state_ref=saved.model_dump(mode="json", by_alias=False),
                payload_ref={"memory_id": saved.id, "session_id": session_id},
                audit_note=f"Updated personal memory {saved.id}.",
                transaction=connection,
            )
            self._materialize(
                owner_id=resolved_owner,
                workspace_id=workspace_id or saved.source_workspace_id,
            )
            _record_turn_memory_update(saved, "updated")
            return saved

    def supersede(
        self,
        old_memory_id: str,
        *,
        content: str,
        kind: PersonalMemoryKind | None = None,
        title: str | None = None,
        scope: str | None = None,
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> tuple[PersonalMemoryItem, PersonalMemoryItem]:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True):
            prior = self._require_active_item(old_memory_id, owner_id=resolved_owner)
            created = self.remember(
                kind=kind or prior.kind,
                content=content,
                title=title if title is not None else prior.title,
                scope=scope or prior.scope,
                evidence_summary=evidence_summary,
                provenance=provenance,
                confidence=confidence,
                source_workspace_id=source_workspace_id or prior.source_workspace_id,
                source_session_id=source_session_id or prior.source_session_id,
                supersede_id=prior.id,
                owner_id=resolved_owner,
                actor=actor,
            )
            refreshed_prior = self.repository.get_personal_memory_item(
                prior.id, owner_id=resolved_owner
            )
            assert refreshed_prior is not None
            return refreshed_prior, created

    def delete(
        self,
        memory_id: str,
        *,
        reason: str = "",
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True) as connection:
            current = self.repository.get_personal_memory_item(memory_id, owner_id=resolved_owner)
            if current is None:
                raise KeyError(f"Unknown personal memory item: {memory_id}")
            if current.status == "deleted":
                return current
            deleted = current.model_copy(
                update={"status": "deleted", "updated_at": utc_now_iso()}
            )
            saved = self.repository.save_personal_memory_item(deleted)
            self._audit(
                EVENT_PERSONAL_MEMORY_DELETED,
                owner_id=resolved_owner,
                actor=actor,
                workspace_id=workspace_id or saved.source_workspace_id,
                before_state_ref=current.model_dump(mode="json", by_alias=False),
                after_state_ref=saved.model_dump(mode="json", by_alias=False),
                payload_ref={
                    "memory_id": saved.id,
                    "reason": reason.strip(),
                    "session_id": session_id,
                },
                audit_note=f"Deleted personal memory {saved.id}.",
                transaction=connection,
            )
            self._materialize(
                owner_id=resolved_owner,
                workspace_id=workspace_id or saved.source_workspace_id,
            )
            return saved

    def relationship_maturity(
        self,
        *,
        owner_id: str | None = None,
        profile: GlobalUserProfile | None = None,
    ) -> UserRelationshipMaturity:
        resolved_owner = self._resolve_owner(owner_id)
        stats = self.repository.count_personal_memory_stats(resolved_owner)
        if profile is None:
            profile = self.repository.get_global_user_profile(resolved_owner)
        has_explicit_profile = bool(profile is not None and profile.has_meaningful_fields())
        active_count = stats["active_memory_count"]
        session_count = stats["session_count"]
        workspace_count = stats["workspace_count"]

        tier: RelationshipMaturityTier
        if (
            (active_count >= 12 and session_count >= 6)
            or active_count >= 20
            or (workspace_count >= 3 and session_count >= 8)
        ):
            tier = "long_term"
        elif (
            has_explicit_profile
            or active_count >= 3
            or session_count >= 2
            or workspace_count >= 2
        ):
            tier = "familiar"
        else:
            tier = "new"

        return UserRelationshipMaturity(
            tier=tier,
            activeMemoryCount=active_count,
            sessionCount=session_count,
            workspaceCount=workspace_count,
            hasExplicitProfile=has_explicit_profile,
        )
