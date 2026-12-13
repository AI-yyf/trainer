"""Whole-repository capture: README, raw README and docs-listing fetches."""
from __future__ import annotations

import base64
import binascii
import json
from typing import Literal
from urllib.parse import urlsplit

from app.network_fetch import ControlledFetchError

from .capture_network import CapturedSource, CaptureError, _fetch, _http_status_from_error
from .capture_repos import (
    _MAX_DOCS_LISTING_ENTRIES,
    GITHUB_CONTENTS_API,
    GITHUB_README_API,
    parse_github_repo,
    parse_source_repo,
)
from .capture_tags import _capture_tags, _compose_markdown_snapshot, _source_domain, _utc_now_iso
from .capture_urls import normalize_capture_url
from .versioning import compute_content_hash


def _capture_source_repo(
    url: str,
    title_hint: str | None,
    *,
    include_docs: bool = False,
) -> CapturedSource:
    """Capture a repository from GitHub, Gitee or GitLab.

    Every forge uses the same ``owner/repo`` shape, so the snapshot is the
    README plus (optionally) the docs listing, and the download clones the
    repository. Only the README endpoint differs per host.
    """

    parsed = parse_source_repo(url)
    if parsed is None:
        if url.split("/")[2].lower().endswith("github.com"):
            raise CaptureError(
                "not_a_github_repo",
                "A GitHub capture requires a repository URL: "
                "https://github.com/<owner>/<repo>.",
                status_code=422,
            )
        raise CaptureError(
            "not_a_repo",
            "A repository capture requires a repository URL: "
            "https://<host>/<owner>/<repo> (GitHub, Gitee or GitLab).",
            status_code=422,
        )
    kind, owner, name, canonical_url = parsed
    readme_text, readme_name = _fetch_repo_readme(canonical_url, owner, name)
    warnings: list[str] = []
    extra_sections: tuple[tuple[str, str], ...] = ()
    if include_docs:
        docs_listing = _fetch_github_docs_listing(owner, name)
        if docs_listing:
            extra_sections = (("Repository docs/ layout", docs_listing),)
        else:
            warnings.append(
                "The repository docs/ listing could not be read; the snapshot keeps the README only."
            )
    title = title_hint or f"{owner}/{name}"
    snapshot = _compose_markdown_snapshot(
        title=title,
        source_url=canonical_url,
        kind=kind,
        body=readme_text,
        selection=None,
        extra_sections=extra_sections,
    )
    upload_kind: Literal["markdown", "text"] = (
        "markdown" if readme_name.lower().endswith(".md") else "text"
    )
    return CapturedSource(
        kind=kind,
        source_url=canonical_url,
        title=title,
        content=snapshot,
        content_encoding=None,
        upload_kind=upload_kind,
        tags=_capture_tags(
            kind=kind,
            display_url=canonical_url,
            url_keys=(canonical_url,),
            selection=False,
        ),
        capture_url=normalize_capture_url(canonical_url),
        content_hash=compute_content_hash(snapshot),
        selection_present=False,
        source_domain=_source_domain(canonical_url),
        captured_at=_utc_now_iso(),
        warnings=tuple(warnings),
    )

def _fetch_repo_readme(canonical_url: str, owner: str, name: str) -> tuple[str, str]:
    """Read the repository README, whatever forge hosts it.

    GitHub keeps its readme API; Gitee and GitLab both serve the raw file on
    the default branch, so one raw path covers them.
    """

    host = urlsplit(canonical_url).hostname or ""
    if host.endswith("github.com"):
        return _fetch_github_readme(owner, name)
    raw_templates = (
        (
            "https://{host}/{owner}/{name}/-/raw/{branch}/README.md",
            "https://{host}/{owner}/{name}/raw/{branch}/README.md",
        )
        if host.endswith("gitlab.com")
        else ("https://{host}/{owner}/{name}/raw/{branch}/README.md",)
    )
    for branch in ("HEAD", "master", "main"):
        for template in raw_templates:
            raw_url = template.format(host=host, owner=owner, name=name, branch=branch)
            try:
                response = _fetch(raw_url)
            except CaptureError:
                continue
            try:
                body = response.body.decode("utf-8")
            except UnicodeDecodeError:
                continue
            if body.strip():
                return body, "README.md"
    raise CaptureError(
        "readme_not_found",
        f"Trainer could not find a README for {owner}/{name}.",
        status_code=404,
    )

