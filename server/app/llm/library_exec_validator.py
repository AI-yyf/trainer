"""Bounded static command validator for ``library_exec``.

The OS kernel sandbox (macOS Seatbelt / Linux ``bwrap``) is the sole security
boundary. This module catches accidental irreversible operations and obvious
escapes while avoiding false positives on legitimate sandbox commands such as
Python PDF byte regexes, ``which osascript`` probes, the sandbox's own
``cwd``, relative ``chmod +x``, and ``TMPDIR=$PWD/...`` subdirectories.
"""

from __future__ import annotations

import logging
import re
import shlex
import sys
from pathlib import Path, PureWindowsPath

from .library_exec_rules import (
    _ALLOWED_SYSTEM_EXEC_PREFIXES as _ALLOWED_SYSTEM_EXEC_PREFIXES,
)
from .library_exec_rules import (
    _LIBRARY_EXEC_FORBIDDEN_PATTERNS as _LIBRARY_EXEC_FORBIDDEN_PATTERNS,
)
from .library_exec_rules import strip_non_path_byte_or_regex_literals

logger = logging.getLogger("trainer.llm.tool_primitives")

_WIN_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:(?:\\\\|[/\\])")
_UNC_PREFIX_RE = re.compile(r"^(?:\\\\|//)[^/\\]+[/\\][^/\\]+")
_SHELL_SEGMENT_SPLIT_RE = re.compile(r"[;\n]|&&|\|\||\|")
_LOOKUP_ONLY_PREFIX_RE = re.compile(
    r"^\s*(?:which|command\s+-[vV]|type(?:\s+-[a-zA-Z]+)*|hash)\s+",
)
_SAFE_TMPDIR_ASSIGN_RE = re.compile(
    r"(?:^|[;&|\n]\s*)(?:export\s+)?TMPDIR=(?P<q>['\"]?)(?P<val>[^'\"\s;|&]+)(?P=q)",
)
_SAFE_CHMOD_SYMBOLIC_RE = re.compile(r"^[ugoa]*[+-=][rwxX]+(?:,[ugoa]*[+-=][rwxX]+)*$")
_SAFE_CHMOD_OCTAL_RE = re.compile(r"^0?[0-7]{3}$")


def _normalize_candidate_path(raw_token: str) -> str:
    token = raw_token.strip().strip("'\"")
    if not token:
        return ""
    if token.startswith("\\\\"):
        rest = re.sub(r"\\+", r"\\", token.lstrip("\\"))
        return f"\\\\{rest}" if rest else ""
    if _WIN_DRIVE_PREFIX_RE.match(token):
        return re.sub(r"\\+", r"\\", token)
    return token


def _is_windows_absolute_path(token: str) -> bool:
    return bool(_WIN_DRIVE_PREFIX_RE.match(token) or _UNC_PREFIX_RE.match(token))


def _is_candidate_absolute_path(token: str) -> bool:
    if token.startswith("/") and not token.startswith("//") and len(token) > 1:
        return True
    return _is_windows_absolute_path(token)


def _extract_candidate_absolute_paths(cleaned: str) -> tuple[list[str], str | None]:
    sanitized = strip_non_path_byte_or_regex_literals(cleaned)
    try:
        lexed_tokens = shlex.split(sanitized, posix=True)
    except ValueError:
        return [], "Malformed shell quoting in library_exec command."

    candidates: list[str] = []

    def _add(raw_token: str) -> None:
        token = _normalize_candidate_path(raw_token)
        if _is_candidate_absolute_path(token) and token not in candidates:
            candidates.append(token)

    def _scan_text(text: str, *, include_embedded_posix: bool = False) -> None:
        if include_embedded_posix:
            for embedded in re.findall(
                r"(?:^|[\s'\"=(,\[])(/(?!/)[A-Za-z0-9._+@~-]+(?:/[A-Za-z0-9._+@~ -]*)*)",
                text,
            ):
                _add(embedded)
        for quoted in re.findall(r"['\"](/(?!/)[^'\"\n;|&<>()]+)['\"]", text):
            _add(quoted)
        for unquoted in re.findall(r"(?:^|[\s=(,\[])(/(?!/)[^\s'\"|;&<>()]+)", text):
            _add(unquoted)
        for win_quoted in re.findall(
            r"['\"]([A-Za-z]:(?:\\\\|[/\\])[^'\"\n;|&<>()]*)['\"]", text
        ):
            _add(win_quoted)
        for win_unquoted in re.findall(
            r"(?:^|[\s=(,\[])([A-Za-z]:(?:\\\\|[/\\])[^\s'\"|;&<>()]*)", text
        ):
            _add(win_unquoted)
        for unc_quoted in re.findall(
            r"['\"]((?:\\\\\\\\|\\\\|//)[^/\\\s'\"\n;|&<>()]+(?:\\\\|[/\\])[^'\"\n;|&<>()]*)['\"]",
            text,
        ):
            _add(unc_quoted)
        for unc_unquoted in re.findall(
            r"(?:^|[\s=(,\[])((?:\\\\\\\\|\\\\|//)[^/\\\s'\"\n;|&<>()]+(?:\\\\|[/\\])[^\s'\"|;&<>()]*)",
            text,
        ):
            _add(unc_unquoted)

    for token in lexed_tokens:
        _add(token)
        if "=" in token:
            _, rhs = token.split("=", 1)
            _add(rhs)
        _scan_text(token, include_embedded_posix=True)

    _scan_text(sanitized, include_embedded_posix=False)
    return candidates, None


