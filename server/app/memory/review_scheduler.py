from __future__ import annotations

import re
from collections import Counter
from datetime import datetime, timedelta
from enum import Enum

from ..core.models import LearningPlan, ReviewQueueAction, ReviewQueueItem
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    live_coach_stage_label,
    select_plan_runtime_for_scope,
)
from .models import MasteryRecord, WeaknessRecord, utc_now
from .models import MemorySnapshot as LaneMemorySnapshot
from .proactive_review import (
    curate_review_items,
    derive_review_budget,
    normalize_review_concept_key,
)
from .review_item_builder import (
    ReviewItemBuilderMixin,
    ReviewQueueSeverity,
    _contains_chinese,
    _localized_text,
    _prefers_chinese,
    _prefers_explicit_non_chinese_locale,
)


def visible_review_queue_items(
    items: list[ReviewQueueItem],
    actions: list[ReviewQueueAction],
    weaknesses: dict[str, WeaknessRecord],
    *,
    now: datetime,
) -> list[ReviewQueueItem]:
    """Honor durable queue decisions without hiding a later observed failure."""
    latest = {action.concept.strip(): action for action in actions}
    deferred: set[str] = set()
    for concept, action in latest.items():
        if action.action not in {"snooze", "skip", "done"} or not action.next_review_at:
            continue
        try:
            deadline = datetime.fromisoformat(action.next_review_at)
            recorded_at = datetime.fromisoformat(action.created_at)
        except ValueError:
            # Legacy records with an invalid timestamp remain visible for recovery.
            continue
        if deadline.tzinfo is None or recorded_at.tzinfo is None:
            continue
        weakness = weaknesses.get(concept)
        if weakness and weakness.updated_at.tzinfo and weakness.updated_at > recorded_at:
            continue
        if deadline > now:
            deferred.add(concept)
    return [item for item in items if item.concept.strip() not in deferred]


class ReviewRating(Enum):
    AGAIN = 1
    HARD = 2
    GOOD = 3
    EASY = 4


