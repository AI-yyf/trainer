"""The Markdown document walker that emits the export HTML body."""
from __future__ import annotations

import html
import re

from .canonical import strip_front_matter
from .pdf_export_blocks import (
    _expand_oversized_table_rows,
    _indent_level,
    _render_nested_list_block,
    _split_table_row,
)
from .pdf_export_inline import _format_inline_html, _humanize_latex_math_to_html

_FENCE_RE = re.compile(r"^\s*(?P<ticks>`{3,}|~{3,})(?P<lang>[A-Za-z0-9_+#.-]*)\s*$")

_HEADING_RE = re.compile(r"^\s*(#{1,6})\s+(.+?)\s*$")

_LIST_ITEM_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?:(?P<ul_mark>[-*+])|(?P<ol_mark>\d+[.)]))\s+(?P<body>.+)$"
)

_TASK_BOX_RE = re.compile(r"^\[(?P<state>[ xX])\]\s+(?P<rest>.*)$")

_QUOTE_RE = re.compile(r"^\s*>\s?(.*)$")

_CALLOUT_RE = re.compile(r"^\[!(?P<kind>NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?P<title>.*)$", re.IGNORECASE)

_TABLE_SEP_RE = re.compile(r"^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$")

_CALLOUT_TITLES: dict[str, tuple[str, str]] = {
    "note": ("Note", "callout-note"),
    "tip": ("Tip", "callout-tip"),
    "important": ("Important", "callout-important"),
    "warning": ("Warning", "callout-warning"),
    "caution": ("Caution", "callout-warning"),
}

def markdown_to_export_html(title: str, markdown_text: str) -> str:
    """Render Markdown notes/conversations into a clean, print-ready HTML document."""
    cleaned_markdown = strip_front_matter(markdown_text)
    lines = cleaned_markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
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
