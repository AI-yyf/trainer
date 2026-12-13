"""Resource indexing, node walking and file-kind/language hints for the sandbox tree."""
from __future__ import annotations

import re
from datetime import UTC, datetime
from hashlib import sha1
from pathlib import Path, PurePosixPath
from typing import Iterable

from ....core.models import ResourceRecord, SandboxNode
from .operations_layout import (
    ARCHIVE_SUPPORTED_SUFFIXES,
    ensure_directory,
    iter_paths,
    iterdir_paths,
    local_path,
    path_is_dir,
    path_is_file,
    path_stat,
    relative_path,
    safe_name,
    safe_workspace_slug,
    write_text,
)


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
