from __future__ import annotations

import ast
import shutil
import subprocess
import types
from pathlib import Path

import pytest

from app.core.models import ProviderConfig

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVER_ROOT = REPO_ROOT / "server"
SERVER_APP = SERVER_ROOT / "app"

FORMER_MONOLITH_CEILINGS = {
    "features/learning/memory/service.py": 2000,
    "llm/provider_service.py": 2250,
    "features/library/sandbox/service.py": 2200,
    "llm/tools.py": 900,
    "features/learning/training/card_generator.py": 2000,
    "features/library/resources/service.py": 2000,
    "core/models.py": 2000,
    "llm/prompts.py": 2000,
    "llm/agent_binding.py": 2000,
    "api/domains/training.py": 2000,
    "features/learning/pedagogy/service.py": 2000,
    "api/routes/core_streaming.py": 1200,
    "llm/agent_loop.py": 1700,
}

STRICT_2K_MODULES = (
    "api/routes/core_streaming_consumers.py",
    "api/routes/core_streaming_lanes.py",
    "llm/agent_loop_helpers.py",
    "llm/agent_loop_stream.py",
    "llm/agent_loop_tool_batch.py",
    "core/workspace_live_identity.py",
    "core/workspace_scope_runtime.py",
    "core/workspace_plan_chrome.py",
    "core/workspace_runtime_checkpoints.py",
    "core/workspace_runtime_records.py",
    "core/workspace_snapshot_overlay.py",
    "features/library/resources/governance.py",
    "features/library/resources/preview.py",
    "features/library/resources/search.py",
    "features/library/resources/web_research.py",
    "core/model_domains/foundations_and_provider.py",
    "core/model_domains/resources_and_training.py",
    "core/model_domains/memory_and_coach.py",
    "core/model_domains/workspace_and_sandbox.py",
    "llm/prompt_domains/templates_and_system.py",
    "llm/prompt_domains/messages_and_turn_signals.py",
    "llm/prompt_domains/scenario_and_context_blocks.py",
    "llm/provider/agentic_execution.py",
    "llm/provider/coaching_reply.py",
    "llm/provider/connectivity_and_probes.py",
    "api/domains/training_activation.py",
    "features/learning/memory/proactive_review.py",
    "features/learning/memory/snapshot_derivation.py",
    "features/learning/memory/teaching_assets.py",
    "features/learning/memory/turn_memory.py",
    "features/learning/training/card_lifecycle.py",
    "features/learning/training/card_templates.py",
    "features/learning/training/drills_and_labs.py",
    "features/learning/training/guided_packs.py",
    "features/learning/training/outcomes.py",
    "features/learning/training/plan_runtime.py",
)


def _is_broad_exception_type(exc_type: ast.expr | None) -> bool:
    if exc_type is None:
        return True
    if isinstance(exc_type, ast.Name):
        return exc_type.id in {"Exception", "BaseException"}
    if isinstance(exc_type, ast.Tuple):
        return any(_is_broad_exception_type(elt) for elt in exc_type.elts)
    return False


def _is_silent_noop_body(body: list[ast.stmt]) -> bool:
    return len(body) == 1 and (
        isinstance(body[0], ast.Pass)
        or (
            isinstance(body[0], ast.Expr)
            and isinstance(body[0].value, ast.Constant)
            and body[0].value.value is Ellipsis
        )
    )


def test_zero_silent_broad_exception_pass_in_server_app() -> None:
    offenders: list[str] = []
    for py_path in sorted(SERVER_APP.rglob("*.py")):
        source = py_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(py_path))
        rel = py_path.relative_to(SERVER_APP).as_posix()
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.ExceptHandler)
                and _is_broad_exception_type(node.type)
                and _is_silent_noop_body(node.body)
            ):
                offenders.append(f"{rel}:{node.lineno}")
    assert offenders == [], f"Silent broad exception handlers found: {offenders}"


def test_phase4_backend_module_line_ceilings() -> None:
    for rel_path, ceiling in FORMER_MONOLITH_CEILINGS.items():
        target = SERVER_APP / rel_path
        line_count = len(target.read_text(encoding="utf-8").splitlines())
        assert line_count < ceiling, f"{rel_path} has {line_count} lines (ceiling < {ceiling})"

    oversized_2k: list[str] = []
    for rel_path in STRICT_2K_MODULES:
        py_path = SERVER_APP / rel_path
        line_count = len(py_path.read_text(encoding="utf-8").splitlines())
        if line_count >= 2000:
            oversized_2k.append(f"{rel_path} ({line_count} lines)")
    assert oversized_2k == [], f"Extracted backend modules must stay < 2000 lines: {oversized_2k}"

    over_2600 = [
        f"{p.relative_to(SERVER_APP).as_posix()} ({len(p.read_text(encoding='utf-8').splitlines())} lines)"
        for p in sorted(SERVER_APP.rglob("*.py"))
        if len(p.read_text(encoding="utf-8").splitlines()) >= 2600
    ]
    assert over_2600 == [], f"No server/app module may reach 2600 lines: {over_2600}"


