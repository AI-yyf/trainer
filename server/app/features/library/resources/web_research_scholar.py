"""OpenAlex and Semantic Scholar paper search plus cross-source deduplication."""
from __future__ import annotations

import json
import urllib.parse
from typing import Any

from .web_research_contract import WebSearchClientState
from .web_research_papers import _normalize_arxiv_id
from .web_research_refs import (
    _normalize_doi,
    _normalize_paper_title_key,
    _reconstruct_openalex_abstract,
)


class WebSearchScholarMixin(WebSearchClientState):
    """OpenAlex and Semantic Scholar paper search with deduplication."""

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
