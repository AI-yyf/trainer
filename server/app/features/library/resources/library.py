"""Trainer Library: real workspace folders for captures, downloads and groups.

The browser-capture lane can ask the sidecar to *download* the captured artifact
— the PDF bytes or the whole GitHub repository — into a real folder inside the
opened workspace. This module owns that folder lane:

- ``Trainer Library/`` under the workspace root is the default target and the
  management root of the library group tree;
- every path is validated through the existing ``WorkspaceAuthority`` (boundary
  check → ``target_outside_workspace`` 422; host-attested trust and remote
  fail-closed → ``library_not_writable`` 403);
- writes obey the existing six-level permission ladder: a new artifact is
  ``GENERATE`` (level 4), touching an existing artifact is ``WRITE``/``APPLY``
  (level 5), folder creation is ``MKDIR`` (``REORGANIZE``, level 3), renaming is
  ``RENAME`` and moving a folder to the library recycle bin is ``DELETE``
  (``DESTRUCTIVE``, level 6). The ladder, its map and the "Trainer library is a
  Trainer-owned local carrier" determination are exactly the ones the sandbox
  service already uses for library writes — nothing new is manufactured here;
- groups are real folders: ``GET /v1/library/groups`` reports the tree under the
  management root with per-group resource counts, ``POST`` creates folders for
  real, rename moves them, and delete moves them into the library recycle bin
  (``Trainer Library/.trash/<timestamp>-<id>/…``), never a hard delete.

Download locations are recorded on the library resource itself
(``ResourceRecord.library_paths``, workspace-relative POSIX paths) so the group
counts, renames and trashes stay truthful for the resources that live in those
folders.
"""
from __future__ import annotations

import logging

from .library_artifacts import LibraryArtifactsMixin
from .library_authority import LibraryAuthorityMixin
from .library_groups import LibraryGroupsMixin
from .library_moves import LibraryMovesMixin
from .library_paths import _RESERVED_LIBRARY_SEGMENTS as _RESERVED_LIBRARY_SEGMENTS
from .library_paths import LIBRARY_DIRECTORY_NAME as LIBRARY_DIRECTORY_NAME
from .library_paths import LIBRARY_TRASH_DIRECTORY_NAME as LIBRARY_TRASH_DIRECTORY_NAME
from .library_paths import MAX_LIBRARY_PATH_CHARS as MAX_LIBRARY_PATH_CHARS
from .library_paths import MAX_LIBRARY_PATH_DEPTH as MAX_LIBRARY_PATH_DEPTH
from .library_paths import MAX_LIBRARY_SEGMENT_CHARS as MAX_LIBRARY_SEGMENT_CHARS
from .library_paths import LibraryDownload as LibraryDownload
from .library_paths import LibraryError as LibraryError
from .library_paths import LibraryGroupsSnapshot as LibraryGroupsSnapshot
from .library_paths import normalize_group_path as normalize_group_path
from .library_paths import normalize_library_relative_path as normalize_library_relative_path

logger = logging.getLogger(__name__)


class LibraryService(LibraryAuthorityMixin, LibraryArtifactsMixin, LibraryGroupsMixin, LibraryMovesMixin):
    """Real-folder Trainer Library lane: downloads, groups and their bookkeeping."""

__all__ = [
    "LIBRARY_DIRECTORY_NAME",
    "LIBRARY_TRASH_DIRECTORY_NAME",
    "LibraryDownload",
    "LibraryError",
    "LibraryGroupsSnapshot",
    "LibraryService",
    "normalize_group_path",
    "normalize_library_relative_path",
]
