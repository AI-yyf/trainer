"""Cohesive sandbox filesystem, patch, capability, and markdown helpers."""

from __future__ import annotations

import errno
import logging
import os
import re
import shutil
import sys
from datetime import UTC, datetime
from hashlib import sha1
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import TYPE_CHECKING, Any, Iterable, Literal
from uuid import uuid4

from ..core.models import (
    LearningPlan,
    ResourceRecord,
    SandboxCapabilityStatus,
    SandboxCapabilitySummary,
    SandboxNetworkExecutionFacts,
    SandboxNode,
    SandboxPatchRequest,
    SandboxPlatformInfo,
    TrainingCardCandidateSnapshot,
)
from ..core.workspace_plan_chrome import leftover_formal_plan_is_live_for_fill
from ..core.workspace_snapshot_overlay import (
    live_plan_snapshot_persist_chrome,
    live_training_card_title,
)
from ..resources.preview import ARCHIVE_CONVERTED_SUFFIXES

ARCHIVE_SUPPORTED_SUFFIXES = frozenset(ARCHIVE_CONVERTED_SUFFIXES)

TRAINER_SANDBOX_LAYOUT: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("plan", ()),
    ("cards", ("current", "flash", "practice")),
    ("knowledge", ("remote", "debug", "function-guidance", "apis")),
    ("sources", ("inbox", "web", "folders")),
    ("notes", ()),
    ("outputs", ()),
)
TRAINER_SANDBOX_MANAGED_ROOTS = tuple(root for root, _children in TRAINER_SANDBOX_LAYOUT)
TRAINER_SANDBOX_SCAFFOLD_PATHS = tuple(
    path
    for root, children in TRAINER_SANDBOX_LAYOUT
    for path in (root, *(f"{root}/{child}" for child in children))
)
TRAINER_SANDBOX_SCAFFOLD_PATH_SET = frozenset(TRAINER_SANDBOX_SCAFFOLD_PATHS)

if TYPE_CHECKING:
    from .service import SandboxService

logger = logging.getLogger(__name__)


def current_platform() -> Literal["windows", "macos", "linux"]:
    if sys.platform.startswith("win"):
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return "linux"


def fs_path(path: Path) -> str:
    value = str(path)
    if os.name != "nt" or not value:
        return value
    if value.startswith("\\\\?\\"):
        return value
    if value.startswith("\\\\"):
        return "\\\\?\\UNC\\" + value.lstrip("\\")
    if path.is_absolute():
        return f"\\\\?\\{value}"
    return value


def ensure_directory(path: Path) -> None:
    os.makedirs(fs_path(path), exist_ok=True)


def path_exists(path: Path) -> bool:
    return os.path.exists(fs_path(path))


def path_is_dir(path: Path) -> bool:
    return os.path.isdir(fs_path(path))


def path_is_file(path: Path) -> bool:
    return os.path.isfile(fs_path(path))


def path_stat(path: Path, *, follow_symlinks: bool = True) -> os.stat_result:
    return os.stat(fs_path(path), follow_symlinks=follow_symlinks)


def read_text(path: Path, *, encoding: str = "utf-8", errors: str = "strict") -> str:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to read symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_RDONLY | nofollow)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to read symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "r", encoding=encoding, errors=errors)
        except BaseException:
            os.close(fd)
            raise
        with handle:
            return handle.read()
    with open(target, "r", encoding=encoding, errors=errors) as handle:
        return handle.read()


def read_text_limited(path: Path, *, limit: int, encoding: str = "utf-8", errors: str = "replace") -> str:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to read symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_RDONLY | nofollow)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to read symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "r", encoding=encoding, errors=errors)
        except BaseException:
            os.close(fd)
            raise
        with handle:
            return handle.read(limit)
    with open(target, "r", encoding=encoding, errors=errors) as handle:
        return handle.read(limit)


def write_text(path: Path, content: str, *, encoding: str = "utf-8") -> None:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to write through symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | nofollow, 0o644)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to write through symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "w", encoding=encoding, newline="")
        except BaseException:
            os.close(fd)
            raise
        with handle:
            handle.write(content)
        return
    with open(target, "w", encoding=encoding, newline="") as handle:
        handle.write(content)


def iterdir_paths(path: Path) -> list[Path]:
    return [path / child for child in os.listdir(fs_path(path))]


def _skip_symlinks(_directory: str, names: list[str]) -> list[str]:
    base = Path(_directory)
    return [name for name in names if (base / name).is_symlink()]


def copy_tree(source: Path, target: Path) -> None:
    try:
        shutil.copytree(fs_path(source), fs_path(target), symlinks=True, ignore=_skip_symlinks)
    except (shutil.Error, OSError) as exc:
        raise ValueError(f"Failed to copy resource folder into sandbox: {exc}") from exc


def copy_file(source: Path, target: Path) -> None:
    try:
        shutil.copy2(fs_path(source), fs_path(target))
    except OSError as exc:
        raise ValueError(f"Failed to copy resource file into sandbox: {exc}") from exc


def remove_tree(path: Path, *, ignore_errors: bool = False) -> None:
    shutil.rmtree(fs_path(path), ignore_errors=ignore_errors)


def unlink_path(path: Path) -> None:
    try:
        os.unlink(fs_path(path))
    except FileNotFoundError:
        return


def move_path(source: Path, target: Path) -> None:
    shutil.move(fs_path(source), fs_path(target))


def iter_paths(root: Path) -> Iterable[Path]:
    if not path_exists(root):
        return
    stack = [root]
    while stack:
        current = stack.pop()
        yield current
        if not path_is_dir(current):
            continue
        children = sorted(iterdir_paths(current), key=lambda item: str(item).lower(), reverse=True)
        stack.extend(children)


