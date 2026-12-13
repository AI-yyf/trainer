"""Providers vertical slice: provider catalog templates, config tests, and custom skills.

The custom-skill lane lives in :mod:`app.features.providers.skills` — Tutor /
Knowledge / Action skills plus the learner-profile custom skills the coach
selects per turn.

`build_providers_v1_router` is deliberately not re-exported here: `app.llm.agent_tool_context`
imports `app.features.providers.skills.runtime`, and `.router` imports `app.api.runtime`,
so a package-level router import would run `app.api.runtime` while it is still
initializing. Import it from `.router`, exactly like the `library`, `verify` and
`workspace` slices do.
"""
