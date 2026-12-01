"""Controlled web search and workspace background research references.

Replaces the legacy multi-stage research orchestrator with the live capability
surface: controlled public web search (Brave, DuckDuckGo, Bing, site sitemaps,
Wikipedia, arXiv, GitHub), bounded page excerpt fetching, and workspace-scoped
background reference recording backed by SQLite.
"""

from __future__ import annotations

import base64
import ipaddress
import json
import logging
import os
import re
import sqlite3
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha1
from html import unescape
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx

from ..db.sqlite import open_sqlite_connection
from ..network_fetch import (
    ControlledFetchError,
    ControlledFetchResponse,
    _is_non_public_address,
    fetch_url,
)

logger = logging.getLogger(__name__)

_REFERENCE_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "be",
        "before",
        "for",
        "from",
        "in",
        "into",
        "is",
        "it",
        "of",
        "on",
        "or",
        "one",
        "the",
        "to",
        "use",
        "with",
    }
)

_BACKGROUND_SCHEMA = """\
CREATE TABLE IF NOT EXISTS background_references (
    id               TEXT PRIMARY KEY,
    workspace_id     TEXT NOT NULL,
    focus_area       TEXT NOT NULL,
    reference_key    TEXT NOT NULL,
    source           TEXT NOT NULL,
    content          TEXT NOT NULL,
    evidence_summary TEXT NOT NULL DEFAULT '',
    confidence       REAL NOT NULL,
    tags_json        TEXT NOT NULL,
    created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_background_refs_workspace
    ON background_references(workspace_id, confidence DESC, created_at DESC);
"""


def normalize_reference_key(value: str) -> str:
    return " ".join(str(value or "").strip().lower().split())


def reference_fingerprint(*parts: str) -> str:
    tokens: list[str] = []
    for part in parts:
        if not part:
            continue
        cleaned = re.findall(r"[a-z0-9]+", part.lower())
        tokens.extend(token for token in cleaned if token not in _REFERENCE_STOPWORDS)
    return " ".join(tokens[:24]) if tokens else ""


def _tag_value(tags: list[str], *, prefix: str) -> str:
    for tag in tags:
        if tag.startswith(prefix):
            return tag[len(prefix) :]
    return ""


def _background_reference_key(
    source: str,
    content: str,
    *,
    duplicate_key: str | None = None,
) -> str:
    key = normalize_reference_key(duplicate_key or "")
    if key:
        return key
    fingerprint = reference_fingerprint(source, content)
    seed = f"{source.strip().lower()}::{fingerprint}" if fingerprint else source.strip().lower()
    return sha1(seed.encode("utf-8")).hexdigest()[:20]


def _evidence_summary(content: str, *, source: str = "", title: str = "") -> str:
    raw = content.strip()
    text = " ".join(raw.split())
    if not text:
        return ""
    normalized = re.sub(r"^[\ufeff\s#>*-]+", "", raw).strip()
    title_hint = " ".join(title.lower().split())
    if "\n" in raw:
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        if len(lines) > 1:
            lead = lines[0].lower()
            source_hint = reference_fingerprint(source)
            if (
                (title_hint and title_hint in lead)
                or (source_hint and source_hint in reference_fingerprint(lead))
                or ":" in lines[0]
                or len(lines[0]) < 80
            ):
                text = " ".join(lines[1:])
            else:
                text = " ".join(lines[:2])
    elif title_hint and " ".join(normalized.lower().split()).startswith(title_hint):
        normalized = normalized[len(title.strip()) :].lstrip(" :-—–,.;")
        text = normalized or text
    if ":" in text:
        head, tail = text.split(":", 1)
        if len(head.strip()) < 80 and tail.strip():
            text = tail.strip()
    parts = re.split(r"(?<=[.!?。！？])\s+", text, maxsplit=2)
    text = next((part.strip() for part in parts if part.strip()), text)
    return text[:160]


