"""Folder-role and project-type heuristics plus derived first-look signals."""
from __future__ import annotations

from typing import Any

from ...core.models import FolderRole, ProjectTypeGuess
from .path_signals import (
    BUILD_DIRS,
    CONFIG_DOTFILE_EXTENSIONS,
    CONFIG_DOTFILE_NAMES,
    DATA_PIPELINE_FILES,
    GAME_FILES,
    LEARNING_DIRS,
    LEARNING_EXTENSIONS,
    MOBILE_FILES,
    NOTEBOOK_EXTENSIONS,
    WEB_EXTENSIONS,
    WEB_FILES,
)

# ---------------------------------------------------------------------------
# Heuristic scoring
# ---------------------------------------------------------------------------


def _classify_folder_role(scan: dict[str, Any]) -> tuple[FolderRole, float, str]:
    """Return (folder_role, confidence, reason)."""
    file_count = scan["file_count"]
    extensions = scan["extensions"]
    top_level_dirs = [d.lower() for d in scan["top_level_dirs"]]
    dependency_files = scan["dependency_files"]
    model_artifacts = scan["model_artifacts"]

    # --- Empty / new project ---
    if file_count == 0:
        return "empty_new_project", 0.95, "Folder is empty."

    # --- Very few files, no dependency file → likely empty/new ---
    if file_count <= 2 and not dependency_files:
        return "empty_new_project", 0.7, "Very few files and no dependency manifest found."

    # --- Algorithm / model ---
    notebook_count = sum(extensions.get(ext, 0) for ext in NOTEBOOK_EXTENSIONS)
    py_count = extensions.get(".py", 0)
    has_model_artifacts = bool(model_artifacts)
    has_training_artifacts = any(
        name in {"train.py", "train.sh", "finetune.py", "trainer_state.json"}
        for name in scan["top_level_files"]
    )
    algo_score = 0.0
    if has_model_artifacts:
        algo_score += 0.4
    if notebook_count > 0 and py_count > 0:
        algo_score += 0.3
    if "models" in top_level_dirs or "checkpoints" in top_level_dirs:
        algo_score += 0.2
    if has_training_artifacts:
        algo_score += 0.15
    if algo_score >= 0.5:
        reason = "Found model artifacts or training scripts."
        if has_model_artifacts:
            reason = f"Found model artifacts: {', '.join(model_artifacts[:3])}."
        return "algorithm_model", min(algo_score, 0.95), reason

    # --- Learning materials ---
    learning_dir_count = sum(1 for d in top_level_dirs if d in LEARNING_DIRS)
    learning_ext_count = sum(extensions.get(ext, 0) for ext in LEARNING_EXTENSIONS)
    total_learning = learning_dir_count * 5 + learning_ext_count
    if file_count > 0 and total_learning / max(file_count, 1) > 0.4:
        return (
            "learning_materials",
            0.75,
            f"Dominant learning-material indicators: {learning_dir_count} learning dirs, {learning_ext_count} document files.",
        )

    # --- Idea / scratchpad ---
    md_count = extensions.get(".md", 0)
    idea_score = 0.0
    if file_count <= 8 and not dependency_files:
        idea_score += 0.3
    if md_count >= 2 and file_count <= 15 and not dependency_files:
        idea_score += 0.4
    readme_only = file_count <= 3 and md_count >= 1
    if readme_only:
        idea_score += 0.3
    if idea_score >= 0.5:
        return (
            "idea_scratchpad",
            min(idea_score, 0.8),
            "Few files, mostly markdown/text, no dependency manifests.",
        )

    # --- Existing engineering ---
    has_dep = bool(dependency_files)
    has_src = any(d in BUILD_DIRS for d in top_level_dirs)
    code_extensions = {".py", ".ts", ".js", ".go", ".rs", ".java", ".kt", ".cs", ".rb", ".php", ".cpp", ".c", ".swift"}
    code_count = sum(extensions.get(ext, 0) for ext in code_extensions)
    eng_score = 0.0
    if has_dep:
        eng_score += 0.4
    if has_src:
        eng_score += 0.3
    if code_count >= 5:
        eng_score += 0.2
    elif code_count >= 2:
        eng_score += 0.1
    if eng_score >= 0.5:
        reason_parts = []
        if dependency_files:
            reason_parts.append(f"dependency files ({', '.join(dependency_files[:3])})")
        if has_src:
            reason_parts.append("source directories")
        if code_count:
            reason_parts.append(f"{code_count} source files")
        return (
            "existing_engineering",
            min(eng_score, 0.95),
            f"Detected {', '.join(reason_parts)}.",
        )

    # --- Mixed / uncertain ---
    return "mixed_uncertain", 0.4, "Contents do not strongly match any single category."