def _assert_no_symlink_components_under_root(
    root: Path,
    root_resolved: Path,
    candidate: Path,
    *,
    host_absolute: bool,
) -> None:
    """Reject any symlink component inside ``root`` (prevents directory-symlink bypasses)."""
    if not host_absolute:
        raw_parts = [part for part in candidate.relative_to(root).parts if part not in {"", "."}]
    else:
        norm_cand = Path(os.path.normpath(os.fspath(candidate)))
        raw_parts = []
        matched_base = False
        for base in (root_resolved, Path(os.path.normpath(os.fspath(root)))):
            try:
                raw_parts = [part for part in norm_cand.relative_to(base).parts if part not in {"", "."}]
                matched_base = True
                break
            except ValueError:
                continue
        if not matched_base:
            probe = norm_cand
            while True:
                if os.path.islink(fs_path(probe)):
                    raise ValueError("Symlink paths are not permitted inside the sandbox root.")
                if probe.resolve(strict=False) == root_resolved or probe.parent == probe:
                    break
                probe = probe.parent
            return
    current = root_resolved
    for part in raw_parts:
        if part == "..":
            current = current.parent
            continue
        current = current / part
        if os.path.islink(fs_path(current)):
            raise ValueError("Symlink paths are not permitted inside the sandbox root.")


def resolve_within_root(root: Path, value: str, *, allow_missing: bool = False) -> Path:
    raw_value = str(value or "").strip()
    candidate = Path(raw_value)
    host_absolute = candidate.is_absolute()
    cross_system_absolute = (
        PurePosixPath(raw_value).is_absolute() or PureWindowsPath(raw_value).is_absolute()
    )
    if cross_system_absolute and not host_absolute:
        raise ValueError("Sandbox path must stay inside the sandbox root.")
    if not host_absolute:
        candidate = root / candidate
    resolved = candidate.resolve(strict=False)
    root_resolved = root.resolve(strict=False)
    try:
        resolved.relative_to(root_resolved)
    except ValueError:
        raise ValueError("Sandbox path must stay inside the sandbox root.") from None
    _assert_no_symlink_components_under_root(
        root,
        root_resolved,
        candidate,
        host_absolute=host_absolute,
    )
    if resolved == root_resolved:
        return resolved
    if not allow_missing and not path_exists(resolved):
        raise FileNotFoundError(f"Sandbox path does not exist: {resolved}")
    return resolved


def resolve_relative_destination_within_root(
    root: Path,
    value: str,
    *,
    allow_missing: bool = False,
) -> Path:
    raw_value = str(value or "").strip()
    windows_path = PureWindowsPath(raw_value)
    if (
        Path(raw_value).is_absolute()
        or PurePosixPath(raw_value).is_absolute()
        or bool(windows_path.drive)
        or bool(windows_path.root)
        or any(part == ".." for part in re.split(r"[\\\/]+", raw_value))
    ):
        raise ValueError("Sandbox destination must be a relative path inside the sandbox root.")
    return resolve_within_root(root, raw_value, allow_missing=allow_missing)


def relative_path(root: Path, value: Path) -> str:
    try:
        return value.relative_to(root).as_posix()
    except ValueError:
        return value.name


def local_path(value: str) -> Path | None:
    if value.startswith(("http://", "https://")):
        return None
    return Path(value).expanduser()


def safe_workspace_slug(workspace_id: str) -> str:
    cleaned = "".join(character if character.isalnum() else "-" for character in workspace_id.lower())
    return cleaned.strip("-") or "workspace"


def safe_name(value: str) -> str:
    cleaned = "".join(
        character if character.isalnum() or character in {"-", "_", "."} else "-"
        for character in value
    )
    return cleaned.strip("-") or "resource"


def ensure_workspace_scaffold(root: Path) -> None:
    for rel in TRAINER_SANDBOX_SCAFFOLD_PATHS:
        ensure_directory(root / Path(rel))


def is_scaffold_relative_path(rel_path: str) -> bool:
    normalized = str(rel_path or "").strip().replace("\\", "/").strip("/")
    return normalized in TRAINER_SANDBOX_SCAFFOLD_PATH_SET


def trash_root_path(root: Path) -> Path:
    trash_root = root / "trash"
    ensure_directory(trash_root)
    return trash_root


def write_preview_artifact(
    data_root: Path,
    workspace_id: str,
    *,
    source_path: Path,
    rendered_from: str,
    body: str,
) -> str:
    if not body.strip():
        return ""
    artifact_root = data_root / "previews" / safe_workspace_slug(workspace_id)
    stem = source_path.stem or source_path.name or "preview"
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-._") or "preview"
    suffix = source_path.suffix.lower().lstrip(".") or "file"
    artifact_path = artifact_root / f"{safe_stem}-{rendered_from}-{suffix}.md"
    ensure_directory(artifact_path.parent)
    write_text(artifact_path, body, encoding="utf-8")
    return str(artifact_path)


