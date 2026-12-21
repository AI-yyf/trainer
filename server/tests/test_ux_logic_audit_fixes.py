"""Regression tests for UX, tool-gating, budget, and Chinese-threshold audit fixes."""

from __future__ import annotations

from app.api.domains.guided_focus import (
    guided_lane_visible_reply_has_foreign_markers,
    guided_lane_visible_reply_is_generic,
)
from app.api.router_support import (
    _is_readonly_resource_analysis,
    _resolve_agent_loop_enabled,
)
from app.core.models import CapabilityFlags, ProviderConfig, TurnRequest
from app.features.learning.memory.turn_memory_signals import (
    message_requests_explicit_learning_note,
    message_requests_lecture_note_save,
)
from app.features.learning.pedagogy.controls_card import (
    streak_adapts_without_inventing_live_objects,
)
from app.features.learning.pedagogy.turn_smalltalk import is_exploratory_or_research_query
from app.features.learning.training.card_request import (
    message_requests_explicit_training_card,
    message_requests_rubric_review,
)
from app.features.library.resources.research_brief import preparation_requested
from app.llm.agent_loop_helpers import (
    _looks_like_unfulfilled_tool_promise,
    _tool_results_signature,
)
from app.llm.agent_tool_context import _build_agent_tool_context_extra
from app.llm.coaching_recovery import _infer_guided_coaching_domain
from app.llm.coaching_replies import (
    _claims_verified_practice_completion,
    _practice_verification_requested_or_claimed,
)
from app.llm.provider.service_support import timeout_recovery_should_replace_content
from app.llm.provider_service import ProviderService
from app.llm.tool_handlers.personal_memory import _verified_learner_quote
from app.llm.tool_handlers.search_and_research import _validate_public_http_url
from app.llm.tool_handlers.workspace_memory_and_plan import _explicit_formal_plan_stage_count
from app.llm.tools import ToolContext


def test_comparative_chinese_and_explicit_agent_loop_keep_tools() -> None:
    assert _is_readonly_resource_analysis("这篇论文比较难，帮我整理成笔记并提取关键公式") is False
    assert _is_readonly_resource_analysis("Compare these two docs and save a summary note") is False
    assert _is_readonly_resource_analysis("不要修改这份资料，只解释一下。") is True

    svc = ProviderService(
        config=ProviderConfig(
            name="deepseek",
            baseUrl="https://api.deepseek.com/v1",
            apiKeyRef="ref",
            model="deepseek-chat",
            capabilities=CapabilityFlags(tools=False, chat=True, streaming=True),
        ),
        api_key="sk-test",
    )
    req = TurnRequest.model_validate(
        {
            "workspace_id": "ws-ux",
            "session_id": "s-ux",
            "message": "这篇论文比较难，帮我整理成笔记",
            "active_view": "resources",
            "resourceComposerIntent": {"mode": "analyze", "resourceIds": []},
            "useAgentLoop": True,
        }
    )
    assert _resolve_agent_loop_enabled(req, svc) is True


def test_output_preservation_and_search_refinement_signatures() -> None:
    assert timeout_recovery_should_replace_content("已定位：第 42 行 items=[] 共享默认参数，改成 items=None。") is False
    assert timeout_recovery_should_replace_content("Short partial") is True
    assert timeout_recovery_should_replace_content("This turn timed out before finishing.") is True

    assert guided_lane_visible_reply_is_generic("对，是这样。") is False
    assert guided_lane_visible_reply_is_generic("ok") is True
    assert guided_lane_visible_reply_has_foreign_markers("Check localhost port.", scenario="debug_loop") is False

    assert _claims_verified_practice_completion("这一步已通过语法检查，但逻辑还有竞态问题。") is False
    assert _claims_verified_practice_completion("练习已通过，可以标记完成。") is True
    assert _practice_verification_requested_or_claimed(message="I'm done reading this file, explain next", content="") is False

    assert _infer_guided_coaching_domain("解释特征值分解", current_file={"path": "math.py", "content": "ssh hover debug"}, coach_context=None) is None

    assert _looks_like_unfulfilled_tool_promise("好的，我们先查看一下你写的边界条件，看看空列表会怎样。然后分析时间复杂度。") is False
    s1 = _tool_results_signature([{"id": "1", "name": "library_read", "result": {"hits": ["a"]}}], [{"id": "1", "name": "library_read", "arguments": {"query": "foo"}}])
    s2 = _tool_results_signature([{"id": "2", "name": "library_read", "result": {"hits": ["a"]}}], [{"id": "2", "name": "library_read", "arguments": {"query": "foo bar"}}])
    assert s1 != s2


def test_chinese_gates_rubric_dead_wire_and_thresholds() -> None:
    assert message_requests_explicit_learning_note("帮我记下来") is True
    assert message_requests_explicit_learning_note("Can you explain why we save a learning note?") is False
    assert message_requests_lecture_note_save("create a study guide from this") is True
    assert preparation_requested("我要备课，帮我梳理下 Transformer") is True
    assert message_requests_explicit_training_card("帮我做张卡复习这个") is True
    assert message_requests_rubric_review("帮我批改一下") is True

    extra = _build_agent_tool_context_extra(
        coach_context={"text_submission": "my essay"},
        attachment_delivery={"attachments_present": False},
        answer_mode="direct",
        current_file=None,
    )
    assert extra["text_submission"] == "my essay"
    assert extra["allow_coach_only_tools"] is True

    ctx = ToolContext(runtime=None, workspace_id="ws", extra={"learner_message": "太难"})
    assert _verified_learner_quote(ctx, "太难") == "太难"

    assert is_exploratory_or_research_query("搜索一下最新的 Python asyncio 报错修复方案") is True
    assert is_exploratory_or_research_query("search online for CSS vendor prefix rules") is True
    assert streak_adapts_without_inventing_live_objects(success_streak=2, live_plan=True, live_card=False) is False
    assert _explicit_formal_plan_stage_count("我之前有个3阶段计划，现在改成从零开始学") is None
    assert _validate_public_http_url("https://docs.example.com:8443/guide")[1] is None
    assert _validate_public_http_url("http://127.0.0.1:8080/admin")[1] is not None