def _guess_project_type(
    scan: dict[str, Any],
    folder_role: FolderRole,
) -> tuple[ProjectTypeGuess, str]:
    """Best-guess at the project type from scanned contents."""
    extensions = scan["extensions"]
    top_level_files = [f.lower() for f in scan["top_level_files"]]
    top_level_dirs = [d.lower() for d in scan["top_level_dirs"]]
    dependency_files = [f.lower() for f in scan["dependency_files"]]

    if folder_role == "learning_materials":
        return "documentation", "Folder classified as learning materials."

    if folder_role == "idea_scratchpad":
        return "unknown", "Folder classified as idea scratchpad."

    if folder_role == "empty_new_project":
        return "unknown", "Empty or new project."

    if folder_role == "algorithm_model":
        if any(ext in extensions for ext in NOTEBOOK_EXTENSIONS):
            return "notebook_research", "Contains Jupyter notebooks and/or model artifacts."
        return "ml_model", "Contains model artifacts or training scripts."

    # Web app detection
    has_web_ext = sum(extensions.get(ext, 0) for ext in WEB_EXTENSIONS) > 0
    has_web_config = any(f in WEB_FILES for f in top_level_files)
    has_package_json = "package.json" in dependency_files
    if has_web_ext or has_web_config or (has_package_json and has_web_ext):
        if "next.config.js" in top_level_files or "next.config.ts" in top_level_files or "next.config.mjs" in top_level_files:
            return "web_app", "Next.js configuration detected."
        if "vite.config.ts" in top_level_files or "vite.config.js" in top_level_files:
            return "web_app", "Vite configuration detected."
        return "web_app", "Web-related file extensions or frameworks detected."

    # Mobile app detection
    has_mobile = any(f in top_level_files for f in MOBILE_FILES) or any(
        d in top_level_dirs for d in {"android", "ios", "flutter"}
    )
    if has_mobile:
        return "mobile_app", "Mobile platform files or directories detected."

    # Game detection
    has_game = any(d in top_level_dirs for d in GAME_FILES) or any(
        f.endswith(".unity") or f.endswith(".gd") for f in top_level_files
    )
    if has_game:
        return "game", "Game engine artifacts detected."

    # Data pipeline
    has_pipeline = any(d in top_level_dirs for d in DATA_PIPELINE_FILES) or any(
        "dag" in f or "pipeline" in f or "airflow" in f for f in top_level_files
    )
    if has_pipeline:
        return "data_pipeline", "Pipeline or DAG artifacts detected."

    # Config / dotfiles
    config_count = sum(extensions.get(ext, 0) for ext in CONFIG_DOTFILE_EXTENSIONS)
    has_dotfiles = any(f in CONFIG_DOTFILE_NAMES for f in top_level_files)
    total_files = scan["file_count"]
    if total_files > 0 and has_dotfiles and config_count / max(total_files, 1) > 0.5:
        return "config_dotfiles", "Dominant config/dotfile content."

    # API service
    has_api_indicators = (
        "main.py" in top_level_files
        or "app.py" in top_level_files
        or "server.py" in top_level_files
        or "api" in top_level_dirs
        or "routes" in top_level_dirs
    )
    py_count = extensions.get(".py", 0)
    if has_api_indicators and py_count >= 3:
        return "api_service", "API entry points and routes detected."

    # CLI tool
    has_cli_indicators = (
        "cli.py" in top_level_files
        or "main.go" in top_level_files
        or "main.rs" in top_level_files
        or "cli" in top_level_dirs
        or "cmd" in top_level_dirs
    )
    if has_cli_indicators:
        return "cli_tool", "CLI entry points detected."

    # Monorepo
    if len(top_level_dirs) >= 5 and len(dependency_files) >= 2:
        return "monorepo", "Multiple top-level directories with multiple dependency manifests."

    # Library / package
    has_lib = "lib" in top_level_dirs or "pkg" in top_level_dirs
    if has_lib and not has_api_indicators:
        return "library_package", "Library/package directory structure detected."

    # Fallback
    if py_count > 5:
        return "api_service", "Python-heavy project, likely a service or library."
    ts_count = extensions.get(".ts", 0) + extensions.get(".tsx", 0)
    if ts_count > 5:
        return "web_app", "TypeScript-heavy project."

    return "unknown", "Could not determine specific project type."


