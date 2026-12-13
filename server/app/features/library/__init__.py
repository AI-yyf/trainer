"""Library vertical slice: resources, workspace-isolated FTS5 search, versions, trash, and export."""

# `build_library_v1_router` is deliberately not re-exported here: `app.api.runtime`
# imports `app.features.library.resources`, and `.router` imports `app.api.runtime`,
# so a package-level router import would run `app.api.runtime` while it is still
# initializing. Import it from `.router`, exactly like the `verify` and `workspace`
# slices do.
from .schemas import (
    LibraryResourceItem,
    LibraryResourcesResponse,
    LibrarySearchHit,
    LibrarySearchResponse,
)

__all__ = [
    "LibraryResourceItem",
    "LibraryResourcesResponse",
    "LibrarySearchHit",
    "LibrarySearchResponse",
]
