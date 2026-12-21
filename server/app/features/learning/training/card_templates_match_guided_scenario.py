"""card_templates helpers: _match_guided_scenario_pack."""

from __future__ import annotations

import re

from ....core.models import (
    CardGenerationContext,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _context_blob,
)
from .card_templates_flash_default_specs import (
    _derive_resource_trust_state,
    _resource_knowledge_evidence,
)


def _match_guided_scenario_pack(
    context: CardGenerationContext,
    *,
    source: str | None = None,
    allow_resource_content: bool = False,
) -> str | None:
    source_key = str(source or context.source or "").strip().lower()
    if source_key == "resource_knowledge" and allow_resource_content:
        evidence, fragment_id, source_type, focus, summary = _resource_knowledge_evidence(context)
        if (evidence is not None and evidence.resource_id == context.resource_id
                and fragment_id and source_type and focus and summary
                and _derive_resource_trust_state(context) == "trusted"
                and not context.resource_missing and context.resource_freshness != "stale"):
            # Once the source is verified, teach its content rather than replacing
            # every subject with the same provenance quiz. Missing evidence still
            # takes the deterministic, governed path below.
            return None
    blob = _context_blob(context)
    if not blob:
        if source_key == "resource_knowledge":
            return _GUIDED_SCENARIO_PACK_RESOURCE
        if source_key == "dependency_mastery":
            return _GUIDED_SCENARIO_PACK_DEPENDENCY
        return None

    if any(
        token in blob
        for token in (
            "remote ssh",
            "remote_ssh",
            "remote workspace",
            "remote tunnels",
            "remote tunnel",
            "dev container",
            "devcontainer",
            "dev containers",
            "wsl",
            "vscode remote",
            "credential mode",
            "远程",
            "远程工作区",
            "凭据模式",
        )
    ):
        return _GUIDED_SCENARIO_PACK_REMOTE

    non_code_math = re.compile(
        r"(?:二次|一次|线性|损失|激活|目标|三角|指数|对数|概率|密度|分布|聚合|窗口)函数"
        r"|\b(?:loss|linear|quadratic|activation|objective|density|distribution|probability|aggregate|window)\s+function\b",
        re.IGNORECASE,
    )
    sanitized_blob = non_code_math.sub(" ", blob)
    if any(
        token in sanitized_blob
        for token in (
            "breakpoint",
            "launch.json",
            "debug console",
            "watch expression",
            "stack trace",
            "step into",
            "step over",
            "exception breakpoint",
            "调试",
            "断点",
        )
    ) or bool(re.search(r"\bdebug(?:ger|ging)?\b", sanitized_blob)):
        return _GUIDED_SCENARIO_PACK_DEBUG

    if any(
        token in sanitized_blob
        for token in (
            "signature help",
            "parameter hint",
            "function hint",
            "function guidance",
            "function contract",
            "call site",
            "call sites",
            "read function",
            "understand function",
            "hover",
            "peek definition",
            "go to definition",
            "find all references",
            "intellisense",
            "autocomplete",
            "函数提示",
            "参数提示",
            "函数签名",
            "调用点",
            "函数契约",
            "看懂函数",
        )
    ):
        return _GUIDED_SCENARIO_PACK_FUNCTION

    # These sources own their governed pack only after the legacy keyword packs.
    # _apply_guided_workspace_facts then degrades incomplete facts before any LLM path.
    if source_key == "resource_knowledge":
        return _GUIDED_SCENARIO_PACK_RESOURCE
    if source_key == "dependency_mastery":
        return _GUIDED_SCENARIO_PACK_DEPENDENCY

    return None
