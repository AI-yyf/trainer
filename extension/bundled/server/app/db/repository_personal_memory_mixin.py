from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Literal

from pydantic import ValidationError

from ..core.model_domains.memory_and_coach import (
    _normalize_answer_policy_value,
    _normalize_response_language_value,
)
from ..core.models import (
    CustomSkill,
    GlobalMemory,
    GlobalUserProfile,
    LocalOwner,
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemorySearchHit,
    PersonalMemoryStatus,
    ProjectProfileOverride,
    UserProfile,
    utc_now_iso,
)
from .repository_types import DEFAULT_LOCAL_OWNER_ID, DEFAULT_LOCAL_OWNER_NAME
from .sqlite import (
    build_bilingual_fts5_queries,
    cjk_index_terms,
    extract_bilingual_query_terms,
    normalize_fts5_bm25_score,
)

LEGACY_MEMORY_MIGRATION_ID = "human-centric-memory-v1"
logger = logging.getLogger(__name__)

_PROVENANCE_WEIGHT: dict[str, float] = {
    "explicit_user": 0.25,
    "verified_outcome": 0.18,
    "model_inferred": 0.05,
}


def _stable_migration_id(prefix: str, *parts: str) -> str:
    joined = "\x1f".join(part.strip() for part in parts)
    digest = hashlib.sha1(joined.encode("utf-8")).hexdigest()[:16]
    return f"mig-{prefix}-{digest}"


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


def _row_to_personal_memory_item(row: sqlite3.Row) -> PersonalMemoryItem:
    return PersonalMemoryItem(
        id=str(row["id"]),
        ownerId=str(row["owner_id"]),
        kind=row["kind"],
        scope=str(row["scope"] or "global"),
        title=str(row["title"] or ""),
        content=str(row["content"] or ""),
        evidenceSummary=str(row["evidence_summary"] or ""),
        provenance=row["provenance"],
        confidence=float(row["confidence"] if row["confidence"] is not None else 1.0),
        status=row["status"],
        supersededById=row["superseded_by_id"],
        sourceWorkspaceId=str(row["source_workspace_id"] or ""),
        sourceSessionId=str(row["source_session_id"] or ""),
        createdAt=str(row["created_at"] or utc_now_iso()),
        updatedAt=str(row["updated_at"] or utc_now_iso()),
    )


