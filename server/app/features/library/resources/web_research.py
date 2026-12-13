"""Controlled web search and workspace background research references.

Replaces the legacy multi-stage research orchestrator with the live capability
surface: controlled public web search (Brave, DuckDuckGo, Bing, site sitemaps,
Wikipedia, arXiv, GitHub), bounded page excerpt fetching, and workspace-scoped
background reference recording backed by SQLite.
"""
from __future__ import annotations

import logging

from .web_research_client import SearchResultEnricher as SearchResultEnricher
from .web_research_client import WebSearchClient as WebSearchClient
from .web_research_papers import _normalize_arxiv_id as _normalize_arxiv_id
from .web_research_refs import _REFERENCE_STOPWORDS as _REFERENCE_STOPWORDS
from .web_research_refs import BackgroundReference as BackgroundReference
from .web_research_refs import _background_reference_key as _background_reference_key
from .web_research_refs import _evidence_summary as _evidence_summary
from .web_research_refs import _extract_html_title as _extract_html_title
from .web_research_refs import _normalize_doi as _normalize_doi
from .web_research_refs import _normalize_paper_title_key as _normalize_paper_title_key
from .web_research_refs import _reconstruct_openalex_abstract as _reconstruct_openalex_abstract
from .web_research_refs import _tag_value as _tag_value
from .web_research_refs import normalize_reference_key as normalize_reference_key
from .web_research_refs import reference_fingerprint as reference_fingerprint
from .web_research_service import _BACKGROUND_SCHEMA as _BACKGROUND_SCHEMA
from .web_research_service import WebResearchService as WebResearchService

logger = logging.getLogger(__name__)

__all__ = [
    "BackgroundReference",
    "SearchResultEnricher",
    "WebResearchService",
    "WebSearchClient",
    "normalize_reference_key",
    "reference_fingerprint",
]
