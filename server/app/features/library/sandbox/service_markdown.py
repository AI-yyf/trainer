"""Canonical markdown resolution, rendering and asset syncing for the sandbox."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ....core.models import LearningPlan, ResourceRecord, TrainingCardCandidateSnapshot
from ..resources.canonical import strip_front_matter
from ..resources.canonical_store import managed_workspace_root
from . import operations as ops
from .service_roots import SandboxRootsMixin

_PRESERVE_ORIGINAL_SANDBOX_EXTENSIONS = frozenset(
    {
        ".py",
        ".ts",
        ".tsx",
        ".mts",
        ".cts",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".go",
        ".rs",
        ".c",
        ".h",
        ".cpp",
        ".cc",
        ".cxx",
        ".hpp",
        ".hh",
        ".hxx",
        ".java",
        ".kt",
        ".rb",
        ".sh",
        ".bash",
        ".zsh",
        ".sql",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".csv",
        ".txt",
        ".rst",
        ".html",
        ".css",
        ".tex",
        ".xml",
    }
)


class SandboxMarkdownMixin(SandboxRootsMixin):
    """Canonical markdown resolution, rendering and asset syncing."""

    @staticmethod
    def _write_text(path: Path, content: str, *, encoding: str = "utf-8") -> None:
        ops.write_text(path, content, encoding=encoding)

    @staticmethod
    def _render_plan_markdown(
        plan: LearningPlan,
        *,
        reason: str,
        overlay: dict[str, str] | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> str:
        return ops.render_plan_markdown(
            plan,
            reason=reason,
            overlay=overlay,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )

    @staticmethod
    def _render_training_card_markdown(
        card: TrainingCardCandidateSnapshot,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> str:
        return ops.render_training_card_markdown(
            card,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )

    @staticmethod
    def _render_training_evaluation_note_markdown(
        *,
        card: TrainingCardCandidateSnapshot | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str],
        missing_requirements: list[str],
        evidence_source: str,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> str:
        return ops.render_training_evaluation_note_markdown(
            card=card,
            passed=passed,
            summary=summary,
            next_step=next_step,
            focus_area=focus_area,
            failed_checks=failed_checks,
            missing_requirements=missing_requirements,
            evidence_source=evidence_source,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )

    def _resolve_canonical_markdown_file(
        self,
        workspace_id: str,
        canonical_markdown_path: str | None,
    ) -> Path | None:
        markdown = str(canonical_markdown_path or "").strip()
        if not markdown:
            return None
        roots: list[Path] = []
        library_root = self._resolved_library_root(workspace_id)
        if library_root is not None:
            roots.append(library_root)
        managed_root = managed_workspace_root(self.data_root, workspace_id)
        if managed_root != library_root:
            roots.append(managed_root)
        workspace_root = self._resolved_workspace_path(workspace_id)
        if workspace_root is not None and workspace_root not in {library_root, managed_root}:
            roots.append(workspace_root)
        path = Path(markdown)
        if path.is_absolute():
            resolved_abs = path.resolve(strict=False)
            for base_root in roots:
                try:
                    resolved_abs.relative_to(base_root.resolve(strict=False))
                except ValueError:
                    continue
                return path if ops.path_is_file(path) else None
            return None
        candidates = [(base_root, base_root / path) for base_root in roots]
        for base_root, candidate in candidates:
            try:
                resolved_cand = candidate.resolve(strict=False)
                resolved_cand.relative_to(base_root.resolve(strict=False))
            except ValueError:
                continue
            if ops.path_is_file(candidate):
                return candidate
        return None

    def _preserves_original_sandbox_file(
        self,
        resource: ResourceRecord,
        source_path: Path | None,
    ) -> bool:
        for candidate in (
            source_path.suffix if source_path is not None else "",
            Path(resource.sandbox_path).suffix if resource.sandbox_path else "",
            Path(resource.name).suffix if resource.name else "",
        ):
            suffix = str(candidate or "").strip().lower()
            if suffix and suffix in _PRESERVE_ORIGINAL_SANDBOX_EXTENSIONS:
                return True
        return False

    def _canonical_sandbox_markdown(
        self,
        workspace_id: str,
        resource: ResourceRecord,
        source_path: Path | None,
    ) -> Path | None:
        if resource.source_items or resource.kind == "image":
            return None
        if source_path is not None and source_path.suffix.lower() in {".md", ".markdown"}:
            return None
        if self._preserves_original_sandbox_file(resource, source_path):
            return None
        return self._resolve_canonical_markdown_file(
            workspace_id,
            resource.canonical_markdown_path,
        )

    def _sync_canonical_markdown_with_assets(
        self,
        target_path: Path,
        markdown_path: Path,
    ) -> None:
        markdown_text = strip_front_matter(
            ops.read_text(markdown_path, encoding="utf-8", errors="replace")
        )
        ops.ensure_directory(target_path.parent)
        ops.write_text(target_path, markdown_text, encoding="utf-8")
        assets_dir = markdown_path.parent / "assets" / markdown_path.stem
        if not ops.path_is_dir(assets_dir):
            return
        target_assets_dir = target_path.parent / "assets" / markdown_path.stem
        if ops.path_exists(target_assets_dir):
            ops.remove_tree(target_assets_dir, ignore_errors=True)
        ops.ensure_directory(target_assets_dir)
        for asset in ops.iterdir_paths(assets_dir):
            if ops.path_is_file(asset):
                ops.copy_file(asset, target_assets_dir / asset.name)