def test_bundled_server_app_python_mirror_parity(tmp_path: Path) -> None:
    staged_ext = tmp_path / "extension"
    staged_ext.mkdir(parents=True, exist_ok=True)
    node_bin = shutil.which("node") or "node"
    script = (
        "import { bundleSidecar } from './extension/scripts/bundle-sidecar.mjs';"
        "await bundleSidecar({ extensionDir: process.argv[1], repoRoot: process.argv[2] });"
    )
    proc = subprocess.run(
        [node_bin, "--input-type=module", "-e", script, str(staged_ext), str(REPO_ROOT)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"bundleSidecar failed: {proc.stderr or proc.stdout}"

    staged_bundled_app = staged_ext / "bundled" / "server" / "app"
    server_files = {p.relative_to(SERVER_APP).as_posix() for p in SERVER_APP.rglob("*.py")}
    bundled_files = {
        p.relative_to(staged_bundled_app).as_posix() for p in staged_bundled_app.rglob("*.py")
    }
    assert server_files == bundled_files

    mismatched = [
        rel
        for rel in sorted(server_files)
        if (SERVER_APP / rel).read_bytes() != (staged_bundled_app / rel).read_bytes()
    ]
    assert mismatched == [], f"Out-of-sync bundled server Python files: {mismatched}"


def test_provider_service_monkeypatch_hooks_propagate_to_submodules(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.llm.agent_binding as ab_mod
    import app.llm.provider.coaching_reply as coaching_mod
    import app.llm.provider.connectivity_and_probes as conn_mod
    import app.llm.provider.runtime_shared as shared_mod
    import app.llm.provider_service as ps_mod

    sentinel_httpx = types.SimpleNamespace(
        Client=lambda **_kw: "patched_client_sentinel",
        AsyncClient="patched_async_sentinel",
    )
    monkeypatch.setattr(ps_mod, "httpx", sentinel_httpx)
    monkeypatch.setattr(ps_mod, "build_vision_challenge", lambda *_a, **_kw: "patched_vision")
    monkeypatch.setattr(ps_mod, "build_coaching_messages", lambda *_a, **_kw: ["patched_msg"])
    monkeypatch.setattr(ab_mod, "httpx", sentinel_httpx)

    provider = ProviderConfig(
        name="hook-test",
        baseUrl="https://api.example.com/v1",
        apiKeyRef="trainer.hook_test",
        model="gpt-4o-mini",
    )
    assert ps_mod.ProviderService()._direct_http_client(provider, timeout=5.0) == "patched_client_sentinel"
    assert (
        shared_mod.provider_service_attr("build_vision_challenge", conn_mod._real_build_vision_challenge)()
        == "patched_vision"
    )
    assert (
        shared_mod.provider_service_attr("build_coaching_messages", coaching_mod._real_build_coaching_messages)()
        == ["patched_msg"]
    )
    assert ab_mod.httpx.AsyncClient == "patched_async_sentinel"


def test_workspace_recovery_retired() -> None:
    assert not (SERVER_APP / "memory" / "workspace_recovery.py").exists()
    assert not (SERVER_APP / "memory" / "workspace_recovery_domains").exists()
    offenders: list[str] = []
    for py_path in sorted(SERVER_APP.rglob("*.py")):
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module and "workspace_recovery" in node.module:
                offenders.append(f"{py_path.relative_to(SERVER_APP).as_posix()}:{node.lineno}")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if "workspace_recovery" in alias.name:
                        offenders.append(f"{py_path.relative_to(SERVER_APP).as_posix()}:{node.lineno}")
    assert offenders == [], f"Legacy workspace_recovery imports still exist: {offenders}"


def _resolved_app_module(py_path: Path, node: ast.ImportFrom) -> str:
    """Resolve a possibly-relative import to its dotted path under server/app."""
    if node.level == 0:
        return node.module or ""
    parts = list(py_path.relative_to(SERVER_APP).with_suffix("").parts)
    package = parts[:-1]
    base = package[: len(package) - (node.level - 1)] if node.level > 1 else package
    tail = node.module.split(".") if node.module else []
    return ".".join([*base, *tail])


def test_db_package_retired() -> None:
    assert not (SERVER_APP / "db").exists()
    offenders: list[str] = []
    for py_path in sorted(SERVER_APP.rglob("*.py")):
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=str(py_path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                module = _resolved_app_module(py_path, node)
                if module == "db" or module.startswith("db.") or module.startswith("app.db"):
                    offenders.append(f"{py_path.relative_to(SERVER_APP).as_posix()}:{node.lineno}")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "db" or alias.name.startswith("db.") or alias.name.startswith("app.db"):
                        offenders.append(f"{py_path.relative_to(SERVER_APP).as_posix()}:{node.lineno}")
    assert offenders == [], f"Retired app.db imports still exist: {offenders}"
