"""Dependency skill map & training event projection coordinator."""

from __future__ import annotations

import logging
import re
import sqlite3
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ..core.event_ledger import EVENT_EVALUATION_FEEDBACK_RECORDED
from ..core.models import (
    DependencyMasterySnapshot,
    DependencySkillItemSnapshot,
    DependencySkillMapSnapshot,
    TrainingCardCandidateSnapshot,
)
from .models import utc_now
from .snapshot_derivation import _localized_memory_text, _workspace_language
from .structured_memory_service import StructuredMemoryService

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from .service import MemoryService


class DependencySkillsCoordinator:
    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    @staticmethod
    def _normalize_dependency_key(value: str) -> str:
        lowered = value.strip().lower()
        aliases = {
            "react.js": "react",
            "reactjs": "react",
            "fast api": "fastapi",
            "python decorators": "python-decorators",
            "css flexbox": "css-flexbox",
            "depends": "fastapi",
            "fastapi depends": "fastapi",
        }
        if lowered in aliases:
            return aliases[lowered]
        normalized = re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")
        return normalized


    def _dependency_mastery_snapshots(
        self,
        structured: StructuredMemoryService,
    ) -> list[DependencyMasterySnapshot]:
        snapshots: list[DependencyMasterySnapshot] = []
        for key, payload in structured._dependency_mastery.items():
            snapshot_payload = dict(payload)
            snapshot_payload["dependency_key"] = str(snapshot_payload.get("dependency_key") or key)
            snapshot_payload["dependency_name"] = str(snapshot_payload.get("dependency_name") or key)
            snapshot_payload["mastery_stage"] = str(snapshot_payload.get("mastery_stage") or "understood")
            progress = snapshot_payload.get("mastery_stage_progress")
            snapshot_payload["mastery_stage_progress"] = (
                [str(item) for item in progress if str(item).strip()]
                if isinstance(progress, list)
                else ["understood"]
            )
            snapshot_payload["apis"] = [str(item) for item in snapshot_payload.get("apis", []) or [] if str(item).strip()]
            snapshot_payload["use_cases"] = [
                str(item) for item in snapshot_payload.get("use_cases", []) or [] if str(item).strip()
            ]
            snapshot_payload["scenarios"] = [
                str(item) for item in snapshot_payload.get("scenarios", []) or [] if str(item).strip()
            ]
            snapshot_payload["weakest_points"] = [
                str(item) for item in snapshot_payload.get("weakest_points", []) or [] if str(item).strip()
            ]
            snapshot_payload["evidence"] = [
                str(item) for item in snapshot_payload.get("evidence", []) or [] if str(item).strip()
            ]
            for field in (
                "latest_transfer_blocked_reason",
                "latest_transfer_evidence_id",
                "latest_transfer_evidence_summary",
                "latest_transfer_source_workspace_id",
                "latest_transfer_target_workspace_id",
                "latest_transfer_source_context",
                "latest_transfer_target_context",
            ):
                snapshot_payload[field] = str(snapshot_payload.get(field) or "")
            snapshot_payload["updated_at"] = str(snapshot_payload.get("updated_at") or utc_now().isoformat())
            snapshots.append(DependencyMasterySnapshot.model_validate(snapshot_payload))
        return sorted(snapshots, key=lambda item: item.updated_at, reverse=True)


    @staticmethod
    def _ensure_stage_progress(progress: list[str] | None, stage: str) -> list[str]:
        ordered = ["understood", "recalled", "practiced", "applied", "transferable"]
        normalized = [item for item in (progress or []) if item in ordered]
        if not normalized:
            normalized = ["understood"]
        if stage in ordered:
            for candidate in ordered:
                if candidate == stage:
                    if candidate not in normalized:
                        normalized.append(candidate)
                    break
                if candidate not in normalized and ordered.index(candidate) < ordered.index(stage):
                    normalized.append(candidate)
            if stage not in normalized:
                normalized.append(stage)
        seen: set[str] = set()
        result: list[str] = []
        for item in ordered:
            if item in normalized and item not in seen:
                seen.add(item)
                result.append(item)
        return result


    @staticmethod
    def _preserve_highest_mastery_stage(current: str, requested: str) -> str:
        ordered = ["understood", "recalled", "practiced", "applied", "transferable"]
        current_index = ordered.index(current) if current in ordered else 0
        requested_index = ordered.index(requested) if requested in ordered else current_index
        return ordered[max(current_index, requested_index)]


    def _record_training_event(
        self,
        structured: StructuredMemoryService,
        *,
        event_type: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        entry = {
            "event_id": f"evt-{uuid4().hex[:10]}",
            "event_type": event_type,
            "created_at": utc_now().isoformat(),
            **payload,
        }
        structured._training_event_ledger.append(entry)
        structured._training_event_ledger = structured._training_event_ledger[-80:]
        return entry


    def _record_persisted_card_activity(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        event_type: str,
        event_key: str,
        result: str = "",
        *,
        transaction: sqlite3.Connection | None = None,
    ) -> None:
        if self._memory._event_ledger is None:
            return
        binding = card.plan_binding
        try:
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                event_type,
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                scope="training",
                actor="system" if event_type == EVENT_EVALUATION_FEEDBACK_RECORDED else "learner",
                idempotency_key=f"{event_type}:{card.card_id}:{event_key}",
                payload_ref={
                    "card_id": card.card_id,
                    "title": card.title,
                    "status": card.status,
                    "result": result,
                    "plan_id": binding.plan_id if binding else "",
                    "stage_id": binding.stage_id if binding else "",
                    "resource_id": card.resource_id,
                    "resource_version_id": card.resource_version_id,
                    "resource_content_hash": card.resource_content_hash,
                },
                transaction=transaction,
            )
        except Exception:
            if transaction is not None:
                raise
            logger.exception("Could not record persisted training activity in the event ledger")


    def _build_dependency_skill_map(
        self,
        structured: StructuredMemoryService,
        dependency: DependencyMasterySnapshot,
        *,
        previous: DependencySkillMapSnapshot | None = None,
        action: str = "derived",
        note: str = "",
    ) -> DependencySkillMapSnapshot:
        language = _workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return _localized_memory_text(en, zh, language)

        items: list[DependencySkillItemSnapshot] = []
        apis = dependency.apis or []
        scenarios = dependency.scenarios or []
        weakest_text = " ".join(dependency.weakest_points).lower()
        evidence_text = " ".join(dependency.evidence).lower()

        for api in apis:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-api-{api.lower()}",
                    label=t(f"API: {api}", f"API：{api}"),
                    layer="api",
                    related_api=api,
                    scenario=scenarios[0] if scenarios else "",
                    knowledge_type="engineering_concept",
                    question_style="short_answer",
                    verification_method=t(
                        f"Explain when {api} belongs before using it.",
                        f"先说明 {api} 什么时候该出现，再决定要不要用它。",
                    ),
                    hint_ladder=[
                        t(
                            f"Name what problem {api} solves.",
                            f"先说 {api} 解决了什么问题。",
                        ),
                        t(
                            "State the narrowest real scenario where it belongs.",
                            "再说它最小、最真实的适用场景。",
                        ),
                    ],
                    priority=0.82,
                )
            )
        if scenarios:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-scenario",
                    label=t("Minimum scenario", "最小场景"),
                    layer="scenario",
                    related_api=apis[0] if apis else "",
                    scenario=scenarios[0],
                    knowledge_type="scenario_judgment",
                    question_style="scenario_answer",
                    verification_method=t("Build one minimum scenario before widening scope.", "先做一个最小场景，再扩大范围。"),
                    hint_ladder=[
                        t("Keep exactly one boundary alive.", "只保留一个边界。"),
                        t("Verify one route or function before adding another branch.", "先验证一个 route 或 function，再加别的分支。"),
                    ],
                    priority=0.9,
                )
            )
        if apis:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-parameter",
                    label=t(f"Parameter semantics: {apis[0]}", f"参数语义：{apis[0]}"),
                    layer="parameter",
                    related_api=apis[0],
                    scenario=scenarios[0] if scenarios else "",
                    knowledge_type="parameter_semantics",
                    question_style="parameter_check",
                    verification_method=t(
                        f"Explain what gets passed into {apis[0]} and why.",
                        f"说明传入 {apis[0]} 的是什么，以及为什么要这么传。",
                    ),
                    hint_ladder=[
                        t("Describe the input boundary first.", "先说明输入边界。"),
                        t("Then explain what the dependency call contributes.", "再说明这次 dependency 调用贡献了什么。"),
                    ],
                    priority=0.95 if "parameter" in weakest_text else 0.72,
                )
            )
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-return-value",
                    label=t(f"Return value semantics: {apis[0]}", f"返回值语义：{apis[0]}"),
                    layer="return_value",
                    related_api=apis[0],
                    scenario=scenarios[0] if scenarios else "",
                    knowledge_type="return_value_semantics",
                    question_style="return_value_check",
                    verification_method=t(
                        f"State what {apis[0]} returns into the caller boundary.",
                        f"说清楚 {apis[0]} 返回给调用方边界的是什么。",
                    ),
                    hint_ladder=[
                        t("Name the output first.", "先说输出。"),
                        t("Then connect it back to the surrounding code path.", "再把它接回周围的 code path。"),
                    ],
                    priority=0.94 if "return" in weakest_text else 0.7,
                )
            )
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-misuse",
                    label=t(f"Misuse check: {apis[0]}", f"误用检查：{apis[0]}"),
                    layer="misuse",
                    related_api=apis[0],
                    scenario=scenarios[0] if scenarios else "",
                    knowledge_type="misuse_correction",
                    question_style="misuse_correction",
                    verification_method=t(
                        f"Name the smallest misuse risk around {apis[0]} before coding.",
                        f"先说出围绕 {apis[0]} 最小的误用风险，再开始写代码。",
                    ),
                    hint_ladder=[
                        t("Say what would be widened too early.", "先说什么会被过早扩大。"),
                        t("Then say the guardrail that keeps the slice minimal.", "再说哪条 guardrail 能把切片保持最小。"),
                    ],
                    priority=0.92 if ("misuse" in weakest_text or "confuses" in weakest_text) else 0.68,
                )
            )
        items.append(
            DependencySkillItemSnapshot(
                key=f"{dependency.dependency_key}-concept",
                label=t("Dependency selection", "依赖选择"),
                layer="concept",
                related_api=apis[0] if apis else "",
                scenario=scenarios[0] if scenarios else "",
                knowledge_type="dependency_selection",
                question_style="short_answer",
                verification_method=t(
                    "Explain why this dependency belongs instead of a generic alternative.",
                    "说明为什么这里该用这个 dependency，而不是一个泛化替代。",
                ),
                hint_ladder=[
                    t("State the concrete pressure first.", "先说具体压力点。"),
                    t("Then justify the dependency boundary.", "再说明这个 dependency 边界为什么成立。"),
                ],
                priority=0.66,
            )
        )
        items.append(
            DependencySkillItemSnapshot(
                key=f"{dependency.dependency_key}-verification",
                label=t("Verification method", "验证方法"),
                layer="verification",
                related_api=apis[0] if apis else "",
                scenario=scenarios[0] if scenarios else "",
                knowledge_type="verification_method",
                question_style="short_answer",
                verification_method=t(
                    "Name the smallest proof that the dependency behavior is correct.",
                    "说出能证明这个 dependency 行为正确的最小证据。",
                ),
                hint_ladder=[
                    t("Start with one observable result.", "先从一个可观察结果开始。"),
                    t("Keep the proof tied to the boundary you changed.", "让证明紧扣你改动的那个边界。"),
                ],
                priority=0.64 if evidence_text else 0.58,
            )
        )
        items.append(
            DependencySkillItemSnapshot(
                key=f"{dependency.dependency_key}-transfer",
                label=t("Cross-context transfer", "跨场景迁移"),
                layer="transfer",
                related_api=apis[0] if apis else "",
                scenario="cross_project_transfer",
                knowledge_type="cross_context_transfer",
                question_style="scenario_answer",
                verification_method=t(
                    "Describe how you would prove the same judgment in another project slice.",
                    "说明你会怎样在另一个 project slice 里证明同样的判断。",
                ),
                hint_ladder=[
                    t("Keep the pattern the same.", "保持模式不变。"),
                    t("Change only the project context and restate the proof.", "只换 project context，再重述一次证明。"),
                ],
                priority=0.62,
            )
        )
        top_review_items = sorted(items, key=lambda item: item.priority, reverse=True)[:4]
        covered_layers = sorted({item.layer for item in items if item.layer})
        priority_summary = (
            t(
                f"Review {top_review_items[0].label} before widening scope.",
                f"先复习 {top_review_items[0].label} 再扩大范围。",
            )
            if top_review_items
            else t("Review the smallest missing dependency skill first.", "先复习最小的缺失 dependency skill。")
        )
        return DependencySkillMapSnapshot(
            dependency_key=dependency.dependency_key,
            dependency_name=dependency.dependency_name,
            version=(
                previous.version + 1
                if previous and action != "derived"
                else previous.version
                if previous
                else 1
            ),
            covered_layers=covered_layers,
            items=items,
            top_review_items=top_review_items,
            priority_summary=priority_summary,
            project_first_cut=scenarios[0]
            if scenarios
            else t(
                f"Build one minimum {dependency.dependency_name or dependency.dependency_key} slice first.",
                f"先做一个最小的 {dependency.dependency_name or dependency.dependency_key} 切片。",
            ),
            suggested_scenario_lab=scenarios[:2]
            or [t(f"Build one minimal {dependency.dependency_name or dependency.dependency_key} scenario.", f"先做一个最小的 {dependency.dependency_name or dependency.dependency_key} 场景。")],
            last_action=action or "derived",
            last_action_note=note,
            updated_at=utc_now().isoformat(),
        )


    def _sync_dependency_training_views(self, structured: StructuredMemoryService) -> None:
        synced: dict[str, DependencySkillMapSnapshot] = {}
        for dependency in self._dependency_mastery_snapshots(structured):
            previous = structured._dependency_skill_maps.get(dependency.dependency_key)
            if previous and previous.last_action != "derived":
                synced[dependency.dependency_key] = previous
                continue
            synced[dependency.dependency_key] = self._build_dependency_skill_map(
                structured,
                dependency,
                previous=previous,
            )
        structured._dependency_skill_maps = synced
        if structured._dependency_mastery:
            dependency_keys = set(structured._dependency_skill_maps.keys())
            flash_deck_keys = {
                str(item.dependency_key or "").strip().lower()
                for item in (structured._flash_deck.cards if structured._flash_deck else [])
                if str(item.dependency_key or "").strip()
            }
            theory_drill_keys = {
                str(item or "").strip().lower()
                for item in (structured._theory_drill.dependency_keys if structured._theory_drill else [])
                if str(item or "").strip()
            }
            if structured._flash_deck is None or (flash_deck_keys and flash_deck_keys != dependency_keys):
                structured._flash_deck = self._memory._cards._build_flash_deck_snapshot(structured)
            if structured._theory_drill is None or (theory_drill_keys and theory_drill_keys != dependency_keys):
                structured._theory_drill = self._memory._cards._build_theory_drill_snapshot(structured)

