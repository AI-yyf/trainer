"""Controlled web search and workspace background research references.

Replaces the legacy multi-stage research orchestrator with the live capability
surface: controlled public web search (Brave, DuckDuckGo, Bing, site sitemaps,
Wikipedia, arXiv, GitHub), bounded page excerpt fetching, and workspace-scoped
background reference recording backed by SQLite.
"""

from __future__ import annotations

import base64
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

from ..db.sqlite import open_sqlite_connection
from ..network_fetch import (
    ControlledFetchError,
    ControlledFetchResponse,
    fetch_url,
    validate_public_http_url,
)
from .browser_cookies import (
    get_cookie_vault,
    merge_cookie_headers,
    redact_sensitive_text,
    redact_url_secrets,
    wrap_untrusted_web_page_context,
)
from .browser_fetch import (
    auth_gate_hint,
    fetch_page_via_browser,
    search_web_via_browser,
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


_ESCALATABLE_FETCH_ERROR_CODES = frozenset(
    {
        "timeout",
        "connection_failed",
        "request_failed",
        "tls_failed",
        "proxy_connect_failed",
    }
)
_ESCALATABLE_HTTP_STATUSES = frozenset({401, 403, 429})
_JS_SHELL_MARKERS = (
    "<noscript",
    "enable javascript",
    "javascript is required",
    "javascript must be enabled",
    "please enable js",
    "just a moment",
    "checking your browser",
    "cf-browser-verification",
    'id="root"',
    "id='root'",
    'id="app"',
    "id='app'",
    'id="__next"',
    "__next_data__",
    "window.__initial_state__",
)


def _should_escalate_fetch_error(exc: ControlledFetchError) -> bool:
    if exc.code in _ESCALATABLE_FETCH_ERROR_CODES:
        return True
    if exc.code == "http_status":
        if exc.status_code in _ESCALATABLE_HTTP_STATUSES:
            return True
        detail = str(exc.detail or "")
        return any(f"HTTP {code}" in detail for code in _ESCALATABLE_HTTP_STATUSES)
    return False


def _looks_like_js_spa_shell(html: str, extracted_text: str) -> bool:
    cleaned = extracted_text.strip()
    if len(cleaned) >= 200:
        return False
    raw = html.strip()
    if not raw:
        return True
    if not cleaned:
        return True
    lowered = raw.lower()
    if any(marker in lowered for marker in _JS_SHELL_MARKERS):
        return True
    if len(raw) > 1200 and "<script" in lowered:
        return True
    return False


def _extract_html_title(html: str) -> str:
    match = re.search(r"<title\b[^>]*>(.*?)</title>", html, flags=re.DOTALL | re.IGNORECASE)
    if not match:
        return ""
    return unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", match.group(1)))).strip()[:500]


def _normalize_arxiv_id(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    match = re.search(r"arxiv\.org/(?:abs|pdf)/([a-z\-]+/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?", text, re.IGNORECASE)
    if match:
        return match.group(1).lower()
    match = re.match(r"^(?:arxiv:)?([a-z\-]+/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?$", text, re.IGNORECASE)
    if match:
        return match.group(1).lower()
    return ""


def _normalize_doi(raw: str) -> str:
    text = str(raw or "").strip().lower()
    for prefix in ("https://doi.org/", "http://doi.org/", "http://dx.doi.org/", "https://dx.doi.org/", "doi:"):
        if text.startswith(prefix):
            text = text[len(prefix) :]
    return text.strip()


def _normalize_paper_title_key(title: str) -> str:
    return "".join(re.findall(r"[a-z0-9]+", str(title or "").lower()))


def _reconstruct_openalex_abstract(inverted_index: object) -> str:
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    positioned: list[tuple[int, str]] = []
    for word, positions in inverted_index.items():
        if not isinstance(word, str) or not isinstance(positions, list):
            continue
        for pos in positions:
            if isinstance(pos, int) and pos >= 0:
                positioned.append((pos, word))
    if not positioned:
        return ""
    positioned.sort(key=lambda item: item[0])
    return " ".join(word for _pos, word in positioned).strip()


class WebSearchClient:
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

        try:
            browser_results = self._apply_site_constraint(
                search_web_via_browser(cleaned, limit=limit, timeout_seconds=float(self.timeout)),
                cleaned,
            )
            if browser_results:
                return browser_results[:limit]
        except Exception as exc:
            logger.debug("Browser search fallback failed for %r: %s", query, exc)

        if failures:
            raise failures[-1]
        return []

    def search_papers(self, query: str, limit: int = 5) -> list[dict[str, Any]]:
        """Search academic literature via arXiv + OpenAlex + graceful Semantic Scholar fallback."""
        if not self.network_enabled or not query or not query.strip():
            return []
        cleaned = " ".join(query.split()).strip()
        target_limit = max(1, min(int(limit), 12))
        per_source = max(target_limit, 6)

        collected: list[dict[str, Any]] = []
        for provider in (self._search_arxiv_papers, self._search_openalex_papers):
            try:
                collected.extend(provider(cleaned, limit=per_source))
            except Exception as exc:
                logger.debug("Academic paper provider %s failed: %s", provider.__name__, exc)

        deduped = self._dedupe_papers(collected)
        if len(deduped) < target_limit:
            try:
                s2_papers = self._search_semantic_scholar_papers(cleaned, limit=target_limit)
                if s2_papers:
                    deduped = self._dedupe_papers([*deduped, *s2_papers])
            except Exception as exc:
                logger.debug("Semantic Scholar fallback failed: %s", exc)

        ranked: list[dict[str, Any]] = []
        for idx, paper in enumerate(deduped[:target_limit], start=1):
            ranked.append({**paper, "rank": idx})
        return ranked

    def _inject_vault_cookies(self, url: str, headers: dict[str, str]) -> dict[str, str]:
        try:
            matched = get_cookie_vault().cookies_for_url(url)
        except Exception as exc:
            logger.debug("Skipping cookie vault lookup for %s: %s", redact_url_secrets(url), redact_sensitive_text(str(exc)))
            return headers
        if not matched:
            return headers
        merged = dict(headers)
        existing_key = next((key for key in merged if key.lower() == "cookie"), None)
        existing_val = merged.pop(existing_key, "") if existing_key else ""
        cookie_val = merge_cookie_headers(existing_val, matched)
        if cookie_val:
            merged["Cookie"] = cookie_val
        return merged

    def _fetch_text(
        self,
        url: str,
        *,
        accept: str = "text/html",
        accept_language: str | None = "en-US,en;q=0.9",
        extra_headers: dict[str, str] | None = None,
    ) -> str:
        headers = {"User-Agent": self._user_agent, "Accept": accept}
        if accept_language:
            headers["Accept-Language"] = accept_language
        if extra_headers:
            headers.update(extra_headers)
        headers = self._inject_vault_cookies(url, headers)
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
        html = self._fetch_text(
            f"https://www.bing.com/search?q={urllib.parse.quote_plus(bing_query)}"
        )
        return self._parse_bing_results(html, limit)

    def _decode_duckduckgo_redirect(self, href: str) -> str:
        url = unescape(href).strip()
        if url.startswith("//"):
            url = "https:" + url
        elif url.startswith("/"):
            url = "https://duckduckgo.com" + url
        try:
            parsed = urllib.parse.urlparse(url)
            if "duckduckgo.com" in parsed.netloc.lower() and parsed.path.startswith("/l/"):
                uddg = urllib.parse.parse_qs(parsed.query).get("uddg", [""])[0]
                if uddg.startswith(("http://", "https://")):
                    return uddg
        except ValueError:
            pass
        return url

    def _parse_duckduckgo_results(self, html: str, limit: int) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        blocks = re.findall(
            r'<a[^>]*class="[^"]*\b(?:result-link|result__a)\b[^"]*"[^>]*href="([^"]*)"[^>]*>(.*?)</a>',
            html,
            re.DOTALL | re.IGNORECASE,
        )
        if not blocks:
            blocks = re.findall(
                r'<a[^>]*href="([^"]*)"[^>]*class="[^"]*\b(?:result-link|result__a)\b[^"]*"[^>]*>(.*?)</a>',
                html,
                re.DOTALL | re.IGNORECASE,
            )
        snippets = [
            unescape(re.sub(r"<[^>]+>", " ", raw_snip)).strip()
            for raw_snip in re.findall(
                r'<a[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>(.*?)</a>',
                html,
                re.DOTALL | re.IGNORECASE,
            )
        ]
        for i, (raw_href, title_html) in enumerate(blocks[:limit]):
            title = unescape(re.sub(r"<[^>]+>", "", title_html)).strip()
            href = self._decode_duckduckgo_redirect(raw_href)
            if not title or not href:
                continue
            entry: dict[str, Any] = {
                "title": title,
                "url": href,
                "source": self._extract_domain(href),
                "rank": len(results) + 1,
            }
            if i < len(snippets) and snippets[i]:
                entry["snippet"] = re.sub(r"\s+", " ", snippets[i]).strip()[:320]
            results.append(entry)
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

    @staticmethod
    def _ensure_safe_final_url(candidate_url: str) -> str:
        cleaned = str(candidate_url or "").strip()
        if not cleaned:
            raise ControlledFetchError(
                "blocked_redirect_target",
                "Redirected target resolved to an empty URL.",
            )
        try:
            return validate_public_http_url(cleaned)
        except ControlledFetchError as exc:
            raise ControlledFetchError(
                "blocked_redirect_target",
                "Redirected target resolved to a non-public address.",
            ) from exc

    def fetch_page_excerpt(self, url: str, max_length: int = 4000) -> dict[str, Any]:
        """Fetch page excerpt via Tier-1 HTTP with automatic browser fallback on blocks or JS shells."""
        if not self.network_enabled:
            raise ControlledFetchError(
                "network_disabled",
                "Network source acquisition is disabled by Trainer configuration.",
            )
        request_headers = self._inject_vault_cookies(
            url,
            {
                "User-Agent": self._user_agent,
                "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
            },
        )
        try:
            response = fetch_url(
                url,
                network_enabled=True,
                timeout_seconds=self.timeout,
                max_response_bytes=self.max_response_bytes,
                headers=request_headers,
            )
        except ControlledFetchError as exc:
            if not _should_escalate_fetch_error(exc):
                raise ControlledFetchError(
                    exc.code,
                    redact_sensitive_text(exc.detail),
                    status_code=exc.status_code,
                ) from exc
            browser_res = fetch_page_via_browser(url, timeout_seconds=float(self.timeout))
            if browser_res.error.startswith(("blocked_redirect_target", "blocked_address")):
                raise ControlledFetchError(
                    "blocked_redirect_target",
                    "Redirected target resolved to a non-public address.",
                ) from exc
            if browser_res.ok:
                safe_final_url = self._ensure_safe_final_url(browser_res.final_url or url)
                content = browser_res.text[:max_length]
                return {
                    "content": content,
                    "untrusted_context": wrap_untrusted_web_page_context(
                        content,
                        url=safe_final_url,
                        title=browser_res.title,
                        via=browser_res.via,
                    ),
                    "title": browser_res.title,
                    "final_url": safe_final_url,
                    "fetched_at": browser_res.fetched_at,
                    "content_type": "text/html",
                    "via": browser_res.via,
                    "auth_gate": "",
                    "auth_hint": "",
                }
            if browser_res.auth_gate:
                safe_final_url = self._ensure_safe_final_url(browser_res.final_url or url)
                content = browser_res.text[:max_length]
                return {
                    "content": content,
                    "untrusted_context": wrap_untrusted_web_page_context(
                        content,
                        url=safe_final_url,
                        title=browser_res.title,
                        via=browser_res.via,
                    ),
                    "title": browser_res.title,
                    "final_url": safe_final_url,
                    "fetched_at": browser_res.fetched_at,
                    "content_type": "text/html",
                    "via": browser_res.via,
                    "auth_gate": browser_res.auth_gate,
                    "auth_hint": auth_gate_hint(browser_res.auth_gate),
                }
            raise ControlledFetchError(
                exc.code,
                redact_sensitive_text(exc.detail),
                status_code=exc.status_code,
            ) from exc

        safe_http_final = self._ensure_safe_final_url(response.final_url or url)
        raw_text = response.body.decode("utf-8", errors="replace")
        content_type = response.content_type or ""
        is_html = "html" in content_type.lower() or "<html" in raw_text[:1024].lower()
        title = _extract_html_title(raw_text) if is_html else ""
        extracted = (
            self._extract_text_from_html(raw_text, max_length)
            if is_html
            else raw_text.strip()[:max_length]
        )

        if is_html and _looks_like_js_spa_shell(raw_text, extracted):
            browser_res = fetch_page_via_browser(
                safe_http_final,
                timeout_seconds=float(self.timeout),
            )
            if browser_res.error.startswith(("blocked_redirect_target", "blocked_address")):
                raise ControlledFetchError(
                    "blocked_redirect_target",
                    "Redirected target resolved to a non-public address.",
                )
            if browser_res.ok and browser_res.text.strip():
                safe_browser_final = self._ensure_safe_final_url(browser_res.final_url or safe_http_final)
                content = browser_res.text[:max_length]
                merged_title = browser_res.title or title
                return {
                    "content": content,
                    "untrusted_context": wrap_untrusted_web_page_context(
                        content,
                        url=safe_browser_final,
                        title=merged_title,
                        via=browser_res.via,
                    ),
                    "title": merged_title,
                    "final_url": safe_browser_final,
                    "fetched_at": browser_res.fetched_at or response.fetched_at,
                    "content_type": content_type or "text/html",
                    "via": browser_res.via,
                    "auth_gate": "",
                    "auth_hint": "",
                }
            if browser_res.auth_gate:
                safe_browser_final = self._ensure_safe_final_url(browser_res.final_url or safe_http_final)
                content = browser_res.text[:max_length] or extracted
                merged_title = browser_res.title or title
                return {
                    "content": content,
                    "untrusted_context": wrap_untrusted_web_page_context(
                        content,
                        url=safe_browser_final,
                        title=merged_title,
                        via=browser_res.via,
                    ),
                    "title": merged_title,
                    "final_url": safe_browser_final,
                    "fetched_at": browser_res.fetched_at or response.fetched_at,
                    "content_type": content_type or "text/html",
                    "via": browser_res.via,
                    "auth_gate": browser_res.auth_gate,
                    "auth_hint": auth_gate_hint(browser_res.auth_gate),
                }

        return {
            "content": extracted,
            "untrusted_context": wrap_untrusted_web_page_context(
                extracted,
                url=safe_http_final,
                title=title,
                via="http",
            ),
            "title": title,
            "final_url": safe_http_final,
            "fetched_at": response.fetched_at,
            "content_type": content_type,
            "via": "http",
            "auth_gate": "",
            "auth_hint": "",
        }

    def fetch_page(self, url: str, max_length: int = 2000) -> dict[str, str]:
        """Fetch page text together with verified source provenance."""
        excerpt = self.fetch_page_excerpt(url, max_length=max_length)
        result: dict[str, str] = {
            "content": str(excerpt.get("content") or ""),
            "final_url": str(excerpt.get("final_url") or url),
            "fetched_at": str(excerpt.get("fetched_at") or ""),
            "content_type": str(excerpt.get("content_type") or ""),
            "via": str(excerpt.get("via") or "http"),
        }
        if excerpt.get("untrusted_context"):
            result["untrusted_context"] = str(excerpt["untrusted_context"])
        if excerpt.get("title"):
            result["title"] = str(excerpt["title"])
        if excerpt.get("auth_gate"):
            result["auth_gate"] = str(excerpt["auth_gate"])
            result["auth_hint"] = str(excerpt.get("auth_hint") or "")
        return result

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
            logger.debug("Failed to parse domain from URL %r: %s", redact_url_secrets(url), redact_sensitive_text(str(exc)))
            return redact_url_secrets(url)

    def _fetch_public_with_optional_proxy(
        self,
        url: str,
        *,
        headers: dict[str, str],
    ) -> ControlledFetchResponse:
        """Fetch a public URL via the shared proxy-aware ``fetch_url`` transport."""
        merged_headers = self._inject_vault_cookies(url, dict(headers))
        return fetch_url(
            url,
            network_enabled=True,
            timeout_seconds=self.timeout,
            max_response_bytes=self.max_response_bytes,
            headers=merged_headers,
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

    def _search_arxiv_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        xml_text = self._fetch_structured_endpoint(
            f"https://export.arxiv.org/api/query?search_query=all:{urllib.parse.quote_plus(cleaned)}"
            f"&start=0&max_results={max(1, min(limit, 12))}&sortBy=relevance&sortOrder=descending",
            "application/atom+xml,application/xml",
        )
        if xml_text is None:
            return []
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            return []
        ns = {
            "atom": "http://www.w3.org/2005/Atom",
            "arxiv": "http://arxiv.org/schemas/atom",
        }
        results: list[dict[str, Any]] = []
        for entry in root.findall("atom:entry", ns):
            title = " ".join((entry.findtext("atom:title", default="", namespaces=ns) or "").split()).strip()
            entry_id = str(entry.findtext("atom:id", default="", namespaces=ns) or "").strip()
            if entry_id.startswith("http://arxiv.org/"):
                entry_id = "https://arxiv.org/" + entry_id[len("http://arxiv.org/") :]
            summary = " ".join((entry.findtext("atom:summary", default="", namespaces=ns) or "").split()).strip()
            published = str(entry.findtext("atom:published", default="", namespaces=ns) or "").strip()[:10]
            year = int(published[:4]) if len(published) >= 4 and published[:4].isdigit() else None
            authors = [
                " ".join((author.findtext("atom:name", default="", namespaces=ns) or "").split()).strip()
                for author in entry.findall("atom:author", ns)
            ]
            authors = [name for name in authors if name][:12]
            arxiv_id = _normalize_arxiv_id(entry_id)
            doi = _normalize_doi(entry.findtext("arxiv:doi", default="", namespaces=ns) or "")
            journal_ref = " ".join((entry.findtext("arxiv:journal_ref", default="", namespaces=ns) or "").split()).strip()
            pdf_url = ""
            for link_el in entry.findall("atom:link", ns):
                href = str(link_el.attrib.get("href") or "").strip()
                if str(link_el.attrib.get("title") or "").lower() == "pdf" or str(link_el.attrib.get("type") or "").lower() == "application/pdf":
                    pdf_url = href
                    break
            if not pdf_url and arxiv_id:
                pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
            if pdf_url.startswith("http://arxiv.org/"):
                pdf_url = "https://arxiv.org/" + pdf_url[len("http://arxiv.org/") :]
            if not title or not entry_id:
                continue
            paper: dict[str, Any] = {
                "title": title,
                "authors": authors,
                "year": year,
                "published": published,
                "venue": journal_ref or "arXiv",
                "abstract": summary[:1200],
                "snippet": summary[:360],
                "url": entry_id,
                "pdf_url": pdf_url,
                "source": "arxiv.org",
                "rank": len(results) + 1,
            }
            if arxiv_id:
                paper["arxiv_id"] = arxiv_id
            if doi:
                paper["doi"] = doi
            results.append(paper)
            if len(results) >= limit:
                break
        return results

    def _search_openalex_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        raw = self._fetch_structured_endpoint(
            f"https://api.openalex.org/works?search={urllib.parse.quote_plus(cleaned)}"
            f"&per-page={max(1, min(limit, 12))}",
            "application/json",
        )
        if raw is None:
            return []
        try:
            payload = json.loads(raw or "{}")
        except ValueError:
            return []
        works = payload.get("results") if isinstance(payload, dict) else None
        if not isinstance(works, list):
            return []

        results: list[dict[str, Any]] = []
        for work in works:
            if not isinstance(work, dict):
                continue
            title = " ".join(str(work.get("display_name") or work.get("title") or "").split()).strip()
            if not title:
                continue
            authorships = work.get("authorships")
            authors: list[str] = []
            if isinstance(authorships, list):
                for entry in authorships:
                    if not isinstance(entry, dict):
                        continue
                    author_obj = entry.get("author")
                    name = (
                        " ".join(str(author_obj.get("display_name") or "").split()).strip()
                        if isinstance(author_obj, dict)
                        else ""
                    )
                    if name:
                        authors.append(name)
                    if len(authors) >= 12:
                        break
            raw_year = work.get("publication_year")
            year = int(raw_year) if isinstance(raw_year, int) else None
            raw_primary = work.get("primary_location")
            primary_location: dict[str, Any] = raw_primary if isinstance(raw_primary, dict) else {}
            raw_source = primary_location.get("source")
            source_obj: dict[str, Any] = raw_source if isinstance(raw_source, dict) else {}
            venue = " ".join(str(source_obj.get("display_name") or "").split()).strip()
            doi = _normalize_doi(str(work.get("doi") or ""))
            raw_open_access = work.get("open_access")
            open_access: dict[str, Any] = raw_open_access if isinstance(raw_open_access, dict) else {}
            landing_url = str(primary_location.get("landing_page_url") or "").strip()
            oa_url = str(open_access.get("oa_url") or "").strip()
            pdf_url = str(primary_location.get("pdf_url") or oa_url or "").strip()
            url = landing_url or (f"https://doi.org/{doi}" if doi else str(work.get("id") or "").strip())
            if url.startswith("http://arxiv.org/"):
                url = "https://arxiv.org/" + url[len("http://arxiv.org/") :]
            if pdf_url.startswith("http://arxiv.org/"):
                pdf_url = "https://arxiv.org/" + pdf_url[len("http://arxiv.org/") :]
            if not url.startswith(("http://", "https://")):
                continue
            arxiv_id = _normalize_arxiv_id(url) or _normalize_arxiv_id(pdf_url)
            if not arxiv_id and doi.startswith("10.48550/arxiv."):
                arxiv_id = _normalize_arxiv_id(doi[len("10.48550/arxiv.") :])
            abstract = _reconstruct_openalex_abstract(work.get("abstract_inverted_index"))
            paper: dict[str, Any] = {
                "title": title,
                "authors": authors,
                "year": year,
                "venue": venue or ("arXiv" if arxiv_id else ""),
                "abstract": abstract[:1200],
                "snippet": abstract[:360],
                "url": url,
                "pdf_url": pdf_url,
                "source": "arxiv.org" if "arxiv.org" in url.lower() else "openalex.org",
                "rank": len(results) + 1,
            }
            if arxiv_id:
                paper["arxiv_id"] = arxiv_id
            if doi:
                paper["doi"] = doi
            cited_by = work.get("cited_by_count")
            if isinstance(cited_by, int):
                paper["cited_by_count"] = cited_by
            results.append(paper)
            if len(results) >= limit:
                break
        return results

    def _search_semantic_scholar_papers(self, query: str, limit: int) -> list[dict[str, Any]]:
        cleaned = " ".join(query.split()).strip()
        if not cleaned:
            return []
        fields = "title,authors,year,venue,abstract,url,externalIds,openAccessPdf"
        raw = self._fetch_structured_endpoint(
            f"https://api.semanticscholar.org/graph/v1/paper/search?query={urllib.parse.quote_plus(cleaned)}"
            f"&limit={max(1, min(limit, 10))}&fields={fields}",
            "application/json",
        )
        if raw is None:
            return []
        try:
            payload = json.loads(raw or "{}")
        except ValueError:
            return []
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, list):
            return []

        results: list[dict[str, Any]] = []
        for item in data:
            if not isinstance(item, dict):
                continue
            title = " ".join(str(item.get("title") or "").split()).strip()
            if not title:
                continue
            raw_authors = item.get("authors")
            authors = [
                " ".join(str(a.get("name") or "").split()).strip()
                for a in (raw_authors if isinstance(raw_authors, list) else [])
                if isinstance(a, dict) and str(a.get("name") or "").strip()
            ][:12]
            raw_year = item.get("year")
            year = int(raw_year) if isinstance(raw_year, int) else None
            venue = " ".join(str(item.get("venue") or "").split()).strip()
            abstract = " ".join(str(item.get("abstract") or "").split()).strip()
            raw_ext_ids = item.get("externalIds")
            ext_ids: dict[str, Any] = raw_ext_ids if isinstance(raw_ext_ids, dict) else {}
            arxiv_id = _normalize_arxiv_id(str(ext_ids.get("ArXiv") or ""))
            doi = _normalize_doi(str(ext_ids.get("DOI") or ""))
            raw_oa_pdf = item.get("openAccessPdf")
            oa_pdf: dict[str, Any] = raw_oa_pdf if isinstance(raw_oa_pdf, dict) else {}
            pdf_url = str(oa_pdf.get("url") or "").strip()
            if not pdf_url and arxiv_id:
                pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
            url = str(item.get("url") or "").strip()
            if not url and arxiv_id:
                url = f"https://arxiv.org/abs/{arxiv_id}"
            elif not url and doi:
                url = f"https://doi.org/{doi}"
            if not url.startswith(("http://", "https://")):
                continue
            paper: dict[str, Any] = {
                "title": title,
                "authors": authors,
                "year": year,
                "venue": venue or ("arXiv" if arxiv_id else ""),
                "abstract": abstract[:1200],
                "snippet": abstract[:360],
                "url": url,
                "pdf_url": pdf_url,
                "source": "semanticscholar.org",
                "rank": len(results) + 1,
            }
            if arxiv_id:
                paper["arxiv_id"] = arxiv_id
            if doi:
                paper["doi"] = doi
            results.append(paper)
            if len(results) >= limit:
                break
        return results

    @staticmethod
    def _dedupe_papers(papers: list[dict[str, Any]]) -> list[dict[str, Any]]:
        deduped: list[dict[str, Any]] = []
        index_by_key: dict[str, int] = {}
        for candidate in papers:
            arxiv_id = _normalize_arxiv_id(
                str(candidate.get("arxiv_id") or candidate.get("url") or candidate.get("pdf_url") or "")
            )
            doi = _normalize_doi(str(candidate.get("doi") or ""))
            title_key = _normalize_paper_title_key(str(candidate.get("title") or ""))
            keys: list[str] = []
            if arxiv_id:
                keys.append(f"arxiv:{arxiv_id}")
            if doi:
                keys.append(f"doi:{doi}")
            if title_key:
                keys.append(f"title:{title_key}")
            if not keys:
                continue

            existing_idx: int | None = None
            for key in keys:
                if key in index_by_key:
                    existing_idx = index_by_key[key]
                    break

            if existing_idx is None:
                entry = dict(candidate)
                if arxiv_id:
                    entry["arxiv_id"] = arxiv_id
                if doi:
                    entry["doi"] = doi
                pos = len(deduped)
                deduped.append(entry)
                for key in keys:
                    index_by_key[key] = pos
            else:
                existing = deduped[existing_idx]
                for key in keys:
                    index_by_key[key] = existing_idx
                if not existing.get("authors") and candidate.get("authors"):
                    existing["authors"] = list(candidate["authors"])
                if not existing.get("year") and candidate.get("year"):
                    existing["year"] = candidate["year"]
                if (not existing.get("venue") or existing.get("venue") == "arXiv") and candidate.get("venue"):
                    existing["venue"] = candidate["venue"]
                if len(str(candidate.get("abstract") or "")) > len(str(existing.get("abstract") or "")):
                    existing["abstract"] = candidate["abstract"]
                if len(str(candidate.get("snippet") or "")) > len(str(existing.get("snippet") or "")):
                    existing["snippet"] = candidate["snippet"]
                if not existing.get("pdf_url") and candidate.get("pdf_url"):
                    existing["pdf_url"] = candidate["pdf_url"]
                if arxiv_id and not existing.get("arxiv_id"):
                    existing["arxiv_id"] = arxiv_id
                if doi and not existing.get("doi"):
                    existing["doi"] = doi
                if "cited_by_count" not in existing and isinstance(candidate.get("cited_by_count"), int):
                    existing["cited_by_count"] = candidate["cited_by_count"]
        return deduped

    def _search_arxiv(self, query: str, limit: int) -> list[dict[str, Any]]:
        papers = self._search_arxiv_papers(query, limit=limit)
        results: list[dict[str, Any]] = []
        for paper in papers:
            published = str(paper.get("published") or "")
            title = str(paper.get("title") or "")
            results.append(
                {
                    **paper,
                    "title": f"{title} ({published})" if published else title,
                    "rank": len(results) + 1,
                }
            )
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
                "error": redact_sensitive_text(exc.detail),
                "reason_code": exc.code,
                "query": query,
                "results": [],
            }
        except Exception as exc:
            safe_exc = redact_sensitive_text(str(exc))
            logger.warning("Research web search failed for query %r: %s", query, safe_exc)
            return {"error": safe_exc, "query": query, "results": []}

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
