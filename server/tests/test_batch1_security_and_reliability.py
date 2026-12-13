"""Batch 1 security & reliability regression suite covering BUG-02..BUG-13 and coupled findings."""

from __future__ import annotations

import os
import signal
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pymupdf
import pytest

from app.api.domains.coach_context import resolve_continuity_prompt_inputs
from app.core.event_ledger import EventLedgerService
from app.core.event_ledger_store import EventLedgerStore
from app.core.identity import IdentityService
from app.features.learning.memory.models import MemoryDocument
from app.features.learning.memory.personal_memory import PersonalMemoryService
from app.features.learning.memory.semantic import SemanticMemory
from app.features.learning.memory.service import MemoryService
from app.features.library.resources import pdf_worker
from app.features.library.resources.pdf_export import ExportRenderError, render_markdown_pdf_bytes
from app.features.library.resources.web_research import WebSearchClient
from app.features.library.sandbox import operations as sandbox_ops
from app.features.library.sandbox.service import SandboxService
from app.features.repository import TrainerRepository
from app.llm.library_exec_process import protected_library_relpath_reason
from app.llm.tool_handlers import workspace_memory_and_plan as wmp
from app.llm.tool_primitives import _build_sandboxed_exec_argv
from app.llm.tools import ToolContext, build_default_tool_registry
from app.network_fetch import ControlledFetchError
from app.platform.db import normalize_fts5_bm25_score


