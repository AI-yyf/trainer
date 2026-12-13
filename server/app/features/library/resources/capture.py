"""Controlled browser-capture intake for ``POST /resources/capture``.

The Trainer Capture browser extension is a pure data channel: it only sends a
URL, a capture kind and an optional title/selection. Everything that touches the
network happens here, through the same DNS-pinned, size-bounded fetcher used by
URL ingest, and everything that lands in the library goes through the regular
``ResourceService`` upload/index chain.

The intake is a full ingestion pipeline rather than a bookmark:

1. fetch the source through the controlled fetcher (per-kind bounds);
2. clean the readable body (trafilatura first, local HTML fallback);
3. persist a self-describing Markdown snapshot (title, source URL, capture
   time, kind, selection flag) so the material survives the source going away;
4. record metadata as library tags (kind, source domain, normalized URL key,
   capture time, selection flag);
5. index the snapshot through the existing Library FTS chain.

Deduplication aligns with the Library's content-hash mechanism
(``app.features.library.resources.versioning.compute_content_hash``): the normalized URL key and
the snapshot hash both answer "is this already in the library?".

Kinds:
- ``web``: trafilatura extraction of the readable page body.
- ``pdf``: the PDF bytes are downloaded (bounded) and handed to the existing
  PyMuPDF ingest as an owned inline upload.
- ``github_repo``: the repository URL is recorded on the resource and the
  default-branch README is read through the GitHub readme API.
"""
from __future__ import annotations

from .capture_github import _capture_source_repo
from .capture_github import _fetch_github_docs_listing as _fetch_github_docs_listing
from .capture_github import _fetch_github_readme as _fetch_github_readme
from .capture_github import _fetch_github_readme_raw as _fetch_github_readme_raw
from .capture_github import _fetch_repo_readme as _fetch_repo_readme
from .capture_github import github_docs_section as github_docs_section
from .capture_network import _HTTP_STATUS_IN_DETAIL as _HTTP_STATUS_IN_DETAIL
from .capture_network import PDF_FETCH_TIMEOUT_SECONDS as PDF_FETCH_TIMEOUT_SECONDS
from .capture_network import PDF_MAX_RESPONSE_BYTES as PDF_MAX_RESPONSE_BYTES
from .capture_network import (
    CapturedSource,
    CaptureError,
    _capture_pdf,
    _capture_web,
    _validated_http_url,
)
from .capture_network import _capture_github_file as _capture_github_file
from .capture_network import _capture_large_web_source as _capture_large_web_source
from .capture_network import _capture_pdf_response as _capture_pdf_response
from .capture_network import _fetch as _fetch
from .capture_network import _FetchTuning as _FetchTuning
from .capture_network import _http_status_from_error as _http_status_from_error
from .capture_repos import _GITHUB_REPO_HOSTS as _GITHUB_REPO_HOSTS
from .capture_repos import _GITHUB_REPO_SEGMENT as _GITHUB_REPO_SEGMENT
from .capture_repos import _GITLAB_RESERVED_PREFIXES as _GITLAB_RESERVED_PREFIXES
from .capture_repos import _MAX_DOCS_LISTING_ENTRIES as _MAX_DOCS_LISTING_ENTRIES
from .capture_repos import _SOURCE_REPO_HOSTS as _SOURCE_REPO_HOSTS
from .capture_repos import GITHUB_CONTENTS_API as GITHUB_CONTENTS_API
from .capture_repos import GITHUB_README_API as GITHUB_README_API
from .capture_repos import parse_github_repo as parse_github_repo
from .capture_repos import parse_source_repo as parse_source_repo
from .capture_tags import _capture_tags, _compose_markdown_snapshot, _source_domain, _utc_now_iso
from .capture_tags import _front_matter_value as _front_matter_value
from .capture_urls import _MAX_SELECTION_IN_SNAPSHOT as _MAX_SELECTION_IN_SNAPSHOT
from .capture_urls import _MAX_TAG_CHARS as _MAX_TAG_CHARS
from .capture_urls import _MAX_TITLE_CHARS as _MAX_TITLE_CHARS
from .capture_urls import _TRACKING_PARAM_NAMES as _TRACKING_PARAM_NAMES
from .capture_urls import _TRACKING_PARAM_PREFIXES as _TRACKING_PARAM_PREFIXES
from .capture_urls import (
    _clean_selection,
    _clean_title,
    _url_display_name,
    capture_intent_tag,
    capture_location_tag,
)
from .capture_urls import _is_tracking_param as _is_tracking_param
from .capture_urls import _slug as _slug
from .capture_urls import capture_url_from_tags as capture_url_from_tags
from .capture_urls import capture_url_key as capture_url_key
from .capture_urls import normalize_capture_url as normalize_capture_url
from .versioning import compute_content_hash


def capture_source(
    kind: str,
    url: str,
    *,
    network_enabled: bool,
    declared_title: str | None = None,
    selection: str | None = None,
    include_docs: bool = False,
    capture_mode: str = "snapshot",
) -> CapturedSource:
    """Fetch and extract one browser-captured source.

    ``network_enabled`` is the sidecar's own network boundary switch (the same
    one that gates URL ingest); when it is off the capture is refused instead
    of silently storing a placeholder.
    """

    normalized_url = _validated_http_url(url)
    title_hint = _clean_title(declared_title)
    if capture_mode in {"link", "selection"}:
        excerpt = _clean_selection(selection)
        if capture_mode == "selection" and not excerpt:
            raise CaptureError(
                "empty_selection",
                "Select some text before saving an excerpt.",
                status_code=422,
            )
        if capture_mode == "link":
            body = "Source link only. Full source content has not been captured."
        else:
            body = (
                "User-selected excerpt. "
                "Full source content has not been captured."
            )
        resolved_title = title_hint or _url_display_name(url)
        snapshot = _compose_markdown_snapshot(
            title=resolved_title,
            source_url=url,
            kind=kind,
            body=body,
            selection=excerpt if capture_mode == "selection" else None,
            extra_sections=(),
        )
        location_tag = capture_location_tag(url)
        tags = (
            *_capture_tags(
                kind=kind,
                display_url=url,
                url_keys=(url,),
                selection=bool(excerpt),
            ),
            capture_intent_tag(capture_mode, excerpt),
            *((location_tag,) if location_tag else ()),
        )
        return CapturedSource(
            kind=kind,
            source_url=url,
            title=resolved_title,
            content=snapshot,
            content_encoding=None,
            upload_kind="markdown",
            tags=tags,
            capture_url=normalized_url,
            content_hash=compute_content_hash(snapshot),
            selection_present=bool(excerpt),
            source_domain=_source_domain(url),
            captured_at=_utc_now_iso(),
        )
    if not network_enabled:
        raise CaptureError(
            "network_disabled",
            "Network source acquisition is disabled by Trainer configuration "
            "(enable network fetch in Trainer settings).",
            status_code=409,
        )
    if kind == "web":
        return _capture_web(normalized_url, title_hint, selection=selection)
    if kind == "pdf":
        return _capture_pdf(normalized_url, title_hint)
    if kind in {"github_repo", "gitee_repo", "gitlab_repo", "repo"}:
        return _capture_source_repo(
            normalized_url,
            title_hint,
            include_docs=include_docs,
        )
    raise CaptureError(
        "unsupported_kind",
        f"Unsupported capture kind: {kind}.",
        status_code=422,
    )
