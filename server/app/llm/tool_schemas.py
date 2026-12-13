"""Focused, strongly-validated JSON schemas for Trainer's canonical tool surface."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .library_exec_capability import library_exec_tool_description
from .tool_handlers.registry_core import ToolDefinition, _enum, _string

ORTHOGONAL_PRIMITIVE_NAMES: tuple[str, ...] = (
    "project_read",
    "project_verify",
    "library_read",
    "library_write",
    "library_organize",
    "save_lecture_note",
    "library_exec",
    "web_fetch",
    "learning_inspect",
    "save_formal_plan",
    "record_learning_note",
    "remember_personal_memory",
    "manage_learning_task",
    "invoke_skill",
    "generate_image",
)

ORTHOGONAL_PRIMITIVE_SET: frozenset[str] = frozenset(ORTHOGONAL_PRIMITIVE_NAMES)


def build_focused_tool_definitions(
    *,
    handle_project_read: Callable[..., Any],
    handle_project_verify: Callable[..., Any],
    handle_library_read: Callable[..., Any],
    handle_library_write: Callable[..., Any],
    handle_library_organize: Callable[..., Any],
    handle_save_lecture_note_tool: Callable[..., Any],
    handle_library_exec: Callable[..., Any],
    handle_web_fetch: Callable[..., Any],
    handle_learning_inspect: Callable[..., Any],
    handle_save_formal_plan_tool: Callable[..., Any],
    handle_record_learning_note_tool: Callable[..., Any],
    handle_remember_personal_memory_tool: Callable[..., Any],
    handle_manage_learning_task_tool: Callable[..., Any],
    handle_invoke_skill_tool: Callable[..., Any],
    handle_generate_image_tool: Callable[..., Any],
) -> list[ToolDefinition]:
    """Return the 15 focused, strongly-validated ToolDefinition primitives."""
    return [
        ToolDefinition(
            name="project_read",
            description="Read-only inspection of <ProjectRoot> (never edits code).",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Operation.",
                        ["inspect_current", "list", "read", "modules", "symbol", "impact"],
                    ),
                    "path": _string("Relative path (read/list)."),
                    "directory": _string("Subdirectory (list)."),
                    "pattern": _string("Glob filter (list)."),
                    "name": _string("Symbol name (symbol)."),
                    "file": _string("Path filter (symbol)."),
                    "query": _string("Substring filter (list)."),
                    "start_line": {"type": "integer"},
                    "end_line": {"type": "integer"},
                    "max_chars": {"type": "integer"},
                    "limit": {"type": "integer"},
                    "since": _string("Git ref (impact)."),
                    "depth": {"type": "integer"},
                    "resource_id": _string("Imported-project resource id."),
                },
                "required": ["action"],
            },
            handler=handle_project_read,
        ),
        ToolDefinition(
            name="project_verify",
            description="Read-only verification in <ProjectRoot>.",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Operation.",
                        ["diagnostics", "verify_practice", "rubric_review", "compare_anchor"],
                    ),
                    "path": _string("Relative file path."),
                    "allow_warnings": {"type": "boolean"},
                    "acceptance_criteria": {"type": "array", "items": {"type": "string"}},
                    "expected_symbols": {"type": "array", "items": {"type": "string"}},
                    "submission": _string("Learner submission (compare_anchor/rubric_review)."),
                    "anchor_text": _string("Inline anchor text (compare_anchor)."),
                    "resource_id": _string("Library resource id."),
                    "anchor_id": _string("Anchor id."),
                },
                "required": ["action"],
            },
            handler=handle_project_verify,
        ),
        ToolDefinition(
            name="library_read",
            description="Search or read <LibraryRoot> (auto FTS5 indexed).",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Operation.",
                        [
                            "search",
                            "excerpt",
                            "list_resources",
                            "list_folders",
                            "list_files",
                            "read_file",
                            "grep",
                        ],
                    ),
                    "query": _string("Search query or grep pattern."),
                    "path": _string("Relative path in <LibraryRoot>."),
                    "resource_id": _string("Resource id (excerpt)."),
                    "resource_ids": {"type": "array", "items": {"type": "string"}},
                    "anchor_id": _string("Paragraph anchor id."),
                    "version_id": _string("Pinned version id."),
                    "content_hash": _string("Pinned content hash."),
                    "mode": _enum("Search mode.", ["broad", "narrow", "verify"]),
                    "start_line": {"type": "integer"},
                    "end_line": {"type": "integer"},
                    "limit": {"type": "integer"},
                    "max_chars": {"type": "integer"},
                    "include_trash": {"type": "boolean"},
                },
                "required": ["action"],
            },
            handler=handle_library_read,
        ),
        ToolDefinition(
            name="library_write",
            description="Filesystem edits in <LibraryRoot> (auto FTS5 indexed; soft_delete uses .trash/).",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Filesystem op.",
                        ["write", "edit", "mkdir", "rename", "move", "soft_delete", "restore"],
                    ),
                    "path": _string("Relative path in <LibraryRoot>."),
                    "resource_id": _string("Resource id (soft_delete/restore)."),
                    "new_path": _string("Target path (rename/move)."),
                    "restore_path": _string("Target path (restore)."),
                    "content": _string("File text (write)."),
                    "old_text": _string("Exact text to replace (edit)."),
                    "new_text": _string("Replacement text (edit)."),
                    "replace_all": {"type": "boolean"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["action"],
            },
            handler=handle_library_write,
        ),
        ToolDefinition(
            name="library_organize",
            description="Organize folders, curate resources, import project files, or refresh FTS5 in <LibraryRoot>.",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Operation.",
                        ["import_workspace", "organize", "curate", "refresh_index"],
                    ),
                    "curate_action": _enum(
                        "Curate sub-op.",
                        [
                            "create_folder",
                            "rename_folder",
                            "move_to_folder",
                            "rename_resource",
                            "tag_resource",
                        ],
                    ),
                    "path": _string("Project or library path."),
                    "paths": {"type": "array", "items": {"type": "string"}},
                    "directory": _string("Workspace dir (import_workspace)."),
                    "folder_path": _string("Folder path (curate)."),
                    "new_folder_path": _string("New folder path (curate)."),
                    "resource_id": _string("Resource id."),
                    "title": _string("Resource title."),
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "operations": {"type": "array", "items": {"type": "object"}},
                    "undo_id": _string("Undo id (organize)."),
                },
                "required": ["action"],
            },
            handler=handle_library_organize,
        ),
        ToolDefinition(
            name="save_lecture_note",
            description="Save a structured Markdown study or lecture note into <LibraryRoot>.",
            parameters={
                "type": "object",
                "properties": {
                    "title": _string("Note title."),
                    "content": _string("Markdown content."),
                    "path": _string("Optional relative path."),
                    "folder": _string("Optional target folder."),
                    "tags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["title", "content"],
            },
            handler=handle_save_lecture_note_tool,
        ),
        ToolDefinition(
            name="library_exec",
            description=library_exec_tool_description(),
            parameters={
                "type": "object",
                "properties": {
                    "command": _string("Shell command in <LibraryRoot>."),
                    "timeout_seconds": {"type": "number"},
                    "auto_index": {"type": "boolean"},
                },
                "required": ["command"],
            },
            handler=handle_library_exec,
        ),
        ToolDefinition(
            name="web_fetch",
            description="External research and URL import into <LibraryRoot>.",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Operation.",
                        [
                            "search",
                            "fetch",
                            "papers",
                            "learning_materials",
                            "assess_evidence",
                            "import_url",
                        ],
                    ),
                    "query": _string("Search query."),
                    "url": _string("Target URL (fetch/import_url)."),
                    "limit": {"type": "integer"},
                    "max_chars": {"type": "integer"},
                    "include_github": {"type": "boolean"},
                    "focus_area": _string("Focus label (learning_materials)."),
                    "required_facets": {"type": "array", "items": {"type": "string"}},
                    "preferred_domains": {"type": "array", "items": {"type": "string"}},
                    "verdict": _enum(
                        "Sufficiency verdict (assess_evidence).",
                        ["sufficient", "gaps_remain", "exhausted_with_gaps"],
                    ),
                    "evidence_standard": {"type": "object"},
                    "facet_assessments": {"type": "array", "items": {"type": "object"}},
                    "title": _string("Title (import_url)."),
                    "folder": _string("Folder (import_url)."),
                    "tags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["action"],
            },
            handler=handle_web_fetch,
        ),
        ToolDefinition(
            name="learning_inspect",
            description="Inspect learning state (plan, truth, unified memory & profile, or skills).",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum("Target.", ["plan", "truth", "memory", "skills"]),
                    "query": _string("Lookup query."),
                    "focus": _string("Focus topic (memory)."),
                    "section": _enum(
                        "Section (truth).",
                        ["all", "profile", "plan", "goal", "evidence", "progress", "mastery", "review", "practice"],
                    ),
                    "scope": _string("Memory scope ('global' or 'workspace')."),
                    "limit": {"type": "integer"},
                    "evidence_limit": {"type": "integer"},
                    "kind": _string("Skill or personal memory kind filter."),
                },
                "required": ["action"],
            },
            handler=handle_learning_inspect,
        ),
        ToolDefinition(
            name="save_formal_plan",
            description="Commit a confirmed formal learning plan (explicit plan turn only).",
            parameters={
                "type": "object",
                "properties": {
                    "title": _string("Plan title."),
                    "summary": _string("Plan summary."),
                    "stages": {
                        "type": "array",
                        "items": {"type": "object"},
                        "description": "Stages ({title, goal, outcomes?, resources?, status?}).",
                    },
                    "cadence": _string("Review cadence."),
                    "current_step": _string("First concrete step."),
                    "why_now": _string("Why now."),
                    "verify_method": {"type": "array", "items": {"type": "string"}},
                    "blocked_reason": _string("Blocker."),
                    "next_after_current": _string("Next step."),
                },
                "required": ["title", "summary", "stages"],
            },
            handler=handle_save_formal_plan_tool,
        ),
        ToolDefinition(
            name="record_learning_note",
            description="Persist one durable learning note (when learner explicitly asked).",
            parameters={
                "type": "object",
                "properties": {
                    "note": _string("Note content."),
                    "kind": _string("Note category (default 'observation')."),
                    "title": _string("Short title."),
                    "evidence_summary": _string("Observed evidence."),
                },
                "required": ["note"],
            },
            handler=handle_record_learning_note_tool,
        ),
        ToolDefinition(
            name="remember_personal_memory",
            description="Save a durable learner preference, habit, correction, or insight.",
            parameters={
                "type": "object",
                "properties": {
                    "kind": _enum(
                        "Memory category.",
                        ["preference", "cognitive_habit", "shared_episode", "coach_correction", "teaching_insight"],
                    ),
                    "note": _string("Memory summary."),
                    "title": _string("Short title."),
                    "scope": _string("'global' or 'project:<id>'."),
                    "evidence_summary": _string("Supporting evidence."),
                    "learner_quote": _string("Verbatim learner quote from this turn (if confirmed)."),
                },
                "required": ["kind", "note"],
            },
            handler=handle_remember_personal_memory_tool,
        ),
        ToolDefinition(
            name="manage_learning_task",
            description="Specify or advance a practice task against a live formal plan.",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum("Task op.", ["specify_task", "next_task"]),
                    "natural_language_goal": _string("Task objective (specify_task)."),
                    "focus_area": _string("Focus area (next_task)."),
                },
                "required": ["action"],
            },
            handler=handle_manage_learning_task_tool,
        ),
        ToolDefinition(
            name="invoke_skill",
            description="Load a builtin or custom coaching skill methodology (read-only).",
            parameters={
                "type": "object",
                "properties": {
                    "skill_id": _string("Skill id or name."),
                    "task_note": _string("Optional task context."),
                },
                "required": ["skill_id"],
            },
            handler=handle_invoke_skill_tool,
        ),
        ToolDefinition(
            name="generate_image",
            description="Generate an explanatory diagram or figure for the current reply.",
            parameters={
                "type": "object",
                "properties": {
                    "prompt": _string("Visual description."),
                    "title": _string("Figure title."),
                    "style": _string("diagram | illustration | chart | photorealistic."),
                    "aspect_ratio": _string("Aspect ratio (default '16:9')."),
                    "save_to_library": {"type": "boolean"},
                },
                "required": ["prompt"],
            },
            handler=handle_generate_image_tool,
        ),
    ]
