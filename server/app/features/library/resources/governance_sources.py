"""Source path resolution, allowed-root validation and collection identity normalization."""
from __future__ import annotations

import base64
import os
import re
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import unquote, urlparse
from uuid import uuid4

from ....core.models import ResourceRecord as ApiResourceRecord
from ....core.models import ResourceUploadRequest
from .ingest import MAX_FOLDER_INGEST_ITEMS
from .models import ResourceKind, ResourceRecord


def classify_resource_provenance(item: Any) -> str:
    """Separate immutable user sources from AI-generated briefs and learner notes."""
    asset_type = str(
        item.get("asset_type") or item.get("assetType")
        if isinstance(item, dict)
        else getattr(item, "asset_type", "")
    ).strip().lower()
    if asset_type in {"research_brief", "trainer_brief", "teaching_brief"}:
        return "trainer_brief"
    if asset_type in {"note", "learner_note", "reflection_note"}:
        return "learner_note"
    tags_raw = item.get("tags") if isinstance(item, dict) else getattr(item, "tags", None)
    tags = {str(t).strip().lower() for t in (tags_raw or []) if str(t).strip()}
    if "trainer_brief" in tags or "research_brief" in tags:
        return "trainer_brief"
    if "learner_note" in tags or "note" in tags:
        return "learner_note"
    kind = str(
        item.get("kind") if isinstance(item, dict) else getattr(item, "kind", "")
    ).strip().lower()
    if kind in {"note", "learner_note"}:
        return "learner_note"
    return "original_source"

def local_source_path(source: str) -> Path | None:
    """Resolve a local path or ``file://`` URI, returning ``None`` for remote URLs."""
    normalized = str(source or "").strip()
    if not normalized or normalized.startswith(("http://", "https://")):
        return None
    parsed = urlparse(normalized)
    if parsed.scheme == "file":
        raw_path = unquote(parsed.path or "")
        netloc = unquote(parsed.netloc or "")
        if netloc and netloc.lower() != "localhost":
            if len(netloc) == 2 and netloc[0].isalpha() and netloc[1] == ":":
                raw_path = f"{netloc}{raw_path}"
            else:
                raw_path = f"//{netloc}{raw_path}"
        if len(raw_path) >= 3 and raw_path[0] == "/" and raw_path[1].isalpha() and raw_path[2] == ":":
            raw_path = raw_path[1:]
        if not raw_path:
            raise ValueError("Local file URL must include a filesystem path.")
        return Path(raw_path).expanduser()
    if len(parsed.scheme) == 1 and len(normalized) >= 2 and normalized[1] == ":":
        return Path(normalized).expanduser()
    if parsed.scheme:
        return None
    return Path(normalized).expanduser()

def resolved_workspace_root(workspace_path: str | None) -> Path | None:
    normalized = str(workspace_path or "").strip()
    if not normalized or "://" in normalized:
        return None
    root = Path(normalized).expanduser().resolve(strict=False)
    if not root.exists() or not root.is_dir():
        return None
    return root

def source_extension(source: str) -> str:
    normalized = str(source or "").strip().lower()
    for compound in (".tar.gz", ".tar.bz2", ".tar.xz"):
        if normalized.endswith(compound):
            return compound
    return Path(normalized).suffix.lower()

def safe_slug(value: str) -> str:
    return "".join(ch if ch.isalnum() else "-" for ch in value.lower()).strip("-")

def resource_suffix(kind: str, name: str, source: str) -> str:
    name_suffix = Path(name).suffix.lower()
    if name_suffix:
        return name_suffix
    src_suffix = Path(source).suffix.lower()
    if src_suffix:
        return src_suffix
    return {
        "markdown": ".md",
        "code": ".txt",
        "text": ".txt",
        "pdf": ".pdf",
        "epub": ".epub",
        "docx": ".docx",
        "pptx": ".pptx",
        "html": ".html",
        "image": ".txt",
    }.get(kind, ".txt")

def validate_source_within_allowed_roots(
    source: str,
    allowed_roots: list[Path],
    *,
    source_type: str = "file",
) -> None:
    local_path = local_source_path(source)
    if local_path is None:
        return
    if not local_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {local_path}")
    normalized = local_path.resolve(strict=False)
    for root in allowed_roots:
        try:
            normalized.relative_to(root.resolve(strict=False))
            break
        except ValueError:
            continue
    else:
        raise PermissionError(
            f"Resource source must stay within the active workspace root: {normalized}"
        )
    if source_type == "folder" and not normalized.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {normalized}")

def validate_source(source: str, *, source_type: str = "file") -> None:
    local_path = local_source_path(source)
    if local_path is None:
        return
    if not local_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {local_path}")
    if local_path.is_dir() and source_type != "folder":
        raise IsADirectoryError(f"Local resource source must point to a file, not a directory: {local_path}")
    if source_type == "folder" and not local_path.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {local_path}")

def normalize_source_items(source_items: list[str] | None) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for item in source_items or []:
        cleaned = str(item or "").strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        normalized.append(cleaned)
        if len(normalized) >= MAX_FOLDER_INGEST_ITEMS:
            break
    return normalized

