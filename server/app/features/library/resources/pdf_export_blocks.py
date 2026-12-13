"""Block-level helpers: table row splitting, oversized-cell expansion and nested list indentation."""
from __future__ import annotations

import re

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
