"""§1.21 / §1.21.1  Project context classification — heuristic + LLM-enhanced.

Heuristic classifier uses file counts, extension tallies, dependency-file
detection, and directory-name patterns to classify a folder into one of six
FolderRole values.  When LLM is available, the heuristic result is optionally
refined by a structured prompt.
"""
from __future__ import annotations

import logging

from .classifier_models import ProjectDiscovery, ProjectDiscoveryDecision, ProjectDiscoveryStatus
from .heuristic_classifier import classify_heuristic
from .llm_classifier import _parse_llm_response as _parse_llm_response
from .llm_classifier import classify_with_llm
from .path_signals import (
    ALGO_MODEL_EXTENSIONS,
    API_EXTENSIONS,
    BUILD_DIRS,
    CLI_EXTENSIONS,
    CONFIG_DOTFILE_EXTENSIONS,
    CONFIG_DOTFILE_NAMES,
    DATA_PIPELINE_FILES,
    DEPENDENCY_FILES,
    FUNCTION_GUIDANCE_CODE_SUFFIXES,
    GAME_FILES,
    IGNORED_SCAN_DIRS,
    LEARNING_DIRS,
    LEARNING_EXTENSIONS,
    MOBILE_FILES,
    MODEL_ARTIFACT_FILES,
    NOTEBOOK_EXTENSIONS,
    WEB_EXTENSIONS,
    WEB_FILES,
    is_code_like_current_file,
    is_code_like_entry_point,
    is_code_like_path,
)
from .project_discovery import (
    complete_project_adoption,
    discover_project,
    resolve_project_discovery,
)
from .role_and_type import _classify_folder_role as _classify_folder_role
from .role_and_type import _guess_project_type as _guess_project_type
from .workspace_scan import _scan_directory as _scan_directory

logger = logging.getLogger(__name__)

__all__ = [
    "ALGO_MODEL_EXTENSIONS",
    "API_EXTENSIONS",
    "BUILD_DIRS",
    "CLI_EXTENSIONS",
    "CONFIG_DOTFILE_EXTENSIONS",
    "CONFIG_DOTFILE_NAMES",
    "DATA_PIPELINE_FILES",
    "DEPENDENCY_FILES",
    "FUNCTION_GUIDANCE_CODE_SUFFIXES",
    "GAME_FILES",
    "IGNORED_SCAN_DIRS",
    "LEARNING_DIRS",
    "LEARNING_EXTENSIONS",
    "MOBILE_FILES",
    "MODEL_ARTIFACT_FILES",
    "NOTEBOOK_EXTENSIONS",
    "ProjectDiscovery",
    "ProjectDiscoveryDecision",
    "ProjectDiscoveryStatus",
    "WEB_EXTENSIONS",
    "WEB_FILES",
    "classify_heuristic",
    "classify_with_llm",
    "complete_project_adoption",
    "discover_project",
    "is_code_like_current_file",
    "is_code_like_entry_point",
    "is_code_like_path",
    "logger",
    "resolve_project_discovery",
]
