from __future__ import annotations

import logging
from collections.abc import Iterable

from .tool_handlers.organization_and_sandbox import (
    cancel_resource_organization_pending as cancel_resource_organization_pending,
)
from .tool_handlers.registry_core import (
    PROJECT_WRITE_TOOL_NAMES as PROJECT_WRITE_TOOL_NAMES,
)
from .tool_handlers.registry_core import (
    JsonSchema,
    ToolContext,
    ToolDefinition,
    ToolHandler,
    ToolRegistry,
)
from .tool_handlers.registry_core import (
    resource_write_explicitly_requested as resource_write_explicitly_requested,
)
from .tool_handlers.search_and_research import (
    _handle_search_resources as _handle_search_resources,
)
from .tool_handlers.search_and_research import (
    _normalize_search_hits as _normalize_search_hits,
)
from .tool_handlers.search_and_research import (
    _retrieval_plan as _retrieval_plan,
)
from .tool_handlers.search_and_research import (
    _trim_hit_text as _trim_hit_text,
)
from .tool_handlers.verification_and_excerpt import (
    _handle_verify_practice_current_file as _handle_verify_practice_current_file,
)
from .tool_handlers.verification_and_excerpt import (
    _training_card_context_for_persistence as _training_card_context_for_persistence,
)
from .tool_handlers.workspace_memory_and_plan import (
    _explicit_formal_plan_stage_count as _explicit_formal_plan_stage_count,
)
from .tool_handlers.workspace_memory_and_plan import (
    _handle_run_diagnostics as _handle_run_diagnostics,
)

logger = logging.getLogger("trainer.llm.tools")


def build_default_tool_registry(
    extra_tools: Iterable[ToolDefinition] | None = None,
) -> ToolRegistry:
    """Return the Trainer 2.0 registry containing only the 8 dual-domain orthogonal primitives.

    ``extra_tools`` carries dynamically discovered MCP tools (``mcp_<server>_<tool>``).
    """
    registry = ToolRegistry()

    from .tool_primitives import register_orthogonal_primitives

    register_orthogonal_primitives(registry)

    for extra_tool in extra_tools or ():
        if registry.get(extra_tool.name) is not None:
            logger.warning("extra_tool_name_collision", extra={"tool": extra_tool.name})
            continue
        registry.register(extra_tool)

    return registry


__all__ = [
    "JsonSchema",
    "ToolContext",
    "ToolDefinition",
    "ToolHandler",
    "ToolRegistry",
    "build_default_tool_registry",
]
