from __future__ import annotations

import json

from app.core.models import UserProfile
from app.llm.prompt_domains.messages_and_turn_signals import build_static_coaching_prefix
from app.llm.tool_primitives import build_orthogonal_primitive_tools


def test_tool_schemas_are_compact_deduplicated_and_unified() -> None:
    tools = build_orthogonal_primitive_tools()
    assert len(tools) == 8
    by_name = {tool.name: tool for tool in tools}

    # import_url advertised solely on web_fetch, not duplicated on library_write
    lib_write_actions = by_name["library_write"].parameters["properties"]["action"]["enum"]
    web_fetch_actions = by_name["web_fetch"].parameters["properties"]["action"]["enum"]
    assert "import_url" not in lib_write_actions
    assert "import_url" in web_fetch_actions

    # learning_inspect advertises one unified memory action (no split personal_memory enum)
    inspect_actions = by_name["learning_inspect"].parameters["properties"]["action"]["enum"]
    assert inspect_actions == ["plan", "truth", "memory", "skills"]

    # Redundant synonym alias properties are not advertised in schemas
    assert "symbol" not in by_name["project_read"].parameters["properties"]
    assert "pattern" not in by_name["library_read"].parameters["properties"]
    assert "chars" not in by_name["library_read"].parameters["properties"]
    assert "markdown_content" not in by_name["library_write"].parameters["properties"]
    assert "content" not in by_name["learning_action"].parameters["properties"]
    assert "goal" not in by_name["learning_action"].parameters["properties"]
    assert "skill_name" not in by_name["learning_action"].parameters["properties"]

    # Schema JSON payload stays compact (reduced from 13,767 chars -> <10,000 chars)
    total_chars = sum(
        len(
            json.dumps(
                {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                },
                ensure_ascii=False,
            )
        )
        for tool in tools
    )
    assert total_chars <= 10000, f"Tool schemas bloated again: {total_chars} chars"


def test_static_coaching_prefix_stays_lean_and_cache_invariant() -> None:
    prefix_zh = build_static_coaching_prefix(
        UserProfile(), "zh-CN", "guided", agent_loop_enabled=True
    )
    prefix_en = build_static_coaching_prefix(
        UserProfile(), "en-US", "guided", agent_loop_enabled=True
    )
    assert len(prefix_zh) <= 5000, f"zh static prefix bloated: {len(prefix_zh)} chars"
    assert len(prefix_en) <= 5000, f"en static prefix bloated: {len(prefix_en)} chars"
    assert "file list is already in your context" in prefix_zh
    assert "Hard boundaries:" in prefix_zh
    assert "## Agent Loop & Tools" in prefix_zh
