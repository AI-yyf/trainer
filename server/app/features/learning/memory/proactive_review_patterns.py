"""Proactive-review constants, refusal/whisper patterns and the stopword tables."""

from __future__ import annotations

import re

REVIEW_INTERVENTION_KEY = "review_intervention"

LONG_OFFLINE_DAYS = 7.0

OFFER_COOLDOWN_HOURS = 4.0

REFUSAL_COOLDOWN_HOURS = 12.0

NORMAL_VISIBLE_LIMIT = 4

CURATED_VISIBLE_LIMIT = 1

PROACTIVE_BUDGET_KEY = "proactive_budget"

DAILY_PROACTIVE_BUDGET = 2

MIN_NUDGE_SPACING_MINUTES = 45

_REFUSAL_PATTERN = re.compile(
    r"("
    r"not now|not today|maybe later|some other time|skip (the )?review|"
    r"no review|don'?t (want|need) (to )?(review|practice)|stop (the )?review|"
    r"i'?m busy|i am busy|busy right now|in the middle of (something|work|debugging|a bug)|"
    r"i'?m debugging|debugging this|fixing this bug|focus mode|"
    r"debugging right now|focusing on (this|the) (bug|debug|fix)|"
    r"现在(很|太|正)?忙|没空|稍后|待会|晚点|先不(复习|看)|不想复习|不要复习|别复习|先跳过|"
    r"别提醒|别打扰|正在调试|在调试|调试这个|排查这个错误|先专注|正在专注|专注中|回头再说"
    r")",
    re.IGNORECASE,
)

_IGNORED_DIAGNOSTIC_SEVERITIES = {"info", "information", "hint"}

_LATIN_STOPWORDS = {
    "error",
    "warning",
    "line",
    "file",
    "code",
    "type",
    "value",
    "name",
    "function",
    "method",
    "class",
    "module",
    "import",
    "return",
    "variable",
    "undefined",
    "expected",
    "missing",
    "invalid",
    "failed",
    "check",
    "with",
    "from",
    "that",
    "this",
}

_LATIN_TOKEN_RE = re.compile(r"[a-z0-9_]{4,}", re.IGNORECASE)

_PROACTIVE_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,}")

_DIAGNOSTIC_WHISPER_TEMPLATES: dict[str, str] = {
    "zh": "注意到 {diagnostic}，这正好踩到你之前标记过容易混的「{concept}」，先小步看一眼这里？",
    "en": "Noticed {diagnostic} — that touches \"{concept}\", a spot you flagged earlier. Want to look closely at this line first?",
    "es": "Se detectó {diagnostic}; toca «{concept}», un punto que antes costó. ¿Lo revisamos paso a paso?",
    "fr": "Repéré : {diagnostic} — cela touche « {concept} », un point déjà fragile. On regarde cette ligne ensemble ?",
    "de": "Auffällig: {diagnostic} — das berührt „{concept}“, wo es neulich hakte. Wollen wir diese Stelle kurz prüfen?",
    "ja": "{diagnostic} が出ています。以前つまずきやすかった「{concept}」と重なるので、ここを先に確認しますか？",
    "ko": "{diagnostic} 경고가 보입니다. 예전에 헷갈렸던 '{concept}'와 이어지는데, 이 부분부터 잠깐 볼까요?",
    "pt": "Apareceu {diagnostic} — isso toca em \"{concept}\", um ponto que já deu dúvida antes. Quer olhar essa linha primeiro?",
}

_REVIEW_WHISPER_TEMPLATES: dict[str, str] = {
    "zh": "「{concept}」之前练过但到点该回头过一眼了；趁现在手感还在，要不要 2 分钟自测确认一下？",
    "en": "\"{concept}\" is ready for a quick recall check while the context is fresh. Want a 2-minute check?",
    "es": "«{concept}» está listo para un repaso breve mientras lo tienes fresco. ¿Hacemos una comprobación rápida?",
    "fr": "« {concept} » est prêt pour un court rappel tant que c'est frais. On fait une vérification rapide ?",
    "de": "„{concept}“ eignet sich gerade für einen kurzen Rückblick, solange der Kontext frisch ist. Kurz prüfen?",
    "ja": "「{concept}」を軽く思い出すタイミングです。覚えているうちに2分だけ確認しませんか？",
    "ko": "'{concept}' 개념을 가볍게 떠올려 볼 때가 되었습니다. 감이 남아 있을 때 잠깐 확인해 볼까요?",
    "pt": "\"{concept}\" está no ponto para uma checagem rápida enquanto o contexto está fresco. Vamos revisar em 2 minutos?",
}

_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")

_BACKTICK_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_.\-]{1,63})`")

_BOLD_TERM_RE = re.compile(r"\*\*([^\*\n]{2,64})\*\*")

_HEADING_RE = re.compile(r"^\s{0,3}#{1,4}\s+([^\n]{2,72})", re.MULTILINE)

_LATIN_PHRASE_RE = re.compile(r"\b([A-Z][A-Za-z0-9_+\-]{2,}(?:\s+[A-Z]?[A-Za-z0-9_+\-]{2,}){0,2})\b")

_CJK_CONCEPT_RE = re.compile(
    r"(?:什么(?:是|叫)|原理(?:是|与)?|理解|解释|实现|推导|复习|考考我|为什么(?:要)?)\s*"
    r"([A-Za-z0-9_+\-\u4e00-\u9fff]{2,24})"
)

_BRIDGE_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff]{2,14}(?:[A-Za-z0-9_+\-]+[\u4e00-\u9fff]{0,10})?")

_STOPWORDS_EN = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "this",
        "that",
        "from",
        "into",
        "here",
        "there",
        "note",
        "step",
        "next",
        "example",
        "summary",
        "why",
        "how",
        "what",
        "when",
        "then",
        "else",
        "true",
        "false",
        "none",
        "null",
        "return",
        "import",
        "def",
        "class",
        "function",
        "const",
        "let",
        "var",
        "async",
        "await",
        "self",
        "args",
        "kwargs",
    }
)

_STOPWORDS_ZH = frozenset(
    {
        "为什么",
        "怎么写",
        "什么是",
        "直接给我答案",
        "完整代码",
        "逐行讲解",
        "修改建议",
        "原理解析",
        "状态流",
        "关键解释",
        "注意点",
        "边界条件",
        "常见误区",
        "下一步",
        "总结",
        "示例",
        "问题在于",
        "正确写法",
        "需要注意",
        "你可以",
        "我们先",
        "换句话说",
    }
)

_MATH_MARKERS = ("$$", "\\[", "\\frac", "\\sqrt", "\\operatorname", "\\sum", "Var(", "E[", "∇", "∂", "Σ", "σ(")

_RESEARCH_MARKERS = ("paper", "abstract", "theorem", "lemma", "arxiv", "citation", "论文", "摘要", "定理", "实验", "消融")
