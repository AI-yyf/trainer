"""Canonical chunking plus the failure and success result builders."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import CanonicalDocument, plain_text_preview
from .canonical_metadata import last_anchor_before
from .canonical_write import write_canonical_artifact
from .ingest import IngestionResult, IngestionSummary, ResourceRegistry, chunk_resource_text
from .models import ResourceChunk, ResourceKind


def build_canonical_chunks(
    resource: ApiResourceRecord,
    document: CanonicalDocument,
    *,
    markdown_path: str,
) -> tuple[list[ResourceChunk], list[dict[str, Any]]]:
    chunk_size = 1200
    chunk_overlap = 120
    body = document.body
    chunks = chunk_resource_text(
        resource.id,
        body,
        chunk_size,
        chunk_overlap,
        kind=ResourceKind(resource.kind),
    )
    step = max(chunk_size - chunk_overlap, 1)
    page_anchors = [anchor for anchor in document.anchors if anchor.kind == "page"]
    slide_anchors = [anchor for anchor in document.anchors if anchor.kind == "slide"]
    heading_anchors = [anchor for anchor in document.anchors if anchor.kind == "heading"]
    paragraph_anchors: list[dict[str, Any]] = []
    normalized: list[ResourceChunk] = []
    for index, chunk in enumerate(chunks):
        start_offset = min(index * step, len(body))
        end_offset = min(start_offset + chunk_size, len(body))
        start_line = body.count("\n", 0, start_offset) + 1
        end_line = body.count("\n", 0, end_offset) + 1
        metadata: dict[str, Any] = {
            "kind": document.source_type,
            "line_start": start_line,
            "line_end": end_line,
        }
        if markdown_path:
            metadata["markdown_path"] = markdown_path
        page = last_anchor_before(page_anchors, start_line)
        slide = last_anchor_before(slide_anchors, start_line)
        heading = last_anchor_before(heading_anchors, start_line)
        if page is not None:
            metadata["page"] = page.index
            metadata["anchor_id"] = f"¶page{page.index}@{start_line}"
        elif slide is not None:
            metadata["slide"] = slide.index
            if slide.label:
                metadata["slide_title"] = slide.label
            metadata["anchor_id"] = f"¶slide{slide.index}@{start_line}"
        if heading is not None:
            metadata["heading"] = heading.label
            metadata.setdefault("anchor_id", f"¶h{heading.index}@{start_line}")
        paragraph_anchors.append(dict(metadata))
        normalized.append(
            replace(chunk, start_line=start_line, end_line=end_line, metadata=metadata)
        )
    return normalized, paragraph_anchors

def build_canonical_failure(
    registry: ResourceRegistry,
    resource: ApiResourceRecord,
    warnings: list[str],
) -> IngestionResult:
    return IngestionResult(
        record=registry.clone_resource(resource.id),
        chunks=[
            ResourceChunk.create(
                resource_id=resource.id,
                order=0,
                text="",
                metadata={"kind": resource.kind},
            )
        ],
        summary=IngestionSummary(
            text_preview=warnings[0] if warnings else "The source could not be parsed.",
            detected_kind=ResourceKind(resource.kind),
            extracted_characters=0,
            chunk_count=0,
        ),
        warnings=list(warnings),
        vision_payload=None,
        source_provenance={},
    )

def build_canonical_result(
    *,
    registry: ResourceRegistry,
    writable_root: Path | None,
    resource: ApiResourceRecord,
    document: CanonicalDocument,
    original_bytes: bytes,
    original_filename: str,
    extra_provenance: dict[str, Any] | None = None,
    prewritten: dict[str, Any] | None = None,
) -> tuple[IngestionResult, dict[str, Any]]:
    store_warnings: list[str] = []
    canonical_meta: dict[str, Any] = {
        "canonical_markdown_path": "",
        "canonical_original_path": "",
        "parser": document.parser,
        "parser_version": document.parser_version,
        "page_count": document.page_count,
        "slide_count": document.slide_count,
        "source_type": document.source_type,
    }
    if prewritten is not None:
        canonical_meta["canonical_markdown_path"] = str(prewritten.get("canonical_markdown_path") or "")
        canonical_meta["canonical_original_path"] = str(prewritten.get("canonical_original_path") or "")
    elif writable_root is None:
        store_warnings.append("Canonical Markdown was generated but no workspace root is available to store it.")
    else:
        try:
            artifact = write_canonical_artifact(
                writable_root,
                document,
                original_bytes=original_bytes,
                original_filename=original_filename,
            )
        except OSError as exc:
            store_warnings.append(f"Canonical Markdown could not be written to the library: {exc}")
        else:
            canonical_meta["canonical_markdown_path"] = artifact.markdown_relative
            canonical_meta["canonical_original_path"] = artifact.original_relative or ""
    chunks, paragraph_anchors = build_canonical_chunks(
        resource,
        document,
        markdown_path=str(canonical_meta["canonical_markdown_path"] or ""),
    )
    summary = IngestionSummary(
        text_preview=plain_text_preview(document.body, max_chars=240),
        detected_kind=ResourceKind(resource.kind),
        extracted_characters=len(document.body),
        chunk_count=len(chunks),
    )
    source_provenance: dict[str, Any] = dict(extra_provenance or {})
    source_provenance.update(
        {
            "paragraph_anchors": paragraph_anchors,
            "document_anchors": [{**anchor.as_payload(), "label": anchor.label} for anchor in document.anchors],
            "source_type": document.source_type,
            "parser": document.parser,
            "parser_version": document.parser_version,
            "page_count": document.page_count,
            "slide_count": document.slide_count,
            "canonical": canonical_meta,
        }
    )
    return (
        IngestionResult(
            record=registry.clone_resource(resource.id),
            chunks=chunks,
            summary=summary,
            warnings=[*document.warnings, *store_warnings],
            vision_payload=None,
            source_provenance=source_provenance,
            canonical_body=document.body,
        ),
        canonical_meta,
    )