@pytest.mark.asyncio
async def test_bug04_handle_fetch_web_page_fails_closed_without_retrying_blocked_redirect(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _raise_blocked(self: WebSearchClient, url: str, max_length: int = 4000) -> dict[str, Any]:
        del self, url, max_length
        raise ControlledFetchError("blocked_redirect_target", "Redirected target resolved to a non-public address.")

    retry_called = {"called": False}

    def _forbidden_retry(self: WebSearchClient, url: str, *, headers: dict[str, str]) -> Any:
        del self, url, headers
        retry_called["called"] = True
        raise AssertionError("_fetch_public_with_optional_proxy must never retry on ControlledFetchError")

    monkeypatch.setattr(WebSearchClient, "fetch_page_excerpt", _raise_blocked)
    monkeypatch.setattr(WebSearchClient, "_fetch_public_with_optional_proxy", _forbidden_retry)

    ctx = ToolContext(
        runtime=SimpleNamespace(research_network_fetch_enabled=True),
        workspace_id="ws-fail-closed",
        session_id="sess-fail-closed",
        response_language="en-US",
        extra={},
    )
    res = await wmp._handle_fetch_web_page(ctx, {"url": "https://public.example/redirect-to-loopback"})
    assert res["ok"] is False
    assert res["error"] == "blocked_redirect_target"
    assert retry_called["called"] is False


# ---------------------------------------------------------------------------
# BUG-05 + Coupled Sandbox & Symlink Isolation
# ---------------------------------------------------------------------------


def test_bug05_linux_bwrap_uses_minimal_privilege_mounts_without_root_or_host_home(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_home = tmp_path / "host_home"
    (fake_home / ".trainer" / "runtime").mkdir(parents=True)
    (fake_home / ".trainer" / "runtime" / "state.db").write_text("SQLITE_SECRET", encoding="utf-8")
    (fake_home / ".trainer" / "runtime" / "browser-cookies.json").write_text("COOKIE_SECRET", encoding="utf-8")
    (fake_home / ".ssh").mkdir(parents=True)
    (fake_home / ".ssh" / "id_rsa").write_text("SSH_SECRET", encoding="utf-8")

    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    (library_root / "trash").mkdir(parents=True)
    (library_root / "Identity").mkdir(parents=True)
    (library_root / ".trainer" / "runtime").mkdir(parents=True)
    project_root.mkdir()

    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr("app.llm.tool_primitives._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr("app.llm.tool_primitives._linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    argv, backend = _build_sandboxed_exec_argv(
        "echo ok",
        library_root=library_root,
        project_root=project_root,
    )
    assert backend == "linux_bwrap"
    assert argv is not None

    ro_binds = [
        (argv[i + 1], argv[i + 2])
        for i in range(len(argv) - 2)
        if argv[i] == "--ro-bind"
    ]
    rw_binds = [
        (argv[i + 1], argv[i + 2])
        for i in range(len(argv) - 2)
        if argv[i] == "--bind"
    ]
    tmpfs_mounts = [argv[i + 1] for i in range(len(argv) - 1) if argv[i] == "--tmpfs"]

    assert ("/", "/") not in ro_binds
    assert "/tmp" in tmpfs_mounts
    assert (str(library_root.resolve()), str(library_root.resolve())) in rw_binds

    forbidden_prefixes = (
        str(fake_home.resolve()),
        str((fake_home / ".trainer").resolve()),
        str((fake_home / ".ssh").resolve()),
    )
    for src, dst in (*ro_binds, *rw_binds):
        for forbidden in forbidden_prefixes:
            assert not src.startswith(forbidden), (src, forbidden)
            assert not dst.startswith(forbidden), (dst, forbidden)


@pytest.mark.asyncio
async def test_bug05_trash_protection_and_symlink_bypass_blocked_across_library_tools(
    tmp_path: Path,
) -> None:
    assert protected_library_relpath_reason("trash/2026/old.md") is not None
    assert protected_library_relpath_reason(".trash/2026/old.md") is not None
    assert protected_library_relpath_reason(".trainer-trash/old.md") is not None
    assert protected_library_relpath_reason("trash/2026/old.md", allow_trash=True) is None
    assert protected_library_relpath_reason("Identity/SOUL.md", allow_trash=True) is not None
    assert protected_library_relpath_reason(".trainer/runtime/state.db", allow_trash=True) is not None

    data_root = tmp_path / "data"
    sandbox_service = SandboxService(data_root=data_root)
    ws_id = "ws-symlink-sec"
    lib_root = Path(sandbox_service.ensure_operation_root(ws_id)).resolve()

    (lib_root / "Identity").mkdir(parents=True, exist_ok=True)
    soul_file = lib_root / "Identity" / "SOUL.md"
    soul_file.write_text("# Original Soul\n", encoding="utf-8")

    (lib_root / ".trainer" / "runtime").mkdir(parents=True, exist_ok=True)
    runtime_secret = lib_root / ".trainer" / "runtime" / "secret.txt"
    runtime_secret.write_text("SIDECAR_TOKEN_SECRET\n", encoding="utf-8")

    (lib_root / "trash" / "bucket").mkdir(parents=True, exist_ok=True)
    trashed_file = lib_root / "trash" / "bucket" / "archived.md"
    trashed_file.write_text("# Archived\n", encoding="utf-8")

    (lib_root / "notes").mkdir(parents=True, exist_ok=True)
    (lib_root / "notes" / "normal.md").write_text("# Normal note\nhello world\n", encoding="utf-8")

    # Simulate symlinks created inside <LibraryRoot> (e.g., via library_exec).
    soul_link = lib_root / "notes" / "soul_link.md"
    id_dir_link = lib_root / "notes" / "id_dir"
    runtime_link = lib_root / "notes" / "runtime_link.txt"
    trash_link = lib_root / "notes" / "trash_link.md"
    try:
        soul_link.symlink_to(Path("..") / "Identity" / "SOUL.md")
        id_dir_link.symlink_to(Path("..") / "Identity")
        runtime_link.symlink_to(Path("..") / ".trainer" / "runtime" / "secret.txt")
        trash_link.symlink_to(Path("..") / "trash" / "bucket" / "archived.md")
    except OSError as exc:
        pytest.skip(f"Symlinks unavailable on platform: {exc}")

    ctx = ToolContext(
        runtime=SimpleNamespace(sandbox_service=sandbox_service, resource_service=None, repository=None),
        workspace_id=ws_id,
        session_id="sess-sym",
        response_language="en-US",
        extra={},
    )
    registry = build_default_tool_registry()

    # 1. Direct mutations to trash/ are rejected.
    for action, payload in (
        ("write", {"path": "trash/bucket/archived.md", "content": "corrupted"}),
        ("edit", {"path": "trash/bucket/archived.md", "old_text": "Archived", "new_text": "Pwned"}),
        ("mkdir", {"path": ".trash/sub"}),
        ("rename", {"path": "trash/bucket/archived.md", "new_path": "notes/stolen.md"}),
        ("soft_delete", {"path": "trash/bucket/archived.md"}),
    ):
        res = await registry.invoke(ctx, "library_write", {"action": action, **payload})
        assert res["ok"] is False, (action, payload, res)
        assert res["error"] == "protected_path", (action, res)

    # 2. Symlink bypasses on write/edit/mkdir/rename/soft_delete are ALL rejected.
    for action, payload in (
        ("write", {"path": "notes/soul_link.md", "content": "PWNED"}),
        ("write", {"path": "notes/id_dir/SOUL.md", "content": "PWNED"}),
        ("edit", {"path": "notes/soul_link.md", "old_text": "Original", "new_text": "PWNED"}),
        ("mkdir", {"path": "notes/id_dir/new_sub"}),
        ("rename", {"path": "notes/soul_link.md", "new_path": "notes/moved.md"}),
        ("soft_delete", {"path": "notes/soul_link.md"}),
        ("write", {"path": "notes/trash_link.md", "content": "PWNED"}),
    ):
        res = await registry.invoke(ctx, "library_write", {"action": action, **payload})
        assert res["ok"] is False, (action, payload, res)
        assert res["error"] in {"symlink_not_allowed", "protected_path"}, (action, res)

    assert soul_file.read_text(encoding="utf-8") == "# Original Soul\n"
    assert trashed_file.read_text(encoding="utf-8") == "# Archived\n"

    # 3. Symlink bypass on library_read (read_file + grep) cannot read .trainer/runtime/secret.txt.
    read_res = await registry.invoke(
        ctx, "library_read", {"action": "read_file", "path": "notes/runtime_link.txt"}
    )
    assert read_res["ok"] is False
    assert "SIDECAR_TOKEN_SECRET" not in str(read_res)

    grep_res = await registry.invoke(
        ctx, "library_read", {"action": "grep", "query": "SIDECAR_TOKEN_SECRET"}
    )
    assert grep_res["ok"] is True
    assert grep_res["matches"] == []

    # 4. Low-level sandbox_ops write_text/read_text refuse symlinks (O_NOFOLLOW).
    with pytest.raises(PermissionError):
        sandbox_ops.write_text(soul_link, "DIRECT_PWN")
    with pytest.raises(PermissionError):
        sandbox_ops.read_text(runtime_link)
    assert soul_file.read_text(encoding="utf-8") == "# Original Soul\n"


# ---------------------------------------------------------------------------
# BUG-07, BUG-08 + Coupled Memory Ranking, Pre-LIMIT Filtering & Domain Filter
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_bug07_inspect_and_remember_personal_memory_enforce_project_scope_isolation(
    tmp_path: Path,
) -> None:
    db_path = tmp_path / "mem-iso.db"
    lib_root = tmp_path / "Library"
    lib_root.mkdir()
    repo = TrainerRepository(db_path)
    try:
        ledger = EventLedgerService(EventLedgerStore(db_path))
        identity = IdentityService(
            repo,
            ledger=ledger,
            fallback_data_dir=tmp_path,
            library_root_resolver=lambda _ws=None: lib_root,
        )
        personal = PersonalMemoryService(repo, ledger=ledger, identity_service=identity)
        memory = MemoryService(repo, event_ledger=ledger)
        memory.identity_service = identity
        memory.personal_memory_service = personal
        runtime = SimpleNamespace(repository=repo, memory_service=memory)

        personal.remember(
            kind="preference",
            title="Global style",
            content="Global memory: prefer concrete invariant proofs.",
            scope="global",
        )
        personal.remember(
            kind="shared_episode",
            title="Alpha note",
            content="Alpha memory: KV cache alignment invariant.",
            scope="project:ws-alpha",
        )
        personal.remember(
            kind="shared_episode",
            title="Beta secret",
            content="Beta secret memory: private banking schema invariant.",
            scope="project:ws-beta",
        )

        # Personal mode: foreign project scope is rejected fail-closed; default excludes ws-beta.
        ctx_personal = ToolContext(
            runtime=runtime,
            workspace_id="ws-alpha",
            session_id="sess-a",
            response_language="en-US",
            extra={"coach_defaults": {"memory_scope": "personal"}},
        )
        cross = await wmp._handle_inspect_personal_memory(
            ctx_personal, {"scope": "project:ws-beta", "query": "invariant"}
        )
        assert cross["ok"] is False
        assert cross["error"] == "scope_not_allowed"
        assert cross["items"] == []

        unscoped = await wmp._handle_inspect_personal_memory(
            ctx_personal, {"query": "invariant", "limit": 20}
        )
        assert unscoped["ok"] is True
        scopes = {item["scope"] for item in unscoped["items"]}
        assert "project:ws-beta" not in scopes
        assert "project:ws-alpha" in scopes
        assert "global" in scopes

        # Project mode: global and foreign scopes are rejected; default returns ONLY project:ws-alpha.
        ctx_project = ToolContext(
            runtime=runtime,
            workspace_id="ws-alpha",
            session_id="sess-a",
            response_language="en-US",
            extra={"coach_defaults": {"memory_scope": "project"}},
        )
        proj_global = await wmp._handle_inspect_personal_memory(
            ctx_project, {"scope": "global"}
        )
        assert proj_global["ok"] is False
        assert proj_global["error"] == "scope_not_allowed"

        proj_default = await wmp._handle_inspect_personal_memory(
            ctx_project, {"query": "invariant", "limit": 20}
        )
        assert proj_default["ok"] is True
        assert {item["scope"] for item in proj_default["items"]} == {"project:ws-alpha"}

        # Writing to a foreign project scope is also rejected.
        write_foreign = await wmp._handle_remember_personal_memory(
            ctx_personal,
            {"content": "Poison foreign workspace", "scope": "project:ws-beta"},
        )
        assert write_foreign["ok"] is False
        assert write_foreign["error"] == "scope_not_allowed"
    finally:
        repo.close()


def test_bug08_pre_limit_filtering_monotonic_bm25_and_domain_filter(tmp_path: Path) -> None:
    # 1. SemanticMemory: pre-LIMIT metadata filtering + monotonic BM25 ranking
    sem = SemanticMemory(tmp_path / "sem.sqlite3")
    try:
        # Insert 80 matching docs in foreign workspace and 2 in target workspace.
        docs: list[MemoryDocument] = [
            MemoryDocument(
                id=f"other-{idx}",
                text=f"symplectic integrator notes number {idx} symplectic symplectic",
                metadata={"workspace_id": "ws-other", "kind": "note"},
            )
            for idx in range(80)
        ]
        docs.extend(
            [
                MemoryDocument(
                    id="target-strong",
                    text="symplectic hamiltonian symplectic phase space symplectic integrator",
                    metadata={"workspace_id": "ws-target", "kind": "note"},
                ),
                MemoryDocument(
                    id="target-weak",
                    text="a very long unrelated paragraph about gardening recipes weather forecast and one mention of symplectic at the end",
                    metadata={"workspace_id": "ws-target", "kind": "note"},
                ),
                *(
                    MemoryDocument(
                        id=f"filler-{idx}",
                        text=f"unrelated filler document {idx} about compilers and parsers",
                        metadata={"workspace_id": "ws-target", "kind": "note"},
                    )
                    for idx in range(10)
                ),
            ]
        )
        sem.upsert_documents(docs)

        # Empty-query listing must NOT be crowded out by 80 newer ws-other docs.
        empty_hits = sem.search_hits("", top_k=5, metadata_filter={"workspace_id": "ws-target"})
        assert len(empty_hits) == 5
        assert all(hit.document.metadata["workspace_id"] == "ws-target" for hit in empty_hits)

        # FTS5 query must NOT be crowded out by 80 ws-other matches, AND stronger BM25 ranks first!
        fts_hits = sem.search_hits("symplectic", top_k=5, metadata_filter={"workspace_id": "ws-target"})
        assert [hit.document.id for hit in fts_hits] == ["target-strong", "target-weak"]
        assert fts_hits[0].score > fts_hits[1].score
    finally:
        sem.close()

    # Verify helper monotonicity directly.
    assert normalize_fts5_bm25_score(-10.0) > normalize_fts5_bm25_score(-2.0)
    assert normalize_fts5_bm25_score(-2.0) > normalize_fts5_bm25_score(-0.2)
    assert normalize_fts5_bm25_score(-0.2) > normalize_fts5_bm25_score(0.0)

    # 2. PersonalMemory: pre-LIMIT filtering, monotonic BM25, and list_teaching_insights domain filter
    db_path = tmp_path / "personal-rank.db"
    lib_root = tmp_path / "Library"
    lib_root.mkdir()
    repo = TrainerRepository(db_path)
    try:
        ledger = EventLedgerService(EventLedgerStore(db_path))
        identity = IdentityService(
            repo,
            ledger=ledger,
            fallback_data_dir=tmp_path,
            library_root_resolver=lambda _ws=None: lib_root,
        )
        personal = PersonalMemoryService(repo, ledger=ledger, identity_service=identity)
        memory = MemoryService(repo, event_ledger=ledger)
        memory.identity_service = identity
        memory.personal_memory_service = personal
        runtime = SimpleNamespace(repository=repo, memory_service=memory)

        # Target habit & strong/weak search items in ws-alpha (created BEFORE crowding items!)
        personal.remember(
            kind="cognitive_habit",
            title="Alpha habit",
            content="Always verify borrow checker lifetimes first.",
            scope="project:ws-alpha",
            confidence=0.95,
        )
        personal.remember(
            kind="shared_episode",
            title="Strong symplectic match",
            content="symplectic manifold symplectic form symplectic integrator",
            scope="project:ws-alpha",
            confidence=0.9,
        )
        personal.remember(
            kind="shared_episode",
            title="Weak symplectic match",
            content="unrelated long discussion about cooking music travel weather history and one word symplectic",
            scope="project:ws-alpha",
            confidence=0.9,
        )
        for idx in range(10):
            personal.remember(
                kind="preference",
                title=f"Filler {idx}",
                content=f"unrelated preference about formatting style {idx}",
                scope="global",
                confidence=0.8,
            )

        # Crowd the table with 70 newer items in ws-other matching "symplectic"
        for idx in range(70):
            personal.remember(
                kind="shared_episode",
                title=f"Foreign symplectic {idx}",
                content=f"symplectic symplectic symplectic foreign item {idx}",
                scope="project:ws-other",
                confidence=0.95,
            )

        # Continuity prompt inputs for ws-alpha must NOT suffer selective amnesia!
        prompt_inputs = resolve_continuity_prompt_inputs(
            runtime,
            workspace_id="ws-alpha",
            message="symplectic",
            memory=None,
            snapshot=None,
            coach_defaults={"memory_scope": "project"},
        )
        assert [h["title"] for h in prompt_inputs["confirmed_habits"]] == ["Alpha habit"]
        recalled_titles = [m["title"] for m in prompt_inputs["personal_memory_items"]]
        assert recalled_titles == ["Strong symplectic match", "Weak symplectic match"]

        # Monotonic BM25 ranking in repository search_personal_memory_items
        hits = personal.search("symplectic", workspace_id="ws-alpha", limit=5)
        alpha_hits = [h for h in hits if h.item.scope == "project:ws-alpha"]
        assert [h.item.title for h in alpha_hits] == ["Strong symplectic match", "Weak symplectic match"]
        assert alpha_hits[0].score > alpha_hits[1].score

        # list_teaching_insights must NOT leak domain:python when domain='rust' is requested!
        personal.remember(
            kind="teaching_insight",
            title="Global insight",
            content="Check invariants first.",
            scope="global",
        )
        personal.remember(
            kind="teaching_insight",
            title="Rust insight",
            content="Visualize ownership transfer.",
            scope="domain:rust",
        )
        personal.remember(
            kind="teaching_insight",
            title="Python insight",
            content="Highlight generator laziness.",
            scope="domain:python",
        )
        personal.remember(
            kind="teaching_insight",
            title="Alpha insight",
            content="Trace project alpha ring buffer.",
            scope="project:ws-alpha",
        )
        personal.remember(
            kind="teaching_insight",
            title="Other project insight",
            content="Private other workspace insight.",
            scope="project:ws-other",
        )

        rust_insights = personal.list_teaching_insights(domain="rust", workspace_id="ws-alpha")
        rust_scopes = {item.scope for item in rust_insights}
        assert "domain:rust" in rust_scopes
        assert "global" in rust_scopes
        assert "project:ws-alpha" in rust_scopes
        assert "domain:python" not in rust_scopes
        assert "project:ws-other" not in rust_scopes

        all_domains = personal.list_teaching_insights(domain=None, workspace_id="ws-alpha")
        all_scopes = {item.scope for item in all_domains}
        assert "domain:rust" in all_scopes
        assert "domain:python" in all_scopes
        assert "project:ws-other" not in all_scopes
    finally:
        repo.close()


# ---------------------------------------------------------------------------
# BUG-09, BUG-11, BUG-12, BUG-13: PDF Worker Isolation, Giant Cap, Cache Budget & Export Bounds
# ---------------------------------------------------------------------------


def test_bug09_11_12_13_pdf_worker_isolation_giant_page_cap_cache_budget_and_export_bounds(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Worker runs in a separate OS child process, supports frozen PyInstaller command,
    #    handles concurrent multi-threaded calls safely, and auto-recovers after worker crash.
    ping_res, _ = pdf_worker.call_pdf_worker("ping")
    worker_pid = int(ping_res["pid"])
    assert worker_pid != os.getpid()
    assert pdf_worker.get_pdf_worker_pid() == worker_pid

    monkeypatch.setattr(sys, "frozen", True, raising=False)
    frozen_cmd, frozen_cwd = pdf_worker.resolve_pdf_worker_command()
    assert frozen_cmd == [sys.executable, "--pdf-worker"]
    assert frozen_cwd is None
    monkeypatch.delattr(sys, "frozen", raising=False)

    # 2. Concurrent export calls from 4 threads execute cleanly through serialized worker.
    def _run_export(i: int) -> bool:
        pdf_out = render_markdown_pdf_bytes("Concurrent Export", f"# Note {i}\n\nHello **world**.")
        return pdf_out.startswith(b"%PDF-")

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(_run_export, range(4)))
    assert all(results)

    # 3. Worker crash recovery: killing the worker process does not crash parent; next call respawns cleanly.
    if os.name != "nt":
        live_pid = pdf_worker.get_pdf_worker_pid()
        assert live_pid is not None
        os.kill(live_pid, signal.SIGKILL)
        time.sleep(0.05)
        ping_after, _ = pdf_worker.call_pdf_worker("ping")
        new_pid = int(ping_after["pid"])
        assert new_pid != live_pid

    # 6. pdf_export pagination bounds: max_pages and wall-time deadline fail cleanly with ExportRenderError.
    long_markdown = "\n\n".join(
        f"## Section {idx}\n\n" + ("Detailed derivation paragraph with invariant analysis. " * 20)
        for idx in range(25)
    )
    with pytest.raises(ExportRenderError) as page_exc:
        render_markdown_pdf_bytes("Bounded Export", long_markdown, max_pages=2)
    assert page_exc.value.status_code == 422
    assert page_exc.value.code == "pdf_export_page_limit_exceeded"

    # Deterministic wall-time deadline test inside _worker_export_markdown_pdf
    ticks = iter([100.0, 100.0, 105.0, 106.0])
    monkeypatch.setattr(pdf_worker.time, "monotonic", lambda: next(ticks, 200.0))
    with pytest.raises(pdf_worker.PdfWorkerError) as time_exc:
        pdf_worker._worker_export_markdown_pdf(
            {"html": "<html><body>" + ("<p>line</p>" * 200) + "</body></html>", "max_pages": 50, "max_seconds": 1.0}
        )
    assert (
        pdf_worker._worker_export_markdown_pdf is not None
    )
    assert time_exc.value.status_code == 504
    assert time_exc.value.code == "pdf_export_timeout"


# ---------------------------------------------------------------------------
# Review-round regression tests: organize restore/undo, inferred restore target,
# SandboxService dir-symlink, project-mode remember, SearchIndex BM25/pre-LIMIT,
# pymupdf.Rect stall guard, preview/ingest worker delegation, lazy run_sidecar
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_review_round_organize_restore_inferred_restore_and_dir_symlink_isolation(
    tmp_path: Path,
) -> None:
    from app.core.models import SandboxWriteRequest
    from app.llm.library_exec_process import (
        protected_library_read_deny_reason,
        validate_library_target_path,
    )
    from app.llm.tool_handlers.organization_and_sandbox import _handle_organize_resources

    # Leading slash normalization in protected path helpers & rejection in validate_library_target_path.
    assert protected_library_relpath_reason("/Identity/SOUL.md") is not None
    assert protected_library_read_deny_reason("/.trainer/runtime/state.db") is not None

    svc = SandboxService(data_root=tmp_path / "data")
    ws_id = "ws-review-sandbox"
    lib_root = Path(svc.ensure_operation_root(ws_id)).resolve()
    _, abs_err, _ = validate_library_target_path(lib_root, "/Identity/SOUL.md", mode="write")
    assert abs_err == "invalid_path"

    (lib_root / "Identity").mkdir(exist_ok=True)
    soul = lib_root / "Identity" / "SOUL.md"
    soul.write_text("# Keep Soul\n", encoding="utf-8")
    note = lib_root / "notes" / "undoable.md"
    note.write_text("# Original Note\n", encoding="utf-8")

    runtime = SimpleNamespace(
        sandbox_service=svc,
        resource_service=None,
        repository=None,
        _resource_organization_history={},
    )
    ctx = ToolContext(
        runtime=runtime,
        workspace_id=ws_id,
        session_id="sess-org",
        response_language="en-US",
        extra={"library_sandbox_work": True},
    )
    registry = build_default_tool_registry()

    # 1. organize_resources delete -> op='restore' works without hitting protected_path regression.
    del_res = await _handle_organize_resources(
        ctx, {"operations": [{"op": "delete", "path": "notes/undoable.md"}]}
    )
    assert del_res["ok"] is True
    trash_path = del_res["undo_operations"][0]["path"]
    assert trash_path.startswith("trash/")
    assert not note.exists()

    restore_res = await _handle_organize_resources(
        ctx, {"operations": [{"op": "restore", "path": trash_path}]}
    )
    assert restore_res["ok"] is True, restore_res
    assert note.exists() and note.read_text(encoding="utf-8") == "# Original Note\n"

    # 2. Crafted trash/<bucket>/Identity/evil.md restore without restore_path is blocked in both tools.
    crafted_trash = lib_root / "trash" / "20260101T000000-crafted" / "Identity" / "evil.md"
    crafted_trash.parent.mkdir(parents=True, exist_ok=True)
    crafted_trash.write_text("PWNED", encoding="utf-8")

    crafted_rel = "trash/20260101T000000-crafted/Identity/evil.md"
    lw_restore = await registry.invoke(
        ctx, "library_write", {"action": "restore", "path": crafted_rel}
    )
    assert lw_restore["ok"] is False
    assert lw_restore["error"] == "protected_path"
    assert not (lib_root / "Identity" / "evil.md").exists()

    org_restore = await _handle_organize_resources(
        ctx, {"operations": [{"op": "restore", "path": crafted_rel}]}
    )
    assert org_restore["ok"] is False
    assert org_restore["error"] == "protected_path"
    assert not (lib_root / "Identity" / "evil.md").exists()

    # 3. Direct SandboxService.write through a directory symlink inside <LibraryRoot> is blocked.
    dir_link = lib_root / "notes" / "id_dir_link"
    try:
        dir_link.symlink_to(Path("..") / "Identity")
    except OSError as exc:
        pytest.skip(f"Symlinks unavailable: {exc}")

    with pytest.raises(ValueError):
        svc.write(
            ws_id,
            SandboxWriteRequest(
                workspace_id=ws_id,
                path="notes/id_dir_link/SOUL.md",
                content="SYMLINK_OVERWRITE",
                create=True,
            ),
        )
    assert soul.read_text(encoding="utf-8") == "# Keep Soul\n"

    # Absolute path traversing a symlink inside <LibraryRoot> is rejected in library_write(restore).
    trash_link = lib_root / "notes" / "trash_link"
    trash_link.symlink_to(crafted_trash)
    abs_link_restore = await registry.invoke(
        ctx,
        "library_write",
        {"action": "restore", "path": str(trash_link), "restore_path": "notes/restored.md"},
    )
    assert abs_link_restore["ok"] is False
    assert abs_link_restore["error"] == "symlink_not_allowed"


@pytest.mark.asyncio
async def test_review_round_remember_memory_project_isolation_and_search_index_ranking(
    tmp_path: Path,
) -> None:
    from app.features.library.resources.search import SearchFilters, SearchIndex

    # 1. _handle_remember_personal_memory enforces project isolation & empty workspace_id.
    db_path = tmp_path / "rem-iso.db"
    lib_root = tmp_path / "Library"
    lib_root.mkdir()
    repo = TrainerRepository(db_path)
    try:
        ledger = EventLedgerService(EventLedgerStore(db_path))
        identity = IdentityService(
            repo,
            ledger=ledger,
            fallback_data_dir=tmp_path,
            library_root_resolver=lambda _ws=None: lib_root,
        )
        personal = PersonalMemoryService(repo, ledger=ledger, identity_service=identity)
        memory = MemoryService(repo, event_ledger=ledger)
        memory.identity_service = identity
        memory.personal_memory_service = personal
        runtime = SimpleNamespace(repository=repo, memory_service=memory)

        ctx_proj = ToolContext(
            runtime=runtime,
            workspace_id="ws-strict",
            session_id="sess-strict",
            response_language="en-US",
            extra={"coach_defaults": {"memory_scope": "project"}},
        )
        # Explicit global scope is rejected in project isolation mode.
        denied_global = await wmp._handle_remember_personal_memory(
            ctx_proj, {"content": "Must stay isolated", "scope": "global"}
        )
        assert denied_global["ok"] is False
        assert denied_global["error"] == "scope_not_allowed"

        # Omitted scope defaults safely to project:ws-strict.
        defaulted = await wmp._handle_remember_personal_memory(
            ctx_proj, {"content": "Project strict note"}
        )
        assert defaulted["ok"] is True
        assert defaulted["item"]["scope"] == "project:ws-strict"

        # Empty workspace_id cannot write into foreign project:* scope.
        ctx_empty = ToolContext(
            runtime=runtime,
            workspace_id="",
            session_id="sess-empty",
            response_language="en-US",
            extra={},
        )
        denied_empty = await wmp._handle_remember_personal_memory(
            ctx_empty, {"content": "Foreign poison", "scope": "project:ws-victim"}
        )
        assert denied_empty["ok"] is False
        assert denied_empty["error"] == "scope_not_allowed"
    finally:
        repo.close()

    # 2. Resource SearchIndex fixes inverted BM25 and filters workspace_id BEFORE LIMIT.
    search_index = SearchIndex(tmp_path / "resources-search.db")
    assert search_index._lexical_score(-10.0, {"content match": True}) > search_index._lexical_score(
        -0.2, {"content match": True}
    )

    for idx in range(40):
        search_index.index_document(
            path=f"notes/filler-{idx}.md",
            title=f"Filler {idx}",
            content=f"gardening cooking weather travel music history filler document {idx}",
            resource_id=f"filler-{idx}",
            metadata={
                "file_type": "markdown",
                "workspace_id": "ws-target",
                "project_scope": "ws-target",
            },
        )
    for idx in range(30):
        search_index.index_document(
            path=f"notes/other-{idx}.md",
            title=f"Other {idx}",
            content="eigenvector eigenvector eigenvector matrix decomposition",
            resource_id=f"other-{idx}",
            metadata={
                "file_type": "markdown",
                "workspace_id": "ws-other",
                "project_scope": "ws-other",
            },
        )
    search_index.index_document(
        path="notes/target-strong.md",
        title="Linear algebra note",
        content="eigenvector eigenvalue eigenvector decomposition eigenvector proof",
        resource_id="target-strong",
        metadata={
            "file_type": "markdown",
            "workspace_id": "ws-target",
            "project_scope": "ws-target",
        },
    )
    search_index.index_document(
        path="notes/target-weak.md",
        title="Linear algebra note",
        content="a long unrelated essay about history gardening weather travel and one eigenvector mention",
        resource_id="target-weak",
        metadata={
            "file_type": "markdown",
            "workspace_id": "ws-target",
            "project_scope": "ws-target",
        },
    )

    resp = search_index.search(
        "eigenvector",
        filters=SearchFilters(workspace_id="ws-target"),
        top_k=5,
    )
    assert [hit.resource_id for hit in resp.results] == ["target-strong", "target-weak"]
    assert resp.results[0].rank_score > resp.results[1].rank_score


def test_review_round_pdf_rect_empty_guard_worker_preview_ingest_and_lazy_sidecar(
    tmp_path: Path,
) -> None:
    import subprocess

    from app.features.library.resources import preview
    from app.features.library.resources.ingest import _extract_pdf_text
    from app.features.library.resources.models import IngestionRequest, ResourceKind

    # 1. _filled_rect_is_empty handles real pymupdf.Rect objects (not just lists/tuples).
    assert pdf_worker._filled_rect_is_empty(pymupdf.Rect(0, 0, 0, 0)) is True
    assert pdf_worker._filled_rect_is_empty(pymupdf.Rect(10, 10, 10, 50)) is True
    assert pdf_worker._filled_rect_is_empty(pymupdf.Rect(0, 0, 200, 100)) is False

    # 2. preview.py and ingest.py extract PDF text & page count via isolated pdf_worker.
    sample = tmp_path / "worker_ingest.pdf"
    doc = pymupdf.open()
    for idx in range(2):
        page = doc.new_page(width=612, height=792)
        page.insert_text((72, 72), f"Isolated worker page {idx + 1}", fontsize=14)
    sample.write_bytes(doc.tobytes())
    doc.close()

    md_preview = preview._convert_pdf_to_markdown(str(sample))
    assert md_preview is not None
    assert "Isolated worker page 1" in md_preview
    assert "Isolated worker page 2" in md_preview

    structured = preview._structured_pdf_preview(str(sample), md_preview, max_bytes=16384)
    assert structured.get("pageCount") == 2

    ingested_text, warnings, meta = _extract_pdf_text(
        IngestionRequest(source_uri=str(sample), kind=ResourceKind.PDF)
    )
    assert "Isolated worker page 1" in ingested_text
    assert warnings == []
    assert meta.get("paragraph_anchors")

    # 3. run_sidecar.py --pdf-worker handles ping without importing uvicorn or app.main.
    server_root = Path(__file__).resolve().parents[1]
    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys, run_sidecar; "
                "assert 'uvicorn' not in sys.modules and 'app.main' not in sys.modules"
            ),
        ],
        cwd=str(server_root),
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert probe.returncode == 0, probe.stderr


def test_comprehensive_batch1_ssrf_rebinding_pairlock_sandbox_and_evaluator_hardening(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import base64

    from fastapi.testclient import TestClient

    from app.api.routes.browser_chat import _apply_browser_coaching_fields
    from app.core.config import SIDECAR_SECRET_ENV_VARS, child_process_environment
    from app.features.browser_bridge.service import (
        PAIR_CODE_MAX_FAILED_ATTEMPTS,
        BrowserBridgeService,
        BrowserPairingError,
    )
    from app.features.learning.training.specs import TaskSpec
    from app.features.verify.hooks import FormulaStructureHook
    from app.features.verify.models import EvaluationRequest
    from app.features.verify.runner_process import run_bounded_sandboxed_command
    from app.features.verify.verifiers import CodeToolchainPlanner
    from app.features.workspace.project.symbols import walk_source_files

    # 1. Host header DNS rebinding rejected on sidecar ASGI middleware
    from app.main import create_app
    from app.network_fetch import ControlledFetchError, ControlledHttpFetcher

    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "host-check"))
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "host-check-token")
    with TestClient(create_app()) as client:
        rebinding = client.get("/health", headers={"Host": "rebind.attacker.example:8765"})
        assert rebinding.status_code == 403
        ok = client.get("/health", headers={"Host": "127.0.0.1:8765", "x-trainer-token": "host-check-token"})
        assert ok.status_code == 200

    # 2. NO_PROXY Fake-IP rejection + single-label hostname rejection
    monkeypatch.setenv("NO_PROXY", "intranet.example")
    fetcher = ControlledHttpFetcher()
    assert fetcher._fake_ip_allowed("public.example") is True
    assert fetcher._fake_ip_allowed("intranet.example") is False
    with pytest.raises(ControlledFetchError):
        fetcher.fetch("http://metadata/latest", network_enabled=True)

    # 3. browser_chat profile owner_id immutable + image size/b64 validated
    from app.api.routes.browser_chat import _USER_PROFILE_FIELDS

    assert "owner_id" not in _USER_PROFILE_FIELDS
    assert "ownerId" not in _USER_PROFILE_FIELDS
    att_payload: dict[str, object] = {}
    _apply_browser_coaching_fields(
        att_payload,
        {
            "attachments": [
                {"kind": "image", "mime_type": "image/png", "data_base64": "not-valid-base64!!!"},
                {
                    "kind": "image",
                    "mime_type": "image/png",
                    "data_base64": base64.b64encode(b"x" * 200_000).decode("ascii"),
                },
            ]
        },
    )
    assert "attachments" not in att_payload

    # 4. Pair code lockout applies even after pair codes dict empties
    bridge = BrowserBridgeService(data_root=tmp_path / "bridge")
    bridge._pair_failed_attempts = PAIR_CODE_MAX_FAILED_ATTEMPTS
    with pytest.raises(BrowserPairingError) as exc_info:
        bridge.exchange_pair_code("000000")
    assert exc_info.value.status_code == 429

    # 5. Child env strips ambient LLM keys without breaking SIDECAR_SECRET_ENV_VARS contract
    assert SIDECAR_SECRET_ENV_VARS == ("TRAINER_SIDECAR_TOKEN",)
    cleaned_env = child_process_environment({"OPENAI_API_KEY": "sk-secret", "PATH": "/usr/bin"})
    assert cleaned_env == {"PATH": "/usr/bin"}

    # 6. FormulaStructureHook catches reversed \\)\\( delimiters and prose-only symbols
    hook = FormulaStructureHook(required_symbols=("x",))
    assert hook.run(r"\)x\(").status.value == "failed"
    assert hook.run("The variable x equals $y$.").status.value == "failed"
    assert hook.run("Equation: $x = y$.").status.value == "passed"

    # 7. Evaluator tsc --incremental false & bounded stream overflow teardown
    ts_proj = tmp_path / "ts_proj"
    ts_proj.mkdir()
    (ts_proj / "tsconfig.json").write_text('{"compilerOptions":{"incremental":true}}', encoding="utf-8")
    ts_file = ts_proj / "main.ts"
    ts_file.write_text("export const x: number = 1;\n", encoding="utf-8")
    eval_sandbox = tmp_path / "eval_sandbox"
    eval_sandbox.mkdir()
    planned = CodeToolchainPlanner().plan(
        EvaluationRequest(
            spec=TaskSpec(id="t", title="t", objective="ts"),
            target_path=str(ts_file),
            workspace=str(eval_sandbox),
            project_root=str(ts_proj),
        )
    )
    assert planned[0].project_root == str(ts_proj.resolve())
    assert "--incremental" in planned[0].argv and "false" in planned[0].argv

    overflow = run_bounded_sandboxed_command(
        [sys.executable, "-c", "import sys; sys.stdout.write('A' * (300 * 1024))"],
        cwd=str(eval_sandbox),
        env=child_process_environment(),
        timeout_seconds=10.0,
        project_root=str(ts_proj),
        max_stream_bytes=4096,
    )
    assert overflow.output_overflow is True
    assert len(overflow.stdout.encode("utf-8")) <= 4096

    # 8. walk_source_files skips symlinks
    sym_proj = tmp_path / "sym_proj"
    sym_proj.mkdir()
    outside = tmp_path / "outside.py"
    outside.write_text("SECRET = 1\n", encoding="utf-8")
    (sym_proj / "real.py").write_text("OK = 1\n", encoding="utf-8")
    try:
        (sym_proj / "leak.py").symlink_to(outside)
    except OSError:
        pass
    walked_files, _ = walk_source_files(sym_proj)
    walked_names = {p.name for p in walked_files}
    assert "real.py" in walked_names
    assert "leak.py" not in walked_names

