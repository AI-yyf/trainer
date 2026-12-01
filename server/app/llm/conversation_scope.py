def composer_conversation_scope(active_view: str | None) -> str:
    """Map a turn's lane marker onto the single unified coach conversation.

    Product Contract v3 (§4 & §12): Chat, Learning drawer (plan/training/progress),
    and Resources share one continuous coach conversation history rather than
    splitting transcripts across tabs.
    """
    del active_view
    return "coach"
