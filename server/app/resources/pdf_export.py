from __future__ import annotations

import asyncio
import html
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import quote

from .pdf_worker import (
    DEFAULT_MAX_EXPORT_PAGES,
    DEFAULT_MAX_EXPORT_SECONDS,
    PdfWorkerError,
    call_pdf_worker,
)

_FENCE_RE = re.compile(r"^\s*(?P<ticks>`{3,}|~{3,})(?P<lang>[A-Za-z0-9_+#.-]*)\s*$")
_HEADING_RE = re.compile(r"^\s*(#{1,6})\s+(.+?)\s*$")
_LIST_ITEM_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?:(?P<ul_mark>[-*+])|(?P<ol_mark>\d+[.)]))\s+(?P<body>.+)$"
)
_TASK_BOX_RE = re.compile(r"^\[(?P<state>[ xX])\]\s+(?P<rest>.*)$")
_QUOTE_RE = re.compile(r"^\s*>\s?(.*)$")
_CALLOUT_RE = re.compile(r"^\[!(?P<kind>NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?P<title>.*)$", re.IGNORECASE)
_TABLE_SEP_RE = re.compile(r"^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$")
_DATA_IMAGE_RE = re.compile(
    r"^data:image/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$",
    re.IGNORECASE,
)

_LATEX_SYMBOLS: dict[str, str] = {
    r"\alpha": "α",
    r"\beta": "β",
    r"\gamma": "γ",
    r"\delta": "δ",
    r"\epsilon": "ϵ",
    r"\varepsilon": "ε",
    r"\zeta": "ζ",
    r"\eta": "η",
    r"\theta": "θ",
    r"\vartheta": "ϑ",
    r"\iota": "ι",
    r"\kappa": "κ",
    r"\lambda": "λ",
    r"\mu": "μ",
    r"\nu": "ν",
    r"\xi": "ξ",
    r"\pi": "π",
    r"\rho": "ρ",
    r"\sigma": "σ",
    r"\tau": "τ",
    r"\upsilon": "υ",
    r"\phi": "ϕ",
    r"\varphi": "φ",
    r"\chi": "χ",
    r"\psi": "ψ",
    r"\omega": "ω",
    r"\Gamma": "Γ",
    r"\Delta": "Δ",
    r"\Theta": "Θ",
    r"\Lambda": "Λ",
    r"\Xi": "Ξ",
    r"\Pi": "Π",
    r"\Sigma": "Σ",
    r"\Upsilon": "Υ",
    r"\Phi": "Φ",
    r"\Psi": "Ψ",
    r"\Omega": "Ω",
    r"\infty": "∞",
    r"\partial": "∂",
    r"\nabla": "∇",
    r"\sum": "∑",
    r"\prod": "∏",
    r"\int": "∫",
    r"\oint": "∮",
    r"\leq": "≤",
    r"\le": "≤",
    r"\geq": "≥",
    r"\ge": "≥",
    r"\neq": "≠",
    r"\ne": "≠",
    r"\approx": "≈",
    r"\equiv": "≡",
    r"\sim": "∼",
    r"\propto": "∝",
    r"\pm": "±",
    r"\mp": "∓",
    r"\times": "×",
    r"\cdot": "·",
    r"\div": "÷",
    r"\in": "∈",
    r"\notin": "∉",
    r"\subset": "⊂",
    r"\subseteq": "⊆",
    r"\supset": "⊃",
    r"\supseteq": "⊇",
    r"\cup": "∪",
    r"\cap": "∩",
    r"\emptyset": "∅",
    r"\varnothing": "∅",
    r"\forall": "∀",
    r"\exists": "∃",
    r"\neg": "¬",
    r"\land": "∧",
    r"\lor": "∨",
    r"\oplus": "⊕",
    r"\otimes": "⊗",
    r"\perp": "⊥",
    r"\parallel": "∥",
    r"\Rightarrow": "⇒",
    r"\implies": "⇒",
    r"\Leftarrow": "⇐",
    r"\Leftrightarrow": "⇔",
    r"\iff": "⇔",
    r"\rightarrow": "→",
    r"\to": "→",
    r"\leftarrow": "←",
    r"\leftrightarrow": "↔",
    r"\mapsto": "↦",
    r"\ldots": "…",
    r"\cdots": "⋯",
    r"\dots": "…",
    r"\quad": "  ",
    r"\qquad": "    ",
    r"\,": " ",
    r"\;": " ",
    r"\:": " ",
    r"\!": "",
}

