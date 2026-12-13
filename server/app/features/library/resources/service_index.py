"""The resource indexing pipeline: ingest, canonicalization, FTS indexing and version records."""
from __future__ import annotations

import logging
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ....core.models import ResourceIndexRequest
from ....core.models import ResourceRecord as ApiResourceRecord
from . import governance
from .canonical import read_bounded_local_bytes
from .canonical_store import (
    canonical_local_ingest,
    canonicalize_url_ingest,
    is_managed_inline_source,
    is_managed_sandbox_source,
    is_pdf_original_path,
)
from .ingest import IngestionRequest, ingest_folder_resource
from .models import IndexStatus, IngestStatus, ResourceKind
from .search import index_search_resource
from .service_contract import ResourceServiceState
from .service_state import _INDEX_FAILURE_FLAGS
from .versioning import compute_content_hash

logger = logging.getLogger(__name__)



class ResourceIndexMixin(ResourceServiceState):
    """The resource indexing pipeline."""

    def index(self, workspace_id: str, request: ResourceIndexRequest) -> ApiResourceRecord:
        resource = self._require_workspace_resource(workspace_id, request.resource_id)
        governance.ensure_registry_resource(self.registry, resource)
        is_folder = governance.is_folder_resource(resource)
        effective_source_type = "folder" if is_folder else resource.source_type
        canonical_fallback = (
            None
            if is_folder
            else self._resolve_discarded_inline_canonical_source(workspace_id, resource)
        )
        effective_source_path = canonical_fallback[0] if canonical_fallback is not None else None
        reuse_existing_canonical = canonical_fallback[1] if canonical_fallback is not None else False
        effective_source = str(effective_source_path) if effective_source_path is not None else resource.source
        allowed_roots = [
            root
            for root in (self._resolved_workspace_path(workspace_id), self._resolved_library_root(workspace_id))
            if root is not None
        ]
        if (
            allowed_roots
            and effective_source_path is None
            and not is_managed_inline_source(self.data_root, workspace_id, resource.source)
            and not is_managed_sandbox_source(self.data_root, workspace_id, resource.source)
        ):
            governance.validate_source_within_allowed_roots(
                resource.source, allowed_roots, source_type=effective_source_type
            )
        governance.validate_source(effective_source, source_type=effective_source_type)
        if is_folder:
            governance.validate_folder_source_items(
                resource.source, resource.source_items, allow_missing=True
            )
        network_allowed = bool(request.enable_network) and self.enable_network_fetch
        writable_root = self._canonical_writable_root(workspace_id)
        canonical_meta: dict[str, Any] = {}
        initial_source_hash: str | None = None
        local_source = effective_source_path or governance.local_source_path(resource.source)
        if local_source is not None and local_source.is_file():
            try:
                initial_source_hash = compute_content_hash(read_bounded_local_bytes(local_source))
            except OSError:
                initial_source_hash = None

        canonical_ingest = canonical_local_ingest(
            registry=self.registry,
            prepared_cache=self._prepared_canonical,
            writable_root=writable_root,
            workspace_id=workspace_id,
            resource=resource,
            record_version_fn=self._record_resource_version,
            source_path_override=effective_source_path,
            reuse_existing_canonical=reuse_existing_canonical,
        )
        if canonical_ingest is not None:
            ingest_result, canonical_meta = canonical_ingest
        else:
            if is_folder:
                ingest_result = ingest_folder_resource(
                    self.registry,
                    self.ingest_service,
                    resource_id=resource.id,
                    source=resource.source,
                    source_items=list(resource.source_items),
                    kind=ResourceKind(resource.kind),
                    network_allowed=network_allowed,
                )
            else:
                ingest_result = self.ingestor.ingest(
                    IngestionRequest(
                        source_uri=resource.source,
                        display_name=resource.name,
                        kind=ResourceKind(resource.kind),
                        metadata={"tags": list(resource.tags), "source_items": list(resource.source_items)},
                        enable_network=network_allowed,
                    ),
                    vision_enabled=False,
                )
            source_hash = (ingest_result.source_provenance or {}).get("source_content_hash")
            initial_source_hash = source_hash if isinstance(source_hash, str) else initial_source_hash
            url_canonical = canonicalize_url_ingest(
                registry=self.registry,
                writable_root=writable_root,
                workspace_id=workspace_id,
                resource=resource,
                ingest_result=ingest_result,
                record_version_fn=self._record_resource_version,
            )
            if url_canonical is not None:
                ingest_result, canonical_meta = url_canonical

        normalized_chunks = [
            replace(chunk, resource_id=resource.id) if chunk.resource_id != resource.id else chunk
            for chunk in ingest_result.chunks
        ]
        combined_text = "\n\n".join(chunk.text for chunk in normalized_chunks if chunk.text)
        if ingest_result.canonical_body is not None:
            current_version = self.version_store.current_version(workspace_id, resource.id)
        else:
            version_content: str | bytes = combined_text
            source_path = governance.local_source_path(resource.source)
            if not is_folder and source_path is not None and source_path.is_file():
                try:
                    version_content = read_bounded_local_bytes(source_path)
                except OSError as exc:
                    logger.debug("Using extracted text for version digest of %s: %s", resource.id, exc)
            current_version = self._record_resource_version(workspace_id, resource, version_content)

        source_provenance = ingest_result.source_provenance if isinstance(ingest_result.source_provenance, dict) else {}
        url_fetch_succeeded = resource.kind == "url" and source_provenance.get("status") == "fetched"
        source_for_canon = str(source_provenance.get("final_url") or resource.source) if url_fetch_succeeded else resource.source
        canon_source = governance.canonical_source(source_for_canon)
        fetched_at = (
            str(source_provenance.get("fetched_at") or "").strip() or None
            if resource.kind == "url"
            else datetime.now(UTC).isoformat()
        )
        freshness = governance.freshness_for(resource.kind, resource.source, fetched_at=fetched_at)
        dup_key = governance.duplicate_key(resource.kind, resource.source, normalized_chunks)
        warnings = list(ingest_result.warnings)
        content_type = str(source_provenance.get("content_type") or "").strip()
        if url_fetch_succeeded and content_type:
            warnings = governance.append_unique(
                warnings, [f"Source provenance: final_url={canon_source}; content_type={content_type}."]
            )
        src_governance = governance.evaluate_source_intake_governance(
            source_uri=resource.source,
            source_text=combined_text,
            source_provenance=source_provenance,
            declaration=resource.source_declaration,
        )
        qflags = governance.quality_flags(
            resource.kind,
            warnings,
            network_allowed=network_allowed,
            freshness=freshness,
            extracted_characters=ingest_result.summary.extracted_characters,
            chunks=normalized_chunks,
        )
        workspace_resources = self.repository.list_resources(workspace_id)
        canonical_duplicate = governance.canonical_resource_for_duplicate_key(
            workspace_resources, dup_key, exclude_id=resource.id
        )
        dedupe_hash = initial_source_hash or resource.content_hash
        if canonical_duplicate is None and dedupe_hash:
            canonical_duplicate = governance.canonical_resource_for_content_hash(
                workspace_resources, dedupe_hash, exclude_id=resource.id
            )
        if canonical_duplicate is not None:
            qflags = governance.append_unique(qflags, ["duplicate"])
        if governance.conflicting_resource_for_source(
            workspace_resources,
            kind=resource.kind,
            canonical_src=canon_source,
            dup_key=dup_key,
            exclude_id=resource.id,
        ):
            qflags = governance.append_unique(qflags, ["source_conflict"])
            warnings = governance.append_unique(
                warnings, [f"Source content conflicts with an existing indexed version of {resource.name}."]
            )
        score = governance.trust_score(resource.kind, qflags)
        raw_anchors = source_provenance.get("paragraph_anchors")
        paragraph_anchors = list(raw_anchors) if isinstance(raw_anchors, list) else []
        detected_lang = str(resource.content_language or source_provenance.get("content_language") or "").strip() or None
        knowledge_fragments = (
            []
            if canonical_duplicate is not None
            else governance.build_knowledge_fragments(
                resource=resource,
                canonical_src=canon_source,
                trust=score,
                freshness=freshness,
                chunks=normalized_chunks,
                flags=qflags,
                dup_key=dup_key,
                version=current_version,
                workspace_id=workspace_id,
                paragraph_anchors=paragraph_anchors,
                content_language=detected_lang,
                version_store=self.version_store,
            )
        )
        indexing_failed = any(flag in _INDEX_FAILURE_FLAGS for flag in qflags)
        def canon_field(name: str, fallback: Any) -> Any:
            value = canonical_meta.get(name)
            return fallback if value in {None, ""} else value
        canonical_markdown_path = str(canon_field("canonical_markdown_path", resource.canonical_markdown_path) or "").strip()
        preserved_original_path = str(canon_field("canonical_original_path", resource.canonical_original_path) or "").strip()
        canonical_source_type = str(canon_field("source_type", resource.source_type) or "").strip().lower()
        preserve_pdf = (
            (resource.kind == "pdf" or canonical_source_type == "pdf")
            and is_pdf_original_path(preserved_original_path)
        )
        preserve_source_suffix = ""
        for candidate in (
            preserved_original_path,
            resource.sandbox_path,
            resource.source,
            resource.name,
        ):
            if candidate:
                suffix = Path(str(candidate)).suffix.lower()
                if suffix:
                    preserve_source_suffix = suffix
                    break
        preserve_sandbox_code_or_text = preserve_source_suffix in {
            ".py", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
            ".go", ".rs", ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx",
            ".java", ".kt", ".rb", ".sh", ".bash", ".zsh", ".sql", ".json", ".yaml",
            ".yml", ".toml", ".csv", ".tsv", ".txt", ".rst", ".html", ".css", ".tex", ".xml",
        }
        md_only = bool(canonical_markdown_path) and not preserve_pdf and not preserve_sandbox_code_or_text
        self.registry.attach_chunks(
            resource.id,
            normalized_chunks,
            ingest_status=IngestStatus.FAILED if indexing_failed else IngestStatus.INGESTED,
            summary=ingest_result.summary.text_preview or resource.summary,
            metadata_updates={
                "workspace_id": workspace_id,
                "kind": "pdf" if preserve_pdf else ("markdown" if md_only else resource.kind),
                "name": resource.name,
                "chunk_count": len(normalized_chunks),
                "character_count": ingest_result.summary.extracted_characters,
                "warnings": list(warnings),
                "duplicate_key": dup_key,
                "trust_score": score,
                "freshness": freshness,
                "quality_flags": list(qflags),
                "knowledge_fragments": list(knowledge_fragments),
                "source_governance": src_governance.model_dump(mode="json"),
                "source_provenance": {
                    "status": str(source_provenance.get("status") or ""),
                    "final_url": canon_source if url_fetch_succeeded else "",
                    "fetched_at": fetched_at or "",
                    "content_type": content_type,
                },
                "paragraph_anchors": paragraph_anchors[:64],
                "content_language": detected_lang or "",
                "canonical_markdown_path": canonical_markdown_path,
                "canonical_original_path": preserved_original_path if preserve_pdf else "",
                "parser": str(canonical_meta.get("parser") or ""),
                "parser_version": str(canonical_meta.get("parser_version") or ""),
                "page_count": canonical_meta.get("page_count"),
                "slide_count": canonical_meta.get("slide_count"),
            },
        )
        self.registry.mark_indexed(
            resource.id, index_status=IndexStatus.FAILED if indexing_failed else IndexStatus.INDEXED
        )
        self.invalidate_search_cache(workspace_id)
        if indexing_failed:
            self.semantic_memory.delete_text(resource.id)
        else:
            self.semantic_memory.upsert_text(
                resource.id,
                combined_text[:4000],
                {"workspace_id": workspace_id, "kind": resource.kind, "name": resource.name},
            )
        updated = resource.model_copy(
            update={
                "parse_status": "failed" if indexing_failed else "parsed",
                "index_status": "failed" if indexing_failed else "indexed",
                "summary": (
                    canonical_duplicate.summary
                    if canonical_duplicate and canonical_duplicate.summary
                    else ingest_result.summary.text_preview or resource.summary
                ),
                "kind": "pdf" if preserve_pdf else ("markdown" if md_only else resource.kind),
                "source_type": (
                    "pdf"
                    if preserve_pdf
                    else ("markdown" if md_only else governance.source_type_for(resource.kind, resource.source))
                ),
                "canonical_source": canon_source,
                "fetched_at": fetched_at,
                "trust_score": score,
                "freshness": freshness,
                "duplicate_key": dup_key,
                "quality_flags": qflags,
                "warnings": list(warnings),
                "knowledge_fragments": knowledge_fragments,
                "source_governance": src_governance,
                "content_hash": (current_version or {}).get("content_hash") or resource.content_hash,
                "indexed_source_hash": initial_source_hash or resource.indexed_source_hash,
                "content_language": detected_lang or resource.content_language,
                "canonical_markdown_path": canonical_markdown_path,
                "canonical_original_path": preserved_original_path if preserve_pdf else "",
                "parser": canon_field("parser", resource.parser),
                "parser_version": canon_field("parser_version", resource.parser_version),
                "page_count": canon_field("page_count", resource.page_count),
                "slide_count": canon_field("slide_count", resource.slide_count),
            }
        )
        if canonical_duplicate is not None:
            updated = updated.model_copy(
                update={
                    "quality_flags": governance.append_unique(updated.quality_flags, ["duplicate"]),
                    "summary": canonical_duplicate.summary or updated.summary,
                    "knowledge_fragments": [],
                    "trust_score": max(updated.trust_score, canonical_duplicate.trust_score),
                }
            )
        self.repository.save_resource(workspace_id, updated)
        if preserve_pdf and canonical_markdown_path:
            self._discard_managed_inline_source(workspace_id, updated)
        if updated.index_status == "indexed":
            doc_anchors = source_provenance.get("document_anchors")
            index_search_resource(
                search_index=self._search_index(workspace_id),
                version_store=self.version_store,
                workspace_id=workspace_id,
                resource=updated,
                combined_text=combined_text,
                chunks=normalized_chunks,
                canonical_body=ingest_result.canonical_body,
                document_anchors=list(doc_anchors) if isinstance(doc_anchors, list) else None,
            )
        else:
            self._search_index(workspace_id).delete_document(updated.id)
        return updated
