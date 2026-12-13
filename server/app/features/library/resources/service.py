"""Unified ResourceService orchestrating upload, indexing, search, trash recovery, organize, and export."""
from __future__ import annotations

import logging
from collections import OrderedDict as OrderedDict
from dataclasses import asdict as asdict
from dataclasses import replace as replace
from datetime import UTC as UTC
from datetime import datetime as datetime
from hashlib import sha256 as sha256
from pathlib import Path as Path
from pathlib import PurePosixPath as PurePosixPath
from threading import Lock as Lock
from threading import RLock as RLock
from typing import Any as Any
from typing import Callable as Callable
from typing import Iterable as Iterable
from typing import TypeVar as TypeVar
from uuid import uuid4 as uuid4

from ....core.models import ResourceIndexRequest as ResourceIndexRequest
from ....core.models import ResourceOrganizeRequest as ResourceOrganizeRequest
from ....core.models import ResourceRecord as ApiResourceRecord  # noqa: F401 - re-export
from ....core.models import ResourceTrashItem as ResourceTrashItem
from ....core.models import ResourceUploadRequest as ResourceUploadRequest
from ....features.learning.memory.semantic import SemanticMemory as SemanticMemory
from ...repository import TrainerRepository as TrainerRepository
from . import canonical_store as canonical_store
from . import governance as governance
from . import search as search
from .canonical import CANONICAL_PARSER_VERSION as CANONICAL_PARSER_VERSION
from .canonical import CanonicalParseError as CanonicalParseError
from .canonical import build_canonical_document as build_canonical_document
from .canonical import build_canonical_from_text as build_canonical_from_text
from .canonical import canonicalizable as canonicalizable
from .canonical import read_bounded_local_bytes as read_bounded_local_bytes
from .canonical import strip_front_matter as strip_front_matter
from .canonical_store import analyze_canonical_resources as analyze_canonical_resources
from .canonical_store import canonical_local_ingest as canonical_local_ingest
from .canonical_store import canonical_version_bytes as canonical_version_bytes
from .canonical_store import canonical_writable_root as canonical_writable_root
from .canonical_store import canonicalize_url_ingest as canonicalize_url_ingest
from .canonical_store import discard_managed_inline_source as discard_managed_inline_source
from .canonical_store import has_readable_markdown as has_readable_markdown
from .canonical_store import inline_resource_root as inline_resource_root
from .canonical_store import is_managed_inline_source as is_managed_inline_source
from .canonical_store import is_managed_sandbox_source as is_managed_sandbox_source
from .canonical_store import is_pdf_original_path as is_pdf_original_path
from .canonical_store import managed_workspace_root as managed_workspace_root
from .canonical_store import materialize_canonical_resources as materialize_canonical_resources
from .canonical_store import original_filename_for as original_filename_for
from .canonical_store import persist_pdf_original_copy as persist_pdf_original_copy
from .canonical_store import resolve_canonical_markdown_file as resolve_canonical_markdown_file
from .canonical_store import resolve_canonical_original_file as resolve_canonical_original_file
from .canonical_store import run_markdown_only_migration as run_markdown_only_migration
from .canonical_store import url_snapshot_filename as url_snapshot_filename
from .ingest import MAX_FOLDER_INGEST_ITEMS as MAX_FOLDER_INGEST_ITEMS
from .ingest import IngestionRequest as IngestionRequest
from .ingest import IngestService as IngestService
from .ingest import ResourceIngestor as ResourceIngestor
from .ingest import ResourceRegistry as ResourceRegistry
from .ingest import chunk_resource_text as chunk_resource_text
from .ingest import ingest_folder_resource as ingest_folder_resource
from .models import IndexStatus as IndexStatus
from .models import IngestStatus as IngestStatus
from .models import ResourceKind as ResourceKind
from .pdf_export import render_markdown_pdf_bytes as render_markdown_pdf_bytes
from .search import SearchFilters as SearchFilters
from .search import SearchIndex as SearchIndex
from .search import SearchResponse as SearchResponse
from .search import enrich_search_filing as enrich_search_filing
from .search import enrich_search_locations as enrich_search_locations
from .search import index_search_resource as index_search_resource
from .search import indexed_source_text as indexed_source_text
from .search import mark_stale_search_versions as mark_stale_search_versions
from .search import read_canonical_text_from_disk_or_index as read_canonical_text_from_disk_or_index
from .search import read_indexed_fragment_text as read_indexed_fragment_text
from .service_canonical import ResourceCanonicalMixin
from .service_export import ResourceExportMixin
from .service_index import ResourceIndexMixin
from .service_knowledge import ResourceKnowledgeMixin
from .service_lifecycle import ResourceLifecycleMixin
from .service_organize import ResourceOrganizeMixin
from .service_search import ResourceSearchMixin
from .service_state import _INDEX_FAILURE_FLAGS as _INDEX_FAILURE_FLAGS
from .service_state import _RESERVED_GROUP_SEGMENTS as _RESERVED_GROUP_SEGMENTS
from .service_state import ResourceStateMixin
from .service_state import _BoundedLRUDict as _BoundedLRUDict
from .service_state import _CacheKey as _CacheKey
from .service_state import _CacheValue as _CacheValue
from .service_versions import ResourceVersionsMixin
from .version_check import ResourceVersionCheckResult as ResourceVersionCheckResult
from .version_check import VersionCheckStatus as VersionCheckStatus
from .version_check import captured_source_kind as captured_source_kind
from .version_check import compare_captured_source as compare_captured_source
from .version_check import effective_capture_tags as effective_capture_tags
from .versioning import ResourceVersionStore as ResourceVersionStore
from .versioning import compute_content_hash as compute_content_hash

logger = logging.getLogger(__name__)


class ResourceService(ResourceStateMixin, ResourceLifecycleMixin, ResourceVersionsMixin, ResourceIndexMixin, ResourceCanonicalMixin, ResourceOrganizeMixin, ResourceExportMixin, ResourceSearchMixin, ResourceKnowledgeMixin):
    """Orchestrates workspace resources across ingestion, canonical storage, search, and lifecycle."""

    MAX_RESOURCE_TAGS = 20

    MAX_RESOURCE_TAG_CHARS = 40

    MAX_RESOURCE_TITLE_CHARS = 200

__all__ = [
    "MAX_FOLDER_INGEST_ITEMS",
    "ResourceRegistry",
    "ResourceService",
    "canonical_store",
    "managed_workspace_root",
    "search",
]
