"""Learning slice persistence: global user profile and project overrides."""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Any

from ....core.model_domains.memory_and_coach import (
    _normalize_answer_policy_value,
    _normalize_response_language_value,
)
from ....core.models import (
    CustomSkill,
    GlobalUserProfile,
    LocalOwner,
    ProjectProfileOverride,
    utc_now_iso,
)
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID, DEFAULT_LOCAL_OWNER_NAME

PROFILES_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS global_user_profile (
        owner_id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        background TEXT NOT NULL DEFAULT '',
        long_term_goals_json TEXT NOT NULL DEFAULT '[]',
        weekly_hours INTEGER NOT NULL DEFAULT 4,
        teaching_style TEXT NOT NULL DEFAULT 'auto',
        answer_policy TEXT NOT NULL DEFAULT 'auto',
        response_language TEXT NOT NULL DEFAULT 'auto',
        learner_instructions TEXT NOT NULL DEFAULT '',
        preferred_libraries_json TEXT NOT NULL DEFAULT '[]',
        custom_skills_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '',
        FOREIGN KEY(owner_id) REFERENCES local_owners(owner_id) ON DELETE CASCADE
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS project_profile_override (
        workspace_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT '',
        FOREIGN KEY(owner_id) REFERENCES local_owners(owner_id) ON DELETE CASCADE
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_project_profile_override_owner
    ON project_profile_override(owner_id, updated_at DESC);
    """,
)


def _row_to_global_user_profile(row: sqlite3.Row) -> GlobalUserProfile:
    raw_skills = json.loads(str(row["custom_skills_json"] or "[]"))
    skills = [
        CustomSkill.model_validate(item)
        for item in raw_skills
        if isinstance(item, dict)
    ]
    return GlobalUserProfile.model_validate(
        {
            "ownerId": str(row["owner_id"]),
            "name": str(row["name"] or ""),
            "background": str(row["background"] or ""),
            "longTermGoals": list(json.loads(str(row["long_term_goals_json"] or "[]"))),
            "weeklyHours": int(row["weekly_hours"] if row["weekly_hours"] is not None else 4),
            "teachingStyle": str(row["teaching_style"] or "auto"),
            "answerPolicy": _normalize_answer_policy_value(row["answer_policy"]),
            "responseLanguage": _normalize_response_language_value(row["response_language"]),
            "learnerInstructions": str(row["learner_instructions"] or ""),
            "preferredLibraries": list(json.loads(str(row["preferred_libraries_json"] or "[]"))),
            "customSkills": skills,
            "createdAt": str(row["created_at"] or utc_now_iso()),
            "updatedAt": str(row["updated_at"] or utc_now_iso()),
        }
    )


class LearningProfileRepository:
    """Owner-wide learner profile and per-project profile overrides."""
    if TYPE_CHECKING:
        _connect: Any

    @staticmethod
    def _ensure_owner_for_personal_write(
        connection: sqlite3.Connection,
        owner_id: str,
    ) -> str:
        normalized = str(owner_id or DEFAULT_LOCAL_OWNER_ID).strip() or DEFAULT_LOCAL_OWNER_ID
        row = connection.execute(
            "SELECT 1 FROM local_owners WHERE owner_id = ?",
            (normalized,),
        ).fetchone()
        if row is not None:
            return normalized
        if normalized != DEFAULT_LOCAL_OWNER_ID:
            raise KeyError(f"Unknown local owner: {normalized}")
        default_owner = LocalOwner(
            id=DEFAULT_LOCAL_OWNER_ID,
            displayName=DEFAULT_LOCAL_OWNER_NAME,
        )
        connection.execute(
            """
            INSERT INTO local_owners (owner_id, payload)
            VALUES (?, ?)
            ON CONFLICT(owner_id) DO NOTHING
            """,
            (default_owner.id, default_owner.model_dump_json()),
        )
        return normalized

    def get_global_user_profile(
        self,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
    ) -> GlobalUserProfile | None:
        normalized = str(owner_id or DEFAULT_LOCAL_OWNER_ID).strip() or DEFAULT_LOCAL_OWNER_ID
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT owner_id, name, background, long_term_goals_json, weekly_hours,
                       teaching_style, answer_policy, response_language, learner_instructions,
                       preferred_libraries_json, custom_skills_json, created_at, updated_at
                FROM global_user_profile
                WHERE owner_id = ?
                LIMIT 1
                """,
                (normalized,),
            ).fetchone()
        return _row_to_global_user_profile(row) if row is not None else None

    def _save_global_user_profile_tx(
        self,
        connection: sqlite3.Connection,
        profile: GlobalUserProfile,
    ) -> GlobalUserProfile:
        owner_id = self._ensure_owner_for_personal_write(connection, profile.owner_id)
        existing = connection.execute(
            "SELECT created_at FROM global_user_profile WHERE owner_id = ?",
            (owner_id,),
        ).fetchone()
        now = utc_now_iso()
        created_at = str(existing["created_at"] or now) if existing is not None else (profile.created_at or now)
        saved = profile.model_copy(
            update={
                "owner_id": owner_id,
                "created_at": created_at,
                "updated_at": profile.updated_at or now,
            }
        )
        connection.execute(
            """
            INSERT INTO global_user_profile (
                owner_id, name, background, long_term_goals_json, weekly_hours,
                teaching_style, answer_policy, response_language, learner_instructions,
                preferred_libraries_json, custom_skills_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id) DO UPDATE SET
                name = excluded.name,
                background = excluded.background,
                long_term_goals_json = excluded.long_term_goals_json,
                weekly_hours = excluded.weekly_hours,
                teaching_style = excluded.teaching_style,
                answer_policy = excluded.answer_policy,
                response_language = excluded.response_language,
                learner_instructions = excluded.learner_instructions,
                preferred_libraries_json = excluded.preferred_libraries_json,
                custom_skills_json = excluded.custom_skills_json,
                updated_at = excluded.updated_at
            """,
            (
                saved.owner_id,
                saved.name,
                saved.background,
                json.dumps(saved.long_term_goals, ensure_ascii=False),
                saved.weekly_hours,
                saved.teaching_style,
                saved.answer_policy,
                saved.response_language,
                saved.learner_instructions,
                json.dumps(saved.preferred_libraries, ensure_ascii=False),
                json.dumps(
                    [skill.model_dump(mode="json", by_alias=False) for skill in saved.custom_skills],
                    ensure_ascii=False,
                ),
                saved.created_at,
                saved.updated_at,
            ),
        )
        return saved

    def save_global_user_profile(
        self,
        profile: GlobalUserProfile,
    ) -> GlobalUserProfile:
        with self._connect() as connection:
            return self._save_global_user_profile_tx(connection, profile)

    def get_project_profile_override(
        self,
        workspace_id: str,
    ) -> ProjectProfileOverride | None:
        cleaned = workspace_id.strip()
        if not cleaned:
            return None
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM project_profile_override
                WHERE workspace_id = ?
                LIMIT 1
                """,
                (cleaned,),
            ).fetchone()
        return ProjectProfileOverride.model_validate_json(row["payload"]) if row is not None else None

    def save_project_profile_override(
        self,
        override: ProjectProfileOverride,
    ) -> ProjectProfileOverride:
        with self._connect() as connection:
            owner_id = self._ensure_owner_for_personal_write(connection, override.owner_id)
            saved = override.model_copy(
                update={
                    "owner_id": owner_id,
                    "updated_at": override.updated_at or utc_now_iso(),
                }
            )
            connection.execute(
                """
                INSERT INTO project_profile_override (
                    workspace_id, owner_id, payload, updated_at
                ) VALUES (?, ?, ?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET
                    owner_id = excluded.owner_id,
                    payload = excluded.payload,
                    updated_at = excluded.updated_at
                """,
                (
                    saved.workspace_id,
                    saved.owner_id,
                    saved.model_dump_json(),
                    saved.updated_at,
                ),
            )
        return saved
