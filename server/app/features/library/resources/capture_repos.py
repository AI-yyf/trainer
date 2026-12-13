"""Source-repository URL parsing and the GitHub/GitLab endpoint vocabulary."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

GITHUB_README_API = "https://api.github.com/repos/{owner}/{repo}/readme"

GITHUB_CONTENTS_API = "https://api.github.com/repos/{owner}/{repo}/contents/{path}"

_GITHUB_REPO_SEGMENT = re.compile(r"^[A-Za-z0-9._-]+$")

_GITHUB_REPO_HOSTS = frozenset({"github.com", "www.github.com"})

_SOURCE_REPO_HOSTS = {
    "github.com": "github_repo",
    "www.github.com": "github_repo",
    "gitee.com": "gitee_repo",
    "www.gitee.com": "gitee_repo",
    "gitlab.com": "gitlab_repo",
    "www.gitlab.com": "gitlab_repo",
}

_GITLAB_RESERVED_PREFIXES = frozenset(
    {
        "admin",
        "dashboard",
        "explore",
        "groups",
        "help",
        "profile",
        "projects",
        "search",
        "users",
    }
)

_MAX_DOCS_LISTING_ENTRIES = 80

def parse_github_repo(url: str) -> tuple[str, str, str] | None:
    """Parse a GitHub repository URL into ``(owner, repo, canonical_url)``.

    Returns None when the URL is not a GitHub repository address. The canonical
    URL is the identity used for capturing, deduplication and downloads.
    """
    parsed = parse_source_repo(url)
    if parsed is None or parsed[0] != "github_repo":
        return None
    _, owner, repo, canonical_url = parsed
    return owner, repo, canonical_url

def parse_source_repo(url: str) -> tuple[str, str, str, str] | None:
    """Parse a repository URL into ``(kind, owner, repo, canonical_url)``.

    GitHub, Gitee and GitLab all use the ``owner/repo`` shape, so one lane
    covers every forge the learner asks for. ``kind`` is the capture kind the
    rest of the library uses (``github_repo`` / ``gitee_repo`` /
    ``gitlab_repo``); the canonical URL is the identity used for capturing,
    deduplication and downloads.
    """
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    kind = _SOURCE_REPO_HOSTS.get(host)
    if kind is None:
        return None
    segments = [segment for segment in parsed.path.split("/") if segment]
    if len(segments) < 2:
        return None
    if kind == "gitlab_repo":
        if "-" in segments:
            segments = segments[: segments.index("-")]
        if len(segments) < 2 or segments[0].lower() in _GITLAB_RESERVED_PREFIXES:
            return None
        repo = segments[-1]
        if repo.endswith(".git"):
            repo = repo[: -len(".git")]
        owner_segments = segments[:-1]
        if not repo or any(
            seg in {".", ".."} or not _GITHUB_REPO_SEGMENT.match(seg)
            for seg in (*owner_segments, repo)
        ):
            return None
        owner = "/".join(owner_segments)
        return kind, owner, repo, f"https://{host}/{owner}/{repo}"
    owner, repo = segments[0], segments[1]
    if repo.endswith(".git"):
        repo = repo[: -len(".git")]
    if (
        owner in {".", ".."}
        or repo in {".", ".."}
        or not _GITHUB_REPO_SEGMENT.match(owner)
        or not _GITHUB_REPO_SEGMENT.match(repo)
    ):
        return None
    return kind, owner, repo, f"https://{host}/{owner}/{repo}"
