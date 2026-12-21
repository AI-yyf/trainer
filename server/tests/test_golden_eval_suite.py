"""Deterministic offline golden replay eval suite (23 regression & maturity cases)."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import json
import socket
import sqlite3
import ssl
from pathlib import Path
from typing import Any, cast

import pytest

from app.api.domains.stream_ops import sse_complete_frame
from app.core.config import Settings
from app.features.coach.repo import COACH_SCHEMA, CoachRepository
from app.features.coach.storage_engine import (
    externalize_heavy_fields,
    get_turn_blob,
    hydrate_heavy_fields,
)
from app.features.coach.telemetry import derive_fresh_resume_thread
from app.features.learning.memory.personal_memory_updates import _is_bilingual_near_duplicate
from app.features.library.resources.web_research_search import WebSearchSearchMixin
from app.llm.library_exec_validator import _validate_library_exec_command
from app.llm.tool_handlers.organization_and_sandbox import _handle_read_sandbox_file
from app.llm.tool_handlers.registry_core import ToolContext
from app.llm.tool_handlers.workspace_file_reader import _handle_read_workspace_file
from app.llm.tool_handlers.workspace_grep import _handle_grep_workspace_files
from app.llm.tool_handlers.workspace_import import _handle_import_workspace_file
from app.llm.tool_handlers.workspace_memory_and_plan import _handle_run_diagnostics
from app.llm.tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES, select_orthogonal_tools_for_turn
from app.main import create_app
from app.network_fetch import ControlledFetchError, ControlledHttpFetcher
from app.platform.compression import (
    decode_json_payload,
    encode_json_payload,
)
from app.platform.db import SqliteConnectionPool, apply_schema, backup_sqlite_database


def _make_runtime_ctx(tmp_path: Path) -> tuple[Any, ToolContext, Path, Path]:
    project_root = tmp_path / "project"
    library_root = tmp_path / ".trainer" / "runtime" / "sandboxes" / "ctx-eval"
    project_root.mkdir(parents=True)
    library_root.mkdir(parents=True)
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    runtime = app.state.runtime
    runtime.register_workspace_path("ws-eval", str(project_root))
    runtime.sandbox_service.ensure_operation_root = lambda _ws: library_root
    ctx = ToolContext(
        runtime=runtime,
        workspace_id="ws-eval",
        session_id="sess-eval",
        response_language="zh-CN",
        extra={"library_sandbox_work": True, "explicit_resource_import": True},
    )
    return runtime, ctx, project_root, library_root


def _make_repo(tmp_path: Path) -> CoachRepository:
    pool = SqliteConnectionPool(tmp_path / "coach.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, COACH_SCHEMA)
    repo = CoachRepository()
    cast(Any, repo)._connect = pool.connect
    return repo


def _fake_pdf_bytes(size: int = 2048) -> bytes:
    return b"%PDF-1.7\n\x00\x80\xff\xfe" + (b"binary\x00data\xef\xfe" * (size // 12))


def test_eval_01_binary_pdf_project_read_refuses_utf8_corruption(tmp_path: Path) -> None:
    _rt, ctx, proj, _lib = _make_runtime_ctx(tmp_path)
    (proj / "book.pdf").write_bytes(_fake_pdf_bytes(4096))
    res = asyncio.run(_handle_read_workspace_file(ctx, {"path": "book.pdf"}))
    assert res["ok"] is True and res["is_binary"] is True and res["binary_kind"] == "pdf"
    assert res["content"] == "" and res["sha256"]


def test_eval_02_binary_pdf_import_workspace_lossless_cow_and_sha256(tmp_path: Path) -> None:
    _rt, ctx, proj, lib = _make_runtime_ctx(tmp_path)
    raw = _fake_pdf_bytes(16384)
    (proj / "book.pdf").write_bytes(raw)
    res = asyncio.run(_handle_import_workspace_file(ctx, {"path": "book.pdf"}))
    assert res["ok"] is True and res["is_binary"] is True
    copied = lib / res["sandbox_path"]
    expected = hashlib.sha256(raw).hexdigest()
    assert hashlib.sha256(copied.read_bytes()).hexdigest() == expected
    assert res["sha256"] == expected


def test_eval_03_binary_sqlite_diagnostics_skips_text_decode(tmp_path: Path) -> None:
    _rt, ctx, proj, _lib = _make_runtime_ctx(tmp_path)
    (proj / "sample.bin").write_bytes(b"SQLite format 3\x00\x01\x02\x03")
    res = asyncio.run(_handle_run_diagnostics(ctx, {"path": "sample.bin"}))
    assert res["ok"] is True and res["is_binary"] is True and res["binary_kind"] == "sqlite"


def test_eval_04_library_exec_allows_python_pdf_byte_regex(tmp_path: Path) -> None:
    lib, proj = tmp_path / "lib", tmp_path / "proj"
    cmd = "python3 -c \"import re; print(re.findall(rb'/Type\\s*/Outlines', b'/Image /Type/Page'))\""
    assert _validate_library_exec_command(cmd, library_root=lib, project_root=proj) is None


def test_eval_05_library_exec_allows_which_and_command_v_osascript_probe(tmp_path: Path) -> None:
    lib, proj = tmp_path / "lib", tmp_path / "proj"
    assert _validate_library_exec_command("which gs python3 osascript swiftc", library_root=lib, project_root=proj) is None
    assert _validate_library_exec_command("command -v osascript", library_root=lib, project_root=proj) is None


def test_eval_06_library_exec_blocks_real_osascript_execution(tmp_path: Path) -> None:
    lib, proj = tmp_path / "lib", tmp_path / "proj"
    assert _validate_library_exec_command("osascript -e 'beep'", library_root=lib, project_root=proj) is not None
    assert _validate_library_exec_command("echo $(osascript -e 'beep')", library_root=lib, project_root=proj) is not None


def test_eval_07_library_exec_allows_own_sandbox_cwd_containing_trainer_runtime(tmp_path: Path) -> None:
    lib = tmp_path / ".trainer" / "runtime" / "sandboxes" / "ctx-1"
    lib.mkdir(parents=True)
    cmd = f'cd "{lib}" && python3 -c "print(1)"'
    assert _validate_library_exec_command(cmd, library_root=lib, project_root=tmp_path / "proj") is None


def test_eval_08_library_exec_blocks_sibling_trainer_runtime_escape(tmp_path: Path) -> None:
    lib = tmp_path / ".trainer" / "runtime" / "sandboxes" / "ctx-1"
    sibling = tmp_path / ".trainer" / "runtime" / "trainer.sqlite3"
    lib.mkdir(parents=True)
    assert _validate_library_exec_command(f'cat "{sibling}"', library_root=lib, project_root=None) is not None


def test_eval_09_library_exec_allows_relative_chmod_plus_x_and_blocks_setuid_and_escape(tmp_path: Path) -> None:
    lib = tmp_path / "lib"
    assert _validate_library_exec_command("chmod +x ocrbin", library_root=lib, project_root=None) is None
    assert _validate_library_exec_command("chmod u+s ocrbin", library_root=lib, project_root=None) is not None
    assert _validate_library_exec_command("chmod +x /tmp/evil", library_root=lib, project_root=None) is not None


def test_eval_10_library_exec_allows_scoped_tmpdir_and_blocks_unscoped_tmpdir(tmp_path: Path) -> None:
    lib = tmp_path / "lib"
    assert _validate_library_exec_command("export TMPDIR=$PWD/tmp/swift; mkdir -p $TMPDIR", library_root=lib, project_root=None) is None
    assert _validate_library_exec_command("cat $TMPDIR/secret", library_root=lib, project_root=None) is not None
    assert _validate_library_exec_command("export TMPDIR=/tmp/out; echo hi", library_root=lib, project_root=None) is not None


def test_eval_11_library_exec_still_blocks_real_etc_passwd_byte_literal(tmp_path: Path) -> None:
    cmd = "python3 -c \"print(open(b'/etc/passwd','rb').read())\""
    assert _validate_library_exec_command(cmd, library_root=tmp_path / "lib", project_root=None) is not None


def test_eval_12_project_read_grep_finds_matches_and_skips_binaries_and_secrets(tmp_path: Path) -> None:
    _rt, ctx, proj, _lib = _make_runtime_ctx(tmp_path)
    (proj / "app.py").write_text("def hello_eval():\n    return 42\n", encoding="utf-8")
    (proj / "blob.pdf").write_bytes(b"%PDF-1.7\nhello_eval\x00binary")
    res = asyncio.run(_handle_grep_workspace_files(ctx, {"query": "hello_eval"}))
    assert res["ok"] is True and len(res["matches"]) == 1
    assert res["matches"][0]["path"] == "app.py" and res["matches"][0]["line"] == 1


def test_eval_13_library_read_strips_echoed_trainer_library_prefix(tmp_path: Path) -> None:
    _rt, ctx, _proj, lib = _make_runtime_ctx(tmp_path)
    note = lib / ".trainer-resources" / "markdown" / "doc.md"
    note.parent.mkdir(parents=True)
    note.write_text("# 讲稿\n内容", encoding="utf-8")
    res = asyncio.run(_handle_read_sandbox_file(ctx, {"path": "Trainer Library/.trainer-resources/markdown/doc.md"}))
    assert res["ok"] is True and "讲稿" in str(res.get("content") or "")


def test_eval_14_short_chinese_turn_keeps_full_orthogonal_toolset_except_closed_book() -> None:
    tools = select_orthogonal_tools_for_turn({}, "帮我找一个方案")
    assert set(tools) == set(ORTHOGONAL_PRIMITIVE_NAMES)
    closed = select_orthogonal_tools_for_turn({"closed_book_assessment": True, "assessment_revealed_answer": False}, "我背完了")
    assert "library_write" not in closed and "library_exec" not in closed


def test_eval_15_compression_envelope_roundtrip_and_legacy_plaintext_compat() -> None:
    big = {"reasoning": "重复思考内容" * 800, "reply": "ok"}
    blob = encode_json_payload(big)
    assert blob[:1] == b"\x01" and len(blob) < len(json.dumps(big, ensure_ascii=False).encode("utf-8")) // 5
    assert decode_json_payload(blob) == big
    assert decode_json_payload('{"legacy": true}') == {"legacy": True}


def test_eval_16_turn_blobs_sha256_dedup_and_lossless_hydration(tmp_path: Path) -> None:
    pool = SqliteConnectionPool(tmp_path / "blobs.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, COACH_SCHEMA)
        heavy = "X" * 6000
        ext1 = externalize_heavy_fields(conn, {"reasoning": heavy})
        ext2 = externalize_heavy_fields(conn, {"reasoning": heavy})
        assert ext1["reasoning"]["__trainer_blob__"] == ext2["reasoning"]["__trainer_blob__"]
        assert conn.execute("SELECT COUNT(*) FROM turn_blobs").fetchone()[0] == 1
        assert hydrate_heavy_fields(conn, ext1)["reasoning"] == heavy
        assert get_turn_blob(conn, ext1["reasoning"]["__trainer_blob__"]) == heavy


def test_eval_17_session_nodes_append_and_o1_fork_and_compaction_entry(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_session("s-src", "ws-1", {"messages": [{"id": "m1", "role": "user", "content": "hi"}, {"id": "m2", "role": "assistant", "content": "yo" * 2000}]})
    node_id = repo.fork_session_branch(source_session_id="s-src", target_session_id="s-fork", workspace_id="ws-1")
    comp_id = repo.append_compaction_entry(session_id="s-src", workspace_id="ws-1", summary_text="sum", covered_count=2)
    assert node_id is not None and comp_id is not None
    assert [n["kind"] for n in repo.list_session_tree_nodes("s-src")] == ["message", "message", "compaction"]
    assert repo.list_session_tree_nodes("s-fork")[0]["kind"] == "branch_summary"
    loaded_src = repo.load_session("s-src")
    assert loaded_src is not None and loaded_src["messages"][1]["content"] == "yo" * 2000


def test_eval_18_idempotency_cache_strips_snapshot_dedups_agent_and_enforces_byte_budget(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    payload = {"reply": "ok" * 2000, "snapshot": {"messages": ["huge" * 5000]}, "agent": {"steps": 1}, "agent_meta": {"steps": 1}}
    repo.save_completed_request("ws-1", "coach", "r1", payload, max_per_workspace=10, max_bytes_per_workspace=4096)
    loaded = repo.load_completed_request("ws-1", "coach", "r1")
    assert loaded is not None and "snapshot" not in loaded
    assert loaded["reply"] == "ok" * 2000 and loaded["agent"] == loaded["agent_meta"] == {"steps": 1}


def test_eval_19_sse_complete_frame_slims_heavy_reasoning_to_lazy_pointer() -> None:
    class _StubDomain:
        class _Var:
            @staticmethod
            def get() -> str:
                return "slim"

        stream_snapshot_fields = _Var()

    stored: dict[str, str] = {}

    class _StubRepo:
        @staticmethod
        def store_turn_blob(text: str, *, workspace_id: str = "", session_id: str = "") -> str:
            _ = (workspace_id, session_id)
            digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
            stored[digest] = text
            return digest

    big_reasoning = "思" * 4000
    frame = sse_complete_frame(
        cast(Any, _StubDomain()),
        tokens=10,
        response_data={"reply": "结论", "agent": {"reasoning": big_reasoning}, "agent_meta": {"reasoning": big_reasoning}, "snapshot": {"snapshotRevision": 3}},
        stream_id="st-1",
        repository=_StubRepo(),
        workspace_id="ws-eval",
        session_id="sess-eval",
    )
    assert len(frame.encode("utf-8")) < 2000
    parsed = json.loads(frame.split("data: ", 1)[1])["response"]
    assert "agent_meta" not in parsed and parsed["agent"]["reasoning"]["lazy"] is True
    assert stored[parsed["agent"]["reasoning"]["blob_id"]] == big_reasoning


def test_eval_20_gzip_backup_rotates_and_restores_valid_sqlite(tmp_path: Path) -> None:
    db_path = tmp_path / "trainer.sqlite3"
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE t (k TEXT)")
    conn.execute("INSERT INTO t VALUES ('golden')")
    conn.commit()
    conn.close()
    for _ in range(4):
        backup_sqlite_database(db_path, reason="eval", keep=2)
    gz_files = sorted((tmp_path / ".sqlite-backups").glob("trainer-eval-*.sqlite3.gz"))
    assert len(gz_files) == 2
    restored = tmp_path / "restored.sqlite3"
    restored.write_bytes(gzip.decompress(gz_files[-1].read_bytes()))
    assert sqlite3.connect(restored).execute("SELECT k FROM t").fetchone()[0] == "golden"


def test_eval_21_fake_ip_rejection_explains_tun_proxy_and_tls_includes_reason(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("198.19.0.20", int(port)))],
    )
    fetcher = ControlledHttpFetcher(use_system_proxy=False, allow_fake_ip_dns=False)
    with pytest.raises(ControlledFetchError) as exc:
        fetcher._resolve_target("https://arxiv.org/abs/2401.00001")
    assert exc.value.code == "blocked_address" and "fake-IP" in exc.value.detail
    from app.network_fetch import _format_tls_detail

    err = ssl.SSLCertVerificationError(1, "certificate verify failed")
    assert "certificate verify failed" in _format_tls_detail("URL TLS validation failed", err)


def test_eval_22_bilingual_en_zh_memory_dedup_and_fresh_resume_thread() -> None:
    assert _is_bilingual_near_duplicate(
        "Prefer checking emu3_base_yyf/model.py RoPE details first",
        "先看 emu3_base_yyf/model.py 里的 RoPE 实现细节",
    )
    assert not _is_bilingual_near_duplicate("Prefer concise Python examples", "我喜欢看线性代数几何直觉")
    refreshed = derive_fresh_resume_thread(
        existing_resume_thread="CDA这本书 你看看咋样",
        request_message="我写了个 PDF 对象解析器，帮我看看交叉引用表怎么处理",
        messages=[
            {"role": "user", "content": "CDA这本书 你看看咋样"},
            {"role": "assistant", "content": "不错"},
            {"role": "user", "content": "我写了个 PDF 对象解析器，帮我看看交叉引用表怎么处理"},
        ],
    )
    assert "PDF" in refreshed and "CDA" not in refreshed


def test_eval_23_cjk_search_reranks_chinese_results_above_english_acronym_collision() -> None:
    ranked = WebSearchSearchMixin._rerank_for_query_script(
        [
            {"title": "California Dental Association", "snippet": "Dental board exams", "rank": 1},
            {"title": "CDA数据分析师一级认证教材", "snippet": "数据分析师考试大纲与备考指南", "rank": 2},
        ],
        "CDA数据分析师一级认证教材",
    )
    assert ranked[0]["title"] == "CDA数据分析师一级认证教材" and ranked[0]["rank"] == 1
