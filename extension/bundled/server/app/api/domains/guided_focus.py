"""Consolidated `guided_focus` domain helpers."""

from __future__ import annotations

import logging
import re
from dataclasses import asdict, is_dataclass

from ...core.models import (
    AffectState,
    ImplementationGuide,
    LearnerState,
    LearningPlan,
    MemorySnapshot,
    PrincipleNotes,
    ProjectAdaptationGuide,
    ProjectIdea,
    ProjectSourceSuggestion,
    TaskSpec,
    TeachingDecision,
    TeachingKnowledgeAsset,
    ToneDecision,
    WorkbenchSnapshot,
)
from ...core.text_boundaries import CLAUSE_END_PATTERN
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ...core.workspace_snapshot_overlay import (
    live_plan_lane_copy,
    live_task_focus_area,
    live_task_training_concepts,
    live_training_lane_copy,
)
from ...llm.prompts import infer_coaching_scenario as infer_message_coaching_scenario
from ...llm.training_review_context import active_training_review
from ...llm.turn_grounding import (
    looks_like_narration_opening,
)
from ...workspace.classifier import (
    is_code_like_current_file,
    is_code_like_entry_point,
)
from .._helpers import (
    contains_cjk_text,
    localized_text,
    prefers_chinese,
)
from ..coach_language_alignment import (
    language_aligned_context_text,
    language_aligned_memory_payload,
)
from ..coach_text_sanitizer import (
    normalize_visible_coach_text,
    strip_visible_next_step_prefix,
)
from .common import (
    build_resume_thread_text,
    normalize_current_file_payload,
    normalize_focus_candidate,
)
from .constants import (
    _GUIDED_LANE_CONTINUATION_PATTERN,
    GENERIC_FOCUS_LABELS,
    GUIDED_LANE_SCENARIOS,
    GUIDED_SEQUENCE_SCENARIOS,
    GUIDED_VISIBLE_REPAIR_SCENARIOS,
)

logger = logging.getLogger(__name__)

def canonical_focus_for_scenario(
    scenario: str | None,
    response_language: str | None,
) -> str | None:
    if scenario == "remote_workspace":
        return localized_text("VS Code remote workspace", "VS Code 远程工作区", response_language)
    if scenario == "debug_loop":
        return localized_text("VS Code debug loop", "VS Code 调试闭环", response_language)
    if scenario == "function_guidance":
        return localized_text("function contract reading", "\u51fd\u6570\u5951\u7ea6\u5224\u65ad", response_language)
    return None


def localized_training_defaults_for_scenario(
    scenario: str,
    response_language: str | None,
) -> tuple[str, str] | None:
    if scenario == "remote_workspace":
        return (
            localized_text(
                "VS Code remote workspace",
                "VS Code 远程工作区",
                response_language,
            ),
            localized_text(
                "remote workspace boundary",
                "远程工作区边界",
                response_language,
            ),
        )
    if scenario == "debug_loop":
        return (
            localized_text(
                "VS Code debug loop",
                "VS Code 调试闭环",
                response_language,
            ),
            localized_text(
                "the smallest trustworthy debug loop",
                "最小可信的 debug loop",
                response_language,
            ),
        )
    if scenario == "function_guidance":
        return (
            localized_text(
                "function contract reading",
                "\u51fd\u6570\u5951\u7ea6\u5224\u65ad",
                response_language,
            ),
            localized_text(
                "function contract and call-site reading",
                "\u51fd\u6570\u5951\u7ea6\u4e0e call site \u5224\u65ad",
                response_language,
            ),
        )
    return None


def focus_looks_like_request_sentence(value: object) -> bool:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return False
    lowered = cleaned.lower()
    if lowered.startswith(
        (
            "teach me ",
            "help me ",
            "show me ",
            "tell me ",
            "walk me through ",
            "how to ",
            "this is ",
            "i want ",
            "create ",
            "generate ",
            "please ",
            "continue ",
        )
    ):
        return True
    return len(cleaned.split()) >= 7 and any(
        token in lowered
        for token in (
            "remote workspace",
            "debug loop",
            "typescript function",
            "function",
        )
    )


def guided_lane_comparison_requested(message: str | None) -> bool:
    lowered = str(message or "").casefold()
    if not lowered:
        return False
    markers = (
        "compare",
        "comparison",
        "difference",
        "different",
        "versus",
        "compared to",
        "对比",
        "区别",
        "相比",
    )
    return any(marker.casefold() in lowered for marker in markers)


def guided_lane_visible_marker_map() -> dict[str, tuple[str, ...]]:
    return {
        "remote_workspace": (
            "remote workspace",
            "remote lane",
            "remote ssh",
            "ssh",
            "tunnels",
            "dev container",
            "devcontainer",
            "wsl",
            "credential",
            "credential mode",
            "credential move",
            "host",
            "host label",
            "workspace label",
            "远程工作区",
            "远程工作区边界",
            "远程主线",
            "远程 ssh",
            "远程边界",
            "开发容器",
            "凭据",
            "凭据模式",
            "host label",
            "workspace label",
        ),
        "debug_loop": (
            "debug loop",
            "breakpoint",
            "launch.json",
            "stack frame",
            "call stack",
            "watch value",
            "state change",
            "调试闭环",
            "断点",
            "调用栈",
            "单步",
            "变量值",
        ),
        "function_guidance": (
            "function contract",
            "call site",
            "hover",
            "signature help",
            "go to definition",
            "查看定义",
            "函数 contract",
            "函数契约",
            "调用点",
            "调用位置",
            "签名提示",
        ),
    }


def text_contaminates_guided_lane(
    value: object,
    *,
    scenario: str,
    learner_message: str | None,
) -> bool:
    normalized_scenario = str(scenario or "").strip().lower()
    if normalized_scenario not in GUIDED_VISIBLE_REPAIR_SCENARIOS:
        return False
    if guided_lane_comparison_requested(learner_message):
        return False
    cleaned = normalize_visible_coach_text(value) or str(value or "").strip()
    if not cleaned:
        return False
    lowered = re.sub(r"\s+", " ", cleaned).casefold()
    marker_map = guided_lane_visible_marker_map()
    other_lane_markers = [
        marker.casefold()
        for lane, markers in marker_map.items()
        if lane != normalized_scenario
        for marker in markers
    ]
    def _marker_matches(marker: str) -> bool:
        if marker.isascii():
            return bool(re.search(rf"(?<![a-z0-9_]){re.escape(marker)}(?![a-z0-9_])", lowered))
        return marker in lowered
    return any(_marker_matches(marker) for marker in other_lane_markers)


def guided_focus_display_value(
    focus: object,
    *,
    scenario: str | None,
    response_language: str | None,
) -> str:
    raw_focus = normalize_focus_candidate(focus)
    aligned_focus = language_aligned_context_text(raw_focus, response_language) if raw_focus else ""
    canonical_focus = canonical_focus_for_scenario(scenario, response_language) or ""
    if scenario not in GUIDED_LANE_SCENARIOS:
        return aligned_focus or raw_focus or canonical_focus
    if canonical_focus:
        return canonical_focus
    if not raw_focus or focus_looks_like_request_sentence(raw_focus):
        return canonical_focus or aligned_focus or raw_focus
    if prefers_chinese(response_language):
        phrase_like_focus = bool(re.search(r"[A-Za-z]", raw_focus)) and len(raw_focus.split()) >= 2
        mixed_lane_focus = bool(
            re.search(r"[A-Za-z]{3,}.*[\u3400-\u9fff]|[\u3400-\u9fff].*[A-Za-z]{3,}", aligned_focus)
        )
        if phrase_like_focus and (not contains_cjk_text(aligned_focus) or mixed_lane_focus):
            return canonical_focus or aligned_focus or raw_focus
    return aligned_focus or raw_focus or canonical_focus


