"""Library slice persistence: resources + trash, library assets, revisions and links."""

from __future__ import annotations

from .assets import ASSETS_SCHEMA, LibraryAssetRepository
from .resources import RESOURCES_SCHEMA, LibraryResourceRepository
from .revisions import REVISIONS_SCHEMA, LibraryRevisionRepository

LIBRARY_SCHEMA: tuple[str, ...] = (
    *RESOURCES_SCHEMA,
    *ASSETS_SCHEMA,
    *REVISIONS_SCHEMA,
)


class LibraryRepository(
    LibraryResourceRepository,
    LibraryAssetRepository,
    LibraryRevisionRepository,
):
    """Resources, library assets, revisions, and links for the library slice."""