_CALLOUT_TITLES: dict[str, tuple[str, str]] = {
    "note": ("Note", "callout-note"),
    "tip": ("Tip", "callout-tip"),
    "important": ("Important", "callout-important"),
    "warning": ("Warning", "callout-warning"),
    "caution": ("Caution", "callout-warning"),
}


def _humanize_latex_math_to_html(expr: str) -> str:
    """Convert LaTeX math expressions into clean, readable HTML without raw backslashes."""
    s = expr.strip()
    if not s:
        return ""
    # Strip sizing macros and environments
    s = re.sub(r"\\(?:left|right|big|Big|bigg|Bigg|[Bb]igl|[Bb]igr)\s*([()\[\]|.{}\\/]?)", r"\1", s)
    s = re.sub(r"\\begin\{[A-Za-z*]+\}", "", s)
    s = re.sub(r"\\end\{[A-Za-z*]+\}", "", s)
    s = s.replace(r"\{", "(").replace(r"\}", ")")
    s = s.replace("\\\\", "; ")

    # Iteratively unwrap text/style wrappers and fractions/roots (supports nested braces)
    for _ in range(6):
        prev = s
        s = re.sub(
            r"\\(?:text|textbf|textit|textrm|mathbf|mathrm|mathcal|mathbb|mathsf|mathtt|operatorname)\{([^{}]*)\}",
            r"\1",
            s,
        )
        s = re.sub(
            r"\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}",
            lambda m: f"({m.group(1).strip()}) / ({m.group(2).strip()})",
            s,
        )
        s = re.sub(
            r"\\sqrt\[([^{}\]]+)\]\s*\{([^{}]*)\}",
            lambda m: f"{m.group(1).strip()}√({m.group(2).strip()})",
            s,
        )
        s = re.sub(
            r"\\sqrt\s*\{([^{}]*)\}",
            lambda m: f"√({m.group(1).strip()})",
            s,
        )
        s = re.sub(r"\\hat\s*\{([^{}]*)\}", lambda m: f"{m.group(1).strip()}\u0302", s)
        s = re.sub(r"\\bar\s*\{([^{}]*)\}", lambda m: f"{m.group(1).strip()}\u0304", s)
        s = re.sub(r"\\tilde\s*\{([^{}]*)\}", lambda m: f"{m.group(1).strip()}\u0303", s)
        s = re.sub(r"\\vec\s*\{([^{}]*)\}", lambda m: f"{m.group(1).strip()}\u20d7", s)
        if s == prev:
            break

    # Replace longer LaTeX symbol commands first so \subseteq wins over \subset
    for cmd in sorted(_LATEX_SYMBOLS, key=len, reverse=True):
        repl = _LATEX_SYMBOLS[cmd]
        s = re.sub(re.escape(cmd) + r"(?![A-Za-z])", lambda _m, r=repl: r, s)

    # Fallback: strip remaining unknown \command prefixes cleanly while keeping function names
    s = re.sub(r"\\([A-Za-z]+)", r"\1", s)

    # Stash superscripts and subscripts before HTML escaping
    sub_sup_tokens: list[str] = []

    def _stash_sup(match: re.Match[str]) -> str:
        idx = len(sub_sup_tokens)
        body = (match.group(1) if match.group(1) is not None else match.group(2)).strip()
        sub_sup_tokens.append(f"<sup>{html.escape(body)}</sup>")
        return f"\x01MSUP{idx}\x01"

    def _stash_sub(match: re.Match[str]) -> str:
        idx = len(sub_sup_tokens)
        body = (match.group(1) if match.group(1) is not None else match.group(2)).strip()
        sub_sup_tokens.append(f"<sub>{html.escape(body)}</sub>")
        return f"\x01MSUB{idx}\x01"

    s = re.sub(r"\^(?:\{([^{}]+)\}|([A-Za-z0-9+\-]))", _stash_sup, s)
    s = re.sub(r"_(?:\{([^{}]+)\}|([A-Za-z0-9+\-]))", _stash_sub, s)
    s = s.replace("{", "").replace("}", "")
    escaped = html.escape(" ".join(s.split()), quote=False)
    for idx, tok_html in enumerate(sub_sup_tokens):
        escaped = escaped.replace(f"\x01MSUP{idx}\x01", tok_html)
        escaped = escaped.replace(f"\x01MSUB{idx}\x01", tok_html)
    return escaped


