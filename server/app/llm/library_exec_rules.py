"""Forbidden-command rules and non-path literal filtering for ``library_exec``."""

from __future__ import annotations

import re
from pathlib import Path

_LIBRARY_EXEC_FORBIDDEN_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"(?:^|[;&|\n`$(]\s*|(?:xargs|env|command)\s+)(?:['\"]?/(?:bin|usr/bin)/)?['\"]?rm['\"]?(?:\s|$)",
            re.IGNORECASE,
        ),
        "Use library_write(action='soft_delete') instead of rm so deletions stay recoverable in .trash/.",
    ),
    (
        re.compile(r"\bunlink\b\s*(?:\(|[^\s])", re.IGNORECASE),
        "Use library_write(action='soft_delete') instead of unlink.",
    ),
    (
        re.compile(r"\brmdir\b\s*(?:\(|[^\s])", re.IGNORECASE),
        "Use library_write(action='soft_delete') instead of rmdir.",
    ),
    (
        re.compile(
            r"\bfind\b[^\n;|&]*\s-(?:delete|exec\s+(?:['\"]?/(?:bin|usr/bin)/)?['\"]?rm\b)",
            re.IGNORECASE,
        ),
        "Use library_write(action='soft_delete') instead of find -delete / -exec rm.",
    ),
    (
        re.compile(
            r"\b(?:os\.(?:remove|unlink|rmdir|removedirs)|shutil\.rmtree|Path\([^)]*\)\.unlink|fs\.(?:rmSync|unlinkSync|rmdirSync|rm\b))\s*\(",
            re.IGNORECASE,
        ),
        "Direct file deletion in inline scripts is forbidden; use library_write(action='soft_delete') so deletions stay recoverable in .trash/.",
    ),
    (
        re.compile(r"\b(?:git\s+clean\b|shred\b)", re.IGNORECASE),
        "Irreversible cleanup commands (git clean / shred) are forbidden in library_exec.",
    ),
    (
        re.compile(
            r"(?:^|[;&|\n`$(]\s*|(?:xargs|env|command)\s+)(?:['\"]?/(?:bin|usr/bin)/)?['\"]?ln['\"]?(?:\s|$)"
            r"|\b(?:os\.(?:symlink|link)|Path\([^)]*\)\.(?:symlink_to|hardlink_to))\s*\(",
            re.IGNORECASE,
        ),
        "Creating symlinks is forbidden in library_exec to prevent sandbox path escapes.",
    ),
    (
        re.compile(
            r"\.(?:trainer-)?trash(?:[/\\]|$|[\s'\"])|(?:^|[\s'\"=/\\(\[])trash/",
            re.IGNORECASE,
        ),
        "Recoverable deletions in trash storage are read-only inside library_exec; "
        "use library_write(action='restore').",
    ),
    (
        re.compile(
            r"\.trainer(?:/runtime|\\runtime|-runtime)(?:[/\\]|$|[\s'\"])",
            re.IGNORECASE,
        ),
        ".trainer/runtime is protected sidecar storage and cannot be accessed in library_exec.",
    ),
    (
        re.compile(
            r"(?:>|>>|\b(?:tee|truncate|mv|cp|rm|chmod|chown|touch|mkdir|rmdir|dd)\b[^\n;|&]*)(?:^|[\s'\"=/\\(\[])(?:\./)?Identity(?:[/\\]|$|[\s'\"])",
            re.IGNORECASE,
        ),
        "Identity/ is protected and non-writable inside library_exec.",
    ),
    (
        re.compile(r"\bsudo\b|\bsu\b|\bchown\b|\bmkfs\b|\bdd\s+if=", re.IGNORECASE),
        "Privileged or destructive system commands are forbidden in library_exec.",
    ),
    (
        re.compile(r"\|\s*(?:ba|z|da)?sh\b", re.IGNORECASE),
        "Piping remote or generated content directly into a shell is forbidden.",
    ),
    (
        re.compile(r"\bgit\s+push\b", re.IGNORECASE),
        "Remote git push is forbidden in library_exec.",
    ),
    (
        re.compile(r"(?:^|[\s'\"=:(])~(?:/|\s|$|['\"])"),
        "Home-directory (~) expansion is forbidden; use relative paths inside <LibraryRoot>.",
    ),
    (
        re.compile(r"\$(?:\{)?(?:HOME|USERPROFILE|OLDPWD|TMPDIR)(?:\})?\b", re.IGNORECASE),
        "Environment-variable directory escapes ($HOME / $OLDPWD / $TMPDIR) are forbidden in library_exec.",
    ),
    (
        re.compile(r"(?:^|[;&|\n]\s*)cd(?:\s*|\s+-)(?:$|[;&|\n])"),
        "Bare 'cd' / 'cd -' escapes <LibraryRoot>; stay inside relative paths under <LibraryRoot>.",
    ),
    (
        re.compile(r"(?:^|[\s=/(\[])\.\.(?:[/\\]|$|\s)"),
        "Parent directory traversal ('..') is forbidden; library_exec is strictly confined to <LibraryRoot>.",
    ),
    (
        re.compile(
            r"\bxargs\b|\beval\b|\bbase64\s+(?:-[dD]|--decode)\b|\b(?:b64decode|fromhex)\s*\(",
            re.IGNORECASE,
        ),
        "Dynamic command/path decoding (xargs / eval / base64 -d / b64decode) is forbidden in library_exec.",
    ),
    (
        re.compile(r"\bpython[0-9.]*\s+-[A-Za-z]*[SIE]", re.IGNORECASE),
        "Bypassing Python site sandbox flags (-S/-I/-E) or osascript is forbidden in library_exec.",
    ),
    (
        re.compile(
            r"(?:^|[;&|\n`$(]\s*|(?:env|command)\s+)(?:['\"]?/(?:bin|usr/bin|usr/local/bin|opt/homebrew/bin)/)?['\"]?(?:curl|wget|nc|ncat|netcat|ssh|scp|sftp|rsync|ftp|telnet)['\"]?(?:\s|$)",
            re.IGNORECASE,
        ),
        "Outbound network commands are forbidden in library_exec; use web_fetch instead.",
    ),
)

