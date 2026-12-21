"""General web search: engine dispatch, sitemaps, Wikipedia and GitHub code search."""
from __future__ import annotations

import json
import logging
import os
import re
import urllib.parse
from html import unescape
from typing import Any

from ....network_fetch import ControlledFetchError
from .web_research_contract import WebSearchClientState

logger = logging.getLogger(__name__)



class WebSearchSearchMixin(WebSearchClientState):
    """General web search across engines and site sitemaps."""

    def search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Perform a web search and return structured results (HTTP cascade -> Browser fallback)."""
        if not self.network_enabled or not query or not query.strip():
            return []

        cleaned = query.strip()
        failures: list[ControlledFetchError] = []
        has_site_constraint = bool(self._site_constraint_domains(cleaned))
        if has_site_constraint:
            try:
                sitemap_results = self._search_site_sitemaps(cleaned, limit=limit)
                if sitemap_results:
                    return sitemap_results
            except ControlledFetchError as exc:
                failures.append(exc)
            except Exception as exc:
                logger.debug("Sitemap search fallback failed for %r: %s", query, exc)

        for searcher in (self._search_brave, self._search_duckduckgo, self._search_bing):
            try:
                results = self._apply_site_constraint(searcher(cleaned, limit=limit), cleaned)
                if results:
                    return self._rerank_for_query_script(results, cleaned)
            except ControlledFetchError as exc:
                failures.append(exc)
            except Exception as exc:
                logger.debug("Primary web search provider failed: %s", exc)

        if not has_site_constraint:
            for fallback_searcher in (
                self._search_wikipedia,
                self._search_arxiv,
                self._search_github,
            ):
                try:
                    results = fallback_searcher(cleaned, limit=limit)
                    if results:
                        return results
                except ControlledFetchError as exc:
                    failures.append(exc)
                except Exception as exc:
                    logger.debug("Fallback web search provider failed: %s", exc)

        if failures:
            raise failures[-1]
        return []

    def _search_brave(self, query: str, limit: int) -> list[dict[str, Any]]:
        api_key = str(os.getenv("BRAVE_SEARCH_API_KEY", "") or "").strip()
        if api_key:
            try:
                raw = self._fetch_text(
                    f"https://api.search.brave.com/res/v1/web/search?q={urllib.parse.quote_plus(query)}"
                    f"&count={max(1, min(limit, 10))}",
                    accept="application/json",
                    extra_headers={"X-Subscription-Token": api_key},
                )
                payload = json.loads(raw or "{}")
                web_section = payload.get("web") if isinstance(payload, dict) else None
                items = web_section.get("results") if isinstance(web_section, dict) else None
                if isinstance(items, list):
                    api_results: list[dict[str, Any]] = []
                    for entry in items:
                        if not isinstance(entry, dict):
                            continue
                        title = " ".join(str(entry.get("title") or "").split()).strip()
                        url = str(entry.get("url") or "").strip()
                        snippet = " ".join(str(entry.get("description") or "").split()).strip()
                        if not title or not url.startswith(("http://", "https://")):
                            continue
                        item: dict[str, Any] = {
                            "title": title,
                            "url": url,
                            "source": self._extract_domain(url),
                            "rank": len(api_results) + 1,
                        }
                        if snippet:
                            item["snippet"] = snippet[:320]
                        api_results.append(item)
                        if len(api_results) >= limit:
                            break
                    if api_results:
                        return api_results
            except Exception as exc:
                logger.debug("Brave API search failed, falling back to HTML: %s", exc)
        html = self._fetch_text(
            f"https://search.brave.com/search?q={urllib.parse.quote_plus(query)}&source=web"
        )
        return self._parse_brave_results(html, limit)

    def _search_duckduckgo(self, query: str, limit: int) -> list[dict[str, Any]]:
        html = self._fetch_text(
            f"https://html.duckduckgo.com/html/?q={urllib.parse.quote_plus(query)}"
        )
        return self._parse_duckduckgo_results(html, limit)

    def _search_bing(self, query: str, limit: int) -> list[dict[str, Any]]:
        bing_query = re.sub(r"\bsite:([^\s]+)", r"\1", query, flags=re.IGNORECASE)
        if self._site_constraint_domains(query):
            bing_query = f"{bing_query} official documentation"
        bing_url = f"https://www.bing.com/search?q={urllib.parse.quote_plus(bing_query)}"
        if any("\u4e00" <= ch <= "\u9fff" for ch in bing_query):
            bing_url += "&setlang=zh-hans&mkt=zh-CN"
        html = self._fetch_text(bing_url)
        return self._parse_bing_results(html, limit)

    @staticmethod
    def _rerank_for_query_script(results: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
        """Keep CJK-relevant results above pure-English acronym collisions for Chinese queries."""
        if not any("\u4e00" <= ch <= "\u9fff" for ch in query):
            return results
        cjk_runs = re.findall(r"[\u4e00-\u9fff]{2,}", query)
        cjk_grams = {
            run[i : i + 2]
            for run in cjk_runs
            for i in range(max(1, len(run) - 1))
        }

        def _score(item: dict[str, Any]) -> tuple[int, int]:
            hay = f"{item.get('title') or ''} {item.get('snippet') or ''}"
            has_cjk_hit = 1 if any("\u4e00" <= ch <= "\u9fff" for ch in hay) else 0
            gram_hits = sum(1 for g in cjk_grams if g in hay)
            return (has_cjk_hit, gram_hits)

        ranked = sorted(
            enumerate(results),
            key=lambda pair: (*_score(pair[1]), -pair[0]),
            reverse=True,
        )
        return [
            {**item, "rank": idx + 1}
            for idx, (_, item) in enumerate(ranked)
        ]

    def _search_wikipedia(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        has_cjk = any("\u4e00" <= ch <= "\u9fff" for ch in cleaned)
        host = "zh.wikipedia.org" if has_cjk else "en.wikipedia.org"
        raw = self._fetch_structured_endpoint(
            f"https://{host}/w/api.php?action=query&list=search&format=json"
            f"&utf8=1&srlimit={max(1, min(limit, 8))}&srsearch={urllib.parse.quote_plus(cleaned)}",
            "application/json",
        )
        if raw is None:
            return []
        payload = json.loads(raw or "{}")
        hits = ((payload.get("query") or {}).get("search") or []) if isinstance(payload, dict) else []
        results: list[dict[str, Any]] = []
        for entry in hits:
            if not isinstance(entry, dict):
                continue
            title = str(entry.get("title") or "").strip()
            if not title:
                continue
            results.append(
                {
                    "title": title,
                    "url": f"https://{host}/wiki/{urllib.parse.quote(title.replace(' ', '_'))}",
                    "source": host,
                    "snippet": unescape(re.sub(r"<[^>]+>", " ", str(entry.get("snippet") or ""))).strip(),
                    "rank": len(results) + 1,
                }
            )
            if len(results) >= limit:
                break
        return results

    def _search_site_sitemaps(self, query: str, limit: int) -> list[dict[str, Any]]:
        """Resolve site-scoped documentation queries through the site's own sitemap."""
        query_without_site = re.sub(r"\bsite:([^\s]+)", " ", query, flags=re.IGNORECASE)
        ignored = {"and", "documentation", "docs", "for", "guide", "official", "the", "tutorial", "with"}
        query_terms = [
            term
            for term in re.findall(r"[a-z0-9][a-z0-9_-]{2,}", query_without_site.casefold())
            if term not in ignored
        ]
        minimum_score = 1 if len(query_terms) <= 2 else 2
        ranked: list[tuple[int, int, str]] = []
        for domain in self._site_constraint_domains(query):
            sitemap = self._fetch_text(
                f"https://{domain}/sitemap.xml",
                accept="application/xml,text/xml;q=0.9,*/*;q=0.5",
                accept_language=None,
            )
            for position, raw_url in enumerate(
                re.findall(r"<loc>\s*(.*?)\s*</loc>", sitemap, re.IGNORECASE | re.DOTALL)
            ):
                url = unescape(raw_url).strip()
                if not url.startswith(("http://", "https://")):
                    continue
                if not self._apply_site_constraint([{"url": url}], query):
                    continue
                normalized_url = urllib.parse.unquote(url).casefold().replace("ies", "y")
                score = sum(
                    1
                    for term in query_terms
                    if term.replace("ies", "y") in normalized_url
                    or term.replace("ies", "y").rstrip("s") in normalized_url
                )
                if score >= minimum_score:
                    ranked.append((score, -position, url))
        ranked.sort(reverse=True)
        results: list[dict[str, Any]] = []
        seen: set[str] = set()
        for _score, _position, url in ranked:
            if url in seen:
                continue
            seen.add(url)
            path = urllib.parse.urlparse(url).path.strip("/")
            title = " / ".join(
                segment.replace("-", " ").replace("_", " ").title()
                for segment in path.split("/")[-2:]
                if segment
            ) or self._extract_domain(url)
            results.append(
                {
                    "title": title,
                    "url": url,
                    "source": self._extract_domain(url),
                    "rank": len(results) + 1,
                }
            )
            if len(results) >= limit:
                break
        return results

    def _search_github(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        raw = self._fetch_structured_endpoint(
            f"https://api.github.com/search/repositories?q={urllib.parse.quote_plus(cleaned)}"
            f"&sort=stars&order=desc&per_page={max(1, min(limit, 6))}",
            "application/vnd.github+json",
        )
        if raw is None:
            return []
        payload = json.loads(raw or "{}")
        items = payload.get("items") if isinstance(payload, dict) else None
        if not isinstance(items, list):
            return []
        results: list[dict[str, Any]] = []
        for repo in items:
            if not isinstance(repo, dict):
                continue
            full_name = str(repo.get("full_name") or "").strip()
            html_url = str(repo.get("html_url") or "").strip()
            desc = str(repo.get("description") or "").strip()
            if not full_name or not html_url:
                continue
            results.append(
                {
                    "title": full_name,
                    "url": html_url,
                    "source": "github.com",
                    "snippet": desc[:320],
                    "rank": len(results) + 1,
                }
            )
            if len(results) >= limit:
                break
        return results