def _render_image_token(alt: str, src: str) -> str:
    clean_alt = html.escape(alt.strip() or "Image")
    trimmed_src = src.strip()
    if _DATA_IMAGE_RE.match(trimmed_src):
        compact_src = re.sub(r"\s+", "", trimmed_src)
        return (
            f'<div class="img-block"><img src="{html.escape(compact_src, quote=True)}" />'
            + (f'<div class="img-caption">{clean_alt}</div>' if alt.strip() else "")
            + "</div>"
        )
    if trimmed_src.startswith(("http://", "https://")):
        safe_href = html.escape(trimmed_src, quote=True)
        return f'<span class="img-link">[Image: <a href="{safe_href}">{clean_alt}</a>]</span>'
    return f'<span class="img-link">[Image: {clean_alt}]</span>'


def _format_emphasis_html(text: str) -> str:
    escaped = html.escape(text, quote=False)
    escaped = re.sub(r"\*\*\*([^*]+)\*\*\*", r"<strong><em>\1</em></strong>", escaped)
    escaped = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<em>\1</em>", escaped)
    escaped = re.sub(r"~~([^~\n]+)~~", r"<del>\1</del>", escaped)
    return escaped


def _format_inline_html(text: str) -> str:
    """Convert inline Markdown spans (code, math, images, links, bold, italic, del) into escaped HTML."""
    tokens: list[str] = []

    def _stash(html_fragment: str) -> str:
        idx = len(tokens)
        tokens.append(html_fragment)
        return f"\x00TOK{idx}\x00"

    protected = re.sub(
        r"`([^`\n]+)`",
        lambda m: _stash(f"<code>{html.escape(m.group(1))}</code>"),
        text,
    )
    protected = re.sub(
        r"!\[([^\]]*)\]\(([^)\n]+)\)",
        lambda m: _stash(_render_image_token(m.group(1), m.group(2))),
        protected,
    )
    protected = re.sub(
        r"\$\$([^$\n]+)\$\$",
        lambda m: _stash(f'<span class="math-inline">{_humanize_latex_math_to_html(m.group(1))}</span>'),
        protected,
    )
    protected = re.sub(
        r"\\\((.+?)\\\)",
        lambda m: _stash(f'<span class="math-inline">{_humanize_latex_math_to_html(m.group(1))}</span>'),
        protected,
    )
    protected = re.sub(
        r"(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)",
        lambda m: _stash(f'<span class="math-inline">{_humanize_latex_math_to_html(m.group(1))}</span>'),
        protected,
    )
    protected = re.sub(
        r"\[([^\]]+)\]\((https?://[^)\s]+)\)",
        lambda m: _stash(
            f'<a href="{html.escape(m.group(2), quote=True)}">{_format_emphasis_html(m.group(1))}</a>'
        ),
        protected,
    )
    protected = re.sub(
        r"<br\s*/?>",
        lambda _m: _stash("<br/>"),
        protected,
        flags=re.IGNORECASE,
    )

    escaped = _format_emphasis_html(protected)
    for idx in range(len(tokens) - 1, -1, -1):
        escaped = escaped.replace(f"\x00TOK{idx}\x00", tokens[idx])
    return escaped


