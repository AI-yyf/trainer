"""Project overview / summary routes for already-registered code resources.

The repo root is resolved from a library ``resource_id`` or from a path inside
the workspace's managed sandbox lane
(``data_root/sandboxes/<workspace>/projects``); the deterministic overview
artifact lands under ``data_root/project-artifacts`` — durable managed storage,
never the user's workspace.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException

from ..runtime import TrainerRuntime


def build_project_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter()

    def data_root() -> Any:
        return runtime.resource_service.data_root

    def _sandbox_slug(workspace_id: str) -> str:
        safe = runtime.resource_service._safe_slug(workspace_id) or "workspace"
        return safe

    def projects_root(workspace_id: str) -> Any:
        return (
            data_root()
            / "sandboxes"
            / _sandbox_slug(workspace_id)
            / "projects"
        )

    def artifact_root() -> Any:
        return data_root() / "project-artifacts"

    def _resolve_project_repo_root(
        workspace_id: str,
        payload: dict[str, Any] | None = None,
        *,
        resource_id: str = "",
        path: str = "",
    ) -> Any:
        """Locate an imported repo root from resource_id (preferred) or path.

        Governance: a bare ``path`` is only honored inside the workspace's
        managed sandbox lane — never an arbitrary user directory.
        Accepts either a payload dict (POST) or explicit strings (GET query).
        """

        if payload is not None:
            resource_id = str(payload.get("resource_id") or "").strip()
            path = str(payload.get("path") or "").strip()
        resource_id = str(resource_id or "").strip()
        if resource_id:
            repository = getattr(runtime.resource_service, "repository", None)
            resource = None
            if repository is not None:
                for item in repository.list_resources(workspace_id):
                    if str(getattr(item, "id", "")) == resource_id:
                        resource = item
                        break
            if resource is None:
                raise HTTPException(status_code=404, detail="Project resource not found in this workspace.")
            source = str(getattr(resource, "source", "") or "").strip()
            if not source:
                raise HTTPException(status_code=422, detail="Project resource has no source path.")
            return Path(source)
        local_path = str(path or "").strip()
        if not local_path:
            raise HTTPException(status_code=400, detail="resource_id or path is required.")
        root = Path(local_path)
        lane = projects_root(workspace_id).resolve(strict=False)
        try:
            root.resolve(strict=False).relative_to(lane)
        except (OSError, ValueError) as exc:
            raise HTTPException(
                status_code=403,
                detail="Project analysis for a bare path is only available inside Trainer's managed project lane.",
            ) from exc
        return root

    @router.post("/project/overview")
    def project_overview(payload: dict) -> dict[str, object]:
        """项目概览 Artifact (架构图/模块依赖图) — deterministic, Git-SHA-pinned."""

        from ...features.workspace.project.overview import build_project_overview
        from ...features.workspace.project.overview_artifact import (
            evidence_git_snapshot,
            write_overview_artifact,
        )
        from ...features.workspace.project.symbols import build_repo_index
        from ...features.workspace.provisioning import is_virtual_study_project_path

        workspace_id = str(payload.get("workspace_id") or "").strip()
        if not workspace_id:
            raise HTTPException(status_code=400, detail="workspace_id is required.")
        provisioning = runtime.get_project_provisioning(workspace_id)
        study_path = str(
            (provisioning.project_path if provisioning is not None else "")
            or payload.get("project_path")
            or runtime.resolve_workspace_path(workspace_id)
            or ""
        ).strip()
        if is_virtual_study_project_path(study_path) and not str(payload.get("resource_id") or "").strip():
            return {
                "ok": True,
                "folderless_study_project": True,
                "resource_id": None,
                "project_path": study_path,
                "repo_root": study_path,
                "commit_sha": "",
                "branch": "",
                "dirty": False,
                "artifact_path": None,
                "file_count": 0,
                "symbol_count": 0,
                "module_count": 0,
                "edge_count": 0,
                "module_edges": [],
                "entry_points": [],
                "hotspot_modules": [],
                "modules": [],
            }
        repo_root = _resolve_project_repo_root(workspace_id, payload)
        if not repo_root.is_dir():
            raise HTTPException(status_code=422, detail=f"Project directory is missing: {repo_root}")

        resource_id = str(payload.get("resource_id") or "").strip()
        repo_index = build_repo_index(repo_root)
        snapshot = evidence_git_snapshot(repo_root)
        commit_sha = str(snapshot.get("commit_sha") or "")
        overview = build_project_overview(
            repo_root,
            repo_index,
            repo_url=str(payload.get("repo_url") or ""),
            commit_sha=commit_sha,
            branch=str(snapshot.get("branch") or ""),
        )
        artifact_name = resource_id or repo_root.name
        artifact_path = write_overview_artifact(
            artifact_root() / f"{artifact_name}.overview.md",
            overview,
        )
        return {
            "ok": True,
            "resource_id": resource_id or None,
            "repo_root": str(repo_root),
            "commit_sha": commit_sha,
            "branch": snapshot.get("branch") or "",
            "dirty": snapshot.get("dirty", False),
            "artifact_path": artifact_path.as_posix(),
            "file_count": overview.file_count,
            "symbol_count": overview.symbol_count,
            "module_count": len(overview.modules),
            "edge_count": len(overview.edges),
            "module_edges": overview.module_edges[:20],
            "entry_points": overview.entry_points,
            "hotspot_modules": overview.hotspot_modules,
            "modules": overview.modules[:40],
        }

    @router.get("/project/summary")
    def project_summary(
        workspace_id: str,
        resource_id: str = "",
        path: str = "",
    ) -> dict[str, object]:
        """项目详情单次取数: 结构/入口/调用边/分析提供者 — 有界且诚实标注局限。"""

        from ...features.workspace.project.callgraph import build_call_graph
        from ...features.workspace.project.overview import build_project_overview
        from ...features.workspace.project.overview_artifact import evidence_git_snapshot
        from ...features.workspace.project.symbols import build_repo_index

        if not workspace_id.strip():
            raise HTTPException(status_code=400, detail="workspace_id is required.")
        if not resource_id.strip() and not path.strip():
            raise HTTPException(status_code=400, detail="resource_id or path is required.")
        repo_root = _resolve_project_repo_root(
            workspace_id.strip(), resource_id=resource_id, path=path
        )
        if not repo_root.is_dir():
            raise HTTPException(status_code=422, detail=f"Project directory is missing: {repo_root}")

        repo_index = build_repo_index(repo_root)
        snapshot = evidence_git_snapshot(repo_root)
        overview = build_project_overview(
            repo_root,
            repo_index,
            commit_sha=str(snapshot.get("commit_sha") or ""),
            branch=str(snapshot.get("branch") or ""),
        )
        graph = build_call_graph(repo_root, repo_index)
        top_modules = sorted(
            overview.modules, key=lambda item: (-item["symbol_count"], item["module"])
        )[:8]
        limitations: list[str] = []
        if graph.truncated:
            limitations.append("Call graph truncated at the provider edge cap.")
        if repo_index.truncated_files:
            limitations.append("Repository walk hit the file cap; counts are partial.")
        return {
            "ok": True,
            "resource_id": resource_id.strip() or None,
            "commit_sha": snapshot.get("commit_sha") or None,
            "branch": snapshot.get("branch") or None,
            "file_count": len(repo_index.files),
            "symbol_count": len(repo_index.symbols),
            "module_count": len(overview.modules),
            "modules": top_modules,
            "entry_points": overview.entry_points[:8],
            "callgraph": {
                "edge_count": len(graph.edges),
                "unresolved_caller_count": sum(
                    len(entries) for entries in graph.unresolved_by_symbol.values()
                ),
            },
            "analysis": [
                {
                    "provider": "ast_callgraph",
                    "available": True,
                    "reason": "",
                    "confidence": "ast_structural",
                    "edge_count": len(graph.edges),
                },
                {
                    "provider": "vscode_host_lsp",
                    "available": True,
                    "reason": "IDE-native diagnostics/symbols/references/definitions served by VS Code host.",
                    "confidence": "host_lsp",
                    "edge_count": 0,
                },
            ],
            "limitations": limitations,
        }

    return router
