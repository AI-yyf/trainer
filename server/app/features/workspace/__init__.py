"""Workspace vertical slice: multi-root workspaces, read-only project access,
and SQLite-authoritative browse-only workspace admission.
"""

from app.features.workspace.project.callgraph import build_call_graph, compute_change_impact
from app.features.workspace.project.knowledge_distill import distill_project_knowledge
from app.features.workspace.project.symbols import RepoIndex, build_repo_index

from .adoption_index import ProjectAdoptionIndexService, ProjectAdoptionJobRecord
from .subject_scan import LITERATURE_DIR_MARKERS, detect_workspace_subject_family

__all__ = [
    "LITERATURE_DIR_MARKERS",
    "ProjectAdoptionIndexService",
    "ProjectAdoptionJobRecord",
    "RepoIndex",
    "build_call_graph",
    "build_repo_index",
    "compute_change_impact",
    "detect_workspace_subject_family",
    "distill_project_knowledge",
]
