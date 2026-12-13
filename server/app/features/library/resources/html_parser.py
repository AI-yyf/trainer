"""HTML to canonical Markdown / plain text.

Split out of ``canonical`` so that module keeps one lane per file: noise stripping,
title extraction, the stdlib ``HTMLParser`` fallback, and the optional
``trafilatura`` path when it is installed.
"""

from __future__ import annotations

import html as html_module
import logging
import re
from html.parser import HTMLParser
from typing import Any

from .anchors import _first_markdown_heading
from .canonical_models import (
    CanonicalAsset,
    CanonicalParseError,
)
from .io_bounded import optional_import

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------------- #
# HTML
# --------------------------------------------------------------------------- #


def _trafilatura() -> Any | None:
    """Return optional ``trafilatura`` module without static ignore pragmas."""
    return optional_import("trafilatura")


def html_to_markdown(raw: str, source_url: str = "") -> tuple[str, list[str]]:
    """Convert an HTML page to block-structured Markdown.

    trafilatura gives the best content selection, but it sometimes joins
    adjacent blocks without any separator ("MITLast updated: ..."), so a
    Markdown result without block structure falls back to the built-in
    block-aware extractor. Both paths drop scripts, styles and chrome.
    """

    cleaned = _strip_html_noise(raw)
    warnings: list[str] = []
    markdown = ""
    trafilatura = _trafilatura()
    if trafilatura is not None:
        try:
            extracted = trafilatura.extract(
                cleaned,
                url=source_url,
                output_format="markdown",
                include_links=True,
                include_tables=True,
                include_formatting=True,
            )
            if isinstance(extracted, str):
                markdown = extracted.strip()
        except Exception as exc:
            logger.debug("Suppressed exception in canonical: %s", exc)
            markdown = ""
    if markdown and "\n" not in markdown and len(markdown) > 120:
        # One long line means blocks were concatenated; the built-in extractor
        # preserves paragraph/heading boundaries, which citations rely on.
        markdown = ""
    if not markdown:
        converter = _HTMLExtractor()
        try:
            converter.feed(cleaned)
            converter.close()
        except (AssertionError, ValueError, RuntimeError) as exc:
            logger.debug("Canonical HTML extractor stopped early: %s", exc)
        markdown = converter.markdown().strip()
        if markdown:
            warnings.append(
                "HTML was converted with the built-in extractor; scripts and navigation were dropped."
            )
    return markdown, warnings


def _parse_html(
    raw: bytes,
    source_url: str,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    decoded = raw.decode("utf-8", errors="replace")
    markdown, warnings = html_to_markdown(decoded, source_url)
    if not markdown:
        raise CanonicalParseError("No readable body text was found in the HTML source.")
    title = _first_markdown_heading(markdown)
    if not title:
        markdown = f"# {_html_title(decoded) or 'Web page'}\n\n{markdown}"
    return markdown, warnings, [], None, None


_HTML_NOISE_TAGS = ("script", "style", "noscript", "nav", "header", "footer", "aside", "form", "iframe", "svg", "template")


def _strip_html_noise(raw: str) -> str:
    cleaned = raw
    for tag in _HTML_NOISE_TAGS:
        cleaned = re.sub(
            rf"<{tag}\b[^>]*>.*?</{tag}\s*>",
            " ",
            cleaned,
            flags=re.IGNORECASE | re.DOTALL,
        )
        cleaned = re.sub(rf"<{tag}\b[^>]*/?>", " ", cleaned, flags=re.IGNORECASE)
    return cleaned


def html_to_text(raw: str, *, max_chars: int | None = None) -> str:
    """Convert HTML markup to collapsed plain text for fallback indexing/preview."""
    cleaned = _strip_html_noise(raw)
    stripped = re.sub(r"<[^>]+>", " ", cleaned)
    normalized = html_module.unescape(re.sub(r"\s+", " ", stripped)).strip()
    if max_chars is not None and len(normalized) > max_chars:
        return normalized[:max_chars].strip()
    return normalized


def _html_title(raw: str) -> str:
    match = re.search(r"<title[^>]*>(.*?)</title>", raw, re.IGNORECASE | re.DOTALL)
    if not match:
        return ""
    return html_module.unescape(re.sub(r"\s+", " ", match.group(1))).strip()


class _HTMLExtractor(HTMLParser):
    """Minimal readable-text extractor used when trafilatura is unavailable."""

    BLOCK_TAGS = {
        "p",
        "div",
        "section",
        "article",
        "header",
        "footer",
        "main",
        "aside",
        "ul",
        "ol",
        "li",
        "table",
        "tr",
        "blockquote",
        "pre",
    }
    SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "form", "iframe", "template"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._lines: list[str] = []
        self._buffer: list[str] = []
        self._skip_depth = 0
        self._heading: int = 0
        self._in_pre = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if tag in {f"h{level}" for level in range(1, 7)}:
            self._flush()
            self._heading = int(tag[1])
        elif tag == "pre":
            self._in_pre += 1
            self._flush()
        elif tag in self.BLOCK_TAGS:
            self._flush()
        elif tag in {"br", "hr"}:
            self._flush()

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in self.SKIP_TAGS:
            self._skip_depth = max(0, self._skip_depth - 1)
            return
        if self._skip_depth:
            return
        if tag in {f"h{level}" for level in range(1, 7)}:
            self._flush()
            self._heading = 0
        elif tag == "pre":
            self._flush()
            self._in_pre = max(0, self._in_pre - 1)
        elif tag in self.BLOCK_TAGS:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_pre:
            self._buffer.append(data)
        else:
            self._buffer.append(re.sub(r"\s+", " ", data))

    def _flush(self) -> None:
        text = "".join(self._buffer).strip()
        self._buffer = []
        if not text:
            return
        if self._heading:
            self._lines.append(f"{'#' * self._heading} {text}")
        elif self._in_pre:
            self._lines.append("```\n" + text + "\n```")
        else:
            self._lines.append(text)

    def markdown(self) -> str:
        return "\n\n".join(self._lines)