_ALLOWED_SYSTEM_EXEC_PREFIXES: tuple[str, ...] = (
    "/usr/bin/", "/usr/local/bin/", "/usr/sbin/", "/bin/", "/sbin/",
    "/opt/homebrew/bin/", "/opt/homebrew/opt/", "/opt/homebrew/Cellar/",
    "/Library/Developer/CommandLineTools/usr/bin/",
)

_PY_BYTE_OR_RAW_LITERAL_RE = re.compile(
    r"""(?<![A-Za-z0-9_])(?:rb|br|r|b)(?P<q>['"])(?P<body>(?:\\.|[^\\])*?)(?P=q)""",
    re.IGNORECASE,
)
_REAL_ROOT_NAMES = frozenset(
    {
        "bin", "sbin", "usr", "etc", "var", "tmp", "private", "dev", "opt",
        "home", "root", "users", "library", "system", "applications", "volumes",
        "proc", "sys", "mnt", "media", "run", "boot", "lib", "lib64", "srv",
    }
)


def is_non_path_byte_or_regex_literal(body: str) -> bool:
    """True for Python byte/raw regex tokens like ``rb'/Type\\s*/Outlines'`` that cannot be host paths."""
    if not body.startswith("/") or body.startswith("//"):
        return False
    if any(bad in body for bad in ("..", ".trainer", ".trash", "trash/")):
        return False
    first_seg = body[1:].split("/", 1)[0].split("\\", 1)[0]
    first_clean = re.sub(r"[^A-Za-z0-9._-].*$", "", first_seg)
    if not first_clean:
        return True
    if first_clean.casefold() in _REAL_ROOT_NAMES:
        return False
    return not Path(f"/{first_clean}").exists()


def strip_non_path_byte_or_regex_literals(text: str) -> str:
    return _PY_BYTE_OR_RAW_LITERAL_RE.sub(
        lambda m: "''" if is_non_path_byte_or_regex_literal(m.group("body")) else m.group(0),
        text,
    )
