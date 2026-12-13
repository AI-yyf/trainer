"""Review-queue item construction for :class:`~app.features.learning.memory.review_scheduler.ReviewScheduler`."""

from __future__ import annotations

from .models import MemorySnapshot as LaneMemorySnapshot
from .review_item_builder_items import ReviewItemBuilderItems
from .review_item_builder_items import ReviewQueueSeverity as ReviewQueueSeverity
from .review_item_builder_items import _contains_chinese as _contains_chinese
from .review_item_builder_items import _localized_text as _localized_text
from .review_item_builder_items import _prefers_chinese as _prefers_chinese
from .review_item_builder_items import (
    _prefers_explicit_non_chinese_locale as _prefers_explicit_non_chinese_locale,
)


class ReviewItemBuilderMixin(ReviewItemBuilderItems):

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
