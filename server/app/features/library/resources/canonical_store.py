"""On-disk store for canonical Markdown documents and preserved PDF reading copies.

Layout (relative to the Trainer Library root)::

    <Trainer Library>/.trainer-resources/markdown/<resource_id>.md
    <Trainer Library>/.trainer-resources/markdown/assets/<resource_id>/<asset filename>
    <Trainer Library>/.trainer-resources/originals/<resource_id>/<name>.pdf  (PDFs only)

Non-PDF sources remain Markdown-only; any legacy ``originals/`` directory for
non-PDF resources is removed after a successful Markdown write. PDF resources
preserve a managed `.pdf` reading copy alongside their indexed Markdown.
"""
from __future__ import annotations

import logging

from .canonical_analyze import _normalized_resource_ids as _normalized_resource_ids
from .canonical_analyze import analyze_canonical_resources as analyze_canonical_resources
from .canonical_analyze import materialize_canonical_resources as materialize_canonical_resources
from .canonical_ingest import canonical_local_ingest as canonical_local_ingest
from .canonical_ingest import canonicalize_url_ingest as canonicalize_url_ingest
from .canonical_layout import ASSETS_DIRNAME as ASSETS_DIRNAME
from .canonical_layout import CANONICAL_DIRNAME as CANONICAL_DIRNAME
from .canonical_layout import LIBRARY_DIRNAME as LIBRARY_DIRNAME
from .canonical_layout import MANAGED_CANONICAL_DIRNAME as MANAGED_CANONICAL_DIRNAME
from .canonical_layout import MARKDOWN_DIRNAME as MARKDOWN_DIRNAME
from .canonical_layout import ORIGINALS_DIRNAME as ORIGINALS_DIRNAME
from .canonical_layout import CanonicalArtifact as CanonicalArtifact
from .canonical_layout import _safe_asset_name as _safe_asset_name
from .canonical_layout import _safe_original_name as _safe_original_name
from .canonical_layout import _safe_segment as _safe_segment
from .canonical_layout import _write_bytes_atomic as _write_bytes_atomic
from .canonical_layout import assets_dir_for as assets_dir_for
from .canonical_layout import canonical_root as canonical_root
from .canonical_layout import library_root as library_root
from .canonical_layout import managed_workspace_root as managed_workspace_root
from .canonical_layout import markdown_path_for as markdown_path_for
from .canonical_layout import original_dir_for as original_dir_for
from .canonical_layout import workspace_relative as workspace_relative
from .canonical_metadata import canonical_version_bytes as canonical_version_bytes
from .canonical_metadata import captured_pdf_source_url as captured_pdf_source_url
from .canonical_metadata import count_markdown_tables as count_markdown_tables
from .canonical_metadata import has_readable_markdown as has_readable_markdown
from .canonical_metadata import last_anchor_before as last_anchor_before
from .canonical_metadata import original_filename_for as original_filename_for
from .canonical_metadata import url_snapshot_filename as url_snapshot_filename
from .canonical_migration import _PRESERVED_SOURCE_SUFFIXES as _PRESERVED_SOURCE_SUFFIXES
from .canonical_migration import _is_preserved_source_resource as _is_preserved_source_resource
from .canonical_migration import run_markdown_only_migration as run_markdown_only_migration
from .canonical_resolve import canonical_writable_root as canonical_writable_root
from .canonical_resolve import discard_managed_inline_source as discard_managed_inline_source
from .canonical_resolve import inline_resource_root as inline_resource_root
from .canonical_resolve import is_managed_inline_source as is_managed_inline_source
from .canonical_resolve import is_managed_sandbox_source as is_managed_sandbox_source
from .canonical_resolve import remove_originals_behind_markdown as remove_originals_behind_markdown
from .canonical_resolve import resolve_canonical_markdown_file as resolve_canonical_markdown_file
from .canonical_resolve import resolve_canonical_original_file as resolve_canonical_original_file
from .canonical_result import build_canonical_chunks as build_canonical_chunks
from .canonical_result import build_canonical_failure as build_canonical_failure
from .canonical_result import build_canonical_result as build_canonical_result
from .canonical_write import is_pdf_original_path as is_pdf_original_path
from .canonical_write import persist_pdf_original_copy as persist_pdf_original_copy
from .canonical_write import write_canonical_artifact as write_canonical_artifact

logger = logging.getLogger(__name__)