def file_kind_for_path(path: Path) -> str:
    if path.is_dir():
        return "directory"
    lowered_name = path.name.lower()
    if any(lowered_name.endswith(suffix) for suffix in ARCHIVE_SUPPORTED_SUFFIXES):
        return "archive"
    suffix = path.suffix.lower()
    if suffix in {".md", ".markdown"}:
        return "markdown"
    if suffix in {".csv", ".tsv"}:
        return "text"
    if suffix == ".ipynb":
        return "notebook"
    if suffix in {".xlsx", ".ods"}:
        return "table"
    if suffix in {".epub", ".eml"}:
        return "document"
    if suffix in {
        ".py", ".ts", ".tsx", ".js", ".jsx", ".json", ".yaml", ".yml", ".toml",
        ".css", ".scss", ".vue", ".go", ".rs", ".java", ".kt", ".swift", ".c",
        ".cc", ".cpp", ".h", ".hpp", ".cs", ".php", ".rb", ".sh", ".zsh",
        ".bash", ".ps1", ".sql",
    }:
        return "code"
    if suffix in {".html", ".htm"}:
        return "html"
    if suffix == ".pdf":
        return "pdf"
    if suffix in {".docx", ".pptx", ".odt", ".odp", ".rtf"}:
        return "document"
    if suffix in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        return "image"
    if suffix in {".txt", ".rst"}:
        return "text"
    return "binary"


def language_hint(path: Path) -> str | None:
    return {
        ".py": "python",
        ".ts": "typescript",
        ".tsx": "typescriptreact",
        ".js": "javascript",
        ".jsx": "javascriptreact",
        ".json": "json",
        ".md": "markdown",
        ".html": "html",
        ".css": "css",
        ".sql": "sql",
        ".sh": "shell",
    }.get(path.suffix.lower())


def validated_collection_path(value: str | None) -> str | None:
    if value is None:
        return None
    candidate = value.strip()
    if not candidate:
        raise ValueError("collection_path must be a non-empty POSIX relative file path.")
    if "\\" in candidate or "\x00" in candidate:
        raise ValueError("collection_path must use safe POSIX path separators.")
    if candidate.startswith("/") or re.match(r"^[A-Za-z]:", candidate) or "://" in candidate:
        raise ValueError("collection_path must be relative to its resource collection.")
    parts = candidate.split("/")
    if any(not part or part in {".", ".."} for part in parts):
        raise ValueError("collection_path must not contain empty, current, or parent segments.")
    normalized = PurePosixPath(*parts).as_posix()
    if normalized in {"", "."} or PurePosixPath(normalized).is_absolute():
        raise ValueError("collection_path must be a non-empty POSIX relative file path.")
    return normalized


def trusted_collection_root(resource: ResourceRecord) -> Path | None:
    collection_path = validated_collection_path(resource.collection_path)
    collection_root_value = str(resource.collection_root or "").strip()
    if not collection_path or not collection_root_value:
        return None
    collection_root_path = local_path(collection_root_value)
    source_path = next(
        (
            lp
            for candidate in (resource.canonical_source, resource.source)
            if candidate
            if (lp := local_path(candidate)) is not None
        ),
        None,
    )
    if collection_root_path is None or source_path is None:
        return None
    try:
        resolved_root = collection_root_path.resolve(strict=True)
        resolved_source = source_path.resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if not path_is_dir(resolved_root):
        return None
    try:
        relative_source = resolved_source.relative_to(resolved_root)
    except ValueError:
        return None
    expected_path = PurePosixPath(collection_root_path.name, *relative_source.parts).as_posix()
    return resolved_root if collection_path == expected_path else None


def resource_relative_path(resource: ResourceRecord) -> str:
    collection_path = validated_collection_path(resource.collection_path)
    trusted_root = trusted_collection_root(resource)
    fingerprint_source = str(
        trusted_root or resource.canonical_source or resource.source or resource.id
    ).strip()
    fingerprint = sha1(fingerprint_source.encode("utf-8")).hexdigest()[:12]
    if resource.source_items:
        source_path = local_path(resource.source)
        if source_path is not None:
            folder_name = source_path.name or safe_name(resource.name or resource.id)
            return f"sources/folders/{fingerprint}/{safe_name(resource.id)}/{folder_name}"
    if collection_path and trusted_root is not None:
        collection_key = sha1(collection_path.encode("utf-8")).hexdigest()[:12]
        file_name = PurePosixPath(collection_path).name
        return (
            f"sources/collections/{fingerprint}/{collection_key}/"
            f"{safe_name(resource.id)}/{file_name}"
        )
    if resource.sandbox_path:
        return Path(resource.sandbox_path).name
    default_suffix = {
        "markdown": ".md",
        "code": ".txt",
        "pdf": ".pdf",
        "image": ".png",
        "url": ".md",
    }.get(resource.kind, ".txt")
    if resource.kind == "url":
        return f"sources/web/{safe_name(resource.id)}/{safe_name(resource.name or resource.id)}{default_suffix}"
    source_path = local_path(resource.source)
    bucket = safe_name(resource.id).strip("/") or "resource"
    if source_path is not None:
        leaf = (source_path.name or resource.name or bucket).lstrip("/")
        return f"sources/inbox/{bucket}/{leaf}"
    leaf = safe_name(resource.name or resource.id).lstrip("/") or "resource"
    return f"sources/inbox/{bucket}/{leaf}{default_suffix}"


def resource_operation_path(resource: ResourceRecord, *, root: Path) -> Path | None:
    local_source = local_path(resource.source)
    if local_source is not None:
        resolved_source = local_source.expanduser().resolve(strict=False)
        try:
            resolved_source.relative_to(root.resolve(strict=False))
        except ValueError:
            pass
        else:
            return resolved_source
    sandbox_path = str(resource.sandbox_path or "").strip()
    return Path(sandbox_path).resolve(strict=False) if sandbox_path else None