class RepositoryPersonalMemoryMixin:
    if TYPE_CHECKING:
        _connect: Any
        _require_owner: Any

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

    @staticmethod
    def _sync_personal_memory_fts(
        connection: sqlite3.Connection,
        item: PersonalMemoryItem,
    ) -> None:
        connection.execute(
            "DELETE FROM personal_memory_fts WHERE memory_id = ?",
            (item.id,),
        )
        connection.execute(
            "DELETE FROM personal_memory_fts_cjk WHERE memory_id = ?",
            (item.id,),
        )
        if item.status != "active":
            return
        connection.execute(
            """
            INSERT INTO personal_memory_fts (
                memory_id, owner_id, title, content, evidence_summary
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (
                item.id,
                item.owner_id,
                item.title,
                item.content,
                item.evidence_summary,
            ),
        )
        cjk_blob = cjk_index_terms(
            "\n".join(part for part in (item.title, item.content, item.evidence_summary) if part)
        )
        if cjk_blob:
            connection.execute(
                """
                INSERT INTO personal_memory_fts_cjk (memory_id, owner_id, cjk_text)
                VALUES (?, ?, ?)
                """,
                (item.id, item.owner_id, cjk_blob),
            )

    def _upsert_personal_memory_item_tx(
        self,
        connection: sqlite3.Connection,
        item: PersonalMemoryItem,
        *,
        insert_only: bool = False,
    ) -> bool:
        self._ensure_owner_for_personal_write(connection, item.owner_id)
        if insert_only:
            cursor = connection.execute(
                """
                INSERT OR IGNORE INTO personal_memory_items (
                    id, owner_id, kind, scope, title, content, evidence_summary,
                    provenance, confidence, status, superseded_by_id,
                    source_workspace_id, source_session_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item.id,
                    item.owner_id,
                    item.kind,
                    item.scope,
                    item.title,
                    item.content,
                    item.evidence_summary,
                    item.provenance,
                    item.confidence,
                    item.status,
                    item.superseded_by_id,
                    item.source_workspace_id,
                    item.source_session_id,
                    item.created_at,
                    item.updated_at,
                ),
            )
            inserted = bool(cursor.rowcount and cursor.rowcount > 0)
            if inserted:
                self._sync_personal_memory_fts(connection, item)
            return inserted

        connection.execute(
            """
            INSERT INTO personal_memory_items (
                id, owner_id, kind, scope, title, content, evidence_summary,
                provenance, confidence, status, superseded_by_id,
                source_workspace_id, source_session_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                owner_id = excluded.owner_id,
                kind = excluded.kind,
                scope = excluded.scope,
                title = excluded.title,
                content = excluded.content,
                evidence_summary = excluded.evidence_summary,
                provenance = excluded.provenance,
                confidence = excluded.confidence,
                status = excluded.status,
                superseded_by_id = excluded.superseded_by_id,
                source_workspace_id = excluded.source_workspace_id,
                source_session_id = excluded.source_session_id,
                updated_at = excluded.updated_at
            """,
            (
                item.id,
                item.owner_id,
                item.kind,
                item.scope,
                item.title,
                item.content,
                item.evidence_summary,
                item.provenance,
                item.confidence,
                item.status,
                item.superseded_by_id,
                item.source_workspace_id,
                item.source_session_id,
                item.created_at,
                item.updated_at,
            ),
        )
        self._sync_personal_memory_fts(connection, item)
        return True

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

    def save_personal_memory_item(
        self,
        item: PersonalMemoryItem,
    ) -> PersonalMemoryItem:
        with self._connect() as connection:
            self._upsert_personal_memory_item_tx(connection, item, insert_only=False)
        return item

    def get_personal_memory_item(
        self,
        memory_id: str,
        *,
        owner_id: str | None = None,
    ) -> PersonalMemoryItem | None:
        with self._connect() as connection:
            if owner_id:
                row = connection.execute(
                    """
                    SELECT * FROM personal_memory_items
                    WHERE id = ? AND owner_id = ?
                    LIMIT 1
                    """,
                    (memory_id, owner_id),
                ).fetchone()
            else:
                row = connection.execute(
                    "SELECT * FROM personal_memory_items WHERE id = ? LIMIT 1",
                    (memory_id,),
                ).fetchone()
        return _row_to_personal_memory_item(row) if row is not None else None

    @staticmethod
    def _personal_memory_filter_clauses(
        *,
        alias: str = "",
        owner_id: str,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
    ) -> tuple[list[str], list[Any], bool]:
        prefix = f"{alias}." if alias else ""
        clauses = [f"{prefix}owner_id = ?"]
        params: list[Any] = [owner_id]
        if kind is not None:
            clauses.append(f"{prefix}kind = ?")
            params.append(kind)
        if kinds is not None:
            clean_kinds = [str(k) for k in kinds if k]
            if not clean_kinds:
                return clauses, params, True
            placeholders = ",".join("?" for _ in clean_kinds)
            clauses.append(f"{prefix}kind IN ({placeholders})")
            params.extend(clean_kinds)
        if scope is not None:
            clauses.append(f"{prefix}scope = ?")
            params.append(scope)
        if allowed_scopes is not None:
            clean_scopes = [str(s).strip() for s in allowed_scopes if str(s).strip()]
            if not clean_scopes:
                return clauses, params, True
            placeholders = ",".join("?" for _ in clean_scopes)
            clauses.append(f"{prefix}scope IN ({placeholders})")
            params.extend(clean_scopes)
        if allowed_project_scopes is not None:
            clean_proj = [str(s).strip() for s in allowed_project_scopes if str(s).strip()]
            if clean_proj:
                placeholders = ",".join("?" for _ in clean_proj)
                clauses.append(
                    f"({prefix}scope NOT LIKE 'project:%' OR {prefix}scope IN ({placeholders}))"
                )
                params.extend(clean_proj)
            else:
                clauses.append(f"{prefix}scope NOT LIKE 'project:%'")
        if not include_inactive and status is not None:
            clauses.append(f"{prefix}status = ?")
            params.append(status)
        return clauses, params, False

    def list_personal_memory_items(
        self,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
    ) -> list[PersonalMemoryItem]:
        clauses, params, impossible = self._personal_memory_filter_clauses(
            owner_id=owner_id,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status=status,
            include_inactive=include_inactive,
        )
        if impossible:
            return []
        params.append(max(1, min(int(limit), 1000)))
        sql = (
            "SELECT * FROM personal_memory_items "
            f"WHERE {' AND '.join(clauses)} "
            "ORDER BY updated_at DESC, rowid DESC LIMIT ?"
        )
        with self._connect() as connection:
            rows = connection.execute(sql, params).fetchall()
        return [_row_to_personal_memory_item(row) for row in rows]

    def search_personal_memory_items(
        self,
        query: str,
        *,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        workspace_id: str = "",
        limit: int = 12,
    ) -> list[PersonalMemorySearchHit]:
        normalized_limit = max(1, min(int(limit), 100))
        cleaned_query = (query or "").strip()
        if not cleaned_query:
            items = self.list_personal_memory_items(
                owner_id=owner_id,
                kind=kind,
                kinds=kinds,
                scope=scope,
                allowed_scopes=allowed_scopes,
                allowed_project_scopes=allowed_project_scopes,
                status="active",
                limit=normalized_limit,
            )
            return [
                PersonalMemorySearchHit(item=item, score=item.confidence, matchedVia="filter")
                for item in items
            ]

        filter_clauses, filter_params, impossible = self._personal_memory_filter_clauses(
            alias="m",
            owner_id=owner_id,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status="active",
        )
        if impossible:
            return []

        latin_match, cjk_match = build_bilingual_fts5_queries(cleaned_query, require_all=False)
        latin_terms, cjk_terms = extract_bilingual_query_terms(cleaned_query)
        fts_candidates: dict[str, dict[str, Any]] = {}
        matched_rows_by_id: dict[str, sqlite3.Row] = {}
        candidate_cap = max(normalized_limit * 5, 60)

        with self._connect() as connection:
            if latin_match:
                try:
                    rows = connection.execute(
                        f"""
                        SELECT m.*, bm25(personal_memory_fts) AS rank
                        FROM personal_memory_fts
                        JOIN personal_memory_items AS m
                          ON m.id = personal_memory_fts.memory_id
                         AND m.owner_id = personal_memory_fts.owner_id
                        WHERE personal_memory_fts MATCH ?
                          AND {' AND '.join(filter_clauses)}
                        ORDER BY rank ASC
                        LIMIT ?
                        """,
                        [latin_match, *filter_params, candidate_cap],
                    ).fetchall()
                    for row in rows:
                        mid = str(row["id"])
                        matched_rows_by_id[mid] = row
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        norm_score = normalize_fts5_bm25_score(raw_rank)
                        entry = fts_candidates.setdefault(
                            mid, {"rank": 0.0, "strength": 0.0, "via": set()}
                        )
                        if norm_score > entry["rank"]:
                            entry["rank"] = norm_score
                        if strength > entry["strength"]:
                            entry["strength"] = strength
                        entry["via"].add("fts_latin")
                except sqlite3.OperationalError:
                    pass

            if cjk_match:
                try:
                    rows = connection.execute(
                        f"""
                        SELECT m.*, bm25(personal_memory_fts_cjk) AS rank
                        FROM personal_memory_fts_cjk
                        JOIN personal_memory_items AS m
                          ON m.id = personal_memory_fts_cjk.memory_id
                         AND m.owner_id = personal_memory_fts_cjk.owner_id
                        WHERE personal_memory_fts_cjk MATCH ?
                          AND {' AND '.join(filter_clauses)}
                        ORDER BY rank ASC
                        LIMIT ?
                        """,
                        [cjk_match, *filter_params, candidate_cap],
                    ).fetchall()
                    for row in rows:
                        mid = str(row["id"])
                        matched_rows_by_id[mid] = row
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        norm_score = normalize_fts5_bm25_score(raw_rank)
                        entry = fts_candidates.setdefault(
                            mid, {"rank": 0.0, "strength": 0.0, "via": set()}
                        )
                        if norm_score > entry["rank"]:
                            entry["rank"] = norm_score
                        if strength > entry["strength"]:
                            entry["strength"] = strength
                        entry["via"].add("fts_cjk")
                except sqlite3.OperationalError:
                    pass

            if matched_rows_by_id:
                candidate_rows = list(matched_rows_by_id.values())
            else:
                # Filter by owner/status/kind/scope in SQL and stream substring matches
                # before truncating so unrelated rows never crowd out eligible matches.
                lowered_query_scan = cleaned_query.lower()
                cursor = connection.execute(
                    f"""
                    SELECT m.*
                    FROM personal_memory_items AS m
                    WHERE {' AND '.join(filter_clauses)}
                    ORDER BY m.updated_at DESC, m.rowid DESC
                    """,
                    filter_params,
                )
                candidate_rows = []
                for row in cursor:
                    hay = f"{row['title']} {row['content']} {row['evidence_summary']}".lower()
                    if lowered_query_scan not in hay:
                        continue
                    candidate_rows.append(row)
                    if len(candidate_rows) >= candidate_cap:
                        break

        all_query_terms = [*latin_terms, *cjk_terms]
        lowered_query = cleaned_query.lower()
        scored_hits: list[tuple[float, float, str, PersonalMemorySearchHit]] = []
        for row in candidate_rows:
            item = _row_to_personal_memory_item(row)
            haystack = f"{item.title} {item.content} {item.evidence_summary}".lower()
            cand_meta = fts_candidates.get(item.id)
            matched_via: Literal["fts_latin", "fts_cjk", "both", "filter"]
            raw_strength = 0.0
            if cand_meta is None:
                if lowered_query not in haystack:
                    continue
                coverage = 1.0
                bm25_score = 0.5
                matched_via = "filter"
            else:
                if all_query_terms:
                    matched_terms = sum(1 for term in all_query_terms if term in haystack)
                    coverage = matched_terms / len(all_query_terms)
                else:
                    coverage = 0.5
                bm25_score = float(cand_meta["rank"])
                raw_strength = float(cand_meta["strength"])
                via_set: set[str] = cand_meta["via"]
                if "fts_latin" in via_set and "fts_cjk" in via_set:
                    matched_via = "both"
                elif "fts_cjk" in via_set:
                    matched_via = "fts_cjk"
                else:
                    matched_via = "fts_latin"

            scope_bonus = 0.2
            if workspace_id and item.scope == f"project:{workspace_id}":
                scope_bonus = 0.35
            elif item.scope.startswith("domain:"):
                scope_bonus = 0.15
            elif item.scope.startswith("project:"):
                scope_bonus = 0.05

            score = (
                coverage * 0.65
                + bm25_score * 0.35
                + scope_bonus
                + _PROVENANCE_WEIGHT.get(item.provenance, 0.05)
                + (0.15 * item.confidence)
            )
            hit = PersonalMemorySearchHit(
                item=item,
                score=round(score, 8),
                matchedVia=matched_via,
            )
            scored_hits.append((score, raw_strength, item.updated_at, hit))
        scored_hits.sort(key=lambda entry: (entry[0], entry[1], entry[2]), reverse=True)
        return [entry[3] for entry in scored_hits[:normalized_limit]]

    def count_personal_memory_stats(
        self,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
    ) -> dict[str, int]:
        with self._connect() as connection:
            active_row = connection.execute(
                """
                SELECT COUNT(*) AS cnt FROM personal_memory_items
                WHERE owner_id = ? AND status = 'active'
                """,
                (owner_id,),
            ).fetchone()
            session_row = connection.execute(
                "SELECT COUNT(DISTINCT session_id) AS cnt FROM sessions"
            ).fetchone()
            workspace_row = connection.execute(
                "SELECT COUNT(*) AS cnt FROM project_contexts"
            ).fetchone()
            legacy_ws_row = connection.execute(
                "SELECT COUNT(DISTINCT workspace_id) AS cnt FROM structured_memory"
            ).fetchone()
        workspace_count = max(
            int(workspace_row["cnt"] if workspace_row else 0),
            int(legacy_ws_row["cnt"] if legacy_ws_row else 0),
        )
        return {
            "active_memory_count": int(active_row["cnt"] if active_row else 0),
            "session_count": int(session_row["cnt"] if session_row else 0),
            "workspace_count": workspace_count,
        }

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
        for row in structured_rows:
            ws_id = str(row["workspace_id"] or "").strip()
            try:
                state = json.loads(row["payload"])
            except json.JSONDecodeError:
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
