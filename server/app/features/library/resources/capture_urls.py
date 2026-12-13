"""Capture URL canonicalization, tags and display-name helpers."""
from __future__ import annotations

from hashlib import sha256
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

_MAX_TITLE_CHARS = 200

_MAX_TAG_CHARS = 240

_MAX_SELECTION_IN_SNAPSHOT = 2000

_TRACKING_PARAM_PREFIXES = ("utm_",)

_TRACKING_PARAM_NAMES = frozenset(
    {
        "fbclid",
        "gclid",
        "igshid",
        "mc_cid",
        "mc_eid",
        "msclkid",
        "yclid",
    }
)

def normalize_capture_url(value: str) -> str:
    """Normalize a URL into the stable identity used for capture dedup.

    Drops the fragment, tracking query parameters (``utm_*`` and the common
    click ids), redundant default ports and trailing slashes, lowercases the
    scheme/host, and sorts the remaining query parameters so parameter order
    cannot create a second library entry.
    """

    raw = str(value or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return raw
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower().rstrip(".")
    if not scheme or not host:
        return raw
    try:
        port = parsed.port
    except ValueError:
        port = None
    default_port = 443 if scheme == "https" else 80 if scheme == "http" else None
    netloc = host if port in (None, default_port) else f"{host}:{port}"
    if parsed.username is not None or parsed.password is not None:
        # Keep userinfo out of the normalized identity entirely.
        netloc = host if port in (None, default_port) else f"{host}:{port}"
    kept_params = [
        (key, item)
        for key, item in parse_qsl(parsed.query, keep_blank_values=True)
        if not _is_tracking_param(key)
    ]
    kept_params.sort()
    query = urlencode(kept_params)
    path = parsed.path or ""
    if path != "/" and path.endswith("/"):
        path = path.rstrip("/")
    if path == "/":
        path = ""
    return urlunsplit((scheme, netloc, path, query, ""))

def capture_url_key(url: str) -> str:
    """The stable tag value that marks a URL as captured in a library."""

    normalized = normalize_capture_url(url)
    if not normalized:
        return ""
    return f"capture-key:{sha256(normalized.encode('utf-8')).hexdigest()[:24]}"

def capture_location_tag(url: str) -> str:
    """Retain the source fragment for links and excerpts independently of URL dedup."""
    fragment = unquote(url.partition("#")[2])
    return f"capture-location:{sha256(fragment.encode('utf-8')).hexdigest()[:24]}" if fragment else ""

def capture_url_from_tags(tags: list[str] | tuple[str, ...]) -> str:
    """Best-effort original URL recorded by an earlier capture (display only)."""

    prefix = "captured-from:"
    for tag in tags:
        text = str(tag or "")
        if text.startswith(prefix):
            return text[len(prefix) :]
    return ""

def _is_tracking_param(key: str) -> bool:
    lowered = str(key or "").strip().lower()
    if not lowered:
        return False
    if lowered in _TRACKING_PARAM_NAMES:
        return True
    return any(lowered.startswith(prefix) for prefix in _TRACKING_PARAM_PREFIXES)

def capture_intent_tag(mode: str, selection: str | None = None) -> str:
    if mode == "link":
        return "capture-intent:link"
    if mode == "selection":
        digest = sha256(_clean_selection(selection).encode("utf-8")).hexdigest()[:24]
        return f"capture-intent:selection:{digest}"
    return ""

def _clean_selection(value: str | None) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) <= _MAX_SELECTION_IN_SNAPSHOT:
        return text
    return text[: _MAX_SELECTION_IN_SNAPSHOT - 1].rstrip() + "…"

def _clean_title(value: str | None) -> str:
    text = " ".join(str(value or "").split())
    if len(text) <= _MAX_TITLE_CHARS:
        return text
    return text[: _MAX_TITLE_CHARS - 1].rstrip() + "…"

def _url_display_name(url: str) -> str:
    parsed = urlsplit(url)
    last_segment = parsed.path.rstrip("/").rsplit("/", 1)[-1].strip()
    return (last_segment or parsed.hostname or "Captured source")[:_MAX_TITLE_CHARS]

def _slug(value: str) -> str:
    slug = "".join(character if character.isalnum() else "-" for character in value.lower()).strip("-")
    return slug or "capture"
