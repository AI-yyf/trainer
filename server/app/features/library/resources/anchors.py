"""Anchor extraction for canonical bodies.

Split out of ``canonical`` so that module keeps one lane per file: heading anchors
and the heading-shape test that decides whether a line can carry an anchor.
"""

from __future__ import annotations

import re

from .canonical_models import DocumentAnchor


def anchors_for_body(body: str, source_type: str) -> list[DocumentAnchor]:
    """Derive citable anchors from the assembled Markdown body.

    PDF bodies carry ``<!-- page: N -->`` markers, PPTX bodies carry
    ``## Slide N — title`` headings, and every other source type is anchored
    by its Markdown headings.  Anchors are computed from the final text so the
    recorded line numbers always match what a reader sees.
    """

    anchors: list[DocumentAnchor] = []
    if source_type == "pdf":
        for line_number, line in enumerate(body.splitlines(), start=1):
            match = re.match(r"^<!--\s*page:\s*(\d+)\s*-->$", line.strip())
            if match:
                anchors.append(
                    DocumentAnchor(
                        kind="page",
                        index=int(match.group(1)),
                        label=f"page {match.group(1)}",
                        line=line_number,
                    )
                )
        return anchors
    if source_type == "pptx":
        for line_number, line in enumerate(body.splitlines(), start=1):
            match = re.match(r"^##\s+Slide\s+(\d+)\s*(?:—\s*(.*?))?\s*$", line.strip())
            if match:
                label = (match.group(2) or "").strip()
                anchors.append(
                    DocumentAnchor(
                        kind="slide",
                        index=int(match.group(1)),
                        label=label,
                        line=line_number,
                    )
                )
        return anchors
    return _heading_anchors(body)


def _heading_anchors(markdown: str) -> list[DocumentAnchor]:
    anchors: list[DocumentAnchor] = []
    in_fence = False
    for number, line in enumerate(markdown.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        match = re.match(r"^(#{1,6})\s+(.*\S)\s*$", stripped)
        if match:
            anchors.append(
                DocumentAnchor(
                    kind="heading",
                    index=len(anchors) + 1,
                    label=match.group(2).strip(),
                    line=number,
                )
            )
    return anchors


def _first_markdown_heading(markdown: str) -> str:
    for line in markdown.splitlines():
        match = re.match(r"^#{1,6}\s+(.*\S)\s*$", line.strip())
        if match:
            return match.group(1).strip()
    return ""


def _looks_like_markdown_heading(text: str) -> bool:
    return bool(re.match(r"^#{1,6}\s+", text.lstrip()))
