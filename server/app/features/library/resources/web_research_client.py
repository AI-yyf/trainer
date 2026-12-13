"""The WebSearchClient class shell and the search-result enricher."""
from __future__ import annotations

from typing import Any

from ....network_fetch import ControlledFetchError
from .web_research_fetch import WebSearchFetchMixin
from .web_research_papers import WebSearchPapersMixin
from .web_research_parse import WebSearchParseMixin
from .web_research_scholar import WebSearchScholarMixin
from .web_research_search import WebSearchSearchMixin


class SearchResultEnricher:
    """Enrich search results with bounded fetched page excerpts."""

    def __init__(self, search_client: WebSearchClient | None = None) -> None:
        self.search_client = search_client or WebSearchClient()

    def enrich(self, query: str, limit: int = 3) -> list[dict[str, Any]]:
        results = self.search_client.search(query, limit=limit)
        enriched: list[dict[str, Any]] = []
        for result in results:
            try:
                page = self.search_client.fetch_page(result["url"], max_length=1600)
            except ControlledFetchError as exc:
                enriched.append({**result, "content_snippet": "", "reason_code": exc.code})
                continue
            content = page["content"].strip()
            if not content:
                enriched.append({**result, "content_snippet": "", "reason_code": "no_content"})
                continue
            enriched.append(
                {
                    **result,
                    "url": page["final_url"],
                    "content_snippet": content,
                    "fetched_at": page["fetched_at"],
                    "content_type": page["content_type"],
                    "freshness": "fresh",
                }
            )
        return enriched


class WebSearchClient(WebSearchFetchMixin, WebSearchParseMixin, WebSearchSearchMixin, WebSearchPapersMixin, WebSearchScholarMixin):
    """Controlled web search, academic paper search, and page-excerpt client."""

    def __init__(
        self,
        timeout: int = 15,
        *,
        network_enabled: bool = False,
        max_response_bytes: int = 512 * 1024,
    ) -> None:
        self.timeout = timeout
        self.network_enabled = network_enabled
        self.max_response_bytes = max_response_bytes
        self._user_agent = (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        )