def build_resource_index(resources: Iterable[ResourceRecord], *, root: Path) -> dict[str, ResourceRecord]:
    root_resolved = root.resolve(strict=False)
    index: dict[str, ResourceRecord] = {}
    for resource in resources:
        for candidate in (
            resource_operation_path(resource, root=root),
            Path(resource.sandbox_path).resolve(strict=False) if resource.sandbox_path else None,
        ):
            if candidate is None:
                continue
            resolved = candidate.resolve(strict=False)
            try:
                resolved.relative_to(root_resolved)
            except ValueError:
                continue
            index[str(resolved)] = resource
    return index


def walk_nodes(root: Path, resource_index: dict[str, ResourceRecord]) -> list[SandboxNode]:
    nodes: list[SandboxNode] = []
    for path in sorted(iter_paths(root), key=lambda item: (path_is_file(item), str(item).lower())):
        if path == root:
            continue
        relative = relative_path(root, path)
        resource = resource_index.get(str(path))
        try:
            stat_result = path_stat(path)
            is_directory = path_is_dir(path)
            child_count = len(iterdir_paths(path)) if is_directory else 0
            is_file = path_is_file(path)
        except FileNotFoundError:
            # The entry was enumerated and then removed before it could be
            # read: by an overlapping sandbox mutation, or by the learner's own
            # editor. A listing that raced a delete must omit the entry rather
            # than fail the whole request with a 500.
            continue
        kind = file_kind_for_path(path)
        nodes.append(
            SandboxNode(
                path=str(path),
                relative_path=relative,
                name=path.name,
                node_kind="directory" if is_directory else "file",
                file_kind=kind,
                resource_id=resource.id if resource else None,
                source_uri=resource.source if resource else None,
                size_bytes=0 if is_directory else stat_result.st_size,
                updated_at=datetime.fromtimestamp(stat_result.st_mtime, tz=UTC).isoformat(),
                children_count=child_count,
                is_editable=is_file and kind in {"text", "markdown", "code", "html", "document"},
            )
        )
    return nodes


def url_resource_body(resource: ResourceRecord) -> str:
    lines = [f"# {resource.name}", "", f"Source: {resource.source}"]
    if resource.summary:
        lines.extend(["", resource.summary])
    if resource.knowledge_fragments:
        lines.extend(["", "## Fragments"])
        for fragment in resource.knowledge_fragments[:6]:
            snippet = str(fragment.get("snippet") or "").strip()
            if snippet:
                lines.append(f"- {snippet}")
    return "\n".join(lines).strip() + "\n"


def _markdown_bullets(values: Iterable[str], *, prefix: str = "- ") -> list[str]:
    return [f"{prefix}{str(value).strip()}" for value in values if str(value).strip()]


