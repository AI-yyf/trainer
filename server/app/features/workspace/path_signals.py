"""Filename / extension signal tables and code-like path predicates."""
from __future__ import annotations

from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Extension / filename constants
# ---------------------------------------------------------------------------

DEPENDENCY_FILES: frozenset[str] = frozenset({
    "package.json",
    "requirements.txt",
    "setup.py",
    "Pipfile",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "Gemfile",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "CMakeLists.txt",
    "Makefile",
    "bazel",
    "WORKSPACE",
    "pubspec.yaml",
    "mix.exs",
    "composer.json",
    "nuget.config",
    "*.csproj",
    "*.sln",
    "Podfile",
    "Package.swift",
})

BUILD_DIRS: frozenset[str] = frozenset({
    "src",
    "lib",
    "pkg",
    "cmd",
    "internal",
    "app",
    "dist",
    "build",
    "out",
    "bin",
    "target",
    "node_modules",
})

IGNORED_SCAN_DIRS: frozenset[str] = frozenset({
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".next",
    ".nuxt",
    ".turbo",
    "dist",
    "build",
    "out",
    "coverage",
})

LEARNING_DIRS: frozenset[str] = frozenset({
    "notes",
    "docs",
    "papers",
    "references",
    "lectures",
    "slides",
    "cheatsheets",
    "books",
    "tutorials",
    "examples",
    "exercises",
    "practice",
    "homework",
    "assignments",
    "readings",
})

LEARNING_EXTENSIONS: frozenset[str] = frozenset({
    ".pdf",
    ".epub",
    ".pptx",
    ".ppt",
    ".docx",
    ".doc",
})

ALGO_MODEL_EXTENSIONS: frozenset[str] = frozenset({
    ".py",
    ".ipynb",
    ".m",
    ".R",
    ".jl",
    ".cpp",
    ".c",
    ".java",
    ".kt",
    ".swift",
})

MODEL_ARTIFACT_FILES: frozenset[str] = frozenset({
    "model.pkl",
    "model.joblib",
    "model.pt",
    "model.h5",
    "model.onnx",
    "model.bin",
    "model.safetensors",
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "training_args.bin",
    "trainer_state.json",
})

NOTEBOOK_EXTENSIONS: frozenset[str] = frozenset({".ipynb"})

WEB_EXTENSIONS: frozenset[str] = frozenset({
    ".html",
    ".css",
    ".jsx",
    ".tsx",
    ".vue",
    ".svelte",
})

WEB_FILES: frozenset[str] = frozenset({
    "next.config.js",
    "next.config.ts",
    "next.config.mjs",
    "vite.config.ts",
    "vite.config.js",
    "webpack.config.js",
    "webpack.config.ts",
    "nuxt.config.ts",
    "nuxt.config.js",
    "angular.json",
    ".angular-cli.json",
})

API_EXTENSIONS: frozenset[str] = frozenset({
    ".py",
    ".go",
    ".rs",
    ".java",
    ".rb",
    ".php",
    ".kt",
})

CLI_EXTENSIONS: frozenset[str] = frozenset({
    ".py",
    ".go",
    ".rs",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
})

MOBILE_FILES: frozenset[str] = frozenset({
    "AndroidManifest.xml",
    "Info.plist",
    "AppDelegate.swift",
    "MainActivity.java",
    "MainActivity.kt",
    "build.gradle",
    "Podfile",
})

GAME_FILES: frozenset[str] = frozenset({
    "unity",
    "unreal",
    "godot",
    "gamemaker",
})

DATA_PIPELINE_FILES: frozenset[str] = frozenset({
    "airflow",
    "dag",
    "pipeline",
    "workflow",
    "etl",
})

CONFIG_DOTFILE_EXTENSIONS: frozenset[str] = frozenset({
    ".yaml",
    ".yml",
    ".toml",
    ".ini",
    ".cfg",
    ".conf",
    ".json",
})

CONFIG_DOTFILE_NAMES: frozenset[str] = frozenset({
    ".gitconfig",
    ".bashrc",
    ".zshrc",
    ".vimrc",
    ".tmux.conf",
    ".editorconfig",
    ".prettierrc",
    ".eslintrc",
    "settings.json",
    "preferences.json",
})

FUNCTION_GUIDANCE_CODE_SUFFIXES: frozenset[str] = frozenset({
    ".py",
    ".pyi",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".go",
    ".rs",
    ".java",
    ".kt",
    ".kts",
    ".swift",
    ".cs",
    ".cpp",
    ".cc",
    ".cxx",
    ".c",
    ".h",
    ".hpp",
    ".hh",
    ".php",
    ".rb",
    ".sh",
    ".bash",
    ".zsh",
    ".fish",
    ".ps1",
    ".sql",
    ".dart",
    ".lua",
    ".scala",
    ".ex",
    ".exs",
    ".erl",
    ".hrl",
    ".nim",
    ".zig",
    ".fs",
    ".fsx",
    ".vue",
    ".svelte",
    ".astro",
    ".ipynb",
})


def is_code_like_path(path: str | None) -> bool:
    if not path:
        return False
    normalized = str(path).replace("\\", "/").strip()
    if not normalized:
        return False
    suffix = Path(normalized).suffix.lower()
    return suffix in FUNCTION_GUIDANCE_CODE_SUFFIXES


def is_code_like_current_file(current_file: dict[str, Any] | None) -> bool:
    if not isinstance(current_file, dict):
        return False
    return is_code_like_path(str(current_file.get("path") or ""))


def is_code_like_entry_point(entry_point: str | None) -> bool:
    if not entry_point:
        return False
    normalized = str(entry_point).replace("\\", "/").strip()
    if not normalized:
        return False
    if normalized.endswith("/"):
        return True
    return is_code_like_path(normalized)
