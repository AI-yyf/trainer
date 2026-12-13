"""Instance-state and method contract shared by the WebSearchClient mixin lanes.

The client is split across several mixin modules that call each other in both
directions, so no linear mixin chain can express the dependency. Every lane
therefore inherits this base, which declares the attributes ``__init__`` sets
and a stub for each client method carrying its real signature.
"""

from __future__ import annotations

from typing import Any

from ....network_fetch import ControlledFetchResponse


class WebSearchClientState:
    """Attributes and method signatures every WebSearchClient mixin lane may rely on."""

    timeout: int
    network_enabled: bool
    max_response_bytes: int
    _user_agent: str

    def __init__(self, timeout: int=15, *, network_enabled: bool=False, max_response_bytes: int=512 * 1024) -> None:
        ...

    def search(self, query: str, limit: int=5) -> list[dict[str, Any]]:
        ...

    def search_papers(self, query: str, limit: int=5) -> list[dict[str, Any]]:
        ...

    def _fetch_text(self, url: str, *, accept: str='text/html', accept_language: str | None='en-US,en;q=0.9', extra_headers: dict[str, str] | None=None) -> str:
        ...

    def _search_site_sitemaps(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_brave(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_duckduckgo(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_bing(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _decode_duckduckgo_redirect(self, href: str) -> str:
        ...

    def _parse_duckduckgo_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _parse_brave_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _parse_bing_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _decode_bing_redirect(self, href: str) -> str:
        ...

    def _site_constraint_domains(self, query: str) -> list[str]:
        ...

    def _apply_site_constraint(self, results: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
        ...

    @staticmethod
    def _ensure_safe_final_url(candidate_url: str) -> str:
        ...

    def fetch_page_excerpt(self, url: str, max_length: int=4000) -> dict[str, Any]:
        ...

    def fetch_page(self, url: str, max_length: int=2000) -> dict[str, str]:
        ...

    def fetch_page_content(self, url: str, max_length: int=2000) -> str:
        ...

    def _extract_text_from_html(self, html: str, max_length: int) -> str:
        ...

    def _extract_domain(self, url: str) -> str:
        ...

    def _fetch_public_with_optional_proxy(self, url: str, *, headers: dict[str, str]) -> ControlledFetchResponse:
        ...

    def _fetch_structured_endpoint(self, url: str, accept: str) -> str | None:
        ...

    def _search_wikipedia(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_arxiv_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_openalex_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_semantic_scholar_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    @staticmethod
    def _dedupe_papers(papers: list[dict[str, Any]]) -> list[dict[str, Any]]:
        ...

    def _search_arxiv(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_github(self, query: str, limit: int) -> list[dict[str, Any]]:
        ...