def render_plan_markdown(
    plan: LearningPlan,
    *,
    reason: str,
    overlay: dict[str, str] | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    chrome = overlay if isinstance(overlay, dict) else {}
    active_stage = next(
        (stage for stage in plan.stages if stage.id == plan.current_stage_id or stage.status == "active"),
        plan.stages[0] if plan.stages else None,
    )
    if not chrome:
        chrome = live_plan_snapshot_persist_chrome(
            plan=plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            stage_title=str(getattr(active_stage, "title", "") or "") if active_stage is not None else "",
            task_title=leftover_task_title,
        )
    if chrome:
        heading = str(chrome.get("plan_title") or "").strip() or "Trainer Plan"
        current_step = str(chrome.get("current_step") or "").strip()
        why_now = str(chrome.get("why_now") or "").strip()
        next_after_current = str(chrome.get("next_after_current") or "").strip()
        stage_title = str(chrome.get("stage_title") or "").strip()
        summary = str(chrome.get("summary") or "").strip()
        show_stages = str(chrome.get("show_stages") or "").strip() == "1"
        plan_id = str(chrome.get("plan_id") or "").strip()
    else:
        heading = plan.title or "Trainer Plan"
        current_step = plan.current_step
        why_now = plan.why_now
        next_after_current = plan.next_after_current
        stage_title = active_stage.title if active_stage is not None else ""
        summary = plan.summary
        show_stages = True
        plan_id = plan.id or plan.plan_id or "plan"
    lines = [f"# {heading}", ""]
    if plan_id:
        lines.append(f"- Plan ID: {plan_id}")
    lines.extend(
        [
            f"- Persisted reason: {reason}",
            f"- Cadence: {plan.weekly_cadence or plan.cadence or 'not-set'}",
            f"- Frozen: {'yes' if plan.frozen else 'no'}",
            f"- Updated at: {plan.updated_at or plan.created_at or datetime.now(UTC).isoformat()}",
        ]
    )
    if summary:
        lines.extend(["", "## Summary", summary])
    if active_stage is not None and stage_title:
        live_goal = active_stage.goal if not chrome or stage_title == active_stage.title else ""
        lines.extend(
            [
                "",
                "## Current stage",
                f"- Title: {stage_title}",
                *([f"- Goal: {live_goal}"] if live_goal else []),
                f"- Status: {active_stage.status}",
            ]
        )
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    recovered_step = str(runtime_dict.get("current_step") or "").strip()
    leftover_live = leftover_formal_plan_is_live_for_fill(
        plan=plan,
        runtime=runtime_dict,
        existing=runtime_dict,
    )
    if runtime_dict and not recovered_step:
        verify_method: list[str] = []
        blocked_reason = ""
    elif runtime_dict and not leftover_live:
        verify_raw = runtime_dict.get("verify_method") or []
        verify_method = (
            [str(item).strip() for item in verify_raw if str(item).strip()]
            if isinstance(verify_raw, list)
            else []
        )
        blocked_reason = str(runtime_dict.get("blocked_reason") or "").strip()
    elif not runtime_dict and str(chrome.get("show_stages") or "").strip() != "1":
        verify_method = []
        blocked_reason = ""
    else:
        verify_method = [str(item).strip() for item in (plan.verify_method or []) if str(item).strip()]
        blocked_reason = str(plan.blocked_reason or "").strip()
    if current_step:
        lines.extend(["", "## Current step", current_step])
    if why_now:
        lines.extend(["", "## Why now", why_now])
    if verify_method:
        lines.extend(["", "## Verify", *_markdown_bullets(verify_method)])
    if blocked_reason:
        lines.extend(["", "## Blocked by", blocked_reason])
    if next_after_current:
        lines.extend(["", "## Next after current", next_after_current])
    if show_stages and plan.stages:
        lines.extend(["", "## Stages"])
        for index, stage in enumerate(plan.stages, start=1):
            lines.append(f"### {index}. {stage.title} [{stage.status}]")
            lines.append(f"- Goal: {stage.goal}")
            if stage.outcomes:
                lines.extend(_markdown_bullets(stage.outcomes, prefix="  - "))
            else:
                lines.append("  - No outcomes captured yet.")
            if stage.resources:
                lines.append("- Resources:")
                lines.extend(_markdown_bullets(stage.resources, prefix="  - "))
            lines.append("")
        while lines and lines[-1] == "":
            lines.pop()
    return "\n".join(lines) + "\n"


def render_training_card_markdown(
    card: TrainingCardCandidateSnapshot,
    *,
    leftover_plan: Any | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    deliverables = [item for item in card.learner_deliverables if item]
    if card.deliverable and card.deliverable not in deliverables:
        deliverables.insert(0, card.deliverable)
    verification_steps = [item for item in card.verification_steps if item]
    for item in (card.validation_method, card.verification_method):
        cleaned = str(item or "").strip()
        if cleaned and cleaned not in verification_steps:
            verification_steps.append(cleaned)
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    live_title = live_training_card_title(
        plan=leftover_plan,
        runtime=runtime_dict,
        existing=runtime_dict,
        task_title=leftover_task_title,
        card_title=card.title or "",
    )
    lines = [
        f"# {live_title or 'Training Card'}",
        "",
        f"- Card ID: {card.card_id or 'card'}",
        f"- Type: {card.card_type}",
        f"- Status: {card.status}",
        f"- Scenario Pack: {card.scenario_pack or 'general'}",
        f"- Focus area: {card.focus_area or card.target_skill or 'training'}",
        f"- Trust: {card.trust_state or 'unknown'}",
        f"- Updated at: {card.updated_at or card.created_at or datetime.now(UTC).isoformat()}",
    ]
    if card.why_now:
        lines.extend(["", "## Why now", card.why_now])
    if card.target_skill:
        lines.extend(["", "## Target skill", card.target_skill])
    if card.problem_statement or card.question:
        lines.extend(["", "## Problem", card.problem_statement or card.question])
    if deliverables:
        lines.extend(["", "## Learner deliverable", *_markdown_bullets(deliverables)])
    if verification_steps:
        lines.extend(["", "## Verification", *_markdown_bullets(verification_steps)])
    if card.return_with:
        lines.extend(["", "## Return with", card.return_with])
    if card.stuck_recovery:
        lines.extend(["", "## Fallback", card.stuck_recovery])
    if card.next_after_completion:
        lines.extend(["", "## Next after completion", card.next_after_completion])
    evidence_lines: list[str] = []
    if card.resource_id:
        evidence_lines.append(f"Resource ID: {card.resource_id}")
    if card.files_to_touch:
        evidence_lines.extend(f"File: {item}" for item in card.files_to_touch if item)
    if card.source_chain:
        evidence_lines.append(f"Source chain: {' -> '.join(item for item in card.source_chain if item)}")
    if evidence_lines:
        lines.extend(["", "## Evidence anchors", *_markdown_bullets(evidence_lines)])
    return "\n".join(lines) + "\n"


def render_training_evaluation_note_markdown(
    *,
    card: TrainingCardCandidateSnapshot | None,
    passed: bool,
    summary: str,
    next_step: str,
    focus_area: str,
    failed_checks: list[str],
    missing_requirements: list[str],
    evidence_source: str,
    leftover_plan: Any | None = None,
    leftover_runtime: dict[str, Any] | None = None,
    leftover_task_title: str = "",
) -> str:
    runtime_dict = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    raw_title = (card.title if card is not None else "") or focus_area
    live_title = live_training_card_title(
        plan=leftover_plan,
        runtime=runtime_dict,
        existing=runtime_dict,
        task_title=leftover_task_title,
        card_title=raw_title,
    )
    lines = [
        f"# {live_title or 'Training handoff'}",
        "",
        f"- Card ID: {(card.card_id if card is not None else '') or 'unknown'}",
        f"- Status: {'verified' if passed else 'needs_revision'}",
        f"- Scenario Pack: {(card.scenario_pack if card is not None else '') or 'general'}",
        f"- Evidence source: {evidence_source or 'ide_current_file'}",
        f"- Focus area: {focus_area or (card.focus_area if card is not None else '') or 'training'}",
        f"- Updated at: {datetime.now(UTC).isoformat()}",
    ]
    if summary:
        lines.extend(["", "## Summary", summary])
    if next_step:
        lines.extend(["", "## Next step", next_step])
    if failed_checks:
        lines.extend(["", "## Failed checks", *_markdown_bullets(failed_checks)])
    if missing_requirements:
        lines.extend(["", "## Missing requirements", *_markdown_bullets(missing_requirements)])
    if card is not None and card.return_with:
        lines.extend(["", "## Return with", card.return_with])
    if card is not None and card.next_after_completion:
        lines.extend(["", "## Next after completion", card.next_after_completion])
    return "\n".join(lines) + "\n"


def training_card_directory(card: TrainingCardCandidateSnapshot) -> str:
    if card.card_type == "flash":
        return "flash"
    if card.status in {"reviewed", "fed_back", "archived"}:
        return "review"
    if card.card_type == "transfer" or str(card.scenario_pack or "").strip():
        return "scenario"
    return "practice"


def build_notes(resources: Iterable[ResourceRecord], root: Path, total_files: int) -> list[str]:
    linked = sum(1 for resource in resources if resource.sandbox_path)
    return [
        f"Sandbox root: {root}",
        f"Trainer layout: {' / '.join(TRAINER_SANDBOX_MANAGED_ROOTS)}",
        f"Linked resources: {linked}",
        f"Managed files: {total_files}",
        "Imported materials default to sources/inbox, sources/web, or sources/folders; derived work stays in the Trainer workspace.",
    ]


def resolve_capability_workspace_trust_state(service: SandboxService, workspace_id: str) -> str:
    """Fail-closed trust label: missing attestation -> unknown; untrusted/remote never paint trusted."""
    project = service._resolved_project_identity(workspace_id)
    if project is None:
        return "unknown"
    if not project.is_workspace_trusted:
        return "untrusted"
    if project.is_remote_workspace:
        return "remote"
    if not project.active_workspace_root:
        return "unknown"
    return "trusted"


def build_capability_summary(
    service: SandboxService,
    root: Path,
    *,
    workspace_id: str = "",
) -> SandboxCapabilitySummary:
    import platform

    plat = current_platform()
    path_sep = "\\" if plat == "windows" else "/"
    shell_family: Literal["powershell", "posix"] = "powershell" if plat == "windows" else "posix"
    case_sens: Literal["case-sensitive", "case-insensitive"] = (
        "case-insensitive" if plat in {"windows", "macos"} else "case-sensitive"
    )
    platform_info = SandboxPlatformInfo(
        os=plat,
        architecture=platform.machine().lower(),
        shell_family=shell_family,
        path_separator=path_sep,
        case_sensitivity=case_sens,
        default_encoding="utf-8",
        workspace_trust_state=resolve_capability_workspace_trust_state(service, workspace_id),
    )
    # Imported lazily: the sandbox package must not depend on the LLM package at import
    # time, but the exec lane owns the only truthful answer about its own kernel sandbox.
    from ..llm.library_exec_capability import library_exec_capability

    exec_capability = library_exec_capability()
    degradation = [
        f"Sandbox root and platform path semantics are normalized for {plat}; the current root is {root}.",
    ]
    if not exec_capability.kernel_sandbox:
        degradation.append(
            "No OS kernel sandbox on this host: library_exec fails closed (only a bare echo "
            "runs), unlike macOS (Seatbelt) and Linux (bwrap)."
        )
    return SandboxCapabilitySummary(
        platform=platform_info,
        permission_state="coach_only",
        path_guard_status=SandboxCapabilityStatus(
            status="available",
            summary="Sandbox path resolution is enforced server-side and escapes are blocked before file operations.",
            policy="trainer.resource_sandbox.path_guard.v1",
        ),
        archive_audit_status=SandboxCapabilityStatus(
            status="available",
            summary="Archive dry-run audit blocks path escapes and unsafe payload patterns.",
            policy="trainer.resource_sandbox.archive_dry_run.v1",
        ),
        skill_manifest_status=(
            SandboxCapabilityStatus(
                status="available",
                summary="Library execution is gated by OS kernel sandbox (Seatbelt / bwrap).",
                policy="trainer.resource_sandbox.library_exec.v1",
            )
            if exec_capability.kernel_sandbox
            else SandboxCapabilityStatus(
                status="unavailable",
                summary=(
                    "Library execution is unavailable on this host: no OS kernel sandbox "
                    "(Seatbelt / bwrap), so library_exec fails closed."
                ),
                reason_code=exec_capability.reason_code,
                reasons=[exec_capability.summary],
                policy="trainer.resource_sandbox.library_exec.v1",
            )
        ),
        skill_runtime_status=(
            SandboxCapabilityStatus(
                status="available",
                summary="Library runtime commands execute strictly inside the managed library root.",
                policy="trainer.resource_sandbox.library_exec.v1",
            )
            if exec_capability.kernel_sandbox
            else SandboxCapabilityStatus(
                status="unavailable",
                summary=(
                    "Library runtime commands cannot run on this host: library_exec needs an "
                    "OS kernel sandbox and fails closed without one."
                ),
                reason_code=exec_capability.reason_code,
                reasons=[exec_capability.summary],
                policy="trainer.resource_sandbox.library_exec.v1",
            )
        ),
        network_execution_status=SandboxCapabilityStatus(
            status="degraded",
            summary="Outbound network access is disabled inside library_exec; use web_fetch instead.",
            reason_code="network_egress_disabled_in_sandbox",
            reasons=["library_exec disables outbound network access via OS kernel sandbox."],
            policy="trainer.resource_sandbox.library_exec.v1",
            network_facts=SandboxNetworkExecutionFacts(),
        ),
        output_boundary_status=SandboxCapabilityStatus(
            status="available",
            summary="Sandbox output writes are confined to managed roots.",
            policy="trainer.resource_sandbox.path_guard.v1",
        ),
        cross_system_degradation=degradation,
    )


def apply_sandbox_patch(
    service: SandboxService,
    workspace_id: str,
    request: SandboxPatchRequest,
) -> dict[str, object]:
    root = service.ensure_operation_root(workspace_id).resolve(strict=False)
    items = [
        item
        for item in request.items
        if any(
            str(getattr(item, field, "") or "").strip()
            for field in ("op", "path", "source", "new_path", "target", "content")
        )
    ]
    if not items:
        raise ValueError("At least one patch item is required.")

    with service._operation_authority(
        workspace_id,
        service._patch_required_permission_level(items),
        explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
    ) as authority:
        checkpoint = None
        backup_root = root / ".trainer" / "patch-backups" / f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}-{uuid4().hex[:8]}"
        planned_changes: list[dict[str, str]] = []
        applied_changes: list[dict[str, str]] = []
        patch_lines: list[str] = []
        before_paths: list[str] = []
        after_paths: list[str] = []
        touched_paths: set[str] = set()

        def remember_path(path_text: str) -> None:
            normalized = str(path_text or "").strip()
            if not normalized:
                raise ValueError("Patch item must reference a workspace path.")
            if normalized in touched_paths:
                raise ValueError(f"Patch item targets the same path more than once: {normalized}")
            touched_paths.add(normalized)

        def relpath(path: Path) -> str:
            return path.relative_to(root).as_posix()

        try:
            for item in items:
                op = str(item.op or "").strip().lower()
                if op == "write":
                    target = resolve_within_root(root, item.path, allow_missing=bool(item.create))
                    if path_exists(target) and path_is_dir(target):
                        raise IsADirectoryError(f"Cannot write directory content: {target}")
                    if not authority.check_permission("write", target):
                        raise PermissionError(f"Write permission denied for sandbox path: {item.path}")
                    rel = relpath(target)
                    remember_path(rel)
                    backup_path = ""
                    if path_exists(target):
                        backup_path = str(backup_root / rel)
                        ensure_directory(Path(backup_path).parent)
                        copy_file(target, Path(backup_path))
                    patch_lines.append(f"write {rel} {'[update]' if backup_path else '[create]'}")
                    planned_changes.append(
                        {
                            "op": "write",
                            "path": rel,
                            "backup_path": backup_path,
                            "mode": "update" if backup_path else "create",
                            "content_length": str(len(item.content)),
                            "encoding": item.encoding or "utf-8",
                        }
                    )
                    before_paths.append(rel)
                    after_paths.append(rel)
                    continue

                if op == "delete":
                    target = resolve_within_root(root, item.path)
                    if not authority.check_permission("delete", target):
                        raise PermissionError(f"Delete permission denied for sandbox path: {item.path}")
                    rel = relpath(target)
                    remember_path(rel)
                    planned_changes.append({"op": "delete", "path": rel, "trashed_path": ""})
                    patch_lines.append(f"trash {rel}")
                    before_paths.append(rel)
                    after_paths.append(rel)
                    continue

                if op == "rename":
                    source = resolve_within_root(root, item.path)
                    target = resolve_within_root(root, item.new_path, allow_missing=True)
                    if source == target:
                        raise ValueError("Patch rename requires distinct source and target paths.")
                    if path_exists(target):
                        raise FileExistsError(f"Patch rename target already exists: {item.new_path}")
                    if not authority.check_permission("rename", source):
                        raise PermissionError(f"Rename permission denied for sandbox path: {item.path}")
                    source_rel = relpath(source)
                    target_rel = relpath(target)
                    remember_path(source_rel)
                    remember_path(target_rel)
                    patch_lines.append(f"rename {source_rel} -> {target_rel}")
                    planned_changes.append({"op": "rename", "source": source_rel, "target": target_rel})
                    before_paths.append(source_rel)
                    after_paths.append(target_rel)
                    continue

                raise ValueError(f"Unsupported patch operation: {item.op}")

            checkpoint = authority.create_checkpoint(
                f"Before applying sandbox patch for {workspace_id}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "label": request.label,
                    "note": request.note,
                    "patch": list(patch_lines),
                },
            )

            for change in planned_changes:
                op = change["op"]
                if op == "write":
                    target = root / change["path"]
                    content_item = next(
                        item
                        for item in items
                        if relpath(resolve_within_root(root, item.path, allow_missing=bool(item.create))) == change["path"]
                        and str(item.op).strip().lower() == "write"
                    )
                    ensure_directory(target.parent)
                    service._write_text(target, content_item.content, encoding=content_item.encoding or "utf-8")
                    applied_changes.append(change)
                elif op == "delete":
                    target = resolve_within_root(root, change["path"])
                    trashed_path = authority.trash_path(target)
                    change["trashed_path"] = trashed_path
                    applied_changes.append(change)
                    idx = before_paths.index(change["path"])
                    trashed_rel = Path(trashed_path).relative_to(root).as_posix()
                    after_paths[idx] = trashed_rel
                    patch_lines[idx] = f"trash {change['path']} -> {trashed_rel}"
                elif op == "rename":
                    source = resolve_within_root(root, change["source"])
                    target = resolve_within_root(root, change["target"], allow_missing=True)
                    ensure_directory(target.parent)
                    source.rename(target)
                    applied_changes.append(change)
                else:
                    raise ValueError(f"Unsupported patch operation: {op}")
        except Exception as exc:
            for change in reversed(applied_changes):
                try:
                    if change["op"] == "write":
                        target = root / change["path"]
                        backup_path = change.get("backup_path", "")
                        if path_exists(target):
                            if path_is_dir(target):
                                remove_tree(target, ignore_errors=True)
                            else:
                                unlink_path(target)
                        if backup_path:
                            ensure_directory(target.parent)
                            copy_file(Path(backup_path), target)
                    elif change["op"] == "delete":
                        trashed_path = change.get("trashed_path", "")
                        original = resolve_within_root(root, change["path"], allow_missing=True)
                        if trashed_path and path_exists(Path(trashed_path)):
                            ensure_directory(original.parent)
                            move_path(Path(trashed_path), original)
                    elif change["op"] == "rename":
                        source = resolve_within_root(root, change["source"], allow_missing=True)
                        target = resolve_within_root(root, change["target"], allow_missing=True)
                        if path_exists(target):
                            ensure_directory(source.parent)
                            target.rename(source)
                except Exception as rollback_exc:
                    logger.warning("Rollback failed in sandbox patch: %s", rollback_exc)

            if service._event_ledger is not None:
                service._event_ledger.record_event(
                    "sandbox_patch_failed",
                    actor="trainer",
                    scope="sandbox",
                    project_id=workspace_id,
                    payload_ref={
                        "workspace_id": workspace_id,
                        "label": request.label,
                        "note": request.note,
                        "checkpoint_id": checkpoint.checkpoint_id if checkpoint else "",
                        "patch": list(patch_lines),
                        "planned_change_count": len(planned_changes),
                        "applied_change_count": len(applied_changes),
                        "error": str(exc),
                    },
                    before_state_ref={"workspace_id": workspace_id, "paths": list(before_paths)},
                    after_state_ref={"workspace_id": workspace_id, "paths": list(after_paths), "rolled_back": True},
                    reversibility="compensatable",
                    audit_note=f"Sandbox patch failed: {request.label or workspace_id}",
                )
            raise
        finally:
            if path_exists(backup_root):
                remove_tree(backup_root, ignore_errors=True)

    if checkpoint is None:
        raise RuntimeError("Sandbox patch checkpoint was not created.")

    diff_summary = "; ".join(patch_lines)
    if service._event_ledger is not None:
        service._event_ledger.record_event(
            "sandbox_patch_applied",
            actor="trainer",
            scope="sandbox",
            project_id=workspace_id,
            payload_ref={
                "workspace_id": workspace_id,
                "label": request.label,
                "note": request.note,
                "checkpoint_id": checkpoint.checkpoint_id,
                "item_count": len(applied_changes),
                "patch": list(patch_lines),
                "diff_summary": diff_summary,
            },
            before_state_ref={"workspace_id": workspace_id, "paths": list(before_paths)},
            after_state_ref={
                "workspace_id": workspace_id,
                "paths": list(after_paths),
                "patch": list(patch_lines),
                "diff_summary": diff_summary,
            },
            reversibility="compensatable",
            audit_note=f"Sandbox patch applied: {request.label or workspace_id}",
        )

    return {
        "ok": True,
        "workspace_id": workspace_id,
        "checkpoint_id": checkpoint.checkpoint_id,
        "item_count": len(applied_changes),
        "patch": list(patch_lines),
        "diff_summary": diff_summary,
        "changes": applied_changes,
        "authority_summary": authority.summary_model().model_dump(mode="json"),
    }