def guided_lane_focus_needs_response_repair(
    value: object,
    *,
    scenario: str | None,
    learner_message: str | None = None,
) -> bool:
    normalized_scenario = str(scenario or "").strip().lower()
    if normalized_scenario not in GUIDED_LANE_SCENARIOS:
        return False
    cleaned = str(value or "").strip()
    if not cleaned:
        return False
    visible_cleaned = normalize_visible_coach_text(cleaned) or cleaned
    if _GUIDED_LANE_CONTINUATION_PATTERN.match(cleaned) or _GUIDED_LANE_CONTINUATION_PATTERN.match(
        visible_cleaned
    ):
        return True
    if focus_looks_like_request_sentence(cleaned) or focus_looks_like_request_sentence(
        visible_cleaned
    ):
        return True
    return text_contaminates_guided_lane(
        visible_cleaned,
        scenario=normalized_scenario,
        learner_message=learner_message,
    )


def repair_guided_lane_memory_snapshot_for_response(
    memory: MemorySnapshot,
    *,
    scenario: str | None,
    response_language: str | None,
    learner_message: str | None = None,
) -> MemorySnapshot:
    normalized_scenario = str(scenario or "").strip().lower()
    if normalized_scenario not in GUIDED_LANE_SCENARIOS:
        aligned_payload = language_aligned_memory_payload(memory.model_dump(), response_language)
        if isinstance(aligned_payload, dict):
            return type(memory).model_validate(aligned_payload)
        return memory

    repaired_memory = memory
    current_focus = str(memory.current_focus or "").strip()
    if guided_lane_focus_needs_response_repair(
        current_focus,
        scenario=normalized_scenario,
        learner_message=learner_message,
    ):
        repaired_focus = canonical_focus_for_scenario(
            normalized_scenario,
            response_language,
        ) or guided_focus_display_value(
            current_focus,
            scenario=normalized_scenario,
            response_language=response_language,
        )
        if repaired_focus:
            repaired_memory = repaired_memory.model_copy(update={"current_focus": repaired_focus})

    active_thread = repaired_memory.active_thread
    if active_thread is not None:
        thread_focus = str(active_thread.focus_area or "").strip()
        if guided_lane_focus_needs_response_repair(
            thread_focus,
            scenario=normalized_scenario,
            learner_message=learner_message,
        ):
            repaired_thread_focus = canonical_focus_for_scenario(
                normalized_scenario,
                response_language,
            ) or guided_focus_display_value(
                thread_focus,
                scenario=normalized_scenario,
                response_language=response_language,
            )
            if repaired_thread_focus:
                repaired_memory = repaired_memory.model_copy(
                    update={
                        "active_thread": active_thread.model_copy(
                            update={"focus_area": repaired_thread_focus}
                        )
                    }
                )

    aligned_payload = language_aligned_memory_payload(
        repaired_memory.model_dump(),
        response_language,
    )
    if isinstance(aligned_payload, dict):
        return type(repaired_memory).model_validate(aligned_payload)
    return repaired_memory


def is_specific_focus_candidate(value: object) -> bool:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return False
    lowered = cleaned.lower()
    if lowered in GENERIC_FOCUS_LABELS:
        return False
    if lowered.startswith("current coaching focus:") or cleaned.startswith(
        ("\u5f53\u524d\u805a\u7126\uff1a", "\u5f53\u524d\u805a\u7126\u70b9\uff1a")
    ):
        return False
    if len(cleaned) > 96 or len(cleaned.split()) > 12:
        return False
    return True


def extract_focus_hint_from_message(
    message: str | None,
    *,
    allow_message_prefix: bool = True,
) -> str | None:
    normalized_message = re.sub(r"\s+", " ", str(message or "")).strip()
    if not normalized_message:
        return None

    named_concept_patterns = (
        r"""\b(?P<topic>[A-Z][A-Za-z0-9_-]{2,}(?:\s+[A-Z][A-Za-z0-9_-]{2,}){0,2}\s+(?:protocol|workflow|pattern|boundary|contract|guide|checklist|loop|api))\b""",
        r"""\b(?P<topic>[A-Z][A-Za-z0-9_-]{2,}\s+(?:protocol|workflow|pattern|boundary|contract|guide|checklist|loop|api))\b""",
    )
    for pattern in named_concept_patterns:
        match = re.search(pattern, normalized_message, flags=re.IGNORECASE)
        if not match:
            continue
        candidate = normalize_focus_candidate(match.groupdict().get("topic"))
        if is_specific_focus_candidate(candidate):
            return candidate

    patterns = (
        r"""["'“”‘’「」『』]([^"'“”‘’「」『』\n]{3,80})["'“”‘’「」『』]""",
        r"""(?:围绕|聚焦|关注|关于)\s*["'“”‘’「」『』]?(?P<topic>[^,，。！？；;\n]{2,60}?)(?=[，。！？；,\n]|\s+(?:先|再|然后)\b|$)""",
        r"""(?:focus on|stay on|keep the focus on|guide me through|work on)\s*["'“”‘’「」『』]?(?P<topic>[^,.!?，。！？；;\n]{3,80}?)(?=\s+(?:and|first|before|then)\b|[,.!?，。！？；;\n]|$)""",
    )
    for pattern in patterns:
        match = re.search(pattern, normalized_message, flags=re.IGNORECASE)
        if not match:
            continue
        candidate = normalize_focus_candidate(match.groupdict().get("topic") or match.group(1))
        if is_specific_focus_candidate(candidate):
            return candidate

    if not allow_message_prefix:
        # Memory-anchor path: the raw opening clause of the learner message
        # is not a technical concept. Returning nothing lets the anchor
        # fall back to the previous anchor instead of drifting onto the
        # message prefix (2026-10-08 real-teaching review, cases 01-03).
        return None
    # A dot inside "refunds.py" is part of the name, not the end of the clause.
    first_clause = CLAUSE_END_PATTERN.split(normalized_message, maxsplit=1)[0]
    first_clause = re.sub(
        r"^(?:please|can you|could you|help me|guide me|show me|tell me|请|现在|先帮我)\s+",
        "",
        first_clause,
        flags=re.IGNORECASE,
    )
    # "我在 refunds.py 里也碰到…" opens with a pronoun and a preposition. Without them the
    # clause names the focus; with them it repeats the request.
    first_clause = re.sub(r"^(?:我|你|我们|你们)(?:在|的|把|给|跟|与)\s*", "", first_clause)
    first_clause = normalize_focus_candidate(first_clause)
    if is_specific_focus_candidate(first_clause):
        return first_clause
    return None


