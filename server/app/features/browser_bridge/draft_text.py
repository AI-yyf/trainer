"""The pre-filled, editable coach draft composed from one selection.

Plain text on purpose — the Coach composer is the editor. Every supported
workspace language has a template; unknown languages fall back to English.
"""

from __future__ import annotations

_DRAFT_TEMPLATES: dict[str, dict[str, str]] = {
    # §十五: every supported workspace language gets a natural draft, not a
    # zh/en binary. Unknown languages fall back to English.
    "zh-CN": {
        "intro": "请帮我理解这段内容（来自《{source}》）：",
        "source_line": "来源：{url}",
        "ask": "请结合这段内容解释关键概念，并告诉我下一步该练什么。",
        "fallback_source": "选中的内容",
        "pdf_source": "PDF 文档",
        "github_source": "GitHub 仓库",
        "gitee_source": "Gitee 仓库",
        "gitlab_source": "GitLab 仓库",
    },
    "en-US": {
        "intro": "Help me understand this excerpt (from \u201c{source}\u201d):",
        "source_line": "Source: {url}",
        "ask": "Explain the key ideas here and suggest what I should practise next.",
        "fallback_source": "the captured page",
        "pdf_source": "PDF document",
        "github_source": "GitHub repository",
        "gitee_source": "Gitee repository",
        "gitlab_source": "GitLab repository",
    },
    "es-ES": {
        "intro": "Ayudame a entender este fragmento (de \u00ab{source}\u00bb):",
        "source_line": "Fuente: {url}",
        "ask": "Explica las ideas clave y sugiere que deberia practicar a continuacion.",
        "fallback_source": "la pagina capturada",
        "pdf_source": "documento PDF",
        "github_source": "repositorio de GitHub",
        "gitee_source": "repositorio de Gitee",
        "gitlab_source": "repositorio de GitLab",
    },
    "fr-FR": {
        "intro": "Aide-moi a comprendre cet extrait (de \u00ab {source} \u00bb) :",
        "source_line": "Source : {url}",
        "ask": "Explique les idees cles et suggere ce que je devrais pratiquer ensuite.",
        "fallback_source": "la page capturee",
        "pdf_source": "document PDF",
        "github_source": "dépôt GitHub",
        "gitee_source": "dépôt Gitee",
        "gitlab_source": "dépôt GitLab",
    },
    "de-DE": {
        "intro": "Hilf mir, diesen Ausschnitt zu verstehen (aus \u201e{source}\u201c):",
        "source_line": "Quelle: {url}",
        "ask": "Erklare die Kernideen und schlage vor, was ich als Nachstes uben sollte.",
        "fallback_source": "die erfasste Seite",
        "pdf_source": "PDF-Dokument",
        "github_source": "GitHub-Repository",
        "gitee_source": "Gitee-Repository",
        "gitlab_source": "GitLab-Repository",
    },
    "ja-JP": {
        "intro": "この抜粋を理解したいです（出典：{source}）：",
        "source_line": "出典：{url}",
        "ask": "重要な考え方を説明し、次に何を練習すべきか教えてください。",
        "fallback_source": "取り込んだページ",
        "pdf_source": "PDF ドキュメント",
        "github_source": "GitHub リポジトリ",
        "gitee_source": "Gitee リポジトリ",
        "gitlab_source": "GitLab リポジトリ",
    },
    "ko-KR": {
        "intro": "이 발췌를 이해하고 싶어요(출처: {source}):",
        "source_line": "출처: {url}",
        "ask": "핵심 개념을 설명하고 다음에 무엇을 연습해야 할지 알려 주세요.",
        "fallback_source": "캡처한 페이지",
        "pdf_source": "PDF 문서",
        "github_source": "GitHub 리포지토리",
        "gitee_source": "Gitee 리포지토리",
        "gitlab_source": "GitLab 리포지토리",
    },
    "pt-BR": {
        "intro": "Ajude-me a entender este trecho (de \u201c{source}\u201d):",
        "source_line": "Fonte: {url}",
        "ask": "Explique as ideias principais e sugira o que devo praticar em seguida.",
        "fallback_source": "a pagina capturada",
        "pdf_source": "documento PDF",
        "github_source": "repositório do GitHub",
        "gitee_source": "repositório do Gitee",
        "gitlab_source": "repositório do GitLab",
    },
}


def _draft_template(language: str | None) -> dict[str, str]:
    normalized = str(language or "").strip()
    if normalized in _DRAFT_TEMPLATES:
        return _DRAFT_TEMPLATES[normalized]
    prefix = normalized.split("-", 1)[0].lower()
    if prefix:
        for key, template in _DRAFT_TEMPLATES.items():
            if key.split("-", 1)[0].lower() == prefix:
                return template
    return _DRAFT_TEMPLATES["en-US"]


def build_coach_draft_text(
    *,
    selection: str,
    url: str = "",
    title: str = "",
    language: str | None = None,
    question: str = "",
    source_kind: str = "",
) -> str:
    """Compose the pre-filled, editable coach draft for one selection.

    The shape is deliberately plain text (the Coach composer is the editor):
    an intent line, the quoted excerpt, then the source line. ``language``
    follows the workspace's effective response language — all eight supported
    languages have a template; unknown languages fall back to English.

    A learner question from the browser Ask Trainer entry replaces the
    default ask line with the learner's own words — the question is the ask.
    """

    template = _draft_template(language)
    source_label = title
    if not source_label:
        # P4: a PDF document or GitHub repo page without a title names its
        # kind (not a bare URL), so the coach knows what it is looking at.
        kind_key = {
            "pdf": "pdf_source",
            "github_repo": "github_source",
            "gitee_repo": "gitee_source",
            "gitlab_repo": "gitlab_source",
        }.get(str(source_kind or "").strip().lower())
        source_label = (template.get(kind_key) if kind_key else None) or url or template["fallback_source"]
    ask_line = str(question or "").strip() or template["ask"]
    quote = "\n".join(f"> {line}" if line else ">" for line in selection.splitlines())
    lines = [template["intro"].format(source=source_label), "", quote, ""] if quote else []
    if not quote:
        return f"{source_label}\n{template['source_line'].format(url=url)}"
    if url:
        lines.append(template["source_line"].format(url=url))
    lines.append("")
    lines.append(ask_line)
    return "\n".join(lines)
