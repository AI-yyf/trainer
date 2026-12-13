"""Review rhythm, horizon, dedupe and ordering rules shared by the due-review stages."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from ....core.models import ReviewQueueItem
from .models import MemorySnapshot as LaneMemorySnapshot
from .models import utc_now
from .proactive_review import (
    normalize_review_concept_key,
)
from .review_item_builder import (
    ReviewQueueSeverity,
    _localized_text,
    _prefers_chinese,
)
from .review_scheduler_due import ReviewRating
from .review_scheduler_due_sources import ReviewSchedulerDueSources


class ReviewSchedulerRhythm(ReviewSchedulerDueSources):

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