def strip_resource_lookup_lead_in(value: object) -> str:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return ""
    cleaned = re.sub(
        r"^(?:please|can you|could you|would you|help me|teach me|show me|tell me|walk me through|guide me|请(?:直接)?|直接|请先|先|现在|麻烦你|帮我|请告诉我|告诉我|教我|讲解(?:一下)?|解释(?:一下)?|说明(?:一下)?)\s*",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"^(?:以及它|以及|并且|并|然后|再|它)\s*",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    return normalize_focus_candidate(cleaned)


def rewrite_resource_lookup_terms(value: object) -> str:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return ""
    rewritten = cleaned
    replacements = (
        ("Coach 视图", "Coach view"),
        ("Plan 视图", "Plan view"),
        ("Resources 视图", "Resources view"),
        ("Training 视图", "Training view"),
        ("Settings 视图", "Settings view"),
        ("对话视图", "Coach view"),
        ("计划视图", "Plan view"),
        ("资料视图", "Resources view"),
        ("资源视图", "Resources view"),
        ("训练视图", "Training view"),
        ("设置视图", "Settings view"),
        ("首屏承诺", "first viewport promise"),
        ("首屏", "first viewport"),
        ("绝不能变成", "must not become"),
        ("不能变成", "must not become"),
        ("不能成为", "must not become"),
        ("不应该变成", "must not become"),
        ("设计文档", "design doc"),
        ("设计规范", "design spec"),
        ("规范文档", "design spec"),
        ("原始文件系统浏览器", "raw filesystem browser"),
        ("文件系统浏览器", "filesystem browser"),
        ("可追溯", "provenance"),
    )
    for source, target in replacements:
        rewritten = rewritten.replace(source, target)
    return normalize_focus_candidate(rewritten)


def canonical_resource_view_terms(message: str | None) -> list[str]:
    normalized_message = str(message or "")
    lowered = normalized_message.lower()
    view_markers = (
        (("coach view", "coach 视图", "对话视图"), "Coach"),
        (("plan view", "plan 视图", "计划视图"), "Plan"),
        (
            ("resources view", "resource view", "resources 视图", "resource 视图", "资料视图", "资源视图"),
            "Resources",
        ),
        (("training view", "training 视图", "训练视图"), "Training"),
        (("settings view", "settings 视图", "设置视图"), "Settings"),
    )
    resolved: list[str] = []
    for markers, canonical in view_markers:
        if any(marker in lowered for marker in markers):
            resolved.append(canonical)
    return resolved


def mapped_resource_lookup_phrases(message: str | None) -> list[str]:
    normalized_message = str(message or "")
    lowered = normalized_message.lower()
    mappings = (
        ("首屏承诺", "first viewport promise"),
        ("首屏", "first viewport"),
        ("绝不能变成", "must not become"),
        ("不能变成", "must not become"),
        ("不能成为", "must not become"),
        ("不应该变成", "must not become"),
        ("原始文件系统浏览器", "raw filesystem browser"),
        ("文件系统浏览器", "filesystem browser"),
        ("可追溯", "provenance"),
    )
    resolved: list[str] = []
    for source, target in mappings:
        if source in normalized_message:
            resolved.append(target)
    if "first viewport" in lowered and "promise" in lowered:
        resolved.append("first viewport promise")
    if "first viewport" in lowered:
        resolved.append("first viewport")
    if "promise" in lowered:
        resolved.append("promise")
    if "must not become" in lowered:
        resolved.append("must not become")
    if "raw filesystem browser" in lowered:
        resolved.append("raw filesystem browser")
    return resolved


def resource_contract_stream_recovery_requested(message: str | None) -> bool:
    """Allow a grounded non-stream recovery only after the live stream fails."""

    if not canonical_resource_view_terms(message):
        return False
    facets = {
        str(item or "").strip().casefold()
        for item in mapped_resource_lookup_phrases(message)
        if str(item or "").strip()
    }
    return {"first viewport promise", "must not become"}.issubset(facets)


def latin_resource_lookup_tokens(message: str | None) -> list[str]:
    normalized_message = str(message or "")
    stopwords = {
        "a",
        "an",
        "and",
        "are",
        "be",
        "can",
        "could",
        "directly",
        "do",
        "does",
        "for",
        "how",
        "i",
        "in",
        "is",
        "it",
        "me",
        "my",
        "of",
        "or",
        "please",
        "show",
        "tell",
        "the",
        "through",
        "to",
        "walk",
        "what",
        "why",
        "you",
    }
    resolved: list[str] = []
    seen_tokens: set[str] = set()
    for token in re.findall(r"[A-Za-z][A-Za-z0-9._:/-]{0,40}", normalized_message):
        lowered = token.lower()
        if lowered in stopwords or lowered in seen_tokens:
            continue
        seen_tokens.add(lowered)
        resolved.append(token)
    return resolved


def resource_lookup_clause_describes_import_action(value: object) -> bool:
    cleaned = normalize_focus_candidate(value)
    if not cleaned:
        return False
    lowered = cleaned.lower()
    import_markers = (
        "import",
        "imported",
        "upload",
        "uploaded",
        "导入",
        "上传",
    )
    document_markers = (
        "design doc",
        "design document",
        "design spec",
        "document",
        "markdown",
        "设计文档",
        "设计规范",
        "规范文档",
        "文档",
    )
    learning_markers = (
        "coach",
        "plan",
        "resources",
        "training",
        "settings",
        "remote",
        "debug",
        "function",
        "api",
        "protocol",
        "contract",
        "guide",
        "view",
        "first viewport",
        "promise",
        "must not become",
        "对话",
        "计划",
        "资料",
        "资源",
        "训练",
        "设置",
        "远程",
        "调试",
        "函数",
        "协议",
        "首屏",
        "承诺",
    )
    return (
        any(marker in lowered for marker in import_markers)
        and any(marker in lowered for marker in document_markers)
        and not any(marker in lowered for marker in learning_markers)
    )


def resource_lookup_query_candidates(message: str | None) -> list[str]:
    normalized_message = normalize_focus_candidate(message)
    if not normalized_message:
        return []

    candidates: list[str] = []
    seen_candidates: set[str] = set()

    def add_candidate(value: object) -> None:
        stripped = strip_resource_lookup_lead_in(value)
        cleaned = normalize_focus_candidate(stripped)
        if not cleaned:
            return
        lowered = cleaned.lower()
        if lowered in seen_candidates:
            return
        seen_candidates.add(lowered)
        candidates.append(cleaned)

    focus_hint = extract_focus_hint_from_message(normalized_message)
    if (
        focus_hint
        and not focus_looks_like_request_sentence(focus_hint)
        and not resource_lookup_clause_describes_import_action(focus_hint)
    ):
        add_candidate(focus_hint)
        rewritten_focus = rewrite_resource_lookup_terms(focus_hint)
        if rewritten_focus and rewritten_focus.lower() != focus_hint.lower():
            add_candidate(rewritten_focus)

    clauses = [
        normalize_focus_candidate(part)
        for part in re.split(r"[，,。！？!?；;\n]+", normalized_message)
    ]
    for clause in clauses:
        if not clause:
            continue
        if resource_lookup_clause_describes_import_action(clause):
            continue
        add_candidate(clause)
        rewritten_clause = rewrite_resource_lookup_terms(clause)
        if rewritten_clause and rewritten_clause.lower() != clause.lower():
            add_candidate(rewritten_clause)

    composite_terms: list[str] = []
    for term in canonical_resource_view_terms(normalized_message):
        if term not in composite_terms:
            composite_terms.append(term)
    for term in mapped_resource_lookup_phrases(normalized_message):
        if term not in composite_terms:
            composite_terms.append(term)
    for term in latin_resource_lookup_tokens(rewrite_resource_lookup_terms(normalized_message) or normalized_message):
        if term not in composite_terms:
            composite_terms.append(term)
        if len(composite_terms) >= 8:
            break
    if composite_terms:
        add_candidate(" ".join(composite_terms))

    rewritten_message = rewrite_resource_lookup_terms(normalized_message)
    if rewritten_message and rewritten_message.lower() != normalized_message.lower():
        add_candidate(rewritten_message)

    add_candidate(normalized_message)
    return candidates


def resolve_focus_hint(
    *,
    user_message: str | None,
    candidates: list[object],
    fallback_current_file: str | None = None,
    allow_message_prefix: bool = True,
) -> str | None:
    def anchor_admissible(value: object) -> bool:
        cleaned = normalize_focus_candidate(value)
        if not cleaned:
            return False
        if allow_message_prefix:
            return True
        # Memory-anchor path (2026-10-08 + real-model maturity runs): a
        # narration opening ("我的脚本 assert 失败了", "我亲自写了下面的
        # 修改（用 None 哨兵") is the learner's phrasing — coach_context
        # may still carry it as focus chrome, but it must never win the
        # persisted anchor over the grounded current-file/task focus.
        return not looks_like_narration_opening(cleaned)

    for candidate in candidates:
        if is_specific_focus_candidate(candidate) and anchor_admissible(candidate):
            return normalize_focus_candidate(candidate)
    extracted = extract_focus_hint_from_message(
        user_message,
        allow_message_prefix=allow_message_prefix,
    )
    if extracted:
        return extracted
    if fallback_current_file:
        file_focus = normalize_focus_candidate(fallback_current_file)
        if file_focus:
            return file_focus
    for candidate in candidates:
        if anchor_admissible(candidate):
            return normalize_focus_candidate(candidate)
    return None


def function_guidance_current_file_name(
    current_file: object | None,
    *,
    scenario: str | None,
) -> str:
    current_file_payload = normalize_current_file_payload(current_file)
    if current_file_payload is None:
        return ""
    current_file_name = (
        str(current_file_payload.get("path") or "").replace("\\", "/").rsplit("/", 1)[-1]
    )
    if scenario == "function_guidance" and not is_code_like_current_file(current_file_payload):
        return ""
    return current_file_name


def function_guidance_entry_points(
    entry_points: object | None,
    *,
    scenario: str | None,
) -> list[str]:
    if not isinstance(entry_points, list) or not entry_points:
        return []
    cleaned_entry_points = [str(item).strip() for item in entry_points if str(item).strip()]
    if scenario != "function_guidance":
        return cleaned_entry_points
    return [entry_point for entry_point in cleaned_entry_points if is_code_like_entry_point(entry_point)]


def coach_context_scenario_value(coach_context: dict[str, object] | None) -> str:
    if not isinstance(coach_context, dict):
        return ""
    raw_candidates: list[object] = [coach_context.get("scenario")]
    for key in ("coaching_state", "coach_context", "coach_turn"):
        nested = coach_context.get(key)
        if isinstance(nested, dict):
            raw_candidates.append(nested.get("scenario"))
    for candidate in raw_candidates:
        normalized = str(candidate or "").strip()
        if normalized:
            return normalized
    return ""


def infer_sequence_guidance_scenario(sequence: dict[str, object] | None) -> str:
    if not isinstance(sequence, dict):
        return ""
    explicit = str(sequence.get("scenario") or "").strip()
    if explicit in GUIDED_SEQUENCE_SCENARIOS:
        return explicit
    evidence_bits = [
        str(sequence.get("title") or "").strip(),
        str(sequence.get("source") or "").strip(),
        str(sequence.get("boundary_sentinel") or "").strip(),
    ]
    raw_steps = sequence.get("steps")
    if isinstance(raw_steps, list):
        for item in raw_steps[:6]:
            if not isinstance(item, dict):
                continue
            evidence_bits.append(str(item.get("label") or "").strip())
            evidence_bits.append(str(item.get("text") or item.get("body") or "").strip())
    inferred = infer_message_coaching_scenario(
        " ".join(bit for bit in evidence_bits if bit).strip(),
        default="general",
    )
    return inferred if inferred in GUIDED_SEQUENCE_SCENARIOS else ""


def sequence_visible_follow_up_copy(
    scenario: str,
    *,
    title: str,
    response_language: str | None,
) -> tuple[str, str, str, str]:
    if scenario == "remote_workspace":
        close_line = localized_text(
            "For the smallest next move, tell me your current workspace label, path, or the exact step that feels unclear, and I'll keep coaching from this same sequence.",
            "现在先做最小验证：告诉我你当前的工作区标签、路径，或者你正卡在哪一步，我就按同一套顺序继续带你走。",
            response_language,
        )
        summary = f"Reuse the exact {title} sequence from the library and keep the reply grounded."
        next_step = "Ask for the learner's current workspace evidence or the exact step that feels unclear."
        teaching_note = "When the provider blanks, keep the same grounded sequence visible and continue from that lane."
        return close_line, summary, next_step, teaching_note
    if scenario == "debug_loop":
        close_line = localized_text(
            "For the smallest next move, tell me the breakpoint file, stack frame, watch value, or the exact debug-loop step that feels unclear, and I'll keep coaching from this same loop.",
            "现在先做最小验证：告诉我断点所在文件、当前 stack frame、watch value，或者 debug loop 里哪一步开始不符合预期，我就沿着同一条调试链继续带你走。",
            response_language,
        )
        summary = (
            f"Reuse the exact {title} sequence from the library and keep the reply anchored on the current VS Code debug loop."
        )
        next_step = (
            "Ask for the breakpoint file, current stack frame, watch value, or the exact debug-loop step that feels unclear."
        )
        teaching_note = (
            "When the provider blanks, keep the same debug loop visible and continue from the same breakpoint evidence."
        )
        return close_line, summary, next_step, teaching_note
    if scenario == "function_guidance":
        close_line = localized_text(
            "For the smallest next move, tell me the function name, one call site, or which hover / signature help / definition detail still feels unclear, and I'll keep coaching from this same function-guidance lane.",
            "现在先做最小验证：告诉我函数名、一个 call site，或者 hover / signature help / definition 里哪一处还没看懂，我就沿着同一条 function-guidance 主线继续带你走。",
            response_language,
        )
        summary = (
            f"Reuse the exact {title} sequence from the library and keep the reply anchored on one live call site."
        )
        next_step = (
            "Ask for the function name, one call site, or the hover / signature help / definition evidence that still feels unclear."
        )
        teaching_note = (
            "When the provider blanks, keep the same function-contract sequence visible and continue from one call site."
        )
        return close_line, summary, next_step, teaching_note
    close_line = localized_text(
        "For the smallest next move, tell me the exact step that feels unclear, and I'll keep coaching from this same sequence.",
        "现在先做最小验证：告诉我哪一步最不确定，我就沿着同一套顺序继续带你走。",
        response_language,
    )
    summary = f"Reuse the exact {title} sequence from the library and keep the reply visible."
    next_step = "Ask for the exact step that feels unclear."
    teaching_note = "When the provider blanks, keep the same sequence visible and continue from that lane."
    return close_line, summary, next_step, teaching_note


def build_local_sequence_visible_fallback(
    *,
    coach_context: dict[str, object] | None,
    response_language: str | None,
) -> dict[str, str] | None:
    if not isinstance(coach_context, dict):
        return None
    raw_sequences = coach_context.get("resource_sequence_guidance")
    if not isinstance(raw_sequences, list) or not raw_sequences:
        return None
    first_sequence = raw_sequences[0]
    if not isinstance(first_sequence, dict):
        return None
    raw_steps = first_sequence.get("steps")
    if not isinstance(raw_steps, list):
        return None
    steps: list[tuple[str, str]] = []
    for item in raw_steps[:6]:
        if not isinstance(item, dict):
            continue
        label = str(item.get("label") or "").strip()
        text = str(item.get("text") or item.get("body") or "").strip()
        if not label or not text:
            continue
        steps.append((label, text))
    if len(steps) < 2:
        return None
    title = str(first_sequence.get("title") or "the library sequence").strip()
    coach_scenario = coach_context_scenario_value(coach_context)
    sequence_scenario = infer_sequence_guidance_scenario(first_sequence)
    if (
        coach_scenario in GUIDED_SEQUENCE_SCENARIOS
        and sequence_scenario
        and sequence_scenario != coach_scenario
    ):
        return None
    effective_scenario = (
        coach_scenario
        if coach_scenario in GUIDED_SEQUENCE_SCENARIOS
        else sequence_scenario
    )
    boundary = str(first_sequence.get("boundary_sentinel") or "").strip()
    close_line, summary, next_step, teaching_note = sequence_visible_follow_up_copy(
        effective_scenario,
        title=title,
        response_language=response_language,
    )
    if prefers_chinese(response_language):
        lines = [f"我先按资料库里的原始顺序把 {title} 摆出来，不额外加步骤：", ""]
        for label, text in steps:
            lines.append(f"- **{label}**：{text}")
        if boundary:
            lines.append("")
            lines.append(f"边界哨兵：**{boundary}**。")
        lines.append("")
        lines.append(close_line)
    else:
        lines = [f"I'll restate the exact {title} sequence from the library before we continue:", ""]
        for label, text in steps:
            lines.append(f"- **{label}**: {text}")
        if boundary:
            lines.append("")
            lines.append(f"Boundary sentinel: **{boundary}**.")
        lines.append("")
        lines.append(close_line)
    reply = "\n".join(lines).strip()
    resume_thread = build_resume_thread_text(
        summary,
        next_step,
        response_language=response_language,
    )
    return {
        "reply": reply,
        "summary": summary,
        "next_step": next_step,
        "teaching_note": teaching_note,
        "resume_thread": resume_thread,
    }


def reply_explicitly_lists_prepared_sequence(
    reply: str,
    *,
    coach_context: dict[str, object] | None,
) -> bool:
    if not isinstance(coach_context, dict):
        return True
    raw_sequences = coach_context.get("resource_sequence_guidance")
    if not isinstance(raw_sequences, list) or not raw_sequences:
        return True
    if re.search(
        r"(^|\n)\s*(?:[-*]\s*)?(?:Step\s*\d+|第\s*[0-9一二三四五六七八九十]+\s*步|\d+\.)",
        str(reply or ""),
        re.IGNORECASE | re.MULTILINE,
    ):
        return True
    return False


def guided_lane_visible_summary(
    scenario: str,
    *,
    response_language: str | None,
) -> str:
    normalized = str(scenario or "").strip().lower()
    if normalized == "remote_workspace":
        return localized_text(
            "Establish the VS Code remote workspace boundary before widening the lesson.",
            "先建立 VS Code remote workspace 的边界，再扩大这一轮教学。",
            response_language,
        )
    if normalized == "debug_loop":
        return localized_text(
            "Build one trustworthy VS Code debug loop before widening the investigation.",
            "先建立一条可信的 VS Code debug loop，再扩大这一轮排查。",
            response_language,
        )
    if normalized == "function_guidance":
        return localized_text(
            "Anchor function guidance to one live call site before widening the explanation.",
            "先把 function guidance 锚定到一个真实 call site，再扩展说明。",
            response_language,
        )
    return ""


def function_guidance_visible_repair_reply_parts(
    coach_context: dict[str, object] | None,
    *,
    response_language: str | None,
) -> tuple[str, str]:
    chinese = prefers_chinese(response_language)
    if isinstance(coach_context, dict):
        starter = coach_context.get("function_guidance_starter")
        if isinstance(starter, dict) and str(starter.get("status") or "").strip() == "ready":
            call_site_path = str(starter.get("call_site_path") or "").strip() or "the prepared call site"
            definition_path = str(starter.get("definition_path") or "").strip() or "the prepared definition"
            symbol = (
                str(starter.get("definition_symbol") or "").strip()
                or str(starter.get("call_site_symbol") or "").strip()
                or "the prepared function"
            )
            if chinese:
                return (
                    f"这一轮我会先把函数理解锚定在准备好的 live call site `{call_site_path}`，再用 hover、signature help 和 Go to Definition 读稳 `{symbol}` 的 contract。",
                    f"下一步：打开 `{call_site_path}`，把光标放到 `{symbol}` 上，先看 hover 和 signature help，再跳到 `{definition_path}` 说清参数 contract 和返回 contract。",
                )
            return (
                f"I will keep this anchored to the prepared live call site in `{call_site_path}`, then use hover, signature help, and Go to Definition to read `{symbol}` with a stable contract.",
                f"Next step: open `{call_site_path}`, place the cursor on `{symbol}`, check hover and signature help, then jump to `{definition_path}` and name the parameter and return contract.",
            )
    if chinese:
        return (
            "这一轮先只围绕一个真实 call site 读函数 contract。先用 hover、signature help 和 Go to Definition 看清它要什么、返回什么，再决定要不要展开实现。",
            "下一步：带回函数名、它期望什么，以及哪个 call site 证明了这个判断。",
        )
    return (
        "I will keep this turn anchored to one live call site and read the function contract before widening the explanation. Use hover, signature help, and Go to Definition to confirm what the function expects and what it returns.",
        "Next step: return the function name, what it expects, and which call site proves that reading.",
    )


def build_guided_lane_visible_fallback(
    *,
    scenario: str,
    response_language: str | None,
    coach_context: dict[str, object] | None,
) -> dict[str, str] | None:
    normalized = str(scenario or "").strip().lower()
    if normalized not in GUIDED_VISIBLE_REPAIR_SCENARIOS:
        return None
    summary = guided_lane_visible_summary(normalized, response_language=response_language)
    next_step = ""
    if normalized == "remote_workspace":
        if prefers_chinese(response_language):
            lines = [
                "这一轮先只守住 VS Code remote workspace 的边界。先讲清工作区边界和文件到底落在哪台机器上，再做一个最小验证动作，确认 Trainer 不会越界写错地方。",
                "下一步：在你当前的 VS Code 窗口里，给我一个能证明工作区落点的真实信号，比如 Explorer 里的路径、终端里的 `pwd`，或者左下角的 remote host 标签。",
            ]
        else:
            lines = [
                "I will keep this turn inside one real VS Code remote lane and lock the workspace boundary first. Teach where the files actually live, then do one minimal verification move before any wider setup talk.",
                "Next step: return one real boundary signal from the current VS Code window, such as an Explorer path, `pwd`, or the remote host label.",
            ]
        next_step = local_continuation_step_for_scenario(normalized, response_language)
    elif normalized == "debug_loop":
        if prefers_chinese(response_language):
            lines = [
                "这一轮先只搭一条可信的 VS Code debug loop。先定一个 breakpoint 或 `launch.json` 动作，只停一次，只核对一个 value、branch 或 stack frame。",
                "下一步：先选一个 breakpoint 或 `launch.json` 动作，再告诉我你准备停在哪里，以及要核对哪一个 value、branch 或 stack frame。",
            ]
        else:
            lines = [
                "I will keep this turn inside one trustworthy VS Code debug loop. Pick one breakpoint or one `launch.json` move, pause once, and inspect one value, branch, or stack frame before widening anything.",
                "Next step: choose one breakpoint or `launch.json` move, then tell me where you will pause and what single value, branch, or stack frame you expect to inspect there.",
            ]
        next_step = local_continuation_step_for_scenario(normalized, response_language)
    else:
        lines = list(
            function_guidance_visible_repair_reply_parts(
                coach_context,
                response_language=response_language,
            )
        )
        next_step = lines[1] if len(lines) > 1 else ""
    next_step = strip_visible_next_step_prefix(next_step or (lines[1] if len(lines) > 1 else ""))
    if next_step[:1].isascii() and next_step[:1].islower():
        # Stripping a "Next step:" label leaves a mid-sentence remainder;
        # the structured next step is a standalone sentence, so restore the
        # sentence-initial capital (same rule as normalize_visible_coach_text).
        next_step = f"{next_step[:1].upper()}{next_step[1:]}"
    teaching_note = localized_text(
        "When visible coach text drifts across guided lanes, rebuild the answer from the active lane before persisting it.",
        "当可见教练回复串到别的 guided lane 时，先按当前主线重建回答，再把结果持久化。",
        response_language,
    )
    reply = "\n\n".join(part for part in lines if str(part or "").strip()).strip()
    resume_thread = build_resume_thread_text(
        summary,
        next_step,
        response_language=response_language,
    )
    return {
        "reply": reply,
        "summary": summary,
        "next_step": next_step,
        "teaching_note": teaching_note,
        "resume_thread": resume_thread,
    }


def guided_lane_visible_reply_is_generic(value: object) -> bool:
    cleaned = normalize_visible_coach_text(value) or str(value or "").strip()
    if not cleaned:
        return True
    lowered = re.sub(r"\s+", " ", cleaned).casefold()
    if len(cleaned) <= 10:
        return True
    generic_replies = {
        "ok",
        "okay",
        "got it",
        "sounds good",
        "好的",
        "好",
        "明白",
        "收到",
        "继续",
    }
    return lowered in generic_replies


def build_guided_lane_stable_visible_reply(
    *,
    scenario: str,
    response_language: str | None,
    coach_context: dict[str, object] | None,
) -> dict[str, str] | None:
    fallback = build_guided_lane_visible_fallback(
        scenario=scenario,
        response_language=response_language,
        coach_context=coach_context,
    )
    if fallback is None:
        return None
    return fallback


def guided_lane_visible_reply_has_foreign_markers(
    value: object,
    *,
    scenario: str | None,
) -> bool:
    normalized_scenario = str(scenario or "").strip().lower()
    if normalized_scenario not in GUIDED_VISIBLE_REPAIR_SCENARIOS:
        return False
    cleaned = normalize_visible_coach_text(value) or str(value or "").strip()
    if not cleaned:
        return False
    lowered = re.sub(r"\s+", " ", cleaned).casefold()
    marker_map = guided_lane_visible_marker_map()
    for lane, markers in marker_map.items():
        if lane == normalized_scenario:
            continue
        for marker in markers:
            if marker.casefold() in lowered:
                return True
    return False


def active_thread_scenario_value(active_thread: object | None) -> str:
    if active_thread is None:
        return ""
    if isinstance(active_thread, dict):
        return str(active_thread.get("scenario") or "").strip()
    return str(getattr(active_thread, "scenario", "") or "").strip()


def message_requests_lane_continuation(message: str | None) -> bool:
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered:
        return False
    compact = re.sub(r"[\s\.,!?:;\"'(){}\[\]/\\_-]+", "", lowered)
    if compact in {
        "continue",
        "continueplease",
        "pleasecontinue",
        "goon",
        "keepgoing",
        "carryon",
        "whatnext",
        "nextstep",
        "继续",
        "请继续",
        "继续吧",
        "继续一下",
        "继续一会",
        "继续这条线",
        "继续这一条线",
        "继续这个",
        "继续这一轮",
        "继续当前主线",
        "接着",
        "接着来",
        "接下来",
        "然后呢",
        "下一步",
        "下一步呢",
        "再往下",
    }:
        return True
    if re.search(r"\bcontinue(?:\s+\w+){0,4}\s+(?:lane|thread)\b", lowered):
        return True
    return any(
        marker in lowered
        for marker in (
            "same lane",
            "same thread",
            "current lane",
            "current thread",
            "live thread",
            "last step",
            "do not restart",
            "don't restart",
            "continue from the",
            "continue from there",
            "continue from that",
            "continue from last",
            "continue from the last",
            "continue from same",
            "continue the lane",
            "continue this lane",
            "pick up from there",
            "pick up from the",
            "stay on the same",
            "stay on that same",
            "keep this going",
            "keep it narrow",
        )
    )


def message_is_relationship_reentry(message: str | None) -> bool:
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered:
        return False
    compact = re.sub(r"[\s\.,!?:;\"'(){}\[\]/\\_\-，。！？、：；]+", "", lowered)
    return compact in {
        "hello",
        "hi",
        "hey",
        "hellotrainer",
        "hitrainer",
        "goodmorning",
        "goodafternoon",
        "goodevening",
        "你好",
        "您好",
        "嗨",
        "哈喽",
        "早上好",
        "下午好",
        "晚上好",
    }


def message_keeps_existing_thread(message: str | None) -> bool:
    return message_requests_lane_continuation(message) or message_is_relationship_reentry(message)


def normalize_active_view_name(active_view: str | None) -> str:
    normalized = str(active_view or "").strip().lower()
    return (
        normalized
        if normalized in {"coach", "plan", "resources", "training", "progress", "settings"}
        else ""
    )


def active_view_owns_turn_lane(active_view: str | None) -> bool:
    return normalize_active_view_name(active_view) in {
        "plan",
        "resources",
        "training",
        "settings",
    }


def extract_lane_continuation_step(text: str | None) -> str:
    normalized = " ".join(str(text or "").split()).strip()
    if not normalized:
        return ""
    lower_normalized = normalized.lower()
    case_insensitive_markers = (
        "if you stay here,",
        "if you continue here,",
        "next:",
    )
    for marker in case_insensitive_markers:
        index = lower_normalized.find(marker)
        if index >= 0:
            candidate = normalized[index + len(marker) :].strip(" ,:;\uFF0C\u3002\uFF1A")
            if candidate:
                return candidate
    markers = (
        "\u5982\u679c\u7ee7\u7eed\u7559\u5728\u8fd9\u91cc\uff0c\u8bf7",
        "\u5982\u679c\u4f60\u7ee7\u7eed\u7559\u5728\u8fd9\u91cc\uff0c",
        "\u7ee7\u7eed\u6cbf\u7740\u5df2\u4fdd\u5b58\u7684\u4e3b\u7ebf\u63a8\u8fdb\u3002\u4e0b\u4e00\u6b65\uff1a",
        "\u7ee7\u7eed\u6cbf\u7740\u5df2\u4fdd\u5b58\u7684\u4e3b\u7ebf\u63a8\u8fdb\uff0c\u4e0b\u4e00\u6b65\uff1a",
        "\u7ee7\u7eed\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u63a8\u8fdb\u3002\u4e0b\u4e00\u6b65\uff1a",
        "\u7ee7\u7eed\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u63a8\u8fdb\uff0c\u4e0b\u4e00\u6b65\uff1a",
        "\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u7ee7\u7eed\u3002\u4e0b\u4e00\u6b65\uff1a",
        "\u6cbf\u7740\u5f53\u524d\u4e3b\u7ebf\u7ee7\u7eed\uff0c\u4e0b\u4e00\u6b65\uff1a",
        "\u4e0b\u4e00\u6b65\uff1a",
    )
    for marker in markers:
        index = normalized.find(marker)
        if index >= 0:
            candidate = normalized[index + len(marker) :].strip(" ,:;\uFF0C\u3002\uFF1A")
            if candidate:
                return candidate
    lowered = normalized.lower()
    if (
        "switch provider or gateway" in lowered
        or "\u5148\u5207\u6362 provider \u6216 gateway" in normalized
        or "\u5148\u5207\u6362 provider / gateway" in normalized
    ):
        return ""
    return normalized


def continuation_step_needs_local_repair(text: str | None) -> bool:
    normalized = " ".join(str(text or "").split()).strip()
    if not normalized:
        return True
    lowered = normalized.casefold()
    provider_blocker_fragments = (
        "switch provider or gateway",
        "continue this debug lesson in english first",
        "continue this lesson in english first",
        "continue this coaching turn in english first",
        "先切换 provider",
        "先用 english",
        "先用 english 完成",
        "先用 english 继续",
        "回来继续 coach thread",
        "继续 coach thread",
    )
    if any(fragment in lowered or fragment in normalized for fragment in provider_blocker_fragments):
        return True
    extracted = extract_lane_continuation_step(normalized)
    if not extracted:
        return True
    return extracted != normalized


def generic_guided_review_fallback_needs_repair(text: str | None) -> bool:
    normalized = " ".join(str(text or "").split()).strip().lower()
    if not normalized:
        return False
    generic_fallbacks = (
        "ignore secondary issues and only name the first fix plus one verification.",
        "ignore secondary issues and only describe the first fix plus one verification.",
    )
    return any(fragment in normalized for fragment in generic_fallbacks)


def local_continuation_step_for_scenario(
    scenario: str,
    response_language: str | None,
) -> str:
    normalized = str(scenario or "").strip().lower()
    if normalized == "remote_workspace":
        return localized_text(
            "Return one real boundary signal from the current VS Code window, such as an Explorer path, `pwd`, or the remote host label.",
            "\u5728\u4f60\u5f53\u524d\u7684 VS Code \u7a97\u53e3\u91cc\uff0c\u5e26\u56de\u4e00\u4e2a\u80fd\u8bc1\u660e\u5de5\u4f5c\u533a\u843d\u70b9\u7684\u771f\u5b9e\u4fe1\u53f7\uff0c\u6bd4\u5982 Explorer \u91cc\u7684\u8def\u5f84\u3001\u7ec8\u7aef\u91cc\u7684 `pwd`\uff0c\u6216\u8005\u5de6\u4e0b\u89d2\u7684 remote host \u6807\u7b7e\u3002",
            response_language,
        )
    if normalized == "debug_loop":
        return localized_text(
            "Tell me where you will pause first and which single value, branch, or stack frame you expect to inspect.",
            "告诉我你会先停在哪个断点，以及准备先检查哪一个值、分支或 stack frame。",
            response_language,
        )
    if normalized == "function_guidance":
        return localized_text(
            "Give me the function name and one call site you can open right now.",
            "给我函数名，以及你现在就能打开的一个 call site。",
            response_language,
        )
    if normalized == "project_adaptation":
        return localized_text(
            "Tell me what must stay stable, what must change, and the first boundary you want to adapt.",
            "告诉我什么必须保持稳定、什么必须变化，以及你想先适配的第一条边界。",
            response_language,
        )
    return ""


def inherit_active_thread_scenario_for_continuation(
    resolved_scenario: str,
    *,
    message: str | None,
    active_thread: object | None,
) -> str:
    if resolved_scenario != "general":
        return resolved_scenario
    if not message_keeps_existing_thread(message):
        return resolved_scenario
    active_thread_scenario = active_thread_scenario_value(active_thread)
    if active_thread_scenario and active_thread_scenario != "general":
        return active_thread_scenario
    return resolved_scenario


def preserve_requested_domain_scenario(
    *,
    requested_scenario: str,
    decided_scenario: str,
) -> str:
    first_class_domain_scenarios = {
        "remote_workspace",
        "debug_loop",
        "function_guidance",
    }
    generic_teaching_scenarios = {
        "general",
        "review",
        "idea_implementation",
        "project_idea",
        "principle",
        "plan",
        "task",
        "next_task",
        "guided",
        "concept_teaching",
        "planning",
        "engineering_challenge",
        "principle_explanation",
    }
    if (
        requested_scenario in first_class_domain_scenarios
        and decided_scenario not in first_class_domain_scenarios
        and decided_scenario in generic_teaching_scenarios
    ):
        return requested_scenario
    if requested_scenario not in {
        "remote_workspace",
        "debug_loop",
        "function_guidance",
        "idea_implementation",
        "project_adaptation",
        "project_sourcing",
        "project_idea",
        "principle",
    }:
        return decided_scenario
    if decided_scenario in {requested_scenario, "onboarding"}:
        return decided_scenario
    if requested_scenario == "principle" and decided_scenario == "review":
        return decided_scenario
    if decided_scenario in {"general", "review"}:
        return requested_scenario
    return decided_scenario


def should_preserve_active_thread_for_scenario(
    resolved_scenario: str,
    active_thread: object | None,
) -> bool:
    if active_thread is None:
        return False
    active_thread_scenario = ""
    if isinstance(active_thread, dict):
        active_thread_scenario = str(active_thread.get("scenario") or "").strip()
    else:
        active_thread_scenario = str(getattr(active_thread, "scenario", "") or "").strip()
    if resolved_scenario == "general" or not active_thread_scenario:
        return True
    if active_thread_scenario == resolved_scenario:
        return True
    guided_domain_packs = {"remote_workspace", "debug_loop", "function_guidance"}
    if resolved_scenario in guided_domain_packs or active_thread_scenario in guided_domain_packs:
        return False
    return True


def active_view_coaching_lane_override(
    *,
    active_view: str | None,
    snapshot: WorkbenchSnapshot,
    response_language: str | None,
) -> tuple[str, str] | None:
    normalized = normalize_active_view_name(active_view)
    if not normalized or normalized == "coach":
        return None

    if normalized == "plan":
        plan = snapshot.plan
        active_stage = (
            next(
                (
                    stage
                    for stage in plan.stages
                    if stage.id == plan.current_stage_id or stage.status == "active"
                ),
                plan.stages[0] if plan.stages else None,
            )
            if plan is not None
            else None
        )
        lane = live_plan_lane_copy(
            plan=plan,
            runtime=coach_focus_runtime_from_snapshot(snapshot),
            existing=coach_focus_runtime_from_snapshot(snapshot),
            stage_title=str(active_stage.title or "").strip() if active_stage else "",
        )
        stage_title = lane["label"]
        summary = localized_text(lane["en"], lane["zh"], response_language)
        next_step = localized_text(
            (
                "Explain why this stage is now, what counts as done, and whether the current result is ready to become formal evidence."
                if stage_title
                else "Turn the goal into a formal plan with stage, why now, verify method, and the next smallest step."
            ),
            (
                "先说明这一阶段为什么是现在、怎样算完成，以及当前结果是否已经够格变成正式 evidence。"
                if stage_title
                else "先把目标压成正式计划，至少说清阶段、why now、verify method 和下一步。"
            ),
            response_language,
        )
        return summary, next_step

    if normalized == "resources":
        summary = localized_text(
            "Current lane: stay inside Resources and decide the next material to open, download, or reorganize.",
            "当前先留在 Resources 这条主线上，决定下一份该打开、下载或整理的资料。",
            response_language,
        )
        next_step = localized_text(
            "Locate the most relevant material, decide whether it should be opened or downloaded next, then say where it belongs under sources, knowledge, or cards.",
            "先定位最相关的资料，判断它下一步该打开还是下载，再说明它应当归到 sources、knowledge 还是 cards。",
            response_language,
        )
        return summary, next_step

    if normalized == "training":
        review = active_training_review(snapshot.memory, normalized)
        if review is not None:
            summary = localized_text(
                f"Current recall review: {review.title or review.focus_area}.",
                f"当前复习：{review.title or review.focus_area}。",
                response_language,
            )
            next_step = review.guardrail or review.next_self_implementation_rule
            return summary, next_step
        active_training_routing = getattr(snapshot.memory, "active_training_card_routing", None)
        active_card = (
            active_training_routing.selected_card
            if active_training_routing and active_training_routing.selected_card is not None
            else None
        )
        leftover_runtime = coach_focus_runtime_from_snapshot(snapshot)
        lane = live_training_lane_copy(
            plan=snapshot.plan,
            task=snapshot.current_task,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            task_title=snapshot.current_task.title if snapshot.current_task else "",
            card_title=str(active_card.title or "").strip() if active_card else "",
        )
        summary = localized_text(lane["en"], lane["zh"], response_language)
        next_step = localized_text(
            (
                "Stay inside Learn -> Try -> Verify -> Reflect -> Return. "
                "Study the current card first, then answer the prompt or record one visible verification result."
            ),
            (
                "先留在 Learn -> Try -> Verify -> Reflect -> Return 这条训练闭环里。"
                "先学当前卡片，再回答题目或记录一条可见的验证结果。"
            ),
            response_language,
        )
        return summary, next_step

    if normalized == "settings":
        summary = localized_text(
            "Current lane: stay inside Settings and verify provider, model, protocol, and runtime truth.",
            "当前先留在 Settings 这条主线上，核对 provider、model、protocol 和 runtime 的真实状态。",
            response_language,
        )
        next_step = localized_text(
            "Check what is truly available now, what is degraded, and which exact configuration detail must be fixed before resuming teaching.",
            "先核对现在真正可用的能力、哪些地方处于降级状态，以及恢复教学前必须修好的那一项配置。",
            response_language,
        )
        return summary, next_step

    return None


def apply_pedagogy_snapshot(
    *,
    snapshot: WorkbenchSnapshot,
    learner_state: LearnerState | None,
    teaching_decision: TeachingDecision | None,
    affect_state: AffectState | None = None,
    tone_decision: ToneDecision | None = None,
    implementation_guide: ImplementationGuide | None = None,
    project_ideas: list[ProjectIdea] | None = None,
    project_adaptation_guide: ProjectAdaptationGuide | None = None,
    project_sources: list[ProjectSourceSuggestion] | None = None,
    principle_notes: PrincipleNotes | None = None,
    selected_teaching_assets: list[TeachingKnowledgeAsset] | None = None,
    exercise_prompt: dict[str, object] | None = None,
) -> None:
    snapshot.learner_state = learner_state
    snapshot.teaching_decision = teaching_decision
    snapshot.affect_state = affect_state
    snapshot.tone_decision = tone_decision
    snapshot.implementation_guide = implementation_guide
    snapshot.project_ideas = list(project_ideas or [])
    snapshot.project_adaptation_guide = project_adaptation_guide
    snapshot.project_sources = list(project_sources or [])
    snapshot.principle_notes = principle_notes
    snapshot.selected_teaching_assets = list(selected_teaching_assets or [])
    snapshot.exercise_prompt = dict(exercise_prompt) if exercise_prompt is not None else None
    workspace = dict(snapshot.memory.workspace) if isinstance(snapshot.memory.workspace, dict) else {}
    if exercise_prompt is not None:
        workspace["exercise_prompt"] = dict(exercise_prompt)
    else:
        workspace.pop("exercise_prompt", None)
    snapshot.memory.workspace = workspace


def model_learner_state(payload: object) -> LearnerState | None:
    if payload is None:
        return None
    if isinstance(payload, LearnerState):
        return payload
    if is_dataclass(payload) and not isinstance(payload, type):
        payload = asdict(payload)
    if hasattr(payload, "__dict__"):
        payload = payload.__dict__
    if isinstance(payload, dict):
        learner_signal = str(payload.get("learner_signal", "steady") or "steady")
        hint_depth = str(payload.get("preferred_hint_depth", "medium") or "medium")
        normalized_hint_depth = (
            "small"
            if hint_depth in {"guided", "small"}
            else "medium"
            if hint_depth in {"balanced", "medium"}
            else "expanded"
            if hint_depth in {"direct", "expanded"}
            else "medium"
        )
        return LearnerState.model_validate(
            {
                "current_confidence": float(payload.get("current_confidence", 0.5) or 0.5),
                "frustration_level": float(payload.get("frustration_level", 0.0) or 0.0),
                "attempt_count_recent": int(payload.get("attempt_count_recent", 0) or 0),
                "needs_rescue": bool(payload.get("needs_rescue", False)),
                "needs_review": bool(payload.get("needs_review", False)),
                "preferred_hint_depth": normalized_hint_depth,
                "learner_signal": learner_signal
                if learner_signal in {"steady", "blocked", "uncertain", "curious"}
                else "steady",
                "active_focus": str(payload.get("active_focus", "") or ""),
                "evidence": [str(item) for item in payload.get("evidence", []) if str(item).strip()],
            }
        )
    return None


def model_teaching_decision(payload: object) -> TeachingDecision | None:
    if payload is None:
        return None
    if isinstance(payload, TeachingDecision):
        return payload
    if is_dataclass(payload) and not isinstance(payload, type):
        payload = asdict(payload)
    if hasattr(payload, "__dict__"):
        payload = payload.__dict__
    if isinstance(payload, dict):
        mode = str(payload.get("mode", "guided") or "guided")
        return TeachingDecision.model_validate(
            {
                "mode": mode
                if mode
                in {
                    "onboarding",
                    "idea_implementation",
                    "project_idea_mining",
                    "project_adaptation",
                    "planning",
                    "concept_teaching",
                    "engineering_challenge",
                    "review_reflection",
                    "project_sourcing",
                    "principle_explanation",
                    "guided",
                    "scaffold",
                    "balanced",
                    "direct_rescue",
                    "challenge",
                    "reflection",
                }
                else "guided",
                "reason": str(payload.get("reason", "") or ""),
                "primary_goal": str(payload.get("primary_goal", "") or ""),
                "lesson_shape": str(payload.get("lesson_shape", "") or ""),
                "exercise_shape": str(payload.get("exercise_shape", "") or ""),
                "teaching_strategy": str(payload.get("teaching_strategy", "") or ""),
                "closing_move": str(payload.get("closing_move", "") or ""),
                "artifact_priority": [
                    str(item) for item in payload.get("artifact_priority", []) if str(item).strip()
                ],
                "should_end_with_question": bool(payload.get("should_end_with_question", False)),
                "should_generate_exercise": bool(payload.get("should_generate_exercise", False)),
                "should_reveal_code": bool(payload.get("should_reveal_code", False)),
                "should_produce_plan_artifact": bool(
                    payload.get("should_produce_plan_artifact", False)
                ),
                "should_trigger_deep_analysis": bool(
                    payload.get("should_trigger_deep_analysis", False)
                ),
                "should_focus_on_implementation_steps": bool(
                    payload.get("should_focus_on_implementation_steps", True)
                ),
                "turn_mode": str(payload.get("turn_mode", "") or ""),
                "turn_source": str(payload.get("turn_source", "") or ""),
                "turn_confidence": str(payload.get("turn_confidence", "") or ""),
                "turn_allow_question": bool(payload.get("turn_allow_question", True)),
                "turn_allow_formal_task": bool(payload.get("turn_allow_formal_task", False)),
                "turn_allow_formal_plan": bool(payload.get("turn_allow_formal_plan", False)),
                "turn_allow_review": bool(payload.get("turn_allow_review", False)),
                "turn_may_interrupt": bool(payload.get("turn_may_interrupt", False)),
                "closed_book_assessment": bool(
                    payload.get("closed_book_assessment", False)
                ),
                "assessment_revealed_answer": bool(
                    payload.get("assessment_revealed_answer", False)
                ),
                "tone_profile": str(payload.get("tone_profile", "steady") or "steady"),
                "focus_area": str(
                    payload.get("focus_area") or payload.get("focusArea") or ""
                ),
            }
        )
    return None


def task_training_concepts(
    task: TaskSpec | None,
    *,
    snapshot: WorkbenchSnapshot | None = None,
    plan: LearningPlan | None = None,
    runtime: dict[str, object] | None = None,
) -> list[str]:
    if task is None:
        return []
    leftover_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
    metadata = task.metadata if isinstance(task.metadata, dict) else {}
    raw_concepts = metadata.get("concepts")
    concepts = (
        [str(item).strip() for item in raw_concepts if str(item).strip()]
        if isinstance(raw_concepts, list)
        else []
    )
    return live_task_training_concepts(
        plan=plan if plan is not None else (snapshot.plan if snapshot is not None else None),
        task=task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        concepts=concepts,
        task_title=task.title,
    )


def live_current_task_focus(
    snapshot: WorkbenchSnapshot | None,
    *,
    fallback: str = "",
    runtime: dict[str, object] | None = None,
) -> str:
    leftover_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
    task = snapshot.current_task if snapshot is not None else None
    return live_task_focus_area(
        plan=snapshot.plan if snapshot is not None else None,
        task=task,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=task.title if task else "",
        fallback=fallback,
    )
