"""outcomes helpers: _PENDING_VERIFICATION_MARKERS, _STRATEGY_RECORDABLE_OUTCOMES, _STRATEGY_CONTEXT_RULES."""

from __future__ import annotations

_PENDING_VERIFICATION_MARKERS = (
    "verification is still required",
    "run at least one dynamic verifier",
    "verify current file",
    "current ide file evidence",
    "current-file evidence",
    "仍需验证",
    "动态验证器",
    "验证当前文件",
    "当前 ide 文件证据",
    "当前文件证据",
)

_STRATEGY_RECORDABLE_OUTCOMES = frozenset(
    {
        "code_landed",
        "tests_passed",
        "concept_answered_correctly",
        "evaluation",
        "repeated_error",
        "task_abandoned",
        "blocked",
    }
)

_STRATEGY_CONTEXT_RULES: tuple[tuple[str, set[str], str], ...] = (
    ("challenge_level", {"lower", "steady", "raise"}, "steady"),
    ("hint_depth", {"direct", "guided", "lighter"}, "guided"),
    ("review_urgency", {"high", "normal", "low"}, "normal"),
    ("explanation_mode", {"rebuild", "grounded", "transfer"}, "grounded"),
    ("next_step_bias", {"shrink", "steady", "widen"}, "steady"),
)
