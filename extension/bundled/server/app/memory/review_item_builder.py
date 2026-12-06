"""Review-queue item construction for :class:`~app.memory.review_scheduler.ReviewScheduler`.

``ReviewScheduler`` owns scheduling; this module owns how a single queue item is shaped
(domain, task hint, severity/surface mode, localized copy) and the small locale helpers that
copy depends on. ``ReviewScheduler`` inherits the mixin, so every call site keeps working.
"""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Literal

from ..core.models import ReviewQueueItem
from .models import MasteryRecord, ProgressRecord, ReflectionRecord, WeaknessRecord, utc_now
from .models import MemorySnapshot as LaneMemorySnapshot

ReviewQueueSource = Literal["weakness", "mastery", "reflection", "plan"]
ReviewQueueSeverity = Literal["low", "medium", "high"]
ReviewQueueSurfaceMode = Literal["due", "ahead", "digest"]


def _contains_chinese(value: str) -> bool:
    return any("\u4e00" <= char <= "\u9fff" for char in value)


def _prefers_chinese(value: str) -> bool:
    normalized = value.strip().lower()
    return normalized.startswith("zh") or _contains_chinese(value)


def _prefers_explicit_non_chinese_locale(value: str) -> bool:
    normalized = value.strip().lower()
    return bool(normalized) and "-" in normalized and not normalized.startswith("zh")


def _localized_text(english: str, chinese: str, context: str = "") -> str:
    return chinese if _prefers_chinese(context) else english


