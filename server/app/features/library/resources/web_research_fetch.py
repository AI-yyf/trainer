"""Controlled page fetching: raw text, page excerpts and the proxy-aware public transport."""
from __future__ import annotations

import logging
import re
import urllib.parse
from html import unescape
from typing import Any

from ....network_fetch import ControlledFetchError, ControlledFetchResponse, fetch_url
from ....platform.http_safe import (
    redact_sensitive_text,
    redact_url_secrets,
    wrap_untrusted_web_page_context,
)
from .web_research_contract import WebSearchClientState
from .web_research_refs import _extract_html_title

logger = logging.getLogger(__name__)



class WebSearchFetchMixin(WebSearchClientState):
    """Controlled page fetching for the web search client."""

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
        response = fetch_url(
            url,
            network_enabled=self.network_enabled,
            timeout_seconds=self.timeout,
            max_response_bytes=self.max_response_bytes,
            headers=headers,
        )
        return response.body.decode("utf-8", errors="replace")

    def fetch_page_excerpt(self, url: str, max_length: int = 4000) -> dict[str, Any]:
        """Fetch page excerpt via Tier-1 HTTP with automatic browser fallback on blocks or JS shells."""
        if not self.network_enabled:
            raise ControlledFetchError(
                "network_disabled",
                "Network source acquisition is disabled by Trainer configuration.",
            )
        request_headers = {
            "User-Agent": self._user_agent,
            "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        }
        try:
            response = fetch_url(
                url,
                network_enabled=True,
                timeout_seconds=self.timeout,
                max_response_bytes=self.max_response_bytes,
                headers=request_headers,
            )
        except ControlledFetchError as exc:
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

    def _fetch_public_with_optional_proxy(
        self,
        url: str,
        *,
        headers: dict[str, str],
    ) -> ControlledFetchResponse:
        """Fetch a public URL via the shared proxy-aware ``fetch_url`` transport."""
        return fetch_url(
            url,
            network_enabled=True,
            timeout_seconds=self.timeout,
            max_response_bytes=self.max_response_bytes,
            headers=dict(headers),
        )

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

    def _fetch_structured_endpoint(self, url: str, accept: str) -> str | None:
        response = self._fetch_public_with_optional_proxy(
            url,
            headers={"User-Agent": self._user_agent, "Accept": accept},
        )
        if response.status >= 400:
            return None
        return response.body.decode("utf-8", errors="ignore")