class WebSearchClient:
    """Controlled web search and page-excerpt client (no API key required)."""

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

    def search(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Perform a web search and return structured results."""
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
                    return results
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

    def _fetch_text(
        self,
        url: str,
        *,
        accept: str = "text/html",
        accept_language: str | None = "en-US,en;q=0.9",
    ) -> str:
        headers = {"User-Agent": self._user_agent, "Accept": accept}
        if accept_language:
            headers["Accept-Language"] = accept_language
        response = fetch_url(
            url,
            network_enabled=self.network_enabled,
            timeout_seconds=self.timeout,
            max_response_bytes=self.max_response_bytes,
            headers=headers,
        )
        return response.body.decode("utf-8", errors="replace")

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

    def _search_brave(self, query: str, limit: int) -> list[dict[str, Any]]:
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
        html = self._fetch_text(
            f"https://www.bing.com/search?q={urllib.parse.quote_plus(bing_query)}"
        )
        return self._parse_bing_results(html, limit)

    def _parse_duckduckgo_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        blocks = re.findall(
            r'<a[^>]*class="result-link"[^>]*href="([^"]*)"[^>]*>(.*?)</a>',
            html,
            re.DOTALL | re.IGNORECASE,
        )
        for i, (href, title_html) in enumerate(blocks[:limit]):
            title = re.sub(r"<[^>]+>", "", title_html).strip()
            if not title or not href:
                continue
            if href.startswith("//"):
                href = "https:" + href
            elif href.startswith("/"):
                href = "https://duckduckgo.com" + href
            results.append(
                {
                    "title": title,
                    "url": href,
                    "source": self._extract_domain(href),
                    "rank": i + 1,
                }
            )
        return results

    def _parse_brave_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        matches = re.findall(
            r'<a[^>]*href="(https?://[^"]+)"[^>]*class="[^"]*\bl1\b[^"]*"[^>]*>'
            r'.*?<div[^>]*class="[^"]*\btitle\b[^"]*"[^>]*title="([^"]+)"',
            html,
            re.DOTALL | re.IGNORECASE,
        )
        for href, raw_title in matches:
            title = unescape(re.sub(r"<[^>]+>", "", raw_title)).strip()
            url = unescape(href).strip()
            if not title or not url:
                continue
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

    def _parse_bing_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for block in re.findall(
            r'<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>(.*?)</li>',
            html,
            re.DOTALL | re.IGNORECASE,
        ):
            match = re.search(
                r'<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
                block,
                re.DOTALL | re.IGNORECASE,
            )
            if not match:
                continue
            href = self._decode_bing_redirect(unescape(match.group(1)))
            title = unescape(re.sub(r"<[^>]+>", "", match.group(2))).strip()
            if not title or not href.startswith(("http://", "https://")):
                continue
            results.append(
                {
                    "title": title,
                    "url": href,
                    "source": self._extract_domain(href),
                    "rank": len(results) + 1,
                }
            )
            if len(results) >= limit:
                break
        return results

    def _decode_bing_redirect(self, href: str) -> str:
        try:
            parsed = urllib.parse.urlparse(href)
            if "bing.com" not in parsed.netloc.lower():
                return href
            encoded = urllib.parse.parse_qs(parsed.query).get("u", [""])[0]
            if not encoded.startswith("a1"):
                return href
            payload = encoded[2:]
            payload += "=" * (-len(payload) % 4)
            decoded = base64.urlsafe_b64decode(payload.encode("ascii")).decode("utf-8")
            return decoded if decoded.startswith(("http://", "https://")) else href
        except (ValueError, UnicodeDecodeError):
            return href

    def _site_constraint_domains(self, query: str) -> list[str]:
        return [
            value.lower().strip("./").removeprefix("www.")
            for value in re.findall(r"\bsite:([^\s]+)", query, flags=re.IGNORECASE)
            if value.strip("./")
        ]

    def _apply_site_constraint(self, results: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
        domains = self._site_constraint_domains(query)
        if not domains:
            return results
        return [
            result
            for result in results
            if any(
                (host := self._extract_domain(str(result.get("url") or "")).lower()) == domain
                or host.endswith("." + domain)
                for domain in domains
            )
        ]

    def fetch_page(self, url: str, max_length: int = 2000) -> dict[str, str]:
        """Fetch page text together with verified source provenance."""
        if not self.network_enabled:
            raise ControlledFetchError(
                "network_disabled",
                "Network source acquisition is disabled by Trainer configuration.",
            )
        response = fetch_url(
            url,
            network_enabled=True,
            timeout_seconds=self.timeout,
            max_response_bytes=self.max_response_bytes,
            headers={
                "User-Agent": self._user_agent,
                "Accept": "text/html,application/xhtml+xml",
            },
        )
        html = response.body.decode("utf-8", errors="replace")
        return {
            "content": self._extract_text_from_html(html, max_length),
            "final_url": response.final_url,
            "fetched_at": response.fetched_at,
            "content_type": response.content_type,
        }

    def fetch_page_content(self, url: str, max_length: int = 2000) -> str:
        try:
            return self.fetch_page(url, max_length=max_length)["content"]
        except ControlledFetchError:
            return ""

    def _extract_text_from_html(self, html: str, max_length: int) -> str:
        text = re.sub(r"<script[^>]*>.*?</script>", "", html, flags=re.DOTALL | re.IGNORECASE)
        text = re.sub(r"<style[^>]*>.*?</style>", "", text, flags=re.DOTALL | re.IGNORECASE)
        for tag in ("article", "main"):
            match = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", text, flags=re.DOTALL | re.IGNORECASE)
            if match:
                text = match.group(1)
                break
        text = re.sub(r"<[^>]+>", " ", text)
        return unescape(re.sub(r"\s+", " ", text).strip())[:max_length]

    def _extract_domain(self, url: str) -> str:
        try:
            return urllib.parse.urlparse(url).netloc.replace("www.", "")
        except Exception as exc:
            logger.debug("Failed to parse domain from URL %r: %s", url, exc)
            return url

    def _fetch_public_with_optional_proxy(
        self,
        url: str,
        *,
        headers: dict[str, str],
    ) -> ControlledFetchResponse:
        """Fetch a public URL via ``fetch_url`` and only use ambient HTTP(S) proxy on transport failure."""
        try:
            return fetch_url(
                url,
                network_enabled=True,
                timeout_seconds=self.timeout,
                max_response_bytes=self.max_response_bytes,
                headers=headers,
            )
        except ControlledFetchError as exc:
            proxy_url = (
                os.getenv("HTTPS_PROXY")
                or os.getenv("https_proxy")
                or os.getenv("HTTP_PROXY")
                or os.getenv("http_proxy")
                or ""
            ).strip()
            if not proxy_url or exc.code not in {
                "network_unreachable",
                "request_timeout",
                "dns_resolution_failed",
                "connection_failed",
                "tls_error",
            }:
                raise
            parsed = urllib.parse.urlsplit(url)
            host = (parsed.hostname or "").strip().lower()
            if parsed.scheme not in {"http", "https"} or not host or host in {"localhost", "127.0.0.1", "::1"}:
                raise
            try:
                addr = ipaddress.ip_address(host)
            except ValueError:
                addr = None
            if addr is not None and _is_non_public_address(addr):
                raise
            with httpx.Client(
                proxy=proxy_url,
                timeout=self.timeout,
                follow_redirects=False,
            ) as client:
                response = client.get(url, headers=headers)
            return ControlledFetchResponse(
                body=response.content[: self.max_response_bytes],
                final_url=str(response.url),
                status=int(response.status_code),
                headers={k.lower(): v for k, v in response.headers.items()},
                fetched_at="",
            )

    def _fetch_structured_endpoint(self, url: str, accept: str) -> str | None:
        response = self._fetch_public_with_optional_proxy(
            url,
            headers={"User-Agent": self._user_agent, "Accept": accept},
        )
        if response.status >= 400:
            return None
        return response.body.decode("utf-8", errors="ignore")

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

    def _search_arxiv(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        xml_text = self._fetch_structured_endpoint(
            f"https://export.arxiv.org/api/query?search_query=all:{urllib.parse.quote_plus(cleaned)}"
            f"&start=0&max_results={max(1, min(limit, 8))}&sortBy=submittedDate&sortOrder=descending",
            "application/atom+xml,application/xml",
        )
        if xml_text is None:
            return []
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            return []
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        results: list[dict[str, Any]] = []
        for entry in root.findall("atom:entry", ns):
            title = " ".join((entry.findtext("atom:title", default="", namespaces=ns) or "").split()).strip()
            entry_id = str(entry.findtext("atom:id", default="", namespaces=ns) or "").strip()
            summary = " ".join((entry.findtext("atom:summary", default="", namespaces=ns) or "").split()).strip()
            published = str(entry.findtext("atom:published", default="", namespaces=ns) or "").strip()[:10]
            if not title or not entry_id:
                continue
            results.append(
                {
                    "title": f"{title} ({published})" if published else title,
                    "url": entry_id,
                    "source": "arxiv.org",
                    "snippet": summary[:360],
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


@dataclass(slots=True)
class BackgroundReference:
    id: str
    workspace_id: str
    focus_area: str
    content: str
    source: str
    confidence: float
    tags: list[str] = field(default_factory=list)
    evidence_summary: str = ""
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))


class WebResearchService:
    """Live web research and workspace-scoped background reference store."""

    def __init__(
        self,
        database_path: Path | None = None,
        web_search: WebSearchClient | None = None,
        *,
        network_enabled: bool = False,
    ) -> None:
        self.database_path = Path(database_path) if database_path is not None else None
        self._web_search = web_search or WebSearchClient(network_enabled=network_enabled)
        self._search_enricher = SearchResultEnricher(self._web_search)
        self._refs_by_workspace: dict[str, list[BackgroundReference]] = {}
        if self.database_path is not None:
            self.database_path.parent.mkdir(parents=True, exist_ok=True)
            with self._connect() as conn:
                conn.executescript(_BACKGROUND_SCHEMA)
                conn.commit()

    @property
    def network_enabled(self) -> bool:
        return self._web_search.network_enabled

    def _connect(self) -> sqlite3.Connection:
        assert self.database_path is not None
        return open_sqlite_connection(self.database_path)

    def _workspace_refs(self, workspace_id: str) -> list[BackgroundReference]:
        key = workspace_id.strip() or "default"
        if key in self._refs_by_workspace:
            return self._refs_by_workspace[key]
        refs: list[BackgroundReference] = []
        if self.database_path is not None:
            with self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT id, workspace_id, focus_area, source, content,
                           evidence_summary, confidence, tags_json, created_at
                    FROM background_references
                    WHERE workspace_id = ?
                    ORDER BY created_at ASC
                    """,
                    (key,),
                ).fetchall()
            for row in rows:
                refs.append(
                    BackgroundReference(
                        id=str(row["id"]),
                        workspace_id=str(row["workspace_id"]),
                        focus_area=str(row["focus_area"]),
                        source=str(row["source"]),
                        content=str(row["content"]),
                        evidence_summary=str(row["evidence_summary"] or ""),
                        confidence=float(row["confidence"]),
                        tags=list(json.loads(str(row["tags_json"] or "[]"))),
                        created_at=datetime.fromisoformat(str(row["created_at"])),
                    )
                )
        self._refs_by_workspace[key] = refs
        return refs

    def _persist_ref(self, ref: BackgroundReference, reference_key: str) -> None:
        if self.database_path is None:
            return
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO background_references (
                    id, workspace_id, focus_area, reference_key, source,
                    content, evidence_summary, confidence, tags_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    evidence_summary = excluded.evidence_summary,
                    confidence = excluded.confidence,
                    tags_json = excluded.tags_json
                """,
                (
                    ref.id,
                    ref.workspace_id,
                    ref.focus_area,
                    reference_key,
                    ref.source,
                    ref.content,
                    ref.evidence_summary,
                    ref.confidence,
                    json.dumps(ref.tags),
                    ref.created_at.isoformat(),
                ),
            )
            conn.commit()

    def record_background_reference(
        self,
        *,
        workspace_id: str,
        focus_area: str,
        source: str,
        content: str,
        trust_score: float,
        tags: list[str] | None = None,
        duplicate_key: str | None = None,
        evidence_summary: str | None = None,
        created_at: datetime | None = None,
        source_type: str | None = None,
        freshness: str | None = None,
        fetched_at: str | None = None,
        why_it_matters: str | None = None,
    ) -> BackgroundReference:
        ws_key = workspace_id.strip() or "default"
        cleaned_focus = focus_area.strip() or "Current training focus"
        normalized_content = " ".join(content.strip().split())
        normalized_source = source.strip().lower()
        normalized_summary = " ".join(
            str(
                evidence_summary
                or _evidence_summary(content, source=source, title=cleaned_focus)
                or ""
            )
            .strip()
            .split()
        )
        reference_key = _background_reference_key(
            normalized_source,
            normalized_content,
            duplicate_key=duplicate_key,
        )
        refs = self._workspace_refs(ws_key)
        for existing in refs:
            if existing.focus_area.strip().lower() != cleaned_focus.lower():
                continue
            existing_key = _tag_value(existing.tags, prefix="reference_key:") or _background_reference_key(
                existing.source, existing.content
            )
            if normalize_reference_key(existing_key) == reference_key:
                if normalized_summary and not existing.evidence_summary:
                    existing.evidence_summary = normalized_summary
                    self._persist_ref(existing, reference_key)
                return existing

        metadata_tags = [str(tag).strip() for tag in (tags or ["background", "grounding"]) if str(tag).strip()]
        metadata_tags.append(f"reference_key:{reference_key}")
        if source_type:
            metadata_tags.append(f"source_type:{source_type}")
        if freshness:
            metadata_tags.append(f"freshness:{freshness}")
        if fetched_at:
            metadata_tags.append(f"fetched_at:{fetched_at}")
        if why_it_matters:
            metadata_tags.append(f"why:{why_it_matters[:120]}")

        ref = BackgroundReference(
            id=f"find_{uuid4().hex[:8]}",
            workspace_id=ws_key,
            focus_area=cleaned_focus,
            content=normalized_content,
            source=source,
            confidence=trust_score,
            tags=list(dict.fromkeys(metadata_tags)),
            evidence_summary=normalized_summary,
            created_at=created_at or datetime.now(UTC),
        )
        refs.append(ref)
        self._persist_ref(ref, reference_key)
        return ref

    def recent_background_references(
        self,
        *,
        workspace_id: str,
        focus_area: str | None = None,
        tags: list[str] | None = None,
        min_confidence: float = 0.0,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        refs = self._workspace_refs(workspace_id)
        normalized_focus = (focus_area or "").strip().lower()
        required_tags = {str(tag).strip().lower() for tag in (tags or []) if str(tag).strip()}
        candidates: list[dict[str, Any]] = []
        for ref in refs:
            if normalized_focus and normalized_focus not in ref.focus_area.strip().lower():
                continue
            if ref.confidence < min_confidence:
                continue
            ref_tags = {str(tag).strip().lower() for tag in ref.tags if str(tag).strip()}
            if required_tags and not required_tags.intersection(ref_tags):
                continue
            dup_key = _tag_value(ref.tags, prefix="reference_key:") or _background_reference_key(
                ref.source, ref.content
            )
            candidates.append(
                {
                    "id": ref.id,
                    "focus_area": ref.focus_area,
                    "thread_angle": "grounding",
                    "snippet": ref.content,
                    "evidence_summary": ref.evidence_summary
                    or _evidence_summary(ref.content, source=ref.source, title=ref.focus_area),
                    "duplicate_key": normalize_reference_key(dup_key),
                    "source": ref.source,
                    "trust_score": round(float(ref.confidence), 2),
                    "tags": list(ref.tags),
                    "created_at": ref.created_at.isoformat(),
                    "source_type": _tag_value(ref.tags, prefix="source_type:"),
                    "freshness": _tag_value(ref.tags, prefix="freshness:"),
                    "fetched_at": _tag_value(ref.tags, prefix="fetched_at:"),
                    "why_it_matters": _tag_value(ref.tags, prefix="why:")
                    or f"Background reference collected for {ref.focus_area}.",
                }
            )

        ranked = sorted(
            candidates,
            key=lambda item: (float(item["trust_score"]), str(item["created_at"])),
            reverse=True,
        )
        deduped: list[dict[str, Any]] = []
        seen_signatures: set[str] = set()
        for item in ranked:
            signature = normalize_reference_key(
                str(item.get("duplicate_key", "")).strip()
                or f"{str(item.get('source', '')).strip().lower()}::{reference_fingerprint(str(item.get('snippet', '') or ''), str(item.get('why_it_matters', '') or ''))}"
            )
            if signature in seen_signatures:
                continue
            seen_signatures.add(signature)
            deduped.append(item)
            if len(deduped) >= limit:
                break
        return deduped

    def search_web(
        self,
        query: str,
        *,
        workspace_id: str = "default",
        focus_area: str = "Web Search",
        limit: int = 3,
    ) -> dict[str, Any]:
        """Perform a controlled web search and record verified page findings."""
        if not self._web_search.network_enabled:
            return {
                "error": "Trainer network source acquisition is disabled.",
                "reason_code": "network_disabled",
                "query": query,
                "results": [],
            }
        try:
            results = self._search_enricher.enrich(query, limit=limit)
        except ControlledFetchError as exc:
            return {
                "error": exc.detail,
                "reason_code": exc.code,
                "query": query,
                "results": [],
            }
        except Exception as exc:
            logger.warning("Research web search failed for query %r: %s", query, exc)
            return {"error": str(exc), "query": query, "results": []}

        if not results:
            return {"query": query, "results": [], "message": "No results found."}

        fetched_results = [
            result
            for result in results
            if str(result.get("content_snippet", "")).strip()
            and str(result.get("fetched_at", "")).strip()
        ]
        if not fetched_results:
            reason_code = next(
                (
                    str(result.get("reason_code", "")).strip()
                    for result in results
                    if str(result.get("reason_code", "")).strip()
                ),
                "fetch_failed",
            )
            return {
                "error": "No search result page could be fetched and verified.",
                "reason_code": reason_code,
                "query": query,
                "results": [],
            }

        recorded_findings: list[dict[str, Any]] = []
        for result in fetched_results:
            ref = self.record_background_reference(
                workspace_id=workspace_id,
                focus_area=focus_area,
                source=result["url"],
                content=f"{result['title']}\n{result.get('content_snippet', '')}",
                trust_score=0.7,
                tags=["web_search", f"source:{result['source']}"],
                source_type="web_search",
                freshness=str(result["freshness"]),
                fetched_at=str(result["fetched_at"]),
                why_it_matters=result["title"],
            )
            recorded_findings.append(
                {
                    "id": ref.id,
                    "title": result["title"],
                    "source": result["source"],
                    "url": result["url"],
                    "snippet": result.get("content_snippet", "")[:200],
                    "evidence_excerpt": result.get("content_snippet", "")[:1200],
                    "fetched_at": result["fetched_at"],
                    "freshness": result["freshness"],
                    "trust_score": 0.7,
                }
            )

        return {
            "query": query,
            "results_count": len(recorded_findings),
            "results": recorded_findings,
        }


__all__ = [
    "BackgroundReference",
    "SearchResultEnricher",
    "WebResearchService",
    "WebSearchClient",
    "normalize_reference_key",
    "reference_fingerprint",
]
