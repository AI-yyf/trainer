"""SQLite FTS5 full-text search for resources."""
from __future__ import annotations

import logging

from .search_documents import SearchDocumentsMixin
from .search_filters import SearchFiltersMixin
from .search_fts import SearchFtsMixin
from .search_indexing import enrich_search_filing as enrich_search_filing
from .search_indexing import enrich_search_locations as enrich_search_locations
from .search_indexing import index_search_resource as index_search_resource
from .search_indexing import indexed_source_text as indexed_source_text
from .search_indexing import mark_stale_search_versions as mark_stale_search_versions
from .search_indexing import (
    read_canonical_text_from_disk_or_index as read_canonical_text_from_disk_or_index,
)
from .search_indexing import read_indexed_fragment_text as read_indexed_fragment_text
from .search_lifecycle import SearchLifecycleMixin
from .search_metadata import _PRESERVED_SOURCE_SUFFIXES as _PRESERVED_SOURCE_SUFFIXES
from .search_metadata import _best_match_position as _best_match_position
from .search_metadata import _preserved_source_suffix as _preserved_source_suffix
from .search_metadata import _resolve_document_location as _resolve_document_location
from .search_metadata import compact_anchors as compact_anchors
from .search_metadata import search_file_type as search_file_type
from .search_metadata import search_preview_metadata as search_preview_metadata
from .search_metadata import search_trust_state as search_trust_state
from .search_models import _CJK_CHAR_CLASS as _CJK_CHAR_CLASS
from .search_models import _CJK_SEQUENCE_PATTERN as _CJK_SEQUENCE_PATTERN
from .search_models import _QUERY_TOKEN_PATTERN as _QUERY_TOKEN_PATTERN
from .search_models import SearchFilters as SearchFilters
from .search_models import SearchResponse as SearchResponse
from .search_models import SearchResult as SearchResult
from .search_models import citation_id_for as citation_id_for
from .search_models import utc_now as utc_now
from .search_rank import SearchRankMixin
from .search_rows import SearchRowsMixin
from .search_schema import SearchSchemaMixin

logger = logging.getLogger(__name__)


class SearchIndex(SearchSchemaMixin, SearchFtsMixin, SearchFiltersMixin, SearchRankMixin, SearchLifecycleMixin, SearchDocumentsMixin, SearchRowsMixin):
    """SQLite FTS5-powered search index for resources."""

FullTextSearchIndex = SearchIndex