def resolve_library_read_target_with_label(
    root: Path,
    relative: str,
    validate_fn: object,
) -> tuple[str, Path | None, str | None, str | None]:
    """Resolve a library read path, stripping an echoed 'Trainer Library/' prefix if needed."""
    from .library_exec_process import validate_library_target_path

    _ = validate_fn
    target, err_code, err_detail = validate_library_target_path(root, relative, mode="read")
    if err_code is None and target is not None and not target.exists():
        if relative.lower().startswith("trainer library/"):
            stripped = relative[len("Trainer Library/") :].lstrip("/")
            if stripped:
                alt_target, alt_err, _ = validate_library_target_path(root, stripped, mode="read")
                if alt_err is None and alt_target is not None and alt_target.exists():
                    return stripped, alt_target, None, None
    return relative, target, err_code, err_detail


def _is_within_root(root: Path, candidate: Path) -> bool:
    try:
        candidate.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _replace_own_library_root_mentions(
    cleaned: str,
    *,
    library_root: Path,
    resolved_library_root: Path,
) -> str:
    result = cleaned
    for root_variant in {str(resolved_library_root), str(library_root)}:
        if not root_variant or root_variant == "/":
            continue
        escaped = re.escape(root_variant)
        result = re.sub(
            rf"{escaped}(?=(?:/|\s|$|['\";&|()]))",
            "<LIBRARY_ROOT>",
            result,
        )
    return result


def _contains_forbidden_osascript(cleaned: str) -> bool:
    if "osascript" not in cleaned.casefold():
        return False
    for segment in _SHELL_SEGMENT_SPLIT_RE.split(cleaned):
        if "osascript" not in segment.casefold():
            continue
        if "$(" in segment or "`" in segment:
            return True
        if _LOOKUP_ONLY_PREFIX_RE.match(segment):
            try:
                tokens = shlex.split(segment, posix=True)
            except ValueError:
                return True
            if tokens and tokens[0] in {"which", "type", "hash"}:
                if all("/" not in tok or tok.startswith("-") for tok in tokens[1:]):
                    continue
            elif len(tokens) >= 3 and tokens[0] == "command" and tokens[1] in {"-v", "-V"}:
                if all("/" not in tok or tok.startswith("-") for tok in tokens[2:]):
                    continue
        return True
    return False


def _is_safe_scoped_tmpdir_value(value: str, library_root: Path, resolved_library_root: Path) -> bool:
    raw = value.strip()
    if not raw or ".." in raw or any(tok in raw.casefold() for tok in (".trainer/runtime", ".trash", "trash/", "identity")):
        return False
    if raw.startswith(("$PWD/", "${PWD}/", "./")):
        return True
    if raw in {"$PWD", "${PWD}", "."}:
        return True
    for root_variant in (str(resolved_library_root), str(library_root)):
        if root_variant and (raw == root_variant or raw.startswith(f"{root_variant}/")):
            return True
    return not raw.startswith(("/", "$", "~"))


def _mask_safe_scoped_tmpdir(
    text: str,
    *,
    library_root: Path,
    resolved_library_root: Path,
) -> str:
    matches = list(_SAFE_TMPDIR_ASSIGN_RE.finditer(text))
    if not matches:
        return text
    if not all(
        _is_safe_scoped_tmpdir_value(m.group("val"), library_root, resolved_library_root)
        for m in matches
    ):
        return text
    first_assign_start = matches[0].start()
    all_refs = list(re.finditer(r"\$(?:\{)?TMPDIR(?:\})?\b", text, re.IGNORECASE))
    if any(ref.start() < first_assign_start for ref in all_refs):
        return text
    return re.sub(r"\$(?:\{)?TMPDIR(?:\})?\b", "$SCOPED_TMP", text, flags=re.IGNORECASE)


