"""Result-page parsing: DuckDuckGo, Brave and Bing HTML plus redirect decoding and site constraints."""
from __future__ import annotations

import base64
import re
import urllib.parse
from html import unescape
from typing import Any

from ....network_fetch import ControlledFetchError, validate_public_http_url
from .web_research_contract import WebSearchClientState


class WebSearchParseMixin(WebSearchClientState):
    """Search-result page parsing and site-constraint helpers."""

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
