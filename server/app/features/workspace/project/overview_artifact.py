"""Overview artifact rendering, Git-SHA evidence, and resource SHA resolution.

Split out of the overview module so both files stay inside the 400-line ceiling.
"""

from __future__ import annotations

import json
import subprocess  # noqa: S404 - git is invoked with an argv list, no shell
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ....core.config import child_process_environment
from ....platform.process import run_git_command
from .overview import ProjectOverview, _top_module

MAX_MERMAID_NODES = 24
MAX_MERMAID_EDGES = 30

def _yaml_scalar(value: Any) -> str:
    if isinstance(value, (int, float)):
        return str(value)
    return json.dumps(str(value), ensure_ascii=False)


def render_overview_markdown(overview: ProjectOverview) -> str:
    """Human/agent-readable 架构图 artifact: front matter + tables + mermaid."""

    lines = [
        "---",
        "artifact: trainer.project.overview",
        "version: 1",
        f"repo_url: {_yaml_scalar(overview.repo_url)}",
        f"commit_sha: {_yaml_scalar(overview.commit_sha)}",
        f"branch: {_yaml_scalar(overview.branch)}",
        f"generated_at: {_yaml_scalar(datetime.now(UTC).isoformat())}",
        f"file_count: {overview.file_count}",
        f"symbol_count: {overview.symbol_count}",
        "---",
        "",
        f"# Project Overview: {Path(overview.root).name}",
        "",
        f"- Commit: `{overview.commit_sha or 'no-commit'}`"
        + (f" (branch `{overview.branch}`)" if overview.branch else ""),
        f"- Files: {overview.file_count}, symbols: {overview.symbol_count}",
        "",
        "## Modules",
        "",
        "| module | files | symbols | languages | fan-in | fan-out |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for module in overview.modules:
        lines.append(
            f"| {module['module']} | {module['file_count']} | {module['symbol_count']} "
            f"| {', '.join(module['languages'])} | {module['fan_in']} | {module['fan_out']} |"
        )

    lines += ["", "## Dependency graph", ""]
    module_edges = overview.module_edges[:MAX_MERMAID_EDGES]
    nodes = sorted(
        {_top_module(edge["src"]) for edge in overview.edges}
        | {_top_module(edge["dst"]) for edge in overview.edges}
    )[:MAX_MERMAID_NODES]
    if nodes and module_edges:
        lines.append("```mermaid")
        lines.append("graph LR")
        for module in nodes:
            lines.append(f'  {module.replace(".", "_")}["{module}"]')
        for edge in module_edges:
            src = edge["src"].replace(".", "_")
            dst = edge["dst"].replace(".", "_")
            weight = f" |{edge['weight']}x|" if edge.get("weight", 1) > 1 else ""
            lines.append(f"  {src} -->{weight} {dst}")
        lines.append("```")
    else:
        lines.append("_No internal cross-module dependencies detected._")

    lines += ["", "## Entry points", ""]
    if overview.entry_points:
        lines += [f"- `{path}`" for path in overview.entry_points]
    else:
        lines.append("_No conventional entry file detected._")

    lines += ["", "## Hotspots", ""]
    if overview.hotspot_modules:
        lines += [
            f"- Highest fan-in: {m['module']} ({m['fan_in']} inbound)"
            for m in overview.hotspot_modules
        ]
    if overview.hotspot_files:
        lines += [
            f"- Symbol-dense: `{item['path']}` ({item['symbol_count']} symbols)"
            for item in overview.hotspot_files[:5]
        ]
    if overview.external_imports:
        lines += ["", "## External dependencies", ""]
        lines += [
            f"- `{item['module']}` ×{item['count']}" for item in overview.external_imports[:10]
        ]
    lines.append("")
    return "\n".join(lines)


def write_overview_artifact(artifact_path: Path, overview: ProjectOverview) -> Path:
    """Write the Markdown overview artifact (架构图) beside the symbol index."""

    artifact_path.parent.mkdir(parents=True, exist_ok=True)
    artifact_path.write_text(render_overview_markdown(overview), encoding="utf-8")
    return artifact_path


def evidence_git_snapshot(repo_root: str | Path) -> dict[str, Any]:
    """Git SHA→Evidence: live repo commit/branch/dirty for evidence pinning."""

    root = Path(repo_root)
    snapshot: dict[str, Any] = {"commit_sha": "", "branch": "", "dirty": False}

    def git(*args: str) -> str:
        try:
            completed = run_git_command(
                args,
                cwd=root,
                timeout=15,
                env=child_process_environment(),
            )
        except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
            return ""
        return completed.stdout.strip()

    snapshot["commit_sha"] = git("rev-parse", "HEAD")
    snapshot["branch"] = git("rev-parse", "--abbrev-ref", "HEAD")
    status = git("status", "--porcelain")
    snapshot["dirty"] = bool(status)
    if not snapshot["commit_sha"]:
        return {"commit_sha": "", "branch": "", "dirty": False}
    return snapshot


def resolve_resource_git_sha(artifact_root: Path, resource_id: str) -> str | None:
    """Commit SHA pinned for an imported project resource, server-side only.

    Reads ``<resource_id>.symbol-index.json`` written by the retired project-import
    pipeline; returns ``None`` when the resource has no such artifact.
    """

    artifact_path = artifact_root / f"{resource_id}.symbol-index.json"
    try:
        payload = json.loads(artifact_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    commit_sha = str(payload.get("commit_sha") or "").strip()
    return commit_sha or None
