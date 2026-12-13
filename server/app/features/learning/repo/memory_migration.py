"""Learning slice persistence: legacy human-centric memory migration."""

from __future__ import annotations

import json
import logging
import sqlite3
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from ....core.model_domains.memory_and_coach import (
    _normalize_answer_policy_value,
    _normalize_response_language_value,
)
from ....core.models import (
    GlobalMemory,
    GlobalUserProfile,
    LocalOwner,
    PersonalMemoryItem,
    ProjectProfileOverride,
    UserProfile,
    utc_now_iso,
)
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID
from .memory_migration_ids import LEGACY_MEMORY_MIGRATION_ID, _stable_migration_id
from .memory_migration_structured import _migrate_legacy_structured_memory_rows
from .profiles import _row_to_global_user_profile

logger = logging.getLogger(__name__)


class LearningMemoryMigrationRepository:
    """One-shot legacy memory migration into owner-scoped personal memory."""
    if TYPE_CHECKING:
        _connect: Any
        _ensure_owner_for_personal_write: Any
        _save_global_user_profile_tx: Any
        _upsert_personal_memory_item_tx: Any

    def migrate_legacy_memory_to_global(self, *, force: bool = False) -> dict[str, int]:
        with self._connect() as connection:
            return self._migrate_legacy_memory_to_global(connection, force=force)

    def _migrate_legacy_memory_to_global(
        self,
        connection: sqlite3.Connection,
        *,
        force: bool = False,
    ) -> dict[str, int]:
        if not force:
            applied = connection.execute(
                "SELECT 1 FROM identity_schema_migrations WHERE migration_id = ? LIMIT 1",
                (LEGACY_MEMORY_MIGRATION_ID,),
            ).fetchone()
            if applied is not None:
                return {"migrated_items": 0, "migrated_profiles": 0}

        global_mem_rows = connection.execute(
            "SELECT owner_id, payload FROM global_memory ORDER BY rowid ASC"
        ).fetchall()
        legacy_profile_rows = connection.execute(
            "SELECT workspace_id, payload FROM user_profile ORDER BY rowid DESC"
        ).fetchall()
        structured_rows = connection.execute(
            "SELECT workspace_id, payload FROM structured_memory ORDER BY rowid DESC"
        ).fetchall()

        if not (global_mem_rows or legacy_profile_rows or structured_rows):
            connection.execute(
                """
                INSERT INTO identity_schema_migrations (migration_id, applied_at)
                VALUES (?, ?)
                ON CONFLICT(migration_id) DO NOTHING
                """,
                (LEGACY_MEMORY_MIGRATION_ID, utc_now_iso()),
            )
            return {"migrated_items": 0, "migrated_profiles": 0}

        owner_id = self._ensure_owner_for_personal_write(connection, DEFAULT_LOCAL_OWNER_ID)
        existing_row = connection.execute(
            """
            SELECT owner_id, name, background, long_term_goals_json, weekly_hours,
                   teaching_style, answer_policy, response_language, learner_instructions,
                   preferred_libraries_json, custom_skills_json, created_at, updated_at
            FROM global_user_profile
            WHERE owner_id = ?
            LIMIT 1
            """,
            (owner_id,),
        ).fetchone()
        profile = (
            _row_to_global_user_profile(existing_row)
            if existing_row is not None
            else GlobalUserProfile(ownerId=owner_id)
        )

        name = profile.name
        background = profile.background
        goals = list(profile.long_term_goals)
        weekly_hours = profile.weekly_hours
        teaching_style = profile.teaching_style
        answer_policy = profile.answer_policy
        response_language = profile.response_language
        learner_instructions = profile.learner_instructions
        preferred_libraries = list(profile.preferred_libraries)
        custom_skills = list(profile.custom_skills)
        seen_skill_keys = {
            (skill.id or skill.trigger).strip()
            for skill in custom_skills
            if (skill.id or skill.trigger).strip()
        }
        migrated_items = 0

        def add_goal(value: str) -> None:
            cleaned = value.strip()
            if cleaned and cleaned not in goals:
                goals.append(cleaned)

        def add_library(value: str) -> None:
            cleaned = value.strip()
            if cleaned and cleaned not in preferred_libraries:
                preferred_libraries.append(cleaned)

        def insert_item(item: PersonalMemoryItem) -> None:
            nonlocal migrated_items
            if self._upsert_personal_memory_item_tx(connection, item, insert_only=True):
                migrated_items += 1

        now = utc_now_iso()

        # 1. Legacy GlobalMemory rows
        for row in global_mem_rows:
            try:
                gmem = GlobalMemory.model_validate_json(row["payload"])
            except (ValidationError, ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.debug("Skipping unreadable legacy global_memory row: %s", exc)
                continue
            target_owner = str(gmem.owner_id or owner_id).strip() or owner_id
            connection.execute(
                """
                INSERT INTO local_owners (owner_id, payload)
                VALUES (?, ?)
                ON CONFLICT(owner_id) DO NOTHING
                """,
                (
                    target_owner,
                    LocalOwner(id=target_owner, displayName=target_owner).model_dump_json(),
                ),
            )
            for goal in gmem.long_term_goals:
                add_goal(goal)
            for key, value in gmem.preferences.items():
                cleaned_key = str(key or "").strip()
                cleaned_val = str(value or "").strip()
                if not cleaned_key or not cleaned_val:
                    continue
                lower_key = cleaned_key.lower()
                if lower_key in {"name", "learner_name"} and not name:
                    name = cleaned_val
                elif lower_key == "background" and not background:
                    background = cleaned_val
                elif lower_key == "teaching_style" and teaching_style in {"", "auto"}:
                    teaching_style = cleaned_val
                elif lower_key == "answer_policy" and answer_policy == "auto":
                    answer_policy = _normalize_answer_policy_value(cleaned_val)
                elif lower_key == "response_language" and response_language == "auto":
                    response_language = _normalize_response_language_value(cleaned_val)
                elif lower_key in {"learner_instructions", "coaching_instructions"} and not learner_instructions:
                    learner_instructions = cleaned_val
                insert_item(
                    PersonalMemoryItem(
                        id=_stable_migration_id("gmem", target_owner, cleaned_key, cleaned_val),
                        ownerId=target_owner,
                        kind="preference",
                        scope="global",
                        title=cleaned_key,
                        content=cleaned_val,
                        evidenceSummary="Migrated from legacy global_memory.preferences",
                        provenance="explicit_user",
                        confidence=0.95,
                        createdAt=now,
                        updatedAt=now,
                    )
                )
            for index, record in enumerate(gmem.growth_history):
                concepts_text = ", ".join(c.strip() for c in record.concepts if c and c.strip())
                summary = (
                    f"{record.outcome.strip()}: {concepts_text}"
                    if record.outcome.strip() and concepts_text
                    else (record.outcome.strip() or concepts_text)
                )
                if not summary:
                    continue
                insert_item(
                    PersonalMemoryItem(
                        id=_stable_migration_id(
                            "growth",
                            target_owner,
                            str(index),
                            record.verified_at,
                            summary,
                        ),
                        ownerId=target_owner,
                        kind="teaching_insight",
                        scope="global",
                        title=concepts_text or record.outcome.strip() or "Growth insight",
                        content=summary,
                        evidenceSummary="Migrated from legacy global_memory.growth_history",
                        provenance="verified_outcome",
                        confidence=0.9,
                        createdAt=record.verified_at or now,
                        updatedAt=record.verified_at or now,
                    )
                )

        # 2. Legacy workspace user_profile rows (rows ordered newest-first)
        for row in legacy_profile_rows:
            ws_id = str(row["workspace_id"] or "").strip()
            try:
                legacy = UserProfile.model_validate_json(row["payload"])
            except (ValidationError, ValueError, TypeError, json.JSONDecodeError) as exc:
                logger.debug("Skipping unreadable legacy user_profile row for %s: %s", ws_id, exc)
                continue
            if legacy.background.strip() and not background:
                background = legacy.background.strip()
            if legacy.long_term_goal.strip():
                add_goal(legacy.long_term_goal)
            for g in legacy.long_term_goals:
                add_goal(g)
            if weekly_hours == 4 and legacy.weekly_hours != 4:
                weekly_hours = legacy.weekly_hours
            if teaching_style in {"", "auto"} and legacy.teaching_style not in {"", "auto"}:
                teaching_style = legacy.teaching_style
            if answer_policy == "auto" and legacy.answer_policy != "auto":
                answer_policy = legacy.answer_policy
            for lib in legacy.preferred_libraries:
                add_library(lib)
            if ws_id and legacy.target_project:
                override = ProjectProfileOverride(
                    workspaceId=ws_id,
                    ownerId=owner_id,
                    targetProject=legacy.target_project,
                    longTermGoal=legacy.long_term_goal,
                    backgroundNote=legacy.background,
                    updatedAt=now,
                )
                connection.execute(
                    """
                    INSERT OR IGNORE INTO project_profile_override (
                        workspace_id, owner_id, payload, updated_at
                    ) VALUES (?, ?, ?, ?)
                    """,
                    (ws_id, owner_id, override.model_dump_json(), override.updated_at),
                )

        # 3. Legacy structured_memory rows (preferences, coach_settings, feedback, transferable strategy)
        response_language, answer_policy, teaching_style = _migrate_legacy_structured_memory_rows(
            connection,
            structured_rows,
            owner_id=owner_id,
            now=now,
            insert_item=insert_item,
            response_language=response_language,
            answer_policy=answer_policy,
            teaching_style=teaching_style,
            custom_skills=custom_skills,
            seen_skill_keys=seen_skill_keys,
        )
        merged_profile = profile.model_copy(
            update={
                "owner_id": owner_id,
                "name": name,
                "background": background,
                "long_term_goals": goals,
                "weekly_hours": weekly_hours,
                "teaching_style": teaching_style,
                "answer_policy": answer_policy,
                "response_language": response_language,
                "learner_instructions": learner_instructions,
                "preferred_libraries": preferred_libraries,
                "custom_skills": custom_skills,
                "updated_at": now,
            }
        )
        migrated_profiles = 0
        if merged_profile.has_meaningful_fields() or existing_row is not None:
            self._save_global_user_profile_tx(connection, merged_profile)
            migrated_profiles = 1

        connection.execute(
            """
            INSERT INTO identity_schema_migrations (migration_id, applied_at)
            VALUES (?, ?)
            ON CONFLICT(migration_id) DO NOTHING
            """,
            (LEGACY_MEMORY_MIGRATION_ID, now),
        )
        return {
            "migrated_items": migrated_items,
            "migrated_profiles": migrated_profiles,
        }