def validate_folder_source_items(
    source: str,
    source_items: list[str] | None,
    *,
    allow_missing: bool = False,
) -> None:
    folder_path = local_source_path(source)
    if folder_path is None:
        raise ValueError("Folder resource source must be a local filesystem path.")
    if not folder_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {folder_path}")
    folder_root = folder_path.resolve(strict=True)
    if not folder_root.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {folder_root}")
    for source_item in normalize_source_items(source_items):
        item_path = local_source_path(source_item)
        if item_path is None:
            raise ValueError("Folder resource source items must be local filesystem paths.")
        if not item_path.exists():
            if allow_missing:
                continue
            raise FileNotFoundError(f"Folder resource source item does not exist: {item_path}")
        resolved_item = item_path.resolve(strict=True)
        try:
            resolved_item.relative_to(folder_root)
        except ValueError as exc:
            raise PermissionError(
                f"Folder resource source item must stay within its declared folder root: {resolved_item}"
            ) from exc

def normalize_collection_path(value: str | None) -> str | None:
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

def normalize_collection_root(value: str | None) -> str | None:
    if value is None:
        return None
    candidate = str(value).strip()
    if not candidate:
        raise ValueError("collection_root must be a non-empty local directory path.")
    root = local_source_path(candidate)
    if root is None:
        raise ValueError("collection_root must be a local filesystem directory.")
    absolute_root = Path(os.path.abspath(str(root))).expanduser()
    if not absolute_root.exists() or not absolute_root.is_dir():
        raise ValueError("collection_root must point to an existing local directory.")
    return str(absolute_root)

def validate_collection_identity(
    source: str,
    *,
    collection_path: str | None,
    collection_root: str | None,
) -> None:
    if (collection_path is None) != (collection_root is None):
        raise ValueError(
            "collection_path and collection_root must be supplied together to prove a resource collection."
        )
    if collection_path is None or collection_root is None:
        return
    source_path = local_source_path(source)
    if source_path is None or not source_path.exists():
        raise ValueError("collection_root requires a local resource source.")
    resolved_source = source_path.resolve(strict=True)
    root_path = Path(collection_root)
    resolved_root = root_path.resolve(strict=True)
    try:
        relative_source = resolved_source.relative_to(resolved_root)
    except ValueError as exc:
        raise ValueError("Resource source must stay within collection_root.") from exc
    expected_path = PurePosixPath(root_path.name, *relative_source.parts).as_posix()
    if collection_path != expected_path:
        raise ValueError(
            "collection_path must match collection_root basename and the source-relative path."
        )

def materialize_inline_content(
    request: ResourceUploadRequest,
    *,
    materialized_dir: Path,
) -> ResourceUploadRequest:
    """Persist inline uploaded bytes/text into Trainer-owned library storage."""
    inline_content = request.content
    if not inline_content or request.kind == "url":
        return request
    normalized_source = str(request.source or "").strip()
    suffix = resource_suffix(request.kind, request.name, normalized_source)
    safe_name = safe_slug(request.name) or "resource"
    collection_path = normalize_collection_path(request.collection_path)
    collection_root = request.collection_root
    if (collection_path is None) != (collection_root is None):
        raise ValueError("collection_path and collection_root must be supplied together.")
    if collection_path is not None:
        parts = PurePosixPath(collection_path).parts
        if len(parts) < 2:
            raise ValueError("An imported collection must include a relative file path.")
        root_path = materialized_dir / "collections" / uuid4().hex / parts[0]
        file_path = root_path.joinpath(*parts[1:])
        collection_root = str(root_path)
    else:
        file_path = materialized_dir / f"{safe_name}-{uuid4().hex[:8]}{suffix}"
    file_path.parent.mkdir(parents=True, exist_ok=True)
    encoding = request.content_encoding or "utf-8"
    if encoding == "base64":
        file_path.write_bytes(base64.b64decode(inline_content))
    else:
        file_path.write_bytes(inline_content.encode("utf-8"))
    return request.model_copy(
        update={
            "source": str(file_path),
            "content": None,
            "content_encoding": None,
            "collection_root": collection_root,
        }
    )

def ensure_registry_resource(registry: Any, resource: ApiResourceRecord) -> ResourceRecord:
    """Rehydrate the transient ingest registry from the durable resource record."""
    existing = registry.get(resource.id)
    if existing is not None:
        return existing
    return registry.register(
        ResourceRecord(
            id=resource.id,
            kind=ResourceKind(resource.kind),
            source_uri=resource.source,
            title=resource.name,
            summary=resource.summary,
            metadata={
                "tags": list(resource.tags),
                "source_items": list(resource.source_items),
                "collection_path": resource.collection_path,
                "collection_root": resource.collection_root,
                "source_declaration": resource.source_declaration.model_dump(mode="json"),
                "source_governance": resource.source_governance.model_dump(mode="json"),
            },
        )
    )

def is_folder_resource(resource: ApiResourceRecord) -> bool:
    if resource.source_items or resource.source_type == "folder":
        return True
    local_path = local_source_path(resource.source)
    return bool(local_path is not None and local_path.exists() and local_path.is_dir())
