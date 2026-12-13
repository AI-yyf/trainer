"""Deterministic snapshot of current workspace structure for coaching prompts."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ....core.models import (
    MemorySnapshot,
    TurnRequest,
    WorkspaceUnderstandingSnapshot,
)

_CODE_SUFFIXES = frozenset({"py", "ts", "tsx", "js", "jsx", "json", "yaml", "yml", "toml", "go", "rs"})
_NOTE_SUFFIXES = frozenset({"md", "markdown", "txt", "rst"})


@dataclass(slots=True)
class _WorkspaceSignal:
    file_path: str
    signal_type: str
    detail: str


def _unique_strings(values: list[str], *, limit: int) -> list[str]:
    unique: list[str] = []
    seen: set[str] = set()
    for value in values:
        cleaned = str(value or "").strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        unique.append(cleaned)
        if len(unique) >= limit:
            break
    return unique


def _path_kind(value: str) -> str:
    lowered = value.lower()
    suffix = value.rsplit(".", 1)[-1].lower() if "." in value else ""
    if "test" in lowered:
        return "test"
    if suffix in _CODE_SUFFIXES:
        return "code"
    if suffix in _NOTE_SUFFIXES:
        return "note"
    return "other"


def _resource_paths_by_kind(requested_resource_paths: object, *, path_kind: str) -> list[str]:
    if not isinstance(requested_resource_paths, list):
        return []
    matched = [
        cleaned
        for item in requested_resource_paths
        if (cleaned := str(item or "").strip()) and _path_kind(cleaned) == path_kind
    ]
    return _unique_strings(matched, limit=4)


def _collect_signals(
    request: TurnRequest,
    memory_snapshot: MemorySnapshot | None,
) -> list[_WorkspaceSignal]:
    current_file = request.current_file
    signals: list[_WorkspaceSignal] = []
    if current_file is not None:
        if current_file.diagnostics:
            signals.append(_WorkspaceSignal(current_file.path, "diagnostic_cluster", current_file.diagnostics[0]))
        has_test_anchor = any(
            isinstance(path, str) and "test" in path.lower()
            for path in [
                current_file.path,
                *current_file.recent_files,
                *[related.get("path") or related.get("file") or "" for related in current_file.related_files],
            ]
        )
        if current_file.path and "test" not in current_file.path.lower() and not has_test_anchor:
            signals.append(
                _WorkspaceSignal(current_file.path, "missing_test", "Current code path has no obvious nearby test anchor.")
            )
        if len(current_file.related_files) >= 2:
            signals.append(
                _WorkspaceSignal(current_file.path, "coupling_hotspot", "Current file touches multiple related areas.")
            )
    if memory_snapshot and memory_snapshot.top_weakness:
        signals.append(
            _WorkspaceSignal(
                current_file.path if current_file is not None else "workspace",
                "rough_edge",
                f"Learner weakness suggests a coach-worthy exercise around {memory_snapshot.top_weakness}.",
            )
        )
    understanding = memory_snapshot.workspace_understanding if memory_snapshot else None
    if understanding is not None:
        for entry_point in understanding.entry_points[:2]:
            if any(item.file_path == entry_point and item.signal_type == "feature_gap" for item in signals):
                continue
            signals.append(
                _WorkspaceSignal(
                    entry_point,
                    "feature_gap",
                    f"Workspace understanding points to {entry_point} as a stable first entry point.",
                )
            )
        anchor = understanding.entry_points[0] if understanding.entry_points else "workspace"
        for risk in understanding.risk_zones[:1]:
            signals.append(_WorkspaceSignal(anchor, "rough_edge", risk))
        for training_lane in understanding.training_opportunities[:1]:
            signals.append(_WorkspaceSignal(anchor, "feature_gap", training_lane))
    return signals


def _entry_points_from_context(
    current_file: Any,
    requested_resources: object,
    requested_resource_paths: object,
    existing: WorkspaceUnderstandingSnapshot | None,
) -> list[str]:
    points: list[str] = []
    if current_file is not None and current_file.path:
        points.append(current_file.path)
        for related in current_file.related_files[:3]:
            path = related.get("path") or related.get("file")
            if path:
                points.append(str(path))
        points.extend(current_file.recent_edited_files[:2])
    if isinstance(requested_resources, list):
        for item in requested_resources[:2]:
            if isinstance(item, dict) and (title := str(item.get("title") or "").strip()):
                points.append(title)
    if isinstance(requested_resource_paths, list):
        for item in requested_resource_paths[:6]:
            if cleaned := str(item or "").strip():
                points.append(cleaned)
    if existing is not None:
        points.extend(existing.entry_points[:2])
    return _unique_strings(points, limit=4)


def _feature_lanes(
    *,
    current_file: Any,
    memory_snapshot: MemorySnapshot | None,
    entry_points: list[str],
    resource_brief: str,
    code_paths: list[str],
    note_paths: list[str],
    test_paths: list[str],
) -> list[str]:
    lanes: list[str] = []
    if current_file is not None and current_file.path:
        lanes.append(f"Keep {current_file.path} as the first implementation boundary.")
    if current_file is not None and current_file.related_files:
        first_related = current_file.related_files[0].get("path") or current_file.related_files[0].get("file")
        if first_related:
            lanes.append(f"Use {first_related} as the first contract or verification anchor.")
    if memory_snapshot and memory_snapshot.current_focus:
        lanes.append(f"Continue the live coaching lane around {memory_snapshot.current_focus}.")
    if not current_file and resource_brief:
        lanes.append("Extract one code-shaped training lane from the attached indexed resources.")
    if code_paths:
        lanes.append(f"Treat {code_paths[0]} as the first attached code boundary.")
    if note_paths:
        lanes.append(f"Use {note_paths[0]} as the first explanation or requirement anchor.")
    if test_paths:
        lanes.append(f"Use {test_paths[0]} as the first verification lane.")
    if not lanes and entry_points:
        lanes.append(f"Start from {entry_points[0]} and keep the first cut narrow.")
    return _unique_strings(lanes, limit=4)


def _risk_zones(
    *,
    current_file: Any,
    entry_points: list[str],
    resource_brief: str,
    code_paths: list[str],
    note_paths: list[str],
) -> list[str]:
    risks: list[str] = []
    if current_file is not None:
        for diagnostic in current_file.diagnostics[:2]:
            risks.append(f"Diagnostic hotspot in {current_file.path}: {diagnostic}")
        if len(current_file.recent_edited_files) >= 3:
            risks.append(
                f"Recent edits already span {len(current_file.recent_edited_files)} files, so the patch could sprawl."
            )
    if len(entry_points) >= 3:
        risks.append("This lane touches multiple entry points, so the first patch should stay inside one boundary.")
    if not current_file and resource_brief:
        risks.append("Only indexed resource summaries are available, so confirm the first boundary before coding.")
    if len(code_paths) >= 2:
        risks.append(
            f"Attached code anchors span {code_paths[0]} and {code_paths[1]}, so the first patch should stay inside one file."
        )
    if code_paths and note_paths:
        risks.append(
            f"The attached materials mix code and notes ({note_paths[0]}), so confirm whether the first move is implementation or explanation."
        )
    return _unique_strings(risks, limit=4)


def _training_opportunities(
    signals: list[_WorkspaceSignal],
    entry_points: list[str],
    *,
    code_paths: list[str],
    note_paths: list[str],
    test_paths: list[str],
) -> list[str]:
    mapped: list[str] = []
    for signal in signals[:3]:
        if signal.signal_type == "diagnostic_cluster":
            mapped.append(f"Repair the first failing path in {signal.file_path}.")
        elif signal.signal_type == "missing_test":
            mapped.append(f"Add one test anchor around {signal.file_path}.")
        elif signal.signal_type == "coupling_hotspot":
            mapped.append(f"Carve out one seam in {signal.file_path}.")
        elif signal.signal_type == "feature_gap":
            mapped.append(f"Use {signal.file_path} as the starting entry point for the next improvement.")
        else:
            mapped.append(signal.detail)
    if code_paths:
        mapped.append(f"Use {code_paths[0]} as the first attached implementation exercise.")
    if note_paths:
        mapped.append(f"Extract one code-backed exercise from {note_paths[0]}.")
    if test_paths:
        mapped.append(f"Anchor the first verification loop in {test_paths[0]}.")
    if not mapped and entry_points:
        mapped.append(f"先把 {entry_points[0]} 当成最小可见训练面。")
    return _unique_strings(mapped, limit=4)


def _repo_summary(
    *,
    current_file: Any,
    memory_snapshot: MemorySnapshot | None,
    entry_points: list[str],
    resource_brief: str,
    risk_zones: list[str],
    code_paths: list[str],
    note_paths: list[str],
    test_paths: list[str],
) -> str:
    parts: list[str] = []
    if current_file is not None and current_file.path:
        parts.append(f"当前入口文件是 {current_file.path}。")
    if current_file is not None and current_file.related_files:
        related = [
            str(item.get("path") or item.get("file") or "").strip()
            for item in current_file.related_files[:2]
            if str(item.get("path") or item.get("file") or "").strip()
        ]
        if related:
            parts.append(f"附近相关锚点：{', '.join(related)}。")
    if memory_snapshot and memory_snapshot.current_focus:
        parts.append(f"当前教练聚焦点：{memory_snapshot.current_focus}。")
    if resource_brief:
        parts.append(f"附带资源信号：{resource_brief}。")
    if code_paths:
        parts.append(f"附带代码锚点：{', '.join(code_paths[:2])}。")
    if note_paths:
        parts.append(f"附带说明/笔记锚点：{note_paths[0]}。")
    if test_paths:
        parts.append(f"附带验证锚点：{test_paths[0]}。")
    if not parts and entry_points:
        parts.append(f"已知入口：{', '.join(entry_points[:2])}。")
    if risk_zones:
        parts.append(f"主要风险：{risk_zones[0]}")
    return " ".join(part.strip() for part in parts if part.strip()).strip()


def build_workspace_understanding(
    *,
    request: TurnRequest,
    memory_snapshot: MemorySnapshot | None = None,
    resource_context: dict[str, object] | None = None,
) -> WorkspaceUnderstandingSnapshot | None:
    """Summarize the learner's current codebase and attached resources."""
    current_file = request.current_file
    existing = memory_snapshot.workspace_understanding if memory_snapshot else None
    requested_resources = (
        resource_context.get("requested_resources", []) if isinstance(resource_context, dict) else []
    )
    requested_resource_paths = (
        resource_context.get("requested_resource_paths", []) if isinstance(resource_context, dict) else []
    )
    if current_file is None and not requested_resources:
        return existing

    resource_brief = (
        str(resource_context.get("requested_resource_summary") or "").strip()
        if isinstance(resource_context, dict)
        else ""
    )
    entry_points = _entry_points_from_context(
        current_file,
        requested_resources,
        requested_resource_paths,
        existing,
    )
    code_paths = _resource_paths_by_kind(requested_resource_paths, path_kind="code")
    note_paths = _resource_paths_by_kind(requested_resource_paths, path_kind="note")
    test_paths = _resource_paths_by_kind(requested_resource_paths, path_kind="test")
    signals = _collect_signals(request, memory_snapshot)
    feature_lanes = _feature_lanes(
        current_file=current_file,
        memory_snapshot=memory_snapshot,
        entry_points=entry_points,
        resource_brief=resource_brief,
        code_paths=code_paths,
        note_paths=note_paths,
        test_paths=test_paths,
    )
    risk_zones = _risk_zones(
        current_file=current_file,
        entry_points=entry_points,
        resource_brief=resource_brief,
        code_paths=code_paths,
        note_paths=note_paths,
    )
    training_opportunities = _training_opportunities(
        signals,
        entry_points,
        code_paths=code_paths,
        note_paths=note_paths,
        test_paths=test_paths,
    )
    repo_summary = _repo_summary(
        current_file=current_file,
        memory_snapshot=memory_snapshot,
        entry_points=entry_points,
        resource_brief=resource_brief,
        risk_zones=risk_zones,
        code_paths=code_paths,
        note_paths=note_paths,
        test_paths=test_paths,
    )
    if not (
        repo_summary
        or entry_points
        or feature_lanes
        or risk_zones
        or training_opportunities
        or resource_brief
    ):
        return existing

    return WorkspaceUnderstandingSnapshot(
        repo_summary=repo_summary,
        entry_points=entry_points,
        feature_lanes=feature_lanes,
        risk_zones=risk_zones,
        training_opportunities=training_opportunities,
        resource_brief=resource_brief,
        firstLookSummary=existing.first_look_summary if existing else None,
    )
