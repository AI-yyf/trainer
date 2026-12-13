"""Controlled-fetch capture transport: web, PDF and single GitHub file sources."""
from __future__ import annotations

import base64
import binascii
import ipaddress
import json
import re
from dataclasses import dataclass
from typing import Literal, TypedDict
from urllib.parse import unquote, urlencode, urlsplit

from app.core.models import ResourceUploadRequest
from app.network_fetch import ControlledFetchError, ControlledFetchResponse, fetch_url

from .capture_repos import _GITHUB_REPO_HOSTS, _GITHUB_REPO_SEGMENT, GITHUB_CONTENTS_API
from .capture_tags import _capture_tags, _compose_markdown_snapshot, _source_domain, _utc_now_iso
from .capture_urls import (
    _clean_selection,
    _clean_title,
    _slug,
    _url_display_name,
    normalize_capture_url,
)
from .ingest import PdfSourceDetected, SourceTooLarge, extract_from_url
from .versioning import compute_content_hash

PDF_MAX_RESPONSE_BYTES = 25 * 1024 * 1024

PDF_FETCH_TIMEOUT_SECONDS = 45.0

_HTTP_STATUS_IN_DETAIL = re.compile(r"HTTP (\d{3})")

class CaptureError(RuntimeError):
    """A display-safe capture failure carrying its HTTP mapping."""

    def __init__(self, code: str, detail: str, *, status_code: int) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code

@dataclass(frozen=True, slots=True)
class CapturedSource:
    """One captured source, ready to be uploaded as an owned inline resource."""

    kind: str
    source_url: str
    title: str
    content: str
    content_encoding: Literal["utf-8", "base64"] | None
    upload_kind: Literal["pdf", "markdown", "text"]
    tags: tuple[str, ...]
    # Normalized (tracking-free) URL this capture dedupes against.
    capture_url: str = ""
    # SHA-256 of the persisted bytes; the Library content-hash mechanism uses
    # the same digest, so a repeat capture of unchanged content dedupes.
    content_hash: str = ""
    selection_present: bool = False
    source_domain: str = ""
    captured_at: str = ""
    warnings: tuple[str, ...] = ()

    def as_upload_request(
        self,
        *,
        session_id: str | None,
        workspace_id: str,
    ) -> ResourceUploadRequest:
        return ResourceUploadRequest(
            session_id=session_id,
            workspace_id=workspace_id,
            kind=self.upload_kind,
            name=self.title,
            source=f"inline://trainer-capture/{self.kind}/{_slug(self.title)}",
            content=self.content,
            content_encoding=self.content_encoding,
            tags=(
                [*self.tags, f"capture-content:{self.content_hash}"]
                if self.content_hash
                else list(self.tags)
            ),
        )

def _capture_web(url: str, title_hint: str | None, *, selection: str | None) -> CapturedSource:
    file_capture = _capture_github_file(url, title_hint)
    if file_capture is not None:
        return file_capture
    try:
        extracted = extract_from_url(url, network_enabled=True)
    except PdfSourceDetected as exc:
        return _capture_pdf_response(url, title_hint, exc.response)
    except SourceTooLarge:
        return _capture_large_web_source(url, title_hint)
    except ConnectionError as exc:
        raise CaptureError(
            "fetch_failed",
            f"Trainer could not fetch the page: {exc}",
            status_code=502,
        ) from exc
    except ValueError as exc:
        raise CaptureError(
            "empty_content",
            f"Trainer could not extract readable content: {exc}",
            status_code=422,
        ) from exc
    title = title_hint or _clean_title(extracted.title) or _url_display_name(url)
    selection_text = _clean_selection(selection)
    source_url = extracted.url or url
    snapshot = _compose_markdown_snapshot(
        title=title,
        source_url=source_url,
        kind="web",
        body=extracted.text,
        selection=selection_text,
        extra_sections=(),
    )
    return CapturedSource(
        kind="web",
        source_url=source_url,
        title=title,
        content=snapshot,
        content_encoding=None,
        upload_kind="markdown",
        tags=_capture_tags(
            kind="web",
            display_url=url,
            url_keys=(url, source_url),
            selection=bool(selection_text),
        ),
        capture_url=normalize_capture_url(source_url),
        content_hash=compute_content_hash(snapshot),
        selection_present=bool(selection_text),
        source_domain=_source_domain(source_url),
        captured_at=_utc_now_iso(),
    )

def _capture_pdf(url: str, title_hint: str | None) -> CapturedSource:
    response = _fetch(
        url,
        max_response_bytes=PDF_MAX_RESPONSE_BYTES,
        timeout_seconds=PDF_FETCH_TIMEOUT_SECONDS,
    )
    return _capture_pdf_response(url, title_hint, response)

def _capture_large_web_source(url: str, title_hint: str | None) -> CapturedSource:
    """A web capture exceeded 2MiB; retry with the PDF bound and be honest.

    Suffix-less PDF endpoints (for example arXiv ``/pdf/<id>``) are common.
    Only a real ``%PDF-`` payload is promoted to the PDF ingest path; a large
    HTML page gets an explicit size error instead of a misleading fetch error.
    """

    response = _fetch(
        url,
        max_response_bytes=PDF_MAX_RESPONSE_BYTES,
        timeout_seconds=PDF_FETCH_TIMEOUT_SECONDS,
    )
    if response.body.startswith(b"%PDF-"):
        return _capture_pdf_response(url, title_hint, response)
    raise CaptureError(
        "source_too_large",
        "This page is too large to capture. Save the link instead.",
        status_code=413,
    )

