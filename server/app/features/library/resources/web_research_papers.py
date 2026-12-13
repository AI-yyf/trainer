"""arXiv paper search and the shared paper-search entry point."""
from __future__ import annotations

import logging
import re
import urllib.parse
import xml.etree.ElementTree as ET
from typing import Any

from .web_research_contract import WebSearchClientState
from .web_research_refs import _normalize_doi

logger = logging.getLogger(__name__)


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


class WebSearchPapersMixin(WebSearchClientState):
    """arXiv paper search plus the paper-search dispatcher."""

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