def clear_sandbox_workspace(service: SandboxService, workspace_id: str) -> None:
    from ..workspace.authority import PermissionLevel

    root = service.ensure_workspace_root(workspace_id)
    with service._operation_authority(workspace_id, PermissionLevel.DESTRUCTIVE) as authority:
        before_children = [
            str(child.relative_to(root))
            for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower())
            if child.name != "trash"
        ]
        trashed_paths: list[str] = []
        patch_lines: list[str] = []

        def trash_non_scaffold(candidate: Path) -> None:
            rel = relative_path(root, candidate)
            if rel == ".trainer" and path_is_dir(candidate):
                return
            if is_scaffold_relative_path(rel) and path_is_dir(candidate):
                for nested in sorted(iterdir_paths(candidate), key=lambda item: str(item).lower()):
                    trash_non_scaffold(nested)
                return
            trashed_path = authority.trash_path(candidate)
            trashed_paths.append(trashed_path)
            patch_lines.append(f"trash {Path(candidate).relative_to(root)} -> {Path(trashed_path).name}")

        checkpoint = authority.create_trash_checkpoint(
            root,
            description=f"Before clearing sandbox workspace {workspace_id}",
            metadata={"workspace_id": workspace_id, "sandbox_root": str(root)},
        )
        for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower()):
            if child.name == "trash":
                continue
            trash_non_scaffold(child)

    ensure_directory(root)
    ensure_workspace_scaffold(root)
    if service._event_ledger is not None:
        service._event_ledger.record_event(
            "sandbox_workspace_cleared",
            actor="trainer",
            scope="sandbox",
            project_id=workspace_id,
            payload_ref={
                "workspace_id": workspace_id,
                "checkpoint_id": checkpoint.checkpoint_id,
                "trashed_count": len(trashed_paths),
                "trashed_paths": list(trashed_paths),
                "patch": list(patch_lines),
                "diff_summary": "; ".join(patch_lines),
            },
            before_state_ref={
                "workspace_id": workspace_id,
                "root_children": before_children,
                "root_child_count": len(before_children),
            },
            after_state_ref={
                "workspace_id": workspace_id,
                "cleared": True,
                "trashed_count": len(trashed_paths),
                "trashed_paths": list(trashed_paths),
                "patch": list(patch_lines),
                "diff_summary": "; ".join(patch_lines),
                "remaining_children": [
                    str(child.relative_to(root))
                    for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower())
                    if child.name != "trash"
                ],
            },
            reversibility="irreversible",
            audit_note=f"Sandbox workspace cleared: '{workspace_id}'",
        )
