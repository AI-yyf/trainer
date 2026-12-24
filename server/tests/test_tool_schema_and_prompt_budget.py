from __future__ import annotations

import json

from app.core.models import UserProfile
from app.llm.prompt_domains.messages_and_turn_signals import build_static_coaching_prefix
from app.llm.tool_primitives import build_orthogonal_primitive_tools


def test_tool_schemas_are_compact_deduplicated_and_validated(monkeypatch) -> None:
    from app.llm import library_exec_capability as exec_cap
    from app.llm.library_exec_capability import LibraryExecCapability

    def _schema_chars(tools_list: list) -> int:
        return sum(
            len(json.dumps({"name": t.name, "description": t.description, "parameters": t.parameters}, ensure_ascii=False))
            for t in tools_list
        )

    monkeypatch.setattr(exec_cap, "library_exec_capability", lambda: LibraryExecCapability(True, "macos_seatbelt", False, "", "ok"))
    tools = build_orthogonal_primitive_tools()
    assert len(tools) == 15
    by_name = {tool.name: tool for tool in tools}

    # No learning_action god-tool exposed in schemas; dedicated tools have strict required fields
    assert "learning_action" not in by_name
    assert set(by_name["save_formal_plan"].parameters["required"]) == {"title", "summary", "stages"}
    assert set(by_name["save_lecture_note"].parameters["required"]) == {"title", "content"}
    assert set(by_name["remember_personal_memory"].parameters["required"]) == {"kind", "note"}
    assert set(by_name["record_learning_note"].parameters["required"]) == {"note"}
    assert set(by_name["invoke_skill"].parameters["required"]) == {"skill_id"}
    assert set(by_name["generate_image"].parameters["required"]) == {"prompt"}

    # import_url advertised solely on web_fetch, not duplicated on library_write / library_organize
    lib_write_actions = by_name["library_write"].parameters["properties"]["action"]["enum"]
    lib_org_actions = by_name["library_organize"].parameters["properties"]["action"]["enum"]
    web_fetch_actions = by_name["web_fetch"].parameters["properties"]["action"]["enum"]
    assert "import_url" not in lib_write_actions
    assert "import_url" not in lib_org_actions
    assert "organize" not in lib_write_actions
    assert "organize" in lib_org_actions
    assert "import_url" in web_fetch_actions

    # learning_inspect advertises one unified memory action (no split personal_memory enum)
    inspect_actions = by_name["learning_inspect"].parameters["properties"]["action"]["enum"]
    assert inspect_actions == ["plan", "truth", "memory", "skills"]

    # Redundant synonym alias properties are not advertised in schemas
    assert "symbol" not in by_name["project_read"].parameters["properties"]
    assert "pattern" not in by_name["library_read"].parameters["properties"]
    assert "chars" not in by_name["library_read"].parameters["properties"]
    assert "markdown_content" not in by_name["save_lecture_note"].parameters["properties"]
    assert "goal" not in by_name["manage_learning_task"].parameters["properties"]
    assert "skill_name" not in by_name["invoke_skill"].parameters["properties"]

    # Schema JSON payload stays compact under BOTH kernel-sandbox states (hard cap 12000)
    active_chars = _schema_chars(tools)
    assert active_chars <= 11500, f"Tool schemas bloated (sandbox active): {active_chars} chars"
    monkeypatch.setattr(exec_cap, "library_exec_capability", lambda: LibraryExecCapability(False, "none", True, "kernel_sandbox_unavailable", "none"))
    unavail_chars = _schema_chars(build_orthogonal_primitive_tools())
    assert unavail_chars <= 11500, f"Tool schemas bloated (sandbox unavailable): {unavail_chars} chars"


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
