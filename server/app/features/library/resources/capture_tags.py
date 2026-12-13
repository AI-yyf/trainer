"""Captured-source tags and the Markdown snapshot composer."""
from __future__ import annotations

from datetime import UTC, datetime
from urllib.parse import urlsplit

from .capture_urls import _MAX_TAG_CHARS, capture_url_key


def _capture_tags(
    *,
    kind: str,
    display_url: str,
    url_keys: tuple[str, ...],
    selection: bool,
) -> tuple[str, ...]:
    """Library tags that carry the capture metadata.

    ``display_url`` is the URL the capture was requested from (for GitHub, the
    canonical repository URL), ``url_keys`` are the normalized dedup keys — one
    for the requested URL and one for the final (post-redirect) URL when they
    differ, so either side of a redirect matches an earlier capture.
    """

    tags = [
        f"trainer-capture:{kind}",
        f"captured-from:{display_url}"[:_MAX_TAG_CHARS],
    ]
    seen: set[str] = set()
    for url in url_keys:
        key = capture_url_key(url)
        if key and key not in seen:
            seen.add(key)
            tags.append(key)
    domain = _source_domain(display_url)
    if not domain and url_keys:
        domain = _source_domain(url_keys[0])
    if domain:
        tags.append(f"capture-domain:{domain}"[:_MAX_TAG_CHARS])
    tags.append(f"captured-at:{_utc_now_iso()}"[:_MAX_TAG_CHARS])
    if selection:
        tags.append("capture-selection")
    return tuple(tags)

def _compose_markdown_snapshot(
    *,
    title: str,
    source_url: str,
    kind: str,
    body: str,
    selection: str | None,
    extra_sections: tuple[tuple[str, str], ...],
) -> str:
    """Render the durable Markdown snapshot stored in the library.

    The snapshot is self-describing: the front matter keeps the identity of the
    source even after the page changes or disappears, so the resource stays
    useful offline and its provenance stays auditable.
    """

    captured_at = _utc_now_iso()
    lines = [
        "---",
        f"title: {_front_matter_value(title)}",
        f"source: {_front_matter_value(source_url)}",
        f"captured_at: {captured_at}",
        f"capture_kind: {kind}",
        f"selection: {'true' if selection else 'false'}",
        "---",
        "",
        f"# {title}",
        "",
    ]
    if selection:
        lines.extend(
            [
                "## Captured selection",
                "",
                "\n".join(f"> {line}" if line else ">" for line in selection.splitlines()),
                "",
            ]
        )
    lines.append(body.strip())
    for section_title, section_body in extra_sections:
        lines.extend(["", f"## {section_title}", "", section_body.strip()])
    lines.append("")
    return "\n".join(lines)

def _front_matter_value(value: str) -> str:
    return " ".join(str(value or "").split()).replace("\n", " ")

def _source_domain(url: str) -> str:
    try:
        host = (urlsplit(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""
    if host.startswith("www."):
        host = host[4:]
    return host

def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()
