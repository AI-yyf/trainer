"""Workspace slice persistence: roots/projects, contexts, owner identity, migrations."""

from __future__ import annotations

from .contexts import CONTEXTS_SCHEMA, WorkspaceContextRepository
from .identity import IDENTITY_SCHEMA, WorkspaceIdentityRepository
from .migration import MIGRATION_SCHEMA, WorkspaceMigrationRepository
from .roots import ROOTS_SCHEMA, WorkspaceRootRepository

WORKSPACE_SCHEMA: tuple[str, ...] = (
    *ROOTS_SCHEMA,
    *CONTEXTS_SCHEMA,
    *IDENTITY_SCHEMA,
    *MIGRATION_SCHEMA,
)


class WorkspaceRepository(
    WorkspaceRootRepository,
    WorkspaceContextRepository,
    WorkspaceIdentityRepository,
    WorkspaceMigrationRepository,
):
    """Roots, projects, contexts, owner identity, and legacy identity migration."""