def _fetch_github_readme(owner: str, name: str) -> tuple[str, str]:
    """Read the default-branch README through the GitHub readme API.

    One request instead of probing file names, and the API resolves whichever
    README variant the repository actually uses.
    """

    api_url = GITHUB_README_API.format(owner=owner, repo=name)
    try:
        response = _fetch(
            api_url,
            headers={"Accept": "application/vnd.github+json"},
        )
    except CaptureError as exc:
        if exc.code == "not_found":
            raise CaptureError(
                "readme_not_found",
                f"Trainer could not find a README for {owner}/{name} (unknown repository or no README on the default branch).",
                status_code=404,
            ) from exc
        # Unauthenticated GitHub API reads are limited to 60 requests/hour per
        # address. A 403/429 is not proof that the repo is unreadable: read the
        # default-branch raw file instead, which is CDN-served and not subject
        # to that API quota.
        cause = exc.__cause__
        status = _http_status_from_error(cause) if isinstance(cause, ControlledFetchError) else None
        if status in {403, 429}:
            raw_readme = _fetch_github_readme_raw(owner, name)
            if raw_readme is not None:
                return raw_readme
        raise

    try:
        payload = json.loads(response.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CaptureError(
            "fetch_failed",
            "GitHub returned an unreadable README response.",
            status_code=502,
        ) from exc
    if not isinstance(payload, dict) or str(payload.get("encoding") or "") != "base64":
        raise CaptureError(
            "empty_content",
            "GitHub returned a README payload Trainer cannot decode.",
            status_code=422,
        )
    encoded = str(payload.get("content") or "").strip()
    if not encoded:
        raise CaptureError("empty_content", "The repository README is empty.", status_code=422)
    try:
        text = base64.b64decode(encoded, validate=False).decode("utf-8", errors="replace").strip()
    except (binascii.Error, ValueError) as exc:
        raise CaptureError(
            "empty_content",
            "The repository README could not be decoded.",
            status_code=422,
        ) from exc
    if not text:
        raise CaptureError("empty_content", "The repository README is empty.", status_code=422)
    return text, str(payload.get("name") or "README.md")

def _fetch_github_readme_raw(owner: str, name: str) -> tuple[str, str] | None:
    """Read the default-branch README from the raw CDN when the API is limited.

    ``raw.githubusercontent.com`` serves the same committed file without the
    unauthenticated API's hourly quota. ``HEAD`` resolves to the repository's
    default branch, so one ref covers every normal repository. The filename
    probes keep the fallback honest for README variants.
    """
    for filename in ("README.md", "README", "README.mdx", "README.rst", "README.txt"):
        url = f"https://raw.githubusercontent.com/{owner}/{name}/HEAD/{filename}"
        try:
            response = _fetch(url, timeout_seconds=8)
        except CaptureError:
            continue
        text = response.body.decode("utf-8", errors="replace").strip()
        if text:
            return text, filename
    return None

def _fetch_github_docs_listing(owner: str, name: str) -> str:
    """Best-effort listing of the repository's ``docs/`` directory.

    The capture stays honest when the directory is missing or the API rate
    limits the request: the caller records a warning and the snapshot keeps the
    README alone.
    """

    api_url = GITHUB_CONTENTS_API.format(owner=owner, repo=name, path="docs")
    try:
        response = _fetch(api_url, headers={"Accept": "application/vnd.github+json"})
    except CaptureError:
        return ""
    try:
        payload = json.loads(response.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return ""
    if not isinstance(payload, list):
        return ""
    entries = sorted(
        (
            str(entry.get("path") or "").strip()
            for entry in payload
            if isinstance(entry, dict)
        ),
        key=str.lower,
    )
    visible = [entry for entry in entries if entry]
    if not visible:
        return ""
    lines = [
        f"- `{entry}`" for entry in visible[:_MAX_DOCS_LISTING_ENTRIES]
    ]
    if len(visible) > _MAX_DOCS_LISTING_ENTRIES:
        lines.append(f"- … {len(visible) - _MAX_DOCS_LISTING_ENTRIES} more entries")
    return "\n".join(lines)

def github_docs_section(url: str) -> tuple[str | None, str | None]:
    """Public supplement helper for dedup re-captures (T-0012).

    Returns ``(section_markdown, None)`` when the repository docs/ listing was
    read, or ``(None, warning)`` when it was not. Never raises for a
    non-GitHub URL — callers gate on kind themselves.
    """
    repo = parse_github_repo(url)
    if repo is None:
        return None, None
    listing = _fetch_github_docs_listing(repo[0], repo[1])
    if not listing:
        return None, (
            "The repository docs/ listing could not be read; the snapshot keeps the README only."
        )
    return "\n\n## Repository docs/ layout\n\n" + listing, None
