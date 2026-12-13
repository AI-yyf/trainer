"""Inline Markdown-to-HTML rendering: LaTeX math, data images, emphasis and inline spans."""
from __future__ import annotations

import html
import re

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