class ExportRenderError(ValueError):
    """Typed HTTP-mapped validation error for Markdown/PDF export rendering."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


@dataclass(frozen=True, slots=True)
class ExportRenderRequest:
    """Validated Markdown/PDF render parameters shared across host and browser export routes."""

    fmt: str
    title: str
    markdown: str
    disposition: str


def safe_unicode_filename_stem(
    raw_name: str,
    *,
    fallback: str = "trainer-notes",
    max_len: int = 100,
    strip_doc_extensions: bool = True,
) -> str:
    """Sanitize a user-provided title/filename stem while preserving all Unicode scripts."""
    normalized = unicodedata.normalize("NFC", str(raw_name or "").strip())
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', "-", normalized)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-_")
    if strip_doc_extensions and cleaned.lower().endswith((".pdf", ".md", ".markdown")):
        cleaned = cleaned.rsplit(".", 1)[0].strip(" .-_")
    cleaned = cleaned[:max_len].strip(" .-_")
    return cleaned or fallback


def build_export_content_disposition(raw_filename: str, fmt: str) -> str:
    """Build an RFC 5987 Content-Disposition header preserving Unicode filenames across locales."""
    ext = ".pdf" if fmt == "pdf" else ".md"
    safe_stem = safe_unicode_filename_stem(raw_filename, fallback="trainer-notes", max_len=100)
    ascii_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", safe_stem).strip(".-_")[:80] or "trainer-notes"
    return (
        f'attachment; filename="{ascii_stem}{ext}"; '
        f"filename*=UTF-8''{quote(f'{safe_stem}{ext}', safe='')}"
    )


def parse_export_render_payload(body: object) -> ExportRenderRequest:
    """Validate a JSON export payload identically for VS Code host and Chrome Side Panel routes."""
    if not isinstance(body, dict):
        raise ExportRenderError(422, "invalid_json", "Request body must be a JSON object.")
    raw_markdown = body.get("markdown")
    if not isinstance(raw_markdown, str) or not raw_markdown.strip():
        raise ExportRenderError(422, "markdown_required", "Non-empty markdown content is required.")
    if len(raw_markdown) > 500_000:
        raise ExportRenderError(
            413,
            "markdown_too_large",
            "Markdown content exceeds the 500,000 character limit.",
        )
    raw_format = str(body.get("format") or "pdf").strip().lower()
    if raw_format in {"md", "markdown"}:
        fmt = "markdown"
    elif raw_format == "pdf":
        fmt = "pdf"
    else:
        raise ExportRenderError(422, "unsupported_format", f"Unsupported export format: {raw_format}")
    clean_title = " ".join(str(body.get("title") or "").split()).strip()[:200]
    raw_filename = str(body.get("filename") or clean_title or "trainer-notes").strip()
    disposition = build_export_content_disposition(raw_filename, fmt)
    return ExportRenderRequest(
        fmt=fmt,
        title=clean_title,
        markdown=raw_markdown,
        disposition=disposition,
    )


def render_export_bytes(req: ExportRenderRequest) -> tuple[bytes, str]:
    """Render a validated ExportRenderRequest synchronously to ``(content_bytes, media_type)``."""
    if req.fmt == "markdown":
        return req.markdown.encode("utf-8"), "text/markdown; charset=utf-8"
    return render_markdown_pdf_bytes(req.title, req.markdown), "application/pdf"


async def render_export_bytes_async(req: ExportRenderRequest) -> tuple[bytes, str]:
    """Render a validated ExportRenderRequest off the asyncio event loop for PDF output."""
    if req.fmt == "markdown":
        return req.markdown.encode("utf-8"), "text/markdown; charset=utf-8"
    pdf_bytes = await asyncio.to_thread(render_markdown_pdf_bytes, req.title, req.markdown)
    return pdf_bytes, "application/pdf"


_CELL_PROTECTED_SPAN_RE = re.compile(
    r"`[^`\n]+`"
    r"|\[[^\]]+\]\(https?://[^)\s]+\)"
    r"|\$\$[^$\n]+\$\$"
    r"|\\\(.+?\\\)"
    r"|(?<![\\$\w])\$(?!\s)[^$\n]+?(?<!\s)\$(?!\d)"
    r"|\*\*[^*\n]+\*\*"
)


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|") and not stripped.endswith(r"\|"):
        stripped = stripped[:-1]
    cells: list[str] = []
    buf: list[str] = []
    i = 0
    n = len(stripped)
    while i < n:
        ch = stripped[i]
        if ch == "\\" and i + 1 < n and stripped[i + 1] == "|":
            buf.append("|")
            i += 2
            continue
        if ch == "|":
            cells.append("".join(buf).strip())
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    cells.append("".join(buf).strip())
    return cells


def _split_oversized_cell_text(text: str, max_chars: int) -> list[str]:
    """Slice an oversized table cell at safe natural boundaries so no `<tr>` exceeds 1 PDF page."""
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return [cleaned]
    chunks: list[str] = []
    remaining = cleaned
    boundary_chars = (
        "<br/>",
        "<br />",
        "<br>",
        "。 ",
        "！ ",
        "？ ",
        "； ",
        "。",
        "！",
        "？",
        "；",
        ". ",
        "! ",
        "? ",
        "; ",
        "，",
        ", ",
        " ",
    )
    while len(remaining) > max_chars:
        window = remaining[:max_chars]
        cut = -1
        floor = max(48, max_chars // 2)
        for token in boundary_chars:
            pos = window.rfind(token)
            if pos >= floor:
                cut = pos + len(token)
                break
        if cut <= 0:
            cut = max_chars

        # Avoid tearing inline code, links, math, or bold spans across continuation rows.
        lookahead = remaining[: min(len(remaining), max_chars + 240)]
        for span in _CELL_PROTECTED_SPAN_RE.finditer(lookahead):
            if span.start() < cut < span.end():
                if span.start() >= floor // 2:
                    cut = span.start()
                elif span.end() <= max_chars + 120:
                    cut = span.end()
                break
        cut = max(1, cut)
        piece = remaining[:cut].strip()
        piece = re.sub(r"(?:<br\s*/?>\s*)+$", "", piece, flags=re.IGNORECASE).strip()
        if piece:
            chunks.append(piece)
        remaining = remaining[cut:].lstrip()
        remaining = re.sub(r"^(?:<br\s*/?>\s*)+", "", remaining, flags=re.IGNORECASE).lstrip()
    if remaining:
        chunks.append(remaining)
    return chunks or [cleaned]


def _expand_oversized_table_rows(rows: list[list[str]], col_count: int) -> list[list[str]]:
    """Split rows with giant cells into continuation rows so `pymupdf.Story` never drops overflow."""
    max_cell_chars = max(180, min(520, 1100 // max(1, col_count)))
    expanded: list[list[str]] = []
    for row in rows:
        padded = (row + [""] * max(0, col_count - len(row)))[:col_count]
        if all(len(cell) <= max_cell_chars for cell in padded):
            expanded.append(padded)
            continue
        per_col_slices = [_split_oversized_cell_text(cell, max_cell_chars) for cell in padded]
        slice_count = max(len(slices) for slices in per_col_slices)
        lead_label = padded[0].strip() if col_count > 1 and len(per_col_slices[0]) == 1 else ""
        for idx in range(slice_count):
            sub_row: list[str] = []
            for col_idx, slices in enumerate(per_col_slices):
                if idx < len(slices):
                    sub_row.append(slices[idx])
                elif col_idx == 0 and lead_label and len(lead_label) <= 48:
                    sub_row.append(f"↳ {lead_label}")
                else:
                    sub_row.append("")
            expanded.append(sub_row)
    return expanded


def _indent_level(raw_indent: str) -> int:
    expanded = raw_indent.expandtabs(4)
    return min(3, len(expanded) // 2)


def _render_nested_list_block(items: list[tuple[int, str, str]]) -> str:
    """Render `(level, tag, item_html)` entries into valid nested `<ul>`/`<ol>` HTML (max 4 levels)."""
    if not items:
        return ""
    out: list[str] = []
    # Stack of (level, tag, li_open)
    stack: list[list[object]] = []

    for raw_level, tag, body_html in items:
        target_depth = min(raw_level, len(stack))
        # Close deeper lists first
        while len(stack) > target_depth + 1:
            top = stack.pop()
            if top[2]:
                out.append("</li>")
            out.append(f"</{top[1]}>")

        if not stack:
            out.append(f"<{tag}>")
            stack.append([0, tag, True])
            out.append(f"<li>{body_html}")
            continue

        if target_depth == len(stack):
            # Open nested child list inside the currently open <li>
            out.append(f"<{tag}>")
            stack.append([target_depth, tag, True])
            out.append(f"<li>{body_html}")
            continue

        # Same level as stack[-1]
        current = stack[-1]
        if current[1] != tag:
            if current[2]:
                out.append("</li>")
            out.append(f"</{current[1]}>")
            stack.pop()
            out.append(f"<{tag}>")
            stack.append([target_depth, tag, True])
            out.append(f"<li>{body_html}")
        else:
            if current[2]:
                out.append("</li>")
            current[2] = True
            out.append(f"<li>{body_html}")

    while stack:
        top = stack.pop()
        if top[2]:
            out.append("</li>")
        out.append(f"</{top[1]}>")

    return "".join(out)


def markdown_to_export_html(title: str, markdown_text: str) -> str:
    """Render Markdown notes/conversations into a clean, print-ready HTML document."""
    lines = markdown_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    parts: list[str] = []
    clean_title = title.strip()
    if clean_title:
        parts.append(f'<div class="doc-meta">{html.escape(clean_title)}</div>')

    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        # 1. Fenced code block
        fence = _FENCE_RE.match(line)
        if fence:
            ticks = fence.group("ticks")
            lang = (fence.group("lang") or "").strip()
            code_lines: list[str] = []
            i += 1
            while i < len(lines):
                closing = lines[i].lstrip()
                if closing.startswith(ticks[0] * len(ticks)) and not closing.lstrip(ticks[0]).strip():
                    break
                code_lines.append(lines[i])
                i += 1
            code_html = html.escape("\n".join(code_lines))
            lang_badge = (
                "Mermaid Diagram"
                if lang.lower() == "mermaid"
                else lang.upper()
            )
            if lang_badge:
                parts.append(f'<div class="code-header">{html.escape(lang_badge)}</div>')
            parts.append(f"<pre><code>{code_html}</code></pre>")
            i += 1
            continue

        # 2. Display math block ($$ ... $$ or \[ ... \])
        if stripped.startswith("$$") or stripped.startswith(r"\["):
            is_bracket = stripped.startswith(r"\[")
            close_delim = r"\]" if is_bracket else "$$"
            opener_len = 2
            remainder = stripped[opener_len:]
            math_lines: list[str] = []
            if close_delim in remainder and (is_bracket or remainder.endswith("$$")):
                end_idx = remainder.rfind(close_delim)
                math_lines.append(remainder[:end_idx])
                i += 1
            else:
                if remainder:
                    math_lines.append(remainder)
                i += 1
                while i < len(lines):
                    cur = lines[i].strip()
                    if close_delim in cur:
                        end_idx = cur.rfind(close_delim)
                        if cur[:end_idx]:
                            math_lines.append(cur[:end_idx])
                        i += 1
                        break
                    math_lines.append(lines[i])
                    i += 1
            rendered_math = _humanize_latex_math_to_html("\n".join(math_lines))
            if rendered_math:
                parts.append(f'<div class="math-block">{rendered_math}</div>')
            continue

        # 3. Markdown GFM Table
        if "|" in line and i + 1 < len(lines) and _TABLE_SEP_RE.match(lines[i + 1]):
            headers = _split_table_row(line)
            i += 2
            rows: list[list[str]] = []
            while i < len(lines) and "|" in lines[i] and lines[i].strip():
                rows.append(_split_table_row(lines[i]))
                i += 1
            col_count = max(1, len(headers))
            expanded_rows = _expand_oversized_table_rows(rows, col_count)
            thead = "".join(f"<th>{_format_inline_html(cell)}</th>" for cell in headers)
            tbody_rows: list[str] = []
            for row_idx, padded in enumerate(expanded_rows):
                row_cls = ' class="alt-row"' if row_idx % 2 == 1 else ""
                tds = "".join(
                    f"<td>{_format_inline_html(cell)}</td>" for cell in padded[:col_count]
                )
                tbody_rows.append(f"<tr{row_cls}>{tds}</tr>")
            parts.append(
                f"<table><thead><tr>{thead}</tr></thead><tbody>{''.join(tbody_rows)}</tbody></table>"
            )
            continue

        # 4. Headings
        heading = _HEADING_RE.match(line)
        if heading:
            level = min(6, len(heading.group(1)))
            parts.append(f"<h{level}>{_format_inline_html(heading.group(2))}</h{level}>")
            i += 1
            continue

        # 5. Blockquotes & GFM Callouts (> [!NOTE] / > [!WARNING] ...)
        quote = _QUOTE_RE.match(line)
        if quote:
            quote_lines = [quote.group(1)]
            i += 1
            while i < len(lines):
                nxt = _QUOTE_RE.match(lines[i])
                if not nxt:
                    break
                quote_lines.append(nxt.group(1))
                i += 1
            first_q = quote_lines[0].strip() if quote_lines else ""
            callout_match = _CALLOUT_RE.match(first_q)
            if callout_match:
                kind_key = callout_match.group("kind").lower()
                default_label, cls_name = _CALLOUT_TITLES.get(kind_key, ("Note", "callout-note"))
                custom_title = callout_match.group("title").strip()
                header_text = custom_title or default_label
                body_paragraphs: list[str] = []
                cur_buf: list[str] = []
                for qline in quote_lines[1:]:
                    if not qline.strip():
                        if cur_buf:
                            body_paragraphs.append(_format_inline_html(" ".join(cur_buf)))
                            cur_buf = []
                    else:
                        cur_buf.append(qline.strip())
                if cur_buf:
                    body_paragraphs.append(_format_inline_html(" ".join(cur_buf)))
                inner_html = "".join(f"<p>{p}</p>" for p in body_paragraphs)
                parts.append(
                    f'<blockquote class="callout {cls_name}">'
                    f'<div class="callout-title">{_format_inline_html(header_text)}</div>'
                    f"{inner_html}</blockquote>"
                )
            else:
                q_paras: list[str] = []
                cur_buf = []
                for qline in quote_lines:
                    if not qline.strip():
                        if cur_buf:
                            q_paras.append("<br/>".join(_format_inline_html(item) for item in cur_buf))
                            cur_buf = []
                    else:
                        cur_buf.append(qline.strip())
                if cur_buf:
                    q_paras.append("<br/>".join(_format_inline_html(item) for item in cur_buf))
                parts.append(f"<blockquote>{''.join(f'<p>{p}</p>' for p in q_paras)}</blockquote>")
            continue

        # 6. Nested Unordered / Ordered / Task Lists
        list_match = _LIST_ITEM_RE.match(line)
        if list_match:
            list_entries: list[tuple[int, str, str]] = []
            while i < len(lines):
                cur_line = lines[i]
                if not cur_line.strip():
                    # Look ahead one line to allow loose lists
                    if i + 1 < len(lines) and _LIST_ITEM_RE.match(lines[i + 1]):
                        i += 1
                        continue
                    break
                m = _LIST_ITEM_RE.match(cur_line)
                if not m:
                    # Continuation line indented under previous list item
                    if list_entries and cur_line.startswith(("  ", "\t")) and not _FENCE_RE.match(cur_line):
                        prev_lvl, prev_tag, prev_html = list_entries[-1]
                        list_entries[-1] = (
                            prev_lvl,
                            prev_tag,
                            f"{prev_html} {_format_inline_html(cur_line.strip())}",
                        )
                        i += 1
                        continue
                    break
                lvl = _indent_level(m.group("indent"))
                tag = "ul" if m.group("ul_mark") else "ol"
                raw_item_body = m.group("body").strip()
                task_m = _TASK_BOX_RE.match(raw_item_body)
                if task_m:
                    checked = task_m.group("state").lower() == "x"
                    checkbox = "☑ " if checked else "☐ "
                    item_html = f'<span class="task-box">{checkbox}</span>{_format_inline_html(task_m.group("rest"))}'
                else:
                    item_html = _format_inline_html(raw_item_body)
                list_entries.append((lvl, tag, item_html))
                i += 1
            parts.append(_render_nested_list_block(list_entries))
            continue

        if not stripped:
            i += 1
            continue

        if re.match(r"^\s*([-*_])\1{2,}\s*$", line):
            parts.append("<hr />")
            i += 1
            continue

        # 7. Standard paragraph
        para_lines = [stripped]
        i += 1
        while i < len(lines):
            nxt = lines[i]
            nxt_stripped = nxt.strip()
            if (
                not nxt_stripped
                or _FENCE_RE.match(nxt)
                or nxt_stripped.startswith(("$$", r"\["))
                or _HEADING_RE.match(nxt)
                or _LIST_ITEM_RE.match(nxt)
                or _QUOTE_RE.match(nxt)
                or re.match(r"^\s*([-*_])\1{2,}\s*$", nxt)
                or ("|" in nxt and i + 1 < len(lines) and _TABLE_SEP_RE.match(lines[i + 1]))
            ):
                break
            para_lines.append(nxt_stripped)
            i += 1
        parts.append(f"<p>{_format_inline_html(' '.join(para_lines))}</p>")

    css = """
    body {
      font-family: "china-s", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Noto Sans CJK JP", "Noto Sans CJK KR", "WenQuanYi Micro Hei", "Microsoft YaHei", "Arial Unicode MS", sans-serif;
      font-size: 10.5pt;
      line-height: 1.66;
      color: #0f172a;
    }
    .doc-meta {
      font-size: 9pt;
      font-weight: bold;
      color: #475569;
      margin-bottom: 12px;
      padding-bottom: 5px;
      border-bottom: 1px solid #cbd5e1;
    }
    h1 { font-size: 16.5pt; color: #0f172a; margin: 16px 0 8px; padding-bottom: 4px; border-bottom: 1.5px solid #cbd5e1; }
    h2 { font-size: 13.5pt; color: #1e293b; margin: 14px 0 6px; padding-bottom: 2px; border-bottom: 0.5px solid #e2e8f0; }
    h3 { font-size: 11.5pt; color: #1e293b; margin: 11px 0 5px; }
    h4, h5, h6 { font-size: 10.5pt; color: #334155; margin: 9px 0 4px; }
    p { margin: 0 0 8px; }
    ul, ol { margin: 4px 0 8px; padding-left: 18px; }
    ul ul, ol ol, ul ol, ol ul { margin: 2px 0 4px; padding-left: 16px; }
    li { margin-bottom: 3px; }
    .task-box { font-weight: bold; color: #2563eb; }
    blockquote {
      margin: 9px 0;
      padding: 7px 11px;
      border-left: 3px solid #3b82f6;
      background-color: #f8fafc;
      color: #334155;
    }
    blockquote p { margin: 0 0 4px; }
    .callout-title { font-weight: bold; font-size: 9.8pt; margin-bottom: 3px; color: #1e40af; }
    .callout-tip { border-left-color: #059669; background-color: #f0fdf4; }
    .callout-tip .callout-title { color: #065f46; }
    .callout-important { border-left-color: #7c3aed; background-color: #faf5ff; }
    .callout-important .callout-title { color: #5b21b6; }
    .callout-warning { border-left-color: #d97706; background-color: #fffbeb; }
    .callout-warning .callout-title { color: #92400e; }
    code {
      font-family: "Menlo", "Consolas", "Courier New", monospace, "china-s";
      font-size: 9pt;
      background-color: #f1f5f9;
      color: #0f172a;
      padding: 1px 4px;
    }
    .code-header {
      font-family: "Menlo", "Consolas", "Courier New", monospace, "china-s";
      font-size: 7.8pt;
      font-weight: bold;
      color: #475569;
      background-color: #e2e8f0;
      border: 1px solid #cbd5e1;
      border-bottom: none;
      padding: 3px 9px;
      margin: 9px 0 0;
    }
    pre {
      font-family: "Menlo", "Consolas", "Courier New", monospace, "china-s";
      font-size: 8.7pt;
      line-height: 1.5;
      background-color: #f8fafc;
      border: 1px solid #cbd5e1;
      padding: 8px 10px;
      margin: 0 0 9px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    pre code { background-color: transparent; padding: 0; }
    .math-inline {
      font-family: "Times New Roman", "Georgia", serif, "china-s";
      font-style: italic;
      color: #1e293b;
      background-color: #f8fafc;
      padding: 0 2px;
    }
    .math-block {
      font-family: "Times New Roman", "Georgia", serif, "china-s";
      font-size: 11pt;
      text-align: center;
      background-color: #f8fafc;
      border: 0.5px solid #e2e8f0;
      padding: 8px 12px;
      margin: 9px 0;
      color: #0f172a;
    }
    .img-block { margin: 8px 0; text-align: center; }
    .img-caption { font-size: 8.5pt; color: #64748b; margin-top: 3px; }
    table { width: 100%; border-collapse: collapse; margin: 9px 0; font-size: 9.4pt; }
    th, td { border-top: 0.5px solid #cbd5e1; border-bottom: 0.5px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background-color: #f1f5f9; color: #0f172a; font-weight: bold; border-bottom: 1.2px solid #94a3b8; }
    tr.alt-row td { background-color: #f8fafc; }
    a { color: #2563eb; text-decoration: underline; }
    del { color: #64748b; }
    hr { border: none; border-top: 1px solid #cbd5e1; margin: 12px 0; }
    """
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        f"<style>{css}</style></head><body>{''.join(parts)}</body></html>"
    )


def render_markdown_pdf_bytes(
    title: str,
    markdown_text: str,
    *,
    max_pages: int = DEFAULT_MAX_EXPORT_PAGES,
    max_seconds: float = DEFAULT_MAX_EXPORT_SECONDS,
) -> bytes:
    """Render a UTF-8 Markdown document into a compact paginated PDF binary in the isolated worker."""
    html_doc = markdown_to_export_html(title, markdown_text)
    safe_max_pages = max(1, int(max_pages))
    safe_max_seconds = max(0.05, float(max_seconds))
    try:
        _meta, pdf_bytes = call_pdf_worker(
            "export_markdown_pdf",
            {
                "html": html_doc,
                "max_pages": safe_max_pages,
                "max_seconds": safe_max_seconds,
            },
            timeout_seconds=safe_max_seconds + 5.0,
        )
        return pdf_bytes
    except PdfWorkerError as exc:
        raise ExportRenderError(exc.status_code, exc.code, exc.detail) from exc
