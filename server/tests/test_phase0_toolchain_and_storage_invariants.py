"""Phase 0 toolchain and storage invariants: caches stay inside the library.

1. Every compiler cache the toolchain planner hands a check must already exist
   and must be keyed by the real project root: Go's ``GOTMPDIR`` was planned but
   never created, and Rust's ``CARGO_TARGET_DIR`` was derived from the sandbox
   copy, so two runs of the same project rebuilt from scratch.
2. ``resource_versions`` must refuse a duplicate (workspace, resource, version)
   at the database, not only in the service layer.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.features.library.resources.versioning import ResourceVersionStore
from app.features.verify.verifiers import CodeToolchainPlanner


def test_go_gotmpdir_created_and_rust_target_cache_stable(tmp_path: Path) -> None:
    planner = CodeToolchainPlanner()
    cache_root = tmp_path / "cache"

    go_sandbox = tmp_path / "go-sbx"
    go_file = go_sandbox / "main.go"
    go_file.parent.mkdir(parents=True, exist_ok=True)
    go_file.write_text("package main\nfunc main() {}\n", encoding="utf-8")
    (go_sandbox / "go.mod").write_text("module example.com/demo\n\ngo 1.22\n", encoding="utf-8")
    go_cmds = planner._plan_go(
        go_file,
        "main.go",
        str(go_sandbox),
        go_sandbox,
        cache_root,
        project_root_str=str(tmp_path / "real-go-proj"),
    )
    gotmp = Path(go_cmds[0].env["GOTMPDIR"])
    assert gotmp.is_dir()

    rust_project = tmp_path / "real-rust-proj"
    sbx1 = tmp_path / "rust-sbx-1"
    sbx2 = tmp_path / "rust-sbx-2"
    for sbx in (sbx1, sbx2):
        (sbx / "src").mkdir(parents=True, exist_ok=True)
        (sbx / "Cargo.toml").write_text('[package]\nname = "demo"\nversion = "0.1.0"\n', encoding="utf-8")
        (sbx / "src" / "main.rs").write_text("fn main() {}\n", encoding="utf-8")

    cmds1 = planner._plan_rust(
        sbx1 / "src" / "main.rs",
        "src/main.rs",
        str(sbx1),
        sbx1,
        cache_root,
        "fn main() {}",
        project_root_str=str(rust_project),
    )
    cmds2 = planner._plan_rust(
        sbx2 / "src" / "main.rs",
        "src/main.rs",
        str(sbx2),
        sbx2,
        cache_root,
        "fn main() {}",
        project_root_str=str(rust_project),
    )
    assert cmds1[0].env["CARGO_TARGET_DIR"] == cmds2[0].env["CARGO_TARGET_DIR"]


def test_resource_version_store_unique_monotonic_versions(tmp_path: Path) -> None:
    store = ResourceVersionStore(tmp_path / "versions.sqlite3")
    v1 = store.record_version(
        workspace_id="ws-v",
        resource_id="res-1",
        content="first version",
    )
    v2 = store.record_version(
        workspace_id="ws-v",
        resource_id="res-1",
        content="second version",
    )
    assert v1["version_id"] != v2["version_id"]

    # Direct duplicate version insert must fail with IntegrityError due to UNIQUE index.
    import sqlite3

    conn = store._connect()
    try:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """INSERT INTO resource_versions
                   (version_id, workspace_id, resource_id, content_hash, version, location, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    "rv-dup",
                    "ws-v",
                    "res-1",
                    "deadbeef",
                    1,
                    json.dumps({}),
                    datetime.now(UTC).isoformat(),
                ),
            )
    finally:
        conn.close()