class ReviewItemBuilderMixin:
    """Item-shaping methods shared by ``ReviewScheduler``."""

    if TYPE_CHECKING:
        def _canonical_domain_focus(self, domain: str, language_context: str) -> str:
            ...
        def _join_context(self, *parts: str) -> str:
            ...
        def _language_safe_context(self, value: str, language_context: str) -> str:
            ...
        def _language_safe_dynamic_value(self, value: str, language_context: str, *, fallback_english: str, fallback_chinese: str) -> str:
            ...
        def _review_horizon_days(self, review_cadence: str, reminder_mode: str) -> int:
            ...
        def _sanitize_context_for_language(self, value: str, language_context: str) -> str:
            ...
        def _thread_task_hint(self, *, scenario: str, focus_area: str, step: str, language_context: str) -> str:
            ...

    def _reflection_item(
        self,
        *,
        reflection: ReflectionRecord,
        fallback_focus_area: str,
        linked_context: str,
        reminder_mode: str,
        review_cadence: str,
        language_context: str,
        due_at: datetime,
        severity: ReviewQueueSeverity,
        ) -> ReviewQueueItem:
        reflection_summary = self._language_safe_dynamic_value(
            reflection.summary,
            language_context,
            fallback_english="the latest reflection",
            fallback_chinese="最近这次复盘",
        )
        reflection_hint = self._thread_task_hint(
            scenario=fallback_focus_area,
            focus_area=fallback_focus_area,
            step=reflection_summary,
            language_context=language_context or reflection.summary,
        )
        return self._make_item(
            concept=reflection.task_id or fallback_focus_area or "recent-reflection",
            reason=_localized_text(
                f"Use the latest reflection as a concrete recall prompt: {reflection_summary}",
                f"把最近这次复盘当作一个具体回看提示：{reflection_summary}",
                language_context or reflection.summary,
            ),
            due_at=due_at,
            source="reflection",
            severity=severity,
            reminder_mode=reminder_mode,
            review_cadence=review_cadence,
            task_hint=reflection_hint,
            focus_area=fallback_focus_area,
            linked_context=self._language_safe_context(linked_context, language_context),
            interval_days=2,
        )

    def _progress_item(
        self,
        *,
        progress: ProgressRecord,
        reminder_mode: str,
        review_cadence: str,
        language_context: str,
        due_at: datetime,
        mastery_score: float | None,
    ) -> ReviewQueueItem:
        focus_area = (progress.focus_area or progress.lane).strip() or "tracked-progress"
        progress_step = self._language_safe_dynamic_value(
            progress.next_step,
            language_context,
            fallback_english="the latest tracked step",
            fallback_chinese="最近这一步",
        )
        progress_hint = self._thread_task_hint(
            scenario=progress.lane,
            focus_area=focus_area,
            step=progress_step,
            language_context=language_context or progress.next_step,
        )
        return self._make_item(
            concept=focus_area,
            reason=_localized_text(
                f"Resume the latest tracked progress by validating this next step: {progress_step}",
                f"沿着最近记录下来的这条进度继续，把这一步先验证掉：{progress_step}",
                language_context or progress.next_step,
            ),
            due_at=due_at,
            source="reflection",
            severity="medium",
            reminder_mode=reminder_mode,
            review_cadence=review_cadence,
            task_hint=progress_hint,
            focus_area=focus_area,
            linked_context=self._join_context(progress.next_step, progress.summary),
            interval_days=1,
            mastery_score=mastery_score,
        )

    def _make_item(
        self,
        *,
        concept: str,
        reason: str,
        due_at: datetime | None,
        source: ReviewQueueSource,
        severity: ReviewQueueSeverity,
        reminder_mode: str,
        review_cadence: str,
        task_hint: str,
        focus_area: str,
        linked_context: str,
        interval_days: int | None,
        mastery_score: float | None = None,
        evidence_basis: Literal["fsrs_recall", "no_recall_evidence"] = "no_recall_evidence",
        force_surface_mode: ReviewQueueSurfaceMode | None = None,
    ) -> ReviewQueueItem:
        surface_mode = force_surface_mode or self._surface_mode(
            due_at=due_at,
            severity=severity,
            reminder_mode=reminder_mode,
            review_cadence=review_cadence,
            mastery_score=mastery_score,
        )
        return ReviewQueueItem(
            concept=concept,
            reason=reason,
            due_at=due_at.isoformat() if due_at else None,
            source=source,
            severity=severity,
            surface_mode=surface_mode,
            task_hint=task_hint,
            focus_area=focus_area,
            linked_context=linked_context,
            interval_days=interval_days,
            mastery_score=round(mastery_score, 3) if mastery_score is not None else None,
            evidence_basis=evidence_basis,
        )

    def _finalize_items(
        self,
        items: list[ReviewQueueItem],
        *,
        reminder_mode: str,
        active_thread_focus: str,
    ) -> list[ReviewQueueItem]:
        head = list(items[:4])
        if head and not any(item.source == "plan" for item in head):
            trailing_plan = next((item for item in items[4:] if item.source == "plan"), None)
            if trailing_plan is not None:
                head[-1] = trailing_plan

        resolved: list[ReviewQueueItem] = []
        for index, item in enumerate(head):
            next_item = item
            if reminder_mode == "digest" and index >= 1 and item.surface_mode != "due":
                next_item = item.model_copy(update={"surface_mode": "digest"})
            elif reminder_mode != "ahead" and index >= 2 and item.surface_mode == "ahead":
                next_item = item.model_copy(update={"surface_mode": "digest"})
            if active_thread_focus and next_item.focus_area == active_thread_focus and index == 0:
                next_item = next_item.model_copy(update={"surface_mode": "due"})
            resolved.append(next_item)
        return resolved

    def _surface_mode(
        self,
        *,
        due_at: datetime | None,
        severity: ReviewQueueSeverity,
        reminder_mode: str,
        review_cadence: str,
        mastery_score: float | None,
    ) -> ReviewQueueSurfaceMode:
        if due_at is None:
            if severity == "high" or (mastery_score is not None and mastery_score < 0.4):
                return "due"
            return "digest" if reminder_mode == "digest" else "ahead" if reminder_mode == "ahead" else "due"

        now = utc_now()
        delta_days = (due_at - now).total_seconds() / 86400
        if delta_days <= 0:
            return "due"
        if delta_days <= 1 or severity == "high":
            return "due" if reminder_mode != "ahead" else "ahead"
        ahead_window = self._review_horizon_days(review_cadence, "ahead")
        if delta_days <= ahead_window:
            return "ahead"
        return "digest"

    def _weakness_task_hint(
        self,
        *,
        weakness: WeaknessRecord,
        focus_area: str,
        linked_context: str,
        language_context: str,
    ) -> str:
        domain = self._review_domain(focus_area, linked_context, weakness.reason, language_context)
        if domain:
            return self._learn_first_review_hint(
                domain=domain,
                focus_area=focus_area,
                step_or_context=linked_context or weakness.reason,
                language_context=language_context,
            )
        safe_linked_context = self._sanitize_context_for_language(linked_context, language_context)
        if safe_linked_context:
            return _localized_text(
                f"Patch the concrete failure path around '{focus_area}' and prove this context no longer breaks: {safe_linked_context}",
                f"围绕「{focus_area}」把这个具体失败路径补掉，并证明下面这段上下文不再出错：{safe_linked_context}",
                language_context,
            )
        return _localized_text(
            f"Turn the repeated weakness in '{focus_area}' into one narrow patch with a visible check.",
            f"把「{focus_area}」这条反复出现的薄弱点压成一个很小的补丁，再配一个看得见的验证。",
            language_context,
        )

    def _mastery_task_hint(
        self,
        *,
        mastery: MasteryRecord,
        focus_area: str,
        linked_context: str,
        language_context: str,
    ) -> str:
        domain = self._review_domain(focus_area, linked_context, mastery.concept, language_context)
        if domain or mastery.score < 0.4:
            return self._learn_first_review_hint(
                domain=domain,
                focus_area=focus_area,
                step_or_context=linked_context or mastery.concept,
                language_context=language_context,
            )
        safe_linked_context = self._sanitize_context_for_language(linked_context, language_context)
        if safe_linked_context:
            return _localized_text(
                f"Touch '{focus_area}' again through this nearby context: {safe_linked_context}",
                f"把「{focus_area}」重新放回这段邻近上下文里再做一次：{safe_linked_context}",
                language_context,
            )
        return _localized_text(
            f"Reinforce '{focus_area}' with one tiny patch or one targeted verification step.",
            f"用一个很小的补丁或一次定向验证，再加固一下「{focus_area}」。",
            language_context,
        )

    def _review_domain(self, *values: str) -> str:
        blob = " ".join(str(value or "").strip().lower() for value in values if str(value or "").strip())
        if not blob:
            return ""
        if any(
            token in blob
            for token in (
                "remote ssh",
                "remote workspace",
                "remote tunnel",
                "dev container",
                "devcontainer",
                "vscode remote",
                "credential mode",
                "workspace boundary",
                "远程",
                "工作区边界",
                "凭据",
                "主机",
            )
        ):
            return "remote_workspace"
        if any(
            token in blob
            for token in (
                "debug loop",
                "breakpoint",
                "launch.json",
                "debug console",
                "watch expression",
                "step into",
                "step over",
                "debug",
                "调试",
                "断点",
                "调用栈",
                "暂停",
            )
        ):
            return "debug_loop"
        if any(
            token in blob
            for token in (
                "function guidance",
                "function contract",
                "signature help",
                "hover",
                "go to definition",
                "peek definition",
                "call site",
                "parameter hint",
                "function signature",
                "function hint",
                "函数契约",
                "函数提示",
                "参数提示",
                "调用点",
                "签名提示",
                "定义",
            )
        ):
            return "function_guidance"
        if any(
            token in blob
            for token in (
                "language corruption",
                "provider blocked",
                "provider failure",
                "language probe",
                "语言损坏",
                "语言探测",
                "provider 故障",
                "provider 阻塞",
            )
        ):
            return "provider_blocked"
        return ""

    def _learn_first_review_hint(
        self,
        *,
        domain: str,
        focus_area: str,
        step_or_context: str,
        language_context: str,
    ) -> str:
        safe_focus = self._language_safe_dynamic_value(
            focus_area,
            language_context,
            fallback_english="the current topic",
            fallback_chinese="当前主题",
        )
        canonical_focus = self._canonical_domain_focus(domain, language_context)
        if canonical_focus:
            safe_focus = canonical_focus
        safe_context = self._sanitize_context_for_language(step_or_context, language_context)
        if domain == "remote_workspace":
            if safe_context:
                return _localized_text(
                    f"Re-state the real workspace boundary for '{safe_focus}', then verify one host, path, or credential fact through this step: {safe_context}",
                    f"先把「{safe_focus}」对应的真实工作区边界说清楚，再用这一步核对一个主机、路径或凭据事实：{safe_context}",
                    language_context,
                )
            return _localized_text(
                f"Re-state the real workspace boundary for '{safe_focus}', then verify one host/path fact and the safe credential mode before you change code.",
                f"先把「{safe_focus}」对应的真实工作区边界说清楚，再确认一个主机或路径事实，以及安全的 credential mode，然后再考虑改代码。",
                language_context,
            )
        if domain == "debug_loop":
            if safe_context:
                return _localized_text(
                    f"Shrink '{safe_focus}' back to one trustworthy debug loop, then name the first pause point and the single value you will inspect through this step: {safe_context}",
                    f"先把「{safe_focus}」收回一个可信的 debug loop，再结合这一步说明第一个暂停点和你只看的那个值：{safe_context}",
                    language_context,
                )
            return _localized_text(
                f"Shrink '{safe_focus}' back to one trustworthy debug loop: reproduce once, pause at the first state change, and inspect one value before editing.",
                f"先把「{safe_focus}」收回一个可信的 debug loop：稳定复现一次，在第一次状态变化处停住，只看一个值，再考虑编辑。",
                language_context,
            )
        if domain == "function_guidance":
            if safe_context:
                return _localized_text(
                    f"Anchor '{safe_focus}' to one live call site, then confirm hover, signature help, and definition through this context before you edit anything: {safe_context}",
                    f"先把「{safe_focus}」锚定到一个真实调用点上，再结合这段上下文按 hover、signature help、definition 的顺序确认它，确认完再动代码：{safe_context}",
                    language_context,
                )
            return _localized_text(
                f"Anchor '{safe_focus}' to one live call site, then confirm hover, signature help, and definition before you edit anything.",
                f"先把「{safe_focus}」锚定到一个真实调用点上，再按 hover、signature help、definition 的顺序确认它，确认完再动代码。",
                language_context,
            )
        if domain == "provider_blocked":
            return _localized_text(
                f"Keep the next revisit in explanation mode for '{safe_focus}': state one fact you can verify without depending on the provider, then bring back that evidence.",
                f"先把「{safe_focus}」这次回看保持在解释模式：先说出一个不依赖 provider 也能核对的事实，再带回这条证据。",
                language_context,
            )
        if safe_context:
            return _localized_text(
                f"Explain the weakest part of '{safe_focus}' in one concrete example, then verify it through this nearby context: {safe_context}",
                f"先用一个具体例子把「{safe_focus}」里最薄弱的部分讲清楚，再借助这段邻近上下文验证它：{safe_context}",
                language_context,
            )
        return _localized_text(
            f"Explain the weakest part of '{safe_focus}' in one concrete example before you turn it back into code.",
            f"先用一个具体例子把「{safe_focus}」里最薄弱的部分讲清楚，再把它重新放回代码里。",
            language_context,
        )

    def _workspace_value(self, lane_snapshot: LaneMemorySnapshot, field: str) -> str:
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        active_thread = workspace.get("active_thread")
        if isinstance(active_thread, dict):
            active_value = str(active_thread.get(field) or "").strip()
            if active_value:
                return active_value
        direct_keys = {
            "summary": "latest_turn_summary",
            "focus_area": "latest_turn_focus_area",
            "next_step": "latest_turn_next_step",
            "scenario": "latest_turn_scenario",
        }
        direct_key = direct_keys.get(field)
        if direct_key:
            direct_value = str(workspace.get(direct_key) or "").strip()
            if direct_value:
                return direct_value
        session = lane_snapshot.session
        if session:
            if field == "summary" and session.rolling_summary.strip():
                return session.rolling_summary.strip()
            if field == "focus_area" and session.active_focus_area.strip():
                return session.active_focus_area.strip()
            if field == "next_step" and session.latest_next_step.strip():
                return session.latest_next_step.strip()
            if field == "scenario" and session.last_scenario.strip():
                return session.last_scenario.strip()
        return ""

