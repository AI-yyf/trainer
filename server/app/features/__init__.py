"""Vertical-slice feature modules for the Trainer sidecar.

Each feature package exposes a cohesive boundary (`router`, `schemas`, `service`, `repo`)
mapping 1:1 to a product capability:
- `coach`: conversation, agent loop, 15 canonical tools, closed-book control
- `learning`: plans, goals, training cards, pedagogy, FSRS, isolated project memory
- `library`: resource import, workspace-isolated FTS5 search, versions, trash, export, public URL fetch
- `verify`: project-native test discovery, tree-sitter structural analysis, Pydantic rubric review, check cache
- `workspace`: multi-root workspaces, read-only project access, authoritative browse-only gating
- `providers`: provider catalog templates, config tests, custom skills
- `browser_bridge`: cross-platform filelock pairing, single-workspace browser capture bridge
"""