def _derive_entry_points(scan: dict[str, Any]) -> list[str]:
    """Derive likely entry-point paths from scan data."""
    top_files = scan["top_level_files"]
    top_dirs = scan["top_level_dirs"]
    candidates: list[str] = []
    entry_names = {
        "main.py",
        "app.py",
        "server.py",
        "index.ts",
        "index.js",
        "main.go",
        "main.rs",
        "lib.rs",
        "index.html",
        "manage.py",
        "wsgi.py",
        "asgi.py",
        "cli.py",
        "__main__.py",
    }
    for name in top_files:
        if name in entry_names:
            candidates.append(name)
    for dirname in ("src", "app", "cmd", "lib"):
        if dirname in top_dirs:
            candidates.append(f"{dirname}/")
    return candidates[:6]


def _derive_risk_zones(
    scan: dict[str, Any],
    folder_role: FolderRole,
) -> list[str]:
    """Identify potential risk zones."""
    risks: list[str] = []
    if folder_role == "existing_engineering":
        top_dirs = [d.lower() for d in scan["top_level_dirs"]]
        if "migrations" in top_dirs:
            risks.append("Database migrations present — schema changes need caution.")
        extensions = scan["extensions"]
        test_count = sum(
            extensions.get(ext, 0)
            for ext in {".test.ts", ".spec.ts", ".test.js", ".spec.js", "_test.py", ".test.py"}
        )
        if test_count == 0 and scan["file_count"] > 5:
            risks.append("No test files detected — unverified codebase.")
        if "node_modules" in top_dirs:
            risks.append("node_modules present — dependency tree may be stale.")
    if folder_role == "algorithm_model":
        risks.append("Model artifacts present — verify before retraining.")
    if folder_role == "mixed_uncertain":
        risks.append("Folder classification uncertain — manual review recommended.")
    return risks[:4]


def _derive_training_opportunities(
    scan: dict[str, Any],
    folder_role: FolderRole,
    project_type: ProjectTypeGuess,
) -> list[str]:
    """Identify training opportunities from scan + classification."""
    opportunities: list[str] = []
    if folder_role == "empty_new_project":
        opportunities.append("Fresh start — ideal for guided project scaffolding.")
    elif folder_role == "idea_scratchpad":
        opportunities.append("Turn scattered ideas into a structured implementation plan.")
    elif folder_role == "learning_materials":
        opportunities.append("Extract practice exercises from learning materials.")
    elif folder_role == "existing_engineering":
        extensions = scan["extensions"]
        test_count = sum(
            extensions.get(ext, 0)
            for ext in {".test.ts", ".spec.ts", ".test.js", ".spec.js", "_test.py", ".test.py"}
        )
        if test_count == 0:
            opportunities.append("Add first tests to existing code — high training value.")
        if project_type in {"api_service", "web_app"}:
            opportunities.append("Practice API design or endpoint implementation.")
        if project_type == "library_package":
            opportunities.append("Practice library interface design and documentation.")
    elif folder_role == "algorithm_model":
        opportunities.append("Practice model evaluation and hyperparameter tuning.")
    elif folder_role == "mixed_uncertain":
        opportunities.append("Clarify the folder purpose first, then pick a training lane.")
    return opportunities[:4]


def _derive_unknowns(
    scan: dict[str, Any],
    folder_role: FolderRole,
) -> list[str]:
    """List things we could not determine."""
    unknowns: list[str] = []
    if folder_role == "mixed_uncertain":
        unknowns.append("Exact purpose of this folder is unclear.")
    if not scan["dependency_files"]:
        unknowns.append("No dependency manifest — tech stack may be implicit.")
    extensions = scan["extensions"]
    code_extensions = {".py", ".ts", ".js", ".go", ".rs", ".java", ".kt", ".cs", ".rb", ".php"}
    if not any(extensions.get(ext, 0) > 0 for ext in code_extensions):
        unknowns.append("No recognized source-code extensions found.")
    return unknowns[:4]


def _derive_recommended_next_step(
    folder_role: FolderRole,
    project_type: ProjectTypeGuess,
    confidence: float,
) -> str:
    """§1.21 recommended_next_step based on classification."""
    if folder_role == "empty_new_project":
        return "Scaffold a new project with the first thin implementation slice."
    if folder_role == "idea_scratchpad":
        return "Pick the most promising idea and create a minimal project scaffold."
    if folder_role == "learning_materials":
        return "Choose one resource and create a practice exercise from it."
    if folder_role == "algorithm_model":
        return "Inspect the model artifacts and plan an evaluation or improvement experiment."
    if folder_role == "existing_engineering":
        if confidence >= 0.7:
            return "Explore the codebase entry points and pick the first thin training task."
        return "Explore the codebase to clarify the architecture before picking a task."
    # mixed_uncertain
    return "Manually review the folder contents and clarify the project purpose."
