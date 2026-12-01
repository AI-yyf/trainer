from __future__ import annotations

from ..resources.preview import ARCHIVE_CONVERTED_SUFFIXES

ARCHIVE_SUPPORTED_SUFFIXES = frozenset(ARCHIVE_CONVERTED_SUFFIXES)

TRAINER_SANDBOX_LAYOUT: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("plan", ()),
    ("cards", ("current", "flash", "practice", "scenario", "review")),
    ("knowledge", ("remote", "debug", "function-guidance", "apis")),
    ("sources", ("inbox", "web", "folders")),
    ("notes", ()),
    ("outputs", ()),
)
TRAINER_SANDBOX_MANAGED_ROOTS = tuple(root for root, _children in TRAINER_SANDBOX_LAYOUT)
TRAINER_SANDBOX_SCAFFOLD_PATHS = tuple(
    path
    for root, children in TRAINER_SANDBOX_LAYOUT
    for path in (root, *(f"{root}/{child}" for child in children))
)
TRAINER_SANDBOX_SCAFFOLD_PATH_SET = frozenset(TRAINER_SANDBOX_SCAFFOLD_PATHS)
