from __future__ import annotations

import base64
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

from app.core.models import ResourceRecord as ApiResourceRecord
from app.features.browser_bridge.service import BrowserBridgeService, BrowserPairingError
from app.features.browser_bridge.v1_bearer_sanitize import apply_browser_message_fields
from app.features.learning.training.specs import TaskSpec
from app.features.library.resources import library_downloads
from app.features.library.resources.pdf_export import markdown_to_export_html
from app.features.library.resources.search import search_file_type, search_preview_metadata
from app.features.library.sandbox.service import SandboxService
from app.features.verify.models import EvaluationRequest
from app.features.verify.structural_symbols import _extract_structural_symbols
from app.features.verify.verifiers import CodeToolchainPlanner
from app.network_fetch import ControlledFetchResponse


def test_search_preserves_code_file_type_and_preview_metadata() -> None:
    now = datetime.now(UTC).isoformat()
    py_rec = ApiResourceRecord(
        id="res-py-1",
        kind="code",
        name="algo.py",
        source="/tmp/algo.py",
        sandbox_path="algo.py",
        canonical_markdown_path=".trainer-resources/markdown/res-py-1.md",
        source_type="code",
        trust_score=0.9,
        fetched_at=now,
    )
    assert search_file_type(py_rec) == "py"
    tier, preview_kind, suffix = search_preview_metadata(py_rec)
    assert tier == "rich"
    assert preview_kind == "code"
    assert suffix == ".py"


def test_pdf_export_strips_leading_yaml_front_matter() -> None:
    md = "---\ntitle: Internal Meta\nresource_id: res-123\n---\n\n# Study Title\n\nBody paragraph."
    html_out = markdown_to_export_html("Study Title", md)
    assert "Internal Meta" not in html_out
    assert "res-123" not in html_out
    assert "Study Title" in html_out
    assert "Body paragraph." in html_out


def test_sandbox_remove_resource_trashes_canonical_markdown_and_assets(tmp_path: Path) -> None:
    data_root = tmp_path / "data"
    service = SandboxService(data_root)
    ws_id = "ws-trash-canonical"
    root = service.ensure_operation_root(ws_id)
    sandbox_file = root / "notes" / "lesson.md"
    sandbox_file.parent.mkdir(parents=True, exist_ok=True)
    sandbox_file.write_text("# Lesson\n", encoding="utf-8")

    md_rel = ".trainer-resources/markdown/res-99.md"
    md_file = root / md_rel
    md_file.parent.mkdir(parents=True, exist_ok=True)
    md_file.write_text("# Canonical\n", encoding="utf-8")

    assets_dir = md_file.parent / "assets" / "res-99"
    assets_dir.mkdir(parents=True, exist_ok=True)
    (assets_dir / "diagram.png").write_bytes(b"PNGDATA")

    rec = ApiResourceRecord(
        id="res-99",
        kind="markdown",
        name="lesson.md",
        source=str(sandbox_file),
        sandbox_path=str(sandbox_file),
        canonical_markdown_path=md_rel,
        fetched_at=datetime.now(UTC).isoformat(),
    )
    result = service.remove_resource(ws_id, rec)
    trashed = result["trashed_paths"]
    assert isinstance(trashed, dict)
    assert md_rel in trashed
    assert not md_file.exists()
    assert not assets_dir.exists()


def test_library_downloads_supports_gitee_and_gitlab_archives(monkeypatch: pytest.MonkeyPatch) -> None:
    requested_urls: list[str] = []

    def _fake_fetch(url: str, **kwargs: Any) -> ControlledFetchResponse:
        requested_urls.append(url)
        return ControlledFetchResponse(
            body=b"PK\x05\x06" + b"\x00" * 18,
            final_url=url,
            status=200,
            headers={},
            fetched_at=datetime.now(UTC).isoformat(),
        )

    monkeypatch.setattr(library_downloads, "fetch_url", _fake_fetch)

    body_gitee = library_downloads._download_repository_archive(
        "octo", "demo", canonical_url="https://gitee.com/octo/demo"
    )
    assert body_gitee.startswith(b"PK")
    assert requested_urls[-1] == "https://gitee.com/octo/demo/repository/archive/master.zip"

    body_gitlab = library_downloads._download_repository_archive(
        "group/sub", "proj", canonical_url="https://gitlab.com/group/sub/proj"
    )
    assert body_gitlab.startswith(b"PK")
    assert requested_urls[-1] == "https://gitlab.com/group/sub/proj/-/archive/main/proj-main.zip"


def test_browser_chat_allows_balanced_safe_intents_and_rejects_oversized_images() -> None:
    payload: dict[str, Any] = {"message": "plan this week"}
    apply_browser_message_fields(
        payload,
        {
            "answer_mode": "balanced",
            "intent": "plan",
        },
        runtime=None,
        workspace_id="ws",
        stream=False,
    )
    assert payload["answer_mode"] == "balanced"
    assert payload["intent"] == "plan"

    review_payload: dict[str, Any] = {"message": "review this"}
    apply_browser_message_fields(review_payload, {"intent": "review"}, runtime=None, workspace_id="ws", stream=False)
    assert "intent" not in review_payload

    oversized_b64 = base64.b64encode(b"x" * 180_001).decode("ascii")
    with pytest.raises(HTTPException) as exc_info:
        apply_browser_message_fields(
            {"message": "see image"},
            {
                "attachments": [
                    {
                        "kind": "image",
                        "mime_type": "image/png",
                        "data_base64": oversized_b64,
                    }
                ]
            },
            runtime=None,
            workspace_id="ws",
            stream=False,
        )
    assert exc_info.value.status_code == 413


def test_browser_bridge_isolates_failed_pair_attempts_across_sibling_instances(tmp_path: Path) -> None:
    svc_a = BrowserBridgeService(data_root=tmp_path)
    svc_b = BrowserBridgeService(data_root=tmp_path)

    reg_b = svc_b.register_pair_code(code="889900", workspace_id="ws-b", workspace_name="WS B")
    assert reg_b.code == "889900"

    for _ in range(3):
        with pytest.raises(BrowserPairingError):
            svc_a.exchange_pair_code("112233")

    cred, token = svc_b.exchange_pair_code("889900")
    assert cred.workspace_id == "ws-b"
    assert token


def test_evaluator_python_fallback_and_non_symbol_exclusion(tmp_path: Path) -> None:
    project_root = tmp_path / "proj"
    sandbox_root = tmp_path / "sandbox"
    (sandbox_root / "tests").mkdir(parents=True, exist_ok=True)
    target = sandbox_root / "mod.py"
    target.write_text("def f():\n    return 1\n", encoding="utf-8")

    planner = CodeToolchainPlanner()
    req = EvaluationRequest(
        spec=TaskSpec(id="spec-1", title="Check f", objective="Return 1"),
        code="def f():\n    return 1\n",
        target_path=str(target),
        workspace=str(sandbox_root),
        project_root=str(project_root),
    )
    cmds = planner.plan(req)
    assert len(cmds) >= 1
    assert any("pytest" in c.argv for c in cmds)

    identifiers, directives = _extract_structural_symbols(
        "def binary_search():\n    return 1\n# Check algo.py using Python\n"
    )
    assert "binary_search" in identifiers
    assert "algo.py" not in identifiers
    assert "Python" not in identifiers
    assert "algo.py" not in directives