class ReviewScheduler(ReviewItemBuilderMixin):
    _surface_rank = {"due": 0, "ahead": 1, "digest": 2}
    _severity_rank = {"high": 0, "medium": 1, "low": 2}
    _source_rank = {"reflection": 0, "weakness": 1, "mastery": 2, "plan": 3}

    def process_mastery_review(
        self,
        mastery: MasteryRecord,
        rating: ReviewRating | str,
    ) -> MasteryRecord:
        from ..training.fsrs_scheduler import FSRSTrainerCardScheduler, TrainingRating

        normalized_rating = self._normalize_rating(rating)
        now = utc_now()
        scheduler = FSRSTrainerCardScheduler(deck_id=f"memory:{mastery.concept}")
        card_id = f"concept:{mastery.concept}"
        state = scheduler.create_card(card_id, mastery.concept)
        state.stability = mastery.fsrs_stability
        state.difficulty = mastery.fsrs_difficulty or scheduler.DEFAULT_EASE_FACTOR
        state.state = mastery.fsrs_state or "new"
        state.step = max(0, int(mastery.fsrs_step or 0))
        state.reps = mastery.fsrs_reps
        state.lapses = mastery.fsrs_lapses
        state.interval = max(0, int(mastery.fsrs_interval or 0))
        state.due = mastery.fsrs_due or mastery.next_review_at or now
        state.next_due_at = state.due
        # Records written before fsrs_last_review_at existed still have the
        # write time of their last FSRS review; using it is exact enough to
        # resume, while a non-FSRS record has no review evidence and stays new.
        state.last_reviewed_at = (
            mastery.fsrs_last_review_at
            or (mastery.updated_at if mastery.review_source == "fsrs" else None)
        )
        result = scheduler.process_review(
            card_id,
            getattr(TrainingRating, normalized_rating.name),
        )
        # A recall rating schedules memory. It does not award capability:
        # score/confidence stay with the evidence projection so one flash
        # answer cannot silently raise the learner's mastery number.
        return MasteryRecord(
            concept=mastery.concept,
            score=mastery.score,
            confidence=mastery.confidence,
            state=result.new_state,
            retrievability=result.retrievability,
            due_date=result.next_due,
            updated_at=now,
            next_review_at=result.next_due,
            review_source="fsrs",
            fsrs_stability=result.new_stability,
            fsrs_difficulty=result.new_difficulty,
            fsrs_reps=result.reps,
            fsrs_lapses=result.lapses,
            fsrs_state=result.new_state,
            fsrs_step=result.step,
            fsrs_last_review_at=result.last_reviewed_at,
            fsrs_due=result.next_due,
            fsrs_interval=result.new_interval,
        )

    def derive_due_reviews(
        self,
        *,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        now = utc_now()
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        review_cadence = str(workspace.get("review_cadence") or "").strip() or "steady"
        reminder_mode = str(workspace.get("review_reminder_mode") or "").strip() or "due"
        horizon_days = self._review_horizon_days(review_cadence, reminder_mode)
        language_context = self._language_context(
            lane_snapshot,
            self._workspace_value(lane_snapshot, "summary"),
            self._workspace_value(lane_snapshot, "focus_area"),
        )
        mastery_map = {item.concept.strip(): item.score for item in lane_snapshot.mastery if item.concept.strip()}
        active_thread = workspace.get("active_thread")
        if not isinstance(active_thread, dict):
            active_thread = {}
        active_thread_scenario = str(active_thread.get("scenario") or "").strip()
        active_thread_focus = str(active_thread.get("focus_area") or "").strip()
        active_thread_next_step = str(active_thread.get("next_step") or "").strip()
        active_thread_blocker = str(active_thread.get("blocker") or "").strip()
        active_thread_verified = str(active_thread.get("verified_result") or "").strip()
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area")
        latest_next_step = self._workspace_value(lane_snapshot, "next_step")
        latest_review_note = str(workspace.get("latest_coach_review_note") or "").strip()
        latest_scenario = self._workspace_value(lane_snapshot, "scenario")
        latest_progress = lane_snapshot.progress[0] if lane_snapshot.progress else None
        active_stage = self._active_stage(plan)
        delay_live_thread_reviews = self._should_delay_live_thread_reviews(
            lane_snapshot=lane_snapshot,
            latest_scenario=latest_scenario,
            latest_review_note=latest_review_note,
            active_thread_focus=active_thread_focus,
            active_thread_next_step=active_thread_next_step,
            active_thread_blocker=active_thread_blocker,
            active_thread_verified=active_thread_verified,
        )

        due_items: list[ReviewQueueItem] = []

        for weakness in weakness_records:
            if weakness.next_review_at and not self._within_horizon(
                weakness.next_review_at,
                now=now,
                horizon_days=horizon_days + (1 if weakness.severity >= 3 else 0),
            ):
                continue
            focus_area = self._choose_focus_area(
                active_thread_focus,
                latest_focus_area,
                weakness.concept,
            )
            linked_context = self._join_context(
                weakness.last_seen_context,
                weakness.latest_example,
                active_thread_next_step,
                latest_next_step,
                latest_review_note,
            )
            task_hint = self._weakness_task_hint(
                weakness=weakness,
                focus_area=focus_area,
                linked_context=linked_context,
                language_context=language_context or weakness.reason or focus_area,
            )
            interval_days = self._interval_days(
                due_at=weakness.next_review_at,
                fallback=self._weakness_interval_days(weakness.severity, weakness.recurrence_count),
                now=now,
            )
            due_items.append(
                self._make_item(
                    concept=weakness.concept,
                    reason=weakness.reason,
                    due_at=weakness.next_review_at,
                    source="weakness",
                    severity=self._severity_label(weakness.severity),
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=task_hint,
                    focus_area=focus_area,
                    linked_context=linked_context,
                    interval_days=interval_days,
                    mastery_score=mastery_map.get(weakness.concept.strip()),
                    force_surface_mode="due" if active_thread_focus and focus_area == active_thread_focus else None,
                )
            )

        for mastery in lane_snapshot.mastery:
            # Only FSRS owns due dates. Heuristic mastery has no recall
            # evidence and must not be presented as a scheduled review.
            if mastery.review_source != "fsrs" or mastery.next_review_at is None:
                continue
            if mastery.next_review_at and not self._within_horizon(
                mastery.next_review_at,
                now=now,
                horizon_days=horizon_days + (2 if mastery.score < 0.4 else 0),
            ):
                continue
            if mastery.next_review_at is None and mastery.score >= 0.6:
                continue
            focus_area = self._choose_focus_area(
                active_thread_focus,
                latest_focus_area,
                mastery.concept,
            )
            if delay_live_thread_reviews and self._matches_live_thread_focus(
                concept=mastery.concept,
                focus_area=focus_area,
                active_thread_focus=active_thread_focus,
                latest_focus_area=latest_focus_area,
            ):
                continue
            linked_context = self._language_safe_context(
                self._join_context(
                    active_thread_next_step,
                    latest_next_step,
                    active_thread_verified,
                    active_thread_blocker,
                ),
                language_context,
            )
            task_hint = self._mastery_task_hint(
                mastery=mastery,
                focus_area=focus_area,
                linked_context=linked_context,
                language_context=language_context or mastery.concept,
            )
            interval_days = self._interval_days(
                due_at=mastery.next_review_at,
                fallback=self._mastery_interval_days(mastery.score),
                now=now,
            )
            due_items.append(
                self._make_item(
                    concept=mastery.concept,
                    reason=_localized_text(
                        "Revisit this concept through one small implementation move, not only explanation.",
                        "把这个概念放回一小段真实实现里再过一遍，不要只停留在解释层面。",
                        language_context or mastery.concept,
                    ),
                    due_at=mastery.next_review_at,
                    source="mastery",
                    severity="high" if mastery.score < 0.35 else "medium" if mastery.score < 0.55 else "low",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=task_hint,
                    focus_area=focus_area,
                    linked_context=linked_context,
                    interval_days=interval_days,
                    mastery_score=mastery.score,
                    evidence_basis="fsrs_recall",
                )
            )

        raw_card_fsrs = workspace.get("latest_training_fsrs_states") or workspace.get(
            "latestTrainingFsrsStates"
        )
        if isinstance(raw_card_fsrs, dict):
            for card_id, payload in raw_card_fsrs.items():
                if not isinstance(payload, dict):
                    continue
                due_raw = (
                    payload.get("next_due_at")
                    or payload.get("next_due")
                    or payload.get("nextDueAt")
                    or payload.get("due")
                )
                due_dt = self._parse_iso_datetime(due_raw)
                if due_dt is None or not self._within_horizon(
                    due_dt,
                    now=now,
                    horizon_days=horizon_days,
                ):
                    continue
                concept = str(
                    payload.get("concept_id")
                    or payload.get("concept")
                    or payload.get("focus_area")
                    or card_id
                ).strip()
                if not concept:
                    continue
                focus_area = self._choose_focus_area(
                    active_thread_focus,
                    latest_focus_area,
                    str(payload.get("focus_area") or concept).strip(),
                )
                interval_days = self._interval_days(due_at=due_dt, fallback=1, now=now)
                due_items.append(
                    self._make_item(
                        concept=concept,
                        reason=_localized_text(
                            "Due for independent FSRS recall from your previous practice.",
                            "根据间隔记忆调度，该概念已到独立回顾窗口。",
                            language_context or concept,
                        ),
                        due_at=due_dt,
                        source="mastery",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=_localized_text(
                            f"Recall and solve '{concept}' independently without checking earlier notes.",
                            f"不看先前的答案或笔记，独立把「{concept}」再做/讲一遍。",
                            language_context or concept,
                        ),
                        focus_area=focus_area,
                        linked_context=str(card_id or ""),
                        interval_days=interval_days,
                        mastery_score=mastery_map.get(concept),
                        evidence_basis="fsrs_recall",
                    )
                )

        raw_pending_concepts = workspace.get("pending_verification_concepts")
        if isinstance(raw_pending_concepts, dict):
            for entry in raw_pending_concepts.values():
                if not isinstance(entry, dict) or entry.get("independent_verified") is True:
                    continue
                concept = str(entry.get("concept") or "").strip()
                if not concept:
                    continue
                due_dt = self._parse_iso_datetime(entry.get("next_review_at"))
                if due_dt is not None and not self._within_horizon(
                    due_dt,
                    now=now,
                    horizon_days=horizon_days,
                ):
                    continue
                interval_days = self._interval_days(due_at=due_dt, fallback=1, now=now)
                due_items.append(
                    self._make_item(
                        concept=concept,
                        reason=_localized_text(
                            "Explained or demonstrated earlier in chat — verify you can solve it independently.",
                            "之前在对话中演示/讲解过，需要一次不看答案的独立验证。",
                            language_context or concept,
                        ),
                        due_at=due_dt or (now + timedelta(hours=12)),
                        source="mastery",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=str(entry.get("task_hint") or "").strip()
                        or _localized_text(
                            f"Explain or solve '{concept}' from memory without notes.",
                            f"不看答案，用自己的话讲清或独立复现「{concept}」。",
                            language_context or concept,
                        ),
                        focus_area=concept,
                        linked_context=str(entry.get("domain_kind") or "general_study"),
                        interval_days=interval_days,
                        mastery_score=mastery_map.get(concept, 0.0),
                        evidence_basis="fsrs_recall",
                    )
                )

        latest_reflection = lane_snapshot.reflections[-1] if lane_snapshot.reflections else None
        if latest_reflection and not delay_live_thread_reviews:
            due_items.append(
                self._reflection_item(
                    reflection=latest_reflection,
                    fallback_focus_area=latest_focus_area or active_thread_focus or "recent-reflection",
                    linked_context=self._join_context(
                        latest_next_step,
                        active_thread_next_step,
                        latest_review_note,
                    ),
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    language_context=language_context or latest_reflection.summary,
                    due_at=latest_reflection.created_at + timedelta(days=2),
                    severity="low",
                )
            )

        if not delay_live_thread_reviews and active_thread_focus and active_thread_next_step:
            active_thread_step = self._language_safe_dynamic_value(
                active_thread_next_step,
                language_context,
                fallback_english="the current next step",
                fallback_chinese="当前这一步",
            )
            due_items.append(
                self._make_item(
                    concept=active_thread_focus,
                    reason=_localized_text(
                        f"Stay on the live coaching thread and verify this next move before widening scope: {active_thread_step}",
                        f"先沿着当前这条训练主线把这一步验证掉，再考虑扩范围：{active_thread_step}",
                        language_context or active_thread_next_step or active_thread_focus,
                    ),
                    due_at=now + timedelta(hours=12),
                    source="reflection",
                    severity="high" if active_thread_blocker else "medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=active_thread_scenario or latest_scenario,
                        focus_area=active_thread_focus,
                        step=active_thread_step,
                        language_context=language_context or active_thread_next_step,
                    ),
                    focus_area=active_thread_focus,
                    linked_context=self._language_safe_context(
                        self._join_context(
                            active_thread_next_step,
                            active_thread_blocker,
                            active_thread_verified,
                        ),
                        language_context,
                    ),
                    interval_days=1,
                    mastery_score=mastery_map.get(active_thread_focus),
                    force_surface_mode="due",
                )
            )
        elif not delay_live_thread_reviews and latest_focus_area and latest_next_step:
            latest_step = self._language_safe_dynamic_value(
                latest_next_step,
                language_context,
                fallback_english="the latest coach move",
                fallback_chinese="最近这一步",
            )
            due_items.append(
                self._make_item(
                    concept=latest_focus_area,
                    reason=_localized_text(
                        f"Re-check the latest coaching move by finishing or verifying: {latest_step}",
                        f"回到上一轮教练已经压好的这一步，先做完或验证它：{latest_step}",
                        language_context or latest_next_step or latest_focus_area,
                    ),
                    due_at=now + timedelta(days=1),
                    source="reflection",
                    severity="high" if latest_review_note else "medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=latest_scenario,
                        focus_area=latest_focus_area,
                        step=latest_step,
                        language_context=language_context or latest_next_step,
                    ),
                    focus_area=latest_focus_area,
                    linked_context=self._language_safe_context(
                        self._join_context(latest_next_step, latest_review_note),
                        language_context,
                    ),
                    interval_days=1,
                    mastery_score=mastery_map.get(latest_focus_area),
                )
            )
        elif not delay_live_thread_reviews and latest_scenario and latest_next_step:
            scenario_step = self._language_safe_dynamic_value(
                latest_next_step,
                language_context,
                fallback_english="the current thread step",
                fallback_chinese="当前这一步",
            )
            due_items.append(
                self._make_item(
                    concept=latest_scenario.replace("_", "-"),
                    reason=_localized_text(
                        f"Return to the latest coach turn and verify this next move: {scenario_step}",
                        f"回到最近这一轮教练主线，先把这一步验证掉：{scenario_step}",
                        language_context or latest_next_step or latest_scenario,
                    ),
                    due_at=now + timedelta(days=1),
                    source="reflection",
                    severity="medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=latest_scenario,
                        focus_area=latest_scenario.replace("_", " "),
                        step=scenario_step,
                        language_context=language_context or latest_next_step,
                    ),
                    focus_area=latest_scenario.replace("_", " "),
                    linked_context=latest_next_step,
                    interval_days=1,
                )
            )
        elif not delay_live_thread_reviews and latest_progress and latest_progress.next_step:
            due_items.append(
                self._progress_item(
                    progress=latest_progress,
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    language_context=language_context or latest_progress.next_step,
                    due_at=now + timedelta(days=1),
                    mastery_score=mastery_map.get((latest_progress.focus_area or latest_progress.lane).strip()),
                )
            )

        if active_stage and not any(item.source == "plan" for item in due_items):
            recovered_runtime = select_plan_runtime_for_scope(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                str(workspace.get("workspace_id") or "").strip(),
            )
            stage_label = live_coach_stage_label(
                plan=plan,
                runtime=recovered_runtime,
                existing=recovered_runtime,
                stage_title=active_stage.title,
            )
            if stage_label:
                due_items.append(
                    self._make_item(
                        concept=stage_label,
                        reason=_localized_text(
                            "After the next thin implementation slice lands, restate why this stage boundary still holds.",
                            "等下一个小切片落地后，回头确认一下这个阶段边界为什么还成立。",
                            language_context or stage_label,
                        ),
                        due_at=now + timedelta(days=2),
                        source="plan",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=_localized_text(
                            f"After the patch lands, explain how it still fits inside '{stage_label}'.",
                            f"补丁落地后，再说明它为什么仍然属于「{stage_label}」这一阶段。",
                            language_context or stage_label,
                        ),
                        focus_area=stage_label,
                        linked_context=getattr(active_stage, "goal", "") or "",
                        interval_days=2,
                    )
                )

        ranked = self._dedupe_items(due_items, active_thread_focus)
        # Finalize the existing four-item head first so a plan checkpoint can
        # take its reserved slot; the intervention budget then decides how much
        # of that head may be surfaced this turn.
        finalized = self._finalize_items(
            ranked,
            reminder_mode=reminder_mode,
            active_thread_focus=active_thread_focus,
        )
        budget = derive_review_budget(
            workspace,
            due_count=len(ranked),
            now=now,
        )
        return curate_review_items(finalized, budget)

    def derive_review_rhythm(
        self,
        *,
        due_reviews: list[ReviewQueueItem],
        lane_snapshot: LaneMemorySnapshot,
    ) -> str:
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        language_context = self._language_context(
            lane_snapshot,
            self._workspace_value(lane_snapshot, "summary"),
            self._workspace_value(lane_snapshot, "focus_area"),
        )
        review_cadence = str(workspace.get("review_cadence") or "").strip() or "steady"
        reminder_mode = str(workspace.get("review_reminder_mode") or "").strip() or "due"

        if not due_reviews:
            base = _localized_text(
                "Review rhythm: finish one visible move, verify it, then decide whether to expand or revisit.",
                "复习节奏：先完成一个看得见的小动作并验证它，再决定是继续展开还是回看。",
                language_context,
            )
            if review_cadence == "light":
                return _localized_text(
                    f"{base} Keep reminders quiet unless the thread starts drifting.",
                    f"{base} 提醒会更克制，除非这条主线开始跑偏。",
                    language_context,
                )
            if review_cadence == "active":
                return _localized_text(
                    f"{base} Check back quickly after the slice lands so momentum does not decay.",
                    f"{base} 这一步完成后尽快回看一次，别让节奏散掉。",
                    language_context,
                )
            return base

        counts = Counter(item.surface_mode for item in due_reviews)
        lead = due_reviews[0]
        lead_domain = self._review_domain(
            lead.focus_area,
            lead.linked_context,
            lead.reason,
            lead.task_hint,
            self._workspace_value(lane_snapshot, "scenario"),
        )
        lead_move_label = self._review_move_label(lead_domain, language_context)
        lead_target = self._language_safe_dynamic_value(
            lead.focus_area or lead.concept,
            language_context,
            fallback_english="the current focus",
            fallback_chinese="当前重点",
        )
        canonical_lead_target = self._canonical_domain_focus(lead_domain, language_context)
        if canonical_lead_target:
            lead_target = canonical_lead_target
        lead_hint = self._sanitize_context_for_language(lead.task_hint or lead.reason, language_context) or _localized_text(
            "the next smallest verifiable code move",
            "下一步最小且可验证的代码动作",
            language_context,
        )

        if counts.get("due", 0):
            base = _localized_text(
                f"Review rhythm: {counts['due']} review checkpoint(s) are due now. Start with '{lead_target}' by doing this {lead_move_label}: {lead_hint}",
                f"复习节奏：当前有 {counts['due']} 个点已经该回看了。先围绕「{lead_target}」做这一步{lead_move_label}：{lead_hint}",
                language_context or lead_target or lead_hint,
            )
        elif counts.get("ahead", 0):
            base = _localized_text(
                f"Review rhythm: nothing is late yet, but {counts['ahead']} checkpoint(s) should surface before you switch lanes. The closest one is '{lead_target}'; keep the next move as: {lead_hint}",
                f"复习节奏：虽然还没有真正逾期，但有 {counts['ahead']} 个点应该在你切线前先浮出来。离你最近的是「{lead_target}」；下一步先守住：{lead_hint}",
                language_context or lead_target or lead_hint,
            )
        else:
            base = _localized_text(
                f"Review rhythm: the next revisit can stay bundled for now. Keep '{lead_target}' in the next digest around this move: {lead_hint}",
                f"复习节奏：下一轮回看目前可以先合并处理。把「{lead_target}」放进下一次 digest，一起围绕这一步回看：{lead_hint}",
                language_context or lead_target or lead_hint,
            )

        if counts.get("digest", 0):
            base += _localized_text(
                f" {counts['digest']} lower-pressure review point(s) are bundled behind it so the main thread stays readable.",
                f" 另外还有 {counts['digest']} 个低压力回看点已经被收进后面的 digest，不会抢走主线。",
                language_context,
            )

        if reminder_mode == "ahead" and counts.get("ahead", 0):
            base += _localized_text(
                " These prompts should appear slightly before forgetting sets in.",
                " 这些提醒会略微提前出现，尽量在你忘掉之前接住。",
                language_context,
            )
        elif reminder_mode == "digest" and counts.get("digest", 0):
            base += _localized_text(
                " Adjacent follow-ups stay merged unless the pressure becomes urgent.",
                " 相邻回看点会尽量保持合并，除非压力已经升高到必须单独提醒。",
                language_context,
            )

        if review_cadence == "light":
            base += _localized_text(
                " Foreground only the highest-value revisit.",
                " 前台只抬出最值得现在处理的那一个。",
                language_context,
            )
        elif review_cadence == "active":
            base += _localized_text(
                " Once one slice is verified, bring the next revisit forward quickly.",
                " 一旦有一个切片验证完，就尽快把下一次回看提上来，保持热度。",
                language_context,
            )

        return base

    def _should_delay_live_thread_reviews(
        self,
        *,
        lane_snapshot: LaneMemorySnapshot,
        latest_scenario: str,
        latest_review_note: str,
        active_thread_focus: str,
        active_thread_next_step: str,
        active_thread_blocker: str,
        active_thread_verified: str,
    ) -> bool:
        if latest_scenario != "idea_implementation":
            return False
        if latest_review_note or active_thread_blocker or active_thread_verified:
            return False
        if not active_thread_focus or not active_thread_next_step:
            return False
        recent_messages = len(lane_snapshot.session.recent_messages) if lane_snapshot.session else 0
        if recent_messages > 2:
            return False
        if len(lane_snapshot.reflections) > 1:
            return False
        return True

    def _matches_live_thread_focus(
        self,
        *,
        concept: str,
        focus_area: str,
        active_thread_focus: str,
        latest_focus_area: str,
    ) -> bool:
        normalized_focus_candidates = {
            item.strip().lower()
            for item in (active_thread_focus, latest_focus_area)
            if item and item.strip()
        }
        if not normalized_focus_candidates:
            return False
        normalized_concept = concept.strip().lower()
        normalized_focus_area = focus_area.strip().lower()
        return (
            normalized_concept in normalized_focus_candidates
            or normalized_focus_area in normalized_focus_candidates
            or any(normalized_concept == f"{candidate}:next-step" for candidate in normalized_focus_candidates)
        )

    def _dedupe_items(
        self,
        items: list[ReviewQueueItem],
        active_thread_focus: str,
    ) -> list[ReviewQueueItem]:
        deduped: dict[str, ReviewQueueItem] = {}
        for item in items:
            key = self._dedupe_key(item)
            existing = deduped.get(key)
            if existing is None or self._item_sort_key(item, active_thread_focus) < self._item_sort_key(
                existing,
                active_thread_focus,
            ):
                deduped[key] = item
        return sorted(
            deduped.values(),
            key=lambda item: self._item_sort_key(item, active_thread_focus),
        )

    def _item_sort_key(self, item: ReviewQueueItem, active_thread_focus: str) -> tuple[int, int, int, str, int, float]:
        return (
            0 if active_thread_focus and item.focus_area == active_thread_focus else 1,
            self._surface_rank.get(item.surface_mode, 1),
            self._severity_rank.get(item.severity, 1),
            item.due_at or "9999-12-31T00:00:00+00:00",
            self._source_rank.get(item.source, 4),
            item.mastery_score if item.mastery_score is not None else 1.0,
        )

    @staticmethod
    def _parse_iso_datetime(raw: object) -> datetime | None:
        if isinstance(raw, datetime):
            return raw if raw.tzinfo is not None else raw.replace(tzinfo=utc_now().tzinfo)
        text = str(raw or "").strip()
        if not text:
            return None
        try:
            parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=utc_now().tzinfo)

    def _dedupe_key(self, item: ReviewQueueItem) -> str:
        concept_key = normalize_review_concept_key(item.concept or item.focus_area)
        if concept_key:
            return concept_key
        focus = (item.focus_area or item.concept).strip().lower()
        concept = item.concept.strip().lower()
        return focus or concept

    def _review_horizon_days(self, review_cadence: str, reminder_mode: str) -> int:
        base = 2 if review_cadence == "light" else 4 if review_cadence == "active" else 3
        if reminder_mode == "ahead":
            return base + 1
        if reminder_mode == "digest":
            return base + 2
        return base

    def _within_horizon(
        self,
        due_at: datetime,
        *,
        now: datetime,
        horizon_days: int,
    ) -> bool:
        return due_at <= now + timedelta(days=horizon_days)

    def _interval_days(
        self,
        *,
        due_at: datetime | None,
        fallback: int,
        now: datetime,
    ) -> int:
        if due_at is None:
            return fallback
        delta_days = int(round((due_at - now).total_seconds() / 86400))
        return max(0, delta_days)

    def _weakness_interval_days(self, severity: int, recurrence_count: int) -> int:
        if severity >= 3 or recurrence_count >= 3:
            return 1
        if severity == 2:
            return 2
        return 4

    def _mastery_interval_days(self, score: float) -> int:
        if score < 0.35:
            return 1
        if score < 0.55:
            return 2
        return 4

    def _review_move_label(self, domain: str, language_context: str) -> str:
        if _prefers_chinese(language_context):
            return "学习动作" if domain in {"remote_workspace", "debug_loop", "function_guidance", "provider_blocked"} else "动作"
        return "next learning move" if domain in {"remote_workspace", "debug_loop", "function_guidance", "provider_blocked"} else "next move"

    def _canonical_domain_focus(self, domain: str, language_context: str) -> str:
        if domain == "remote_workspace":
            return _localized_text(
                "VS Code remote workspace",
                "VS Code \u8fdc\u7a0b\u5de5\u4f5c\u533a",
                language_context,
            )
        if domain == "debug_loop":
            return _localized_text(
                "VS Code debug loop",
                "VS Code \u8c03\u8bd5\u95ed\u73af",
                language_context,
            )
        if domain == "function_guidance":
            return _localized_text(
                "function contract reading",
                "\u51fd\u6570\u5951\u7ea6\u5224\u65ad",
                language_context,
            )
        return ""

    def _thread_task_hint(
        self,
        *,
        scenario: str,
        focus_area: str,
        step: str,
        language_context: str,
    ) -> str:
        domain = self._review_domain(scenario, focus_area, step, language_context)
        if domain:
            return self._learn_first_review_hint(
                domain=domain,
                focus_area=focus_area,
                step_or_context=step,
                language_context=language_context,
            )
        return _localized_text(
            f"Turn the current thread into one visible patch or verification step: {step}",
            f"把当前主线收成一个可见的小补丁或验证步骤：{step}",
            language_context,
        )

    def _choose_focus_area(self, *values: str) -> str:
        for value in values:
            cleaned = value.strip()
            if cleaned:
                return cleaned
        return ""

    def _join_context(self, *parts: str) -> str:
        cleaned = [part.strip() for part in parts if part and part.strip()]
        joined = " | ".join(cleaned[:3])
        return joined[:220]

    def _severity_label(self, severity: int) -> ReviewQueueSeverity:
        if severity >= 3:
            return "high"
        if severity == 2:
            return "medium"
        return "low"

    def _normalize_rating(self, rating: ReviewRating | str) -> ReviewRating:
        if isinstance(rating, ReviewRating):
            return rating
        normalized = str(rating or "").strip().lower()
        return {
            "again": ReviewRating.AGAIN,
            "hard": ReviewRating.HARD,
            "good": ReviewRating.GOOD,
            "easy": ReviewRating.EASY,
        }.get(normalized, ReviewRating.GOOD)

    def _response_language(self, lane_snapshot: LaneMemorySnapshot) -> str:
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        response_language = str(workspace.get("response_language") or "").strip()
        if response_language:
            return response_language
        for preference in lane_snapshot.preferences:
            if preference.key not in {"response_language", "preferred_language"}:
                continue
            preferred = str(preference.value or "").strip()
            if preferred:
                return preferred
        return ""

    def _language_context(self, lane_snapshot: LaneMemorySnapshot, *fallbacks: str) -> str:
        response_language = self._response_language(lane_snapshot)
        if response_language:
            return response_language
        for fallback in fallbacks:
            cleaned = str(fallback or "").strip()
            if cleaned:
                return cleaned
        return ""

    def _sanitize_context_for_language(self, value: str, language_context: str) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            return cleaned
        if _prefers_chinese(language_context):
            # A Chinese workspace must not show a prose-only English next step
            # (for example an evaluator recommendation) as review content.
            # Keep short technical tokens (`with self._lock`, `pytest`), drop
            # prose-length English so the localized fallback wins.
            if not _contains_chinese(cleaned) and len(re.findall(r"[A-Za-z]{3,}", cleaned)) >= 3:
                return ""
            return cleaned
        if not _prefers_explicit_non_chinese_locale(language_context):
            return cleaned
        parts = [part.strip() for part in cleaned.split("|")]
        filtered = [part for part in parts if part and not _contains_chinese(part)]
        if not filtered:
            return ""
        return " | ".join(filtered[:3])[:220]

    def _language_safe_context(self, value: str, language_context: str) -> str:
        """Drop prose-only foreign context while keeping Chinese/technical parts."""
        cleaned = str(value or "").strip()
        if not cleaned or not _prefers_chinese(language_context):
            return self._sanitize_context_for_language(cleaned, language_context)
        kept: list[str] = []
        for part in cleaned.split("|"):
            piece = part.strip()
            if not piece:
                continue
            if _contains_chinese(piece) or len(re.findall(r"[A-Za-z]{3,}", piece)) < 3:
                kept.append(piece)
        return " | ".join(kept)[:220]

    def _language_safe_dynamic_value(
        self,
        value: str,
        language_context: str,
        *,
        fallback_english: str,
        fallback_chinese: str,
    ) -> str:
        cleaned = self._sanitize_context_for_language(value, language_context)
        if cleaned:
            return cleaned
        return _localized_text(fallback_english, fallback_chinese, language_context)

    def _active_stage(self, plan: LearningPlan | None):
        if not plan or not plan.stages:
            return None
        return next(
            (stage for stage in plan.stages if stage.id == plan.current_stage_id or stage.status == "active"),
            plan.stages[0],
        )
