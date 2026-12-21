"""Learning slice persistence: legacy structured_memory migration phase."""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable
from typing import Literal

from pydantic import ValidationError

from ....core.model_domains.memory_and_coach import (
    GlobalResponseLanguage,
    _normalize_answer_policy_value,
    _normalize_response_language_value,
)
from ....core.models import CustomSkill, PersonalMemoryItem
from ....platform.compression import decode_json_payload
from .memory_migration_ids import _stable_migration_id

logger = logging.getLogger(__name__)


def _migrate_legacy_structured_memory_rows(
    connection: sqlite3.Connection,
    structured_rows: list[sqlite3.Row],
    *,
    owner_id: str,
    now: str,
    insert_item: Callable[[PersonalMemoryItem], None],
    response_language: GlobalResponseLanguage,
    answer_policy: Literal["auto", "guided", "balanced", "direct"],
    teaching_style: str,
    custom_skills: list[CustomSkill],
    seen_skill_keys: set[str],
) -> tuple[GlobalResponseLanguage, Literal["auto", "guided", "balanced", "direct"], str]:
    """Phase 3 of the legacy memory migration: structured_memory rows.

    Returns the updated ``(response_language, answer_policy, teaching_style)``; the
    ``custom_skills`` list and ``seen_skill_keys`` set are mutated in place.
    """
    for row in structured_rows:
        ws_id = str(row["workspace_id"] or "").strip()
        try:
            state = decode_json_payload(row["payload"])
        except (ValueError, TypeError):
            continue
        if not isinstance(state, dict):
            continue

        prefs = state.get("preferences")
        if isinstance(prefs, dict):
            coach_settings = prefs.get("coach_settings")
            if isinstance(coach_settings, dict):
                raw_lang = str(coach_settings.get("responseLanguage") or coach_settings.get("response_language") or "").strip()
                if response_language == "auto" and raw_lang:
                    response_language = _normalize_response_language_value(raw_lang)
                raw_ans = str(coach_settings.get("answerMode") or coach_settings.get("answer_mode") or "").strip()
                if answer_policy == "auto" and raw_ans:
                    answer_policy = _normalize_answer_policy_value(raw_ans)
                raw_style = str(coach_settings.get("teachingStyle") or coach_settings.get("teaching_style") or "").strip()
                if teaching_style in {"", "auto"} and raw_style not in {"", "auto"}:
                    teaching_style = raw_style
                raw_skills = coach_settings.get("customSkills") or coach_settings.get("custom_skills") or []
                if isinstance(raw_skills, list):
                    for raw_skill in raw_skills:
                        if not isinstance(raw_skill, dict):
                            continue
                        try:
                            skill = CustomSkill.model_validate(raw_skill)
                        except (ValidationError, ValueError, TypeError) as exc:
                            logger.debug("Skipping invalid legacy custom skill in %s: %s", ws_id, exc)
                            continue
                        skill_key = (skill.id or skill.trigger).strip()
                        if skill_key and skill_key not in seen_skill_keys and len(custom_skills) < 24:
                            seen_skill_keys.add(skill_key)
                            custom_skills.append(skill)

            for pkey, pval in prefs.items():
                if pkey in {"coach_settings", "entries", "working_set_mode", "review_cadence", "review_reminder_mode", "memory_scope", "workspace_memory_toggles"}:
                    continue
                if isinstance(pval, str) and pval.strip():
                    insert_item(
                        PersonalMemoryItem(
                            id=_stable_migration_id("spref", owner_id, pkey, pval),
                            ownerId=owner_id,
                            kind="preference",
                            scope="global",
                            title=str(pkey).strip(),
                            content=pval.strip(),
                            evidenceSummary="Migrated from legacy structured_memory.preferences",
                            provenance="explicit_user",
                            confidence=0.85,
                            sourceWorkspaceId=ws_id,
                            createdAt=now,
                            updatedAt=now,
                        )
                    )
            entries = prefs.get("entries")
            if isinstance(entries, list):
                for entry in entries:
                    if not isinstance(entry, dict):
                        continue
                    content = str(entry.get("value") or entry.get("preference") or entry.get("content") or "").strip()
                    title = str(entry.get("key") or entry.get("title") or entry.get("category") or "Preference").strip()
                    if not content:
                        continue
                    insert_item(
                        PersonalMemoryItem(
                            id=_stable_migration_id("spref-e", owner_id, title, content),
                            ownerId=owner_id,
                            kind="preference",
                            scope="global",
                            title=title,
                            content=content,
                            evidenceSummary="Migrated from legacy structured_memory.preferences.entries",
                            provenance="explicit_user",
                            confidence=float(entry.get("confidence") or 0.9),
                            sourceWorkspaceId=ws_id,
                            createdAt=str(entry.get("created_at") or now),
                            updatedAt=str(entry.get("updated_at") or now),
                        )
                    )

        feedback_items = state.get("user_feedback")
        if isinstance(feedback_items, list):
            for fb in feedback_items:
                if not isinstance(fb, dict):
                    continue
                detail = str(fb.get("detail") or fb.get("comment") or fb.get("reason") or fb.get("message") or "").strip()
                fb_kind = str(fb.get("kind") or "feedback").strip()
                if not detail:
                    continue
                insert_item(
                    PersonalMemoryItem(
                        id=_stable_migration_id("fb", owner_id, ws_id, fb_kind, detail),
                        ownerId=owner_id,
                        kind="coach_correction",
                        scope=f"project:{ws_id}" if ws_id else "global",
                        title=fb_kind,
                        content=detail,
                        evidenceSummary="Migrated from legacy structured_memory.user_feedback",
                        provenance="explicit_user",
                        confidence=0.95,
                        sourceWorkspaceId=ws_id,
                        createdAt=str(fb.get("created_at") or now),
                        updatedAt=str(fb.get("created_at") or now),
                    )
                )

        outcomes = state.get("learning_outcomes")
        if isinstance(outcomes, list):
            for outcome in outcomes:
                if not isinstance(outcome, dict):
                    continue
                summary = str(
                    outcome.get("summary")
                    or outcome.get("reflection")
                    or outcome.get("lesson")
                    or outcome.get("takeaway")
                    or ""
                ).strip()
                if not summary:
                    continue
                concept = str(outcome.get("concept") or outcome.get("topic") or outcome.get("outcome_type") or "Learning insight").strip()
                insert_item(
                    PersonalMemoryItem(
                        id=_stable_migration_id("outcome", owner_id, ws_id, concept, summary),
                        ownerId=owner_id,
                        kind="teaching_insight",
                        scope="global",
                        title=concept,
                        content=summary,
                        evidenceSummary="Migrated from legacy structured_memory.learning_outcomes",
                        provenance="verified_outcome",
                        confidence=0.85,
                        sourceWorkspaceId=ws_id,
                        createdAt=str(outcome.get("created_at") or now),
                        updatedAt=str(outcome.get("created_at") or now),
                    )
                )

    return response_language, answer_policy, teaching_style
