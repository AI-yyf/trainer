"""Coach vertical slice: sessions, agent loop, 15 canonical tools, and closed-book control.

`build_coach_v1_router` is deliberately not re-exported here: `.router` imports
`app.api.domains.workspace`, which reaches `app.core.identity` and the composed
`app.features.repository`, and that repository imports this slice's repo module.
Import it from `.router`, exactly like the `learning`, `library` and `providers`
slices do.
"""

from .schemas import CoachHealthResponse, CoachSessionsResponse, CoachSessionSummary

__all__ = [
    "CoachHealthResponse",
    "CoachSessionSummary",
    "CoachSessionsResponse",
]
