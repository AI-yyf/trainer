"""Controlled-fetch URL extraction: the trafilatura lazy import, fetch boundary and extracted-content records."""
from __future__ import annotations

import logging
from dataclasses import dataclass
from hashlib import sha256
from typing import Any

from ....network_fetch import ControlledFetchError, ControlledFetchResponse, fetch_url
from .canonical import html_to_markdown, html_to_text, optional_import
from .models import IngestionRequest

logger = logging.getLogger(__name__)


_BLOCKED_FETCH_CODES = frozenset(
    {
        "unsupported_scheme",
        "userinfo_not_allowed",
        "missing_host",
        "invalid_host",
        "invalid_port",
        "invalid_url",
        "invalid_resolution",
        "dns_no_addresses",
        "dns_too_many_addresses",
        "blocked_address",
        "non_standard_port",
        "redirect_missing_location",
    }
)

_TRAFILATURA_UNSET = object()

_trafilatura_module: Any = _TRAFILATURA_UNSET

def _trafilatura() -> Any | None:
    if _trafilatura_module is not _TRAFILATURA_UNSET:
        return _trafilatura_module
    return optional_import("trafilatura")

@dataclass(slots=True)
class ExtractedContent:
    """Structured content extracted from a web page."""

    title: str
    text: str
    author: str | None
    date: str | None
    url: str

class PdfSourceDetected(ValueError):
    """A fetched URL is a PDF, including URLs without a .pdf suffix."""

    def __init__(self, response: ControlledFetchResponse) -> None:
        super().__init__("The source is a PDF document.")
        self.response = response

class SourceTooLarge(Exception):
    """The page exceeded the web bound and may still be a large PDF."""

    def __init__(self, url: str) -> None:
        super().__init__(f"The source exceeded the web capture size bound: {url}")
        self.url = url

def extract_from_url(url: str, *, network_enabled: bool = False) -> ExtractedContent:
    """Extract readable Markdown text and metadata from a controlled URL fetch."""
    try:
        response = fetch_url(
            url,
            network_enabled=network_enabled,
        )
    except ControlledFetchError as exc:
        if exc.code == "response_too_large":
            raise SourceTooLarge(url) from exc
        raise ConnectionError(f"Controlled URL fetch failed ({exc.code}): {url}") from exc

    if response.body.startswith(b"%PDF-"):
        raise PdfSourceDetected(response)
    downloaded = response.body.decode("utf-8", errors="replace")

    markdown_text = ""
    trafilatura = _trafilatura()
    if trafilatura is not None:
        try:
            markdown_text = (
                trafilatura.extract(
                    downloaded,
                    url=response.final_url,
                    output_format="markdown",
                    include_links=True,
                    include_formatting=True,
                    include_tables=True,
                    include_images=False,
                    favor_recall=True,
                )
                or ""
            ).strip()
        except Exception as exc:
            logger.debug("Trafilatura markdown extraction failed: %s", exc)
            markdown_text = ""

    if trafilatura is None:
        result: Any = {
            "title": "",
            "text": _html_to_text(downloaded),
            "author": None,
            "date": None,
        }
    else:
        result = trafilatura.bare_extraction(downloaded, with_metadata=True)
    if result is None:
        raise ValueError(f"No extractable content found at URL: {url}")

    metadata = result if isinstance(result, dict) else result.as_dict()
    stripped_text = (markdown_text or metadata.get("text") or "").strip()
    if not stripped_text:
        raise ValueError(f"Extracted content is empty for URL: {url}")

    return ExtractedContent(
        title=metadata.get("title") or "",
        text=stripped_text,
        author=metadata.get("author"),
        date=metadata.get("date"),
        url=response.final_url,
    )

def _extract_url(request: IngestionRequest, *, network_fetch_enabled: bool) -> tuple[str, list[str], dict[str, object]]:
    if isinstance(request.content, str):
        return request.content, [], {"status": "provided"}
    network_enabled = bool(request.enable_network) and network_fetch_enabled
    if not network_enabled:
        return (
            f"URL resource placeholder for {request.source_uri}. Network fetch is disabled until a caller opts in.",
            ["URL fetch skipped because network fetch is not enabled by both request and configuration."],
            {"status": "network_disabled", "reason_code": "network_disabled"},
        )
    try:
        response = fetch_url(request.source_uri, network_enabled=network_enabled)
    except ControlledFetchError as exc:
        if exc.code in _BLOCKED_FETCH_CODES:
            return (
                f"URL fetch blocked for {request.source_uri}",
                [f"URL fetch blocked: {exc.code}."],
                {"status": "blocked", "reason_code": exc.code},
            )
        return (
            f"URL fetch failed for {request.source_uri}",
            [f"URL fetch failed: {exc.code}."],
            {"status": "failed", "reason_code": exc.code},
        )
    raw_text = response.body.decode("utf-8", errors="ignore")
    markdown_text, _ = html_to_markdown(raw_text, response.final_url)
    extracted = markdown_text.strip() or _html_to_text(raw_text) or raw_text
    return (
        extracted,
        [],
        {
            "status": "fetched",
            "final_url": response.final_url,
            "fetched_at": response.fetched_at,
            "content_type": response.content_type,
            "source_content_hash": sha256(extracted.strip().encode("utf-8")).hexdigest(),
        },
    )

def _html_to_text(raw: str) -> str:
    return html_to_text(raw, max_chars=8000)
