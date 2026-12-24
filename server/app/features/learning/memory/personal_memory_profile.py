"""Personal memory ownership, audit trail and profile/override resolution."""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from typing import Any

from ....core.event_ledger import (
    EVENT_GLOBAL_PROFILE_UPDATED,
    EventLedgerService,
)
from ....core.identity import IdentityService
from ....core.model_domains.memory_and_coach import _normalize_answer_policy_value
from ....core.models import (
    GlobalUserProfile,
    GlobalUserProfileUpdateRequest,
    PersonalMemoryItem,
    ProjectProfileOverride,
    ProjectProfileOverrideUpdateRequest,
    UserProfile,
    utc_now_iso,
)
from ...repository import TrainerRepository
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID


class PersonalMemoryProfile:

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
        self._on_mutated_hook: Any = None

    def set_on_mutated_hook(self, hook: Any) -> None:
        self._on_mutated_hook = hook

    def _notify_mutated(self, scope: str = "global", workspace_id: str = "", deleted_text: str = "") -> None:
        if callable(self._on_mutated_hook):
            self._on_mutated_hook(scope=scope, workspace_id=workspace_id, deleted_text=deleted_text)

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
