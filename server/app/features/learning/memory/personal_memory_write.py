"""Personal memory writes: remember, confirm and update."""

from __future__ import annotations

from typing import Any

from ....core.event_ledger import (
    EVENT_PERSONAL_MEMORY_CONFIRMED,
    EVENT_PERSONAL_MEMORY_CREATED,
    EVENT_PERSONAL_MEMORY_SUPERSEDED,
    EVENT_PERSONAL_MEMORY_UPDATED,
)
from ....core.models import (
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    utc_now_iso,
)
from .personal_memory_items import PersonalMemoryItems
from .personal_memory_updates import (
    _PROVENANCE_RANK,
    _is_bilingual_near_duplicate,
    _make_memory_id,
    _memory_jaccard,
    _merge_evidence_summary,
    _normalize_memory_text,
    _record_turn_memory_update,
)


class PersonalMemoryWrite(PersonalMemoryItems):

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
                compat_kinds: tuple[PersonalMemoryKind, ...] = (
                    ("preference", "cognitive_habit", "teaching_insight", "coach_correction")
                    if kind in {"preference", "cognitive_habit", "teaching_insight", "coach_correction"}
                    else (kind,)
                )
                query_scopes = (
                    ["global", cleaned_scope]
                    if cleaned_scope != "global"
                    else ["global"]
                )
                existing_items = self.repository.list_personal_memory_items(
                    resolved_owner,
                    kinds=compat_kinds,
                    allowed_scopes=query_scopes,
                    status="active",
                    limit=5000,
                )
                norm_incoming_content = _normalize_memory_text(cleaned_content)
                norm_incoming_title = _normalize_memory_text(cleaned_title)
                incoming_rank = _PROVENANCE_RANK.get(provenance, 1)
                for existing in existing_items:
                    existing_rank = _PROVENANCE_RANK.get(existing.provenance, 1)
                    norm_existing_content = _normalize_memory_text(existing.content)
                    norm_existing_title = _normalize_memory_text(existing.title)
                    exact_match = norm_existing_content == norm_incoming_content
                    similarity = 1.0 if exact_match else _memory_jaccard(cleaned_content, existing.content)
                    same_title = bool(norm_incoming_title and norm_incoming_title == norm_existing_title)
                    same_scope = existing.scope == cleaned_scope
                    distinct_explicit_titles = bool(
                        provenance == "explicit_user"
                        and norm_incoming_title
                        and norm_existing_title
                        and norm_incoming_title != norm_existing_title
                    )
                    negation_markers = (
                        "不喜欢", "不爱", "不要", "不用", "不希望", "不需要", "不能", "不想", "不是", "不再", "避免",
                        "don't", "do not", "doesn't", "does not", "didn't", "did not", "won't", "will not",
                        "can't", "cannot", "never", "not ", "no longer",
                    )
                    incoming_negated = any(m in norm_incoming_content for m in negation_markers)
                    existing_negated = any(m in norm_existing_content for m in negation_markers)
                    polarity_conflict = incoming_negated != existing_negated
                    # Never let a model_inferred guess contradict an explicit/confirmed rule.
                    if (
                        provenance == "model_inferred"
                        and existing_rank >= 2
                        and polarity_conflict
                        and (same_title or similarity >= 0.35)
                    ):
                        return existing
                    containment = (
                        not polarity_conflict
                        and (norm_existing_content in norm_incoming_content or norm_incoming_content in norm_existing_content)
                        and min(len(norm_existing_content), len(norm_incoming_content))
                        >= 0.6 * max(len(norm_existing_content), len(norm_incoming_content), 1)
                    )
                    if same_scope and existing.kind == kind and (
                        exact_match or (
                            not distinct_explicit_titles
                            and not polarity_conflict
                            and (
                                similarity >= 0.65
                                or (same_title and similarity >= 0.40)
                                or containment
                                or _is_bilingual_near_duplicate(cleaned_content, existing.content)
                            )
                        )
                    ):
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
                    # supersedes conflicting model-inferred entries across preference/habit/insight kinds.
                    if (
                        existing.provenance == "model_inferred"
                        and (same_title or (polarity_conflict and similarity >= 0.35))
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

            superseded_text = ""
            if supersede_id:
                prior = self._require_active_item(supersede_id, owner_id=resolved_owner)
                superseded_text = prior.content or prior.title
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
            self._notify_mutated(scope=saved.scope, workspace_id=source_workspace_id, deleted_text=superseded_text)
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
                    "provenance": (
                        provenance
                        if (
                            provenance is not None
                            and _PROVENANCE_RANK.get(provenance, 1)
                            >= _PROVENANCE_RANK.get(current.provenance, 1)
                        )
                        else current.provenance
                    ),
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
            self._notify_mutated(scope=saved.scope, workspace_id=workspace_id or saved.source_workspace_id)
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
            self._notify_mutated(scope=saved.scope, workspace_id=workspace_id or saved.source_workspace_id)
            _record_turn_memory_update(saved, "updated")
            return saved
