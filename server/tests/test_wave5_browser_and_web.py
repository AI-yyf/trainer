"""WebSearchClient OpenAlex + arXiv deduplication regression tests."""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.features.library.resources.web_research import WebSearchClient
from app.network_fetch import ControlledFetchResponse


def test_web_search_client_search_papers_parses_and_dedupes_arxiv_and_openalex(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    arxiv_atom_xml = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/2409.18869v1</id>
    <published>2024-09-27T12:00:00Z</published>
    <title>Emu3: Next-Token Prediction is All You Need</title>
    <summary>Emu3 trains a single transformer with next-token prediction over images, text, and video.</summary>
    <author><name>Xinlong Wang</name></author>
    <author><name>Xiaosong Zhang</name></author>
    <link title="pdf" href="http://arxiv.org/pdf/2409.18869v1" type="application/pdf"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2405.12345v2</id>
    <published>2024-05-15T00:00:00Z</published>
    <title>Discrete Video Tokenization</title>
    <summary>A compact visual tokenizer for unified multimodal modeling.</summary>
    <author><name>Ada Researcher</name></author>
  </entry>
</feed>
""".encode("utf-8")

    openalex_json = json.dumps(
        {
            "results": [
                {
                    "id": "https://openalex.org/W111",
                    "display_name": "Emu3: Next-Token Prediction is All You Need",
                    "publication_year": 2024,
                    "doi": "https://doi.org/10.48550/arxiv.2409.18869",
                    "cited_by_count": 312,
                    "authorships": [{"author": {"display_name": "Xinlong Wang"}}],
                    "primary_location": {
                        "landing_page_url": "https://arxiv.org/abs/2409.18869",
                        "source": {"display_name": "Nature"},
                    },
                    "open_access": {"oa_url": "https://arxiv.org/pdf/2409.18869.pdf"},
                    "abstract_inverted_index": {
                        "Unified": [0],
                        "next-token": [1],
                        "prediction": [2],
                        "across": [3],
                        "modalities.": [4],
                    },
                },
                {
                    "id": "https://openalex.org/W222",
                    "display_name": "Autoregressive World Models at Scale",
                    "publication_year": 2025,
                    "doi": "https://doi.org/10.1145/9999999.1",
                    "cited_by_count": 48,
                    "authorships": [
                        {"author": {"display_name": "Grace Hopper"}},
                        {"author": {"display_name": "Alan Turing"}},
                    ],
                    "primary_location": {
                        "landing_page_url": "https://dl.acm.org/doi/10.1145/9999999.1",
                        "pdf_url": "https://dl.acm.org/doi/pdf/10.1145/9999999.1",
                        "source": {"display_name": "ICML"},
                    },
                    "abstract_inverted_index": {
                        "Scaling": [0],
                        "autoregressive": [1],
                        "world": [2],
                        "models": [3],
                        "improves": [4],
                        "planning.": [5],
                    },
                },
            ]
        }
    ).encode("utf-8")

    def fake_fetch(url: str, **_kwargs: Any) -> ControlledFetchResponse:
        if "export.arxiv.org" in url:
            return ControlledFetchResponse(
                body=arxiv_atom_xml,
                final_url=url,
                status=200,
                headers={"content-type": "application/atom+xml"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        if "api.openalex.org" in url:
            return ControlledFetchResponse(
                body=openalex_json,
                final_url=url,
                status=200,
                headers={"content-type": "application/json"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        if "semanticscholar.org" in url:
            return ControlledFetchResponse(
                body=b'{"data": []}',
                final_url=url,
                status=200,
                headers={"content-type": "application/json"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        raise AssertionError(f"Unexpected paper search URL: {url}")

    monkeypatch.setattr("app.features.library.resources.web_research_fetch.fetch_url", fake_fetch)

    papers = WebSearchClient(network_enabled=True).search_papers("Emu3 next-token prediction", limit=5)
    assert len(papers) == 3, papers
    assert [p["rank"] for p in papers] == [1, 2, 3]

    emu3 = papers[0]
    assert emu3["arxiv_id"] == "2409.18869"
    assert emu3["doi"] == "10.48550/arxiv.2409.18869"
    assert emu3["venue"] == "Nature"
    assert emu3["cited_by_count"] == 312
    assert emu3["pdf_url"].startswith("https://arxiv.org/pdf/2409.18869")

    openalex_unique = next(p for p in papers if p["title"] == "Autoregressive World Models at Scale")
    assert openalex_unique["authors"] == ["Grace Hopper", "Alan Turing"]
    assert openalex_unique["year"] == 2025
    assert openalex_unique["venue"] == "ICML"
    assert openalex_unique["abstract"] == "Scaling autoregressive world models improves planning."