def _capture_pdf_response(url: str, title_hint: str | None, response: ControlledFetchResponse) -> CapturedSource:
    if not response.body.startswith(b"%PDF-"):
        raise CaptureError(
            "not_a_pdf",
            "The fetched resource is not a PDF document.",
            status_code=422,
        )
    title = title_hint or _url_display_name(url)
    if not title.lower().endswith(".pdf"):
        # The owned inline file keeps a .pdf suffix so downstream tooling never
        # has to guess the container format from a title.
        title = f"{title}.pdf"
    source_url = response.final_url or url
    return CapturedSource(
        kind="pdf",
        source_url=source_url,
        title=title,
        content=base64.b64encode(response.body).decode("ascii"),
        content_encoding="base64",
        upload_kind="pdf",
        tags=_capture_tags(
            kind="pdf",
            display_url=url,
            url_keys=(url, source_url),
            selection=False,
        ),
        capture_url=normalize_capture_url(source_url),
        content_hash=compute_content_hash(response.body),
        selection_present=False,
        source_domain=_source_domain(source_url),
        captured_at=_utc_now_iso(),
    )

def _capture_github_file(url: str, title_hint: str | None) -> CapturedSource | None:
    parsed = urlsplit(url)
    parts = parsed.path.strip("/").split("/")
    if parsed.hostname not in _GITHUB_REPO_HOSTS or len(parts) < 5 or parts[2] != "blob":
        return None
    owner, repo, _, ref, *path = parts
    if not _GITHUB_REPO_SEGMENT.match(owner) or not _GITHUB_REPO_SEGMENT.match(repo):
        return None
    api_url = GITHUB_CONTENTS_API.format(owner=owner, repo=repo, path="/".join(path)) + "?" + urlencode({"ref": unquote(ref)})
    response = _fetch(api_url, headers={"Accept": "application/vnd.github+json"})
    try:
        payload = json.loads(response.body)
        if not isinstance(payload, dict) or payload.get("encoding") != "base64":
            raise ValueError("GitHub did not return a readable file.")
        content = base64.b64decode(str(payload.get("content") or ""), validate=False).decode("utf-8")
    except (ValueError, UnicodeDecodeError, binascii.Error) as exc:
        raise CaptureError("github_file_unreadable", "This GitHub file cannot be read as text; save its link instead.", status_code=422) from exc
    title = title_hint or "/".join(path)
    snapshot = _compose_markdown_snapshot(title=title, source_url=url, kind="web", body=content, selection=None, extra_sections=())
    return CapturedSource(kind="web", source_url=url, title=title, content=snapshot, content_encoding=None, upload_kind="markdown", tags=_capture_tags(kind="web", display_url=url, url_keys=(url,), selection=False), capture_url=normalize_capture_url(url), content_hash=compute_content_hash(snapshot), source_domain="github.com", captured_at=_utc_now_iso())

class _FetchTuning(TypedDict, total=False):
    """Optional fetch tuning; keeps each unpacked kwarg at its declared type."""

    max_response_bytes: int
    timeout_seconds: float

def _fetch(
    url: str,
    *,
    max_response_bytes: int | None = None,
    timeout_seconds: float | None = None,
    headers: dict[str, str] | None = None,
) -> ControlledFetchResponse:
    options: _FetchTuning = {}
    if max_response_bytes is not None:
        options["max_response_bytes"] = max_response_bytes
    if timeout_seconds is not None:
        options["timeout_seconds"] = timeout_seconds
    try:
        return fetch_url(
            url,
            network_enabled=True,
            headers=headers,
            **options,
        )
    except ControlledFetchError as exc:
        status = _http_status_from_error(exc)
        if exc.code == "http_status" and status == 404:
            # A missing upstream document is an ordinary "nothing there", not a
            # transport failure the user should diagnose.
            raise CaptureError(
                "not_found",
                f"The source was not found upstream: {url}.",
                status_code=404,
            ) from exc
        raise CaptureError(
            "fetch_failed",
            f"Trainer could not fetch the source ({exc.code}).",
            status_code=502,
        ) from exc

def _http_status_from_error(error: ControlledFetchError) -> int | None:
    match = _HTTP_STATUS_IN_DETAIL.search(str(error.detail or ""))
    return int(match.group(1)) if match else None

def _validated_http_url(value: str) -> str:
    url = str(value or "").strip()
    if not url:
        raise CaptureError("invalid_url", "Capture requires a non-empty URL.", status_code=422)
    try:
        parsed = urlsplit(url)
    except ValueError as exc:
        raise CaptureError("invalid_url", "URL is invalid.", status_code=422) from exc
    if parsed.scheme.lower() not in {"http", "https"}:
        raise CaptureError("invalid_url", "Only http and https URLs are allowed.", status_code=422)
    if parsed.username is not None or parsed.password is not None:
        raise CaptureError("invalid_url", "URL userinfo is not allowed.", status_code=422)
    hostname = (parsed.hostname or "").strip().rstrip(".")
    if not hostname:
        raise CaptureError("invalid_url", "URL host is missing.", status_code=422)
    try:
        port = parsed.port
    except ValueError as exc:
        raise CaptureError("invalid_url", "URL port is invalid.", status_code=422) from exc
    default_port = 443 if parsed.scheme.lower() == "https" else 80
    if port is not None and port != default_port:
        raise CaptureError(
            "invalid_url",
            "Only standard HTTP and HTTPS ports are allowed.",
            status_code=422,
        )
    if hostname.casefold() in {"localhost", "localhost.localdomain"}:
        raise CaptureError("invalid_url", "Only public URL hosts are allowed.", status_code=422)
    try:
        address = ipaddress.ip_address(hostname)
    except ValueError:
        address = None
    if address is not None and not address.is_global:
        raise CaptureError("invalid_url", "Only public URL hosts are allowed.", status_code=422)
    return url