def _validate_chmod_commands(cleaned: str) -> str | None:
    if not re.search(r"\bchmod\b", cleaned, re.IGNORECASE):
        return None
    for segment in _SHELL_SEGMENT_SPLIT_RE.split(cleaned):
        if not re.search(r"\bchmod\b", segment, re.IGNORECASE):
            continue
        try:
            tokens = shlex.split(segment, posix=True)
        except ValueError:
            return "Malformed chmod command in library_exec."
        if not tokens:
            continue
        idx = 0
        while idx < len(tokens) and tokens[idx] in {"env", "command"}:
            idx += 1
        if idx >= len(tokens) or Path(tokens[idx]).name.casefold() != "chmod":
            return "Inline or indirect chmod is forbidden in library_exec."
        args = tokens[idx + 1 :]
        mode: str | None = None
        targets: list[str] = []
        for arg in args:
            if arg.startswith("-"):
                if arg in {"-v", "--verbose", "-f", "--silent", "-c", "--changes"}:
                    continue
                if _SAFE_CHMOD_SYMBOLIC_RE.match(arg) and mode is None:
                    mode = arg
                    continue
                return "Recursive or privileged chmod flags are forbidden in library_exec."
            if mode is None:
                mode = arg
            else:
                targets.append(arg)
        if mode is None or not targets:
            return "chmod requires a safe mode and relative target path inside <LibraryRoot>."
        if not (_SAFE_CHMOD_SYMBOLIC_RE.match(mode) or _SAFE_CHMOD_OCTAL_RE.match(mode)):
            return f"Unsafe chmod mode {mode!r} is forbidden in library_exec."
        for target in targets:
            if target.startswith(("/", "~", "$")) or ".." in Path(target).parts:
                return "chmod targets must be relative paths inside <LibraryRoot>."
            if any(tok in target.casefold() for tok in (".trash", "trash/", "identity", ".trainer")):
                return "chmod cannot modify protected library paths."
    return None


def _validate_library_exec_command(
    command: str,
    *,
    library_root: Path,
    project_root: Path | None,
) -> str | None:
    cleaned = command.strip()
    if not cleaned:
        return "library_exec requires a non-empty command."
    resolved_library_root = library_root.resolve()
    resolved_project_root = project_root.resolve() if project_root is not None else None
    runtime_masked = _replace_own_library_root_mentions(
        cleaned,
        library_root=library_root,
        resolved_library_root=resolved_library_root,
    )
    pattern_text = _mask_safe_scoped_tmpdir(
        runtime_masked,
        library_root=library_root,
        resolved_library_root=resolved_library_root,
    )
    for pattern, reason in _LIBRARY_EXEC_FORBIDDEN_PATTERNS:
        if pattern.search(pattern_text):
            return reason
    if _contains_forbidden_osascript(cleaned):
        return "Bypassing Python site sandbox flags (-S/-I/-E) or osascript is forbidden in library_exec."
    chmod_err = _validate_chmod_commands(pattern_text)
    if chmod_err is not None:
        return chmod_err
    if resolved_project_root is not None and resolved_project_root != resolved_library_root:
        project_str = str(resolved_project_root)
        raw_project_str = str(project_root)
        lowered_cmd = cleaned.casefold()
        if (
            (project_str and project_str.casefold() in lowered_cmd)
            or (raw_project_str and raw_project_str.casefold() in lowered_cmd)
        ):
            return "library_exec cannot access <ProjectRoot>; use project_read for read-only codebase inspection."
    candidates, lex_error = _extract_candidate_absolute_paths(cleaned)
    if lex_error is not None:
        return lex_error
    for token in candidates:
        if token == "/dev/null":
            continue
        if _is_windows_absolute_path(token):
            if ".." in PureWindowsPath(token).parts:
                return f"Path traversal in {token!r} escapes <LibraryRoot>."
            if sys.platform != "win32":
                return f"Absolute path {token!r} escapes <LibraryRoot>."
            if _UNC_PREFIX_RE.match(token) and not _UNC_PREFIX_RE.match(
                str(resolved_library_root)
            ):
                return f"Absolute path {token!r} escapes <LibraryRoot>."
        else:
            if ".." in Path(token).parts:
                return f"Path traversal in {token!r} escapes <LibraryRoot>."
            if token.startswith(_ALLOWED_SYSTEM_EXEC_PREFIXES):
                continue
        try:
            candidate = Path(token).resolve()
        except Exception as exc:
            logger.debug("Suppressed exception in library_exec_validator: %s", exc)
            return f"Invalid absolute path {token!r} in library_exec."
        if (
            resolved_project_root is not None
            and resolved_project_root != resolved_library_root
            and _is_within_root(resolved_project_root, candidate)
            and not _is_within_root(resolved_library_root, candidate)
        ):
            return "library_exec cannot access <ProjectRoot>; use project_read for read-only codebase inspection."
        if not _is_within_root(resolved_library_root, candidate):
            return f"Absolute path {token!r} escapes <LibraryRoot>."
    return None
