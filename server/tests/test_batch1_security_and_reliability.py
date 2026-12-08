"""Batch 1 security & reliability regression suite covering BUG-02..BUG-13 and coupled findings."""

from __future__ import annotations

import json
import os
import signal
import sys
import threading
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
from app.db.repository import TrainerRepository
from app.db.sqlite import normalize_fts5_bm25_score
from app.llm.library_exec_process import protected_library_relpath_reason
from app.llm.tool_handlers import workspace_memory_and_plan as wmp
from app.llm.tool_primitives import _build_sandboxed_exec_argv
from app.llm.tools import ToolContext, build_default_tool_registry
from app.memory.models import MemoryDocument
from app.memory.personal_memory import PersonalMemoryService
from app.memory.semantic import SemanticMemory
from app.memory.service import MemoryService
from app.network_fetch import (
    ControlledFetchError,
    ControlledHttpFetcher,
    _ResolvedAddress,
    _ResolvedTarget,
)
from app.resources import browser_fetch, pdf_viewer, pdf_worker
from app.resources.browser_cookies import (
    BrowserCookieVault,
    get_cookie_vault,
    parse_cookies_input,
)
from app.resources.pdf_export import ExportRenderError, render_markdown_pdf_bytes
from app.resources.web_research import WebSearchClient
from app.sandbox import operations as sandbox_ops
from app.sandbox.service import SandboxService

# ---------------------------------------------------------------------------
# BUG-02: Per-hop redirect cookie re-evaluation & header stripping
# ---------------------------------------------------------------------------


def test_bug02_redirect_re_evaluates_cookies_and_strips_sensitive_headers(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    vault = BrowserCookieVault(tmp_path / "cookies.json")
    vault.import_cookies(
        [
            {
                "name": "origin_secret",
                "value": "alpha-secret",
                "domain": "alpha.example",
                "path": "/",
                "secure": True,
            },
            {
                "name": "beta_session",
                "value": "beta-token",
                "domain": "beta.example",
                "path": "/",
                "secure": True,
            },
        ]
    )
    monkeypatch.setattr("app.resources.web_research.get_cookie_vault", lambda: vault)

    client = WebSearchClient(network_enabled=True, timeout=10)
    fetcher = ControlledHttpFetcher(timeout_seconds=10.0, max_redirects=4, use_system_proxy=False)

    def _fake_resolve(url: str) -> _ResolvedTarget:
        from app.network_fetch import _parse_public_http_url

        norm, scheme, host, port, target = _parse_public_http_url(url)
        return _ResolvedTarget(
            url=norm,
            scheme=scheme,
            host=host,
            port=port,
            request_target=target,
            addresses=(_ResolvedAddress(family=2, protocol=6, sockaddr=("93.184.216.34", port)),),
        )

    monkeypatch.setattr(fetcher, "_resolve_target", _fake_resolve)

    seen_hops: list[tuple[str, dict[str, str]]] = []

    def _fake_request_once(
        target: _ResolvedTarget,
        *,
        headers: Any,
        deadline: float | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        del deadline
        recorded = {str(k).lower(): str(v) for k, v in dict(headers or {}).items()}
        seen_hops.append((target.url, recorded))
        if target.host == "alpha.example" and target.scheme == "https" and target.request_target == "/start":
            return 302, {"location": "https://beta.example/next"}, b""
        if target.host == "beta.example":
            return 302, {"location": "http://alpha.example/downgraded"}, b""
        return 200, {"content-type": "text/plain"}, b"final-ok"

    monkeypatch.setattr(fetcher, "_request_once", _fake_request_once)

    resp = fetcher.fetch(
        "https://alpha.example/start",
        network_enabled=True,
        headers={
            "Authorization": "Bearer top-secret",
            "Proxy-Authorization": "Basic c2VjcmV0",
            "Referer": "https://alpha.example/private-doc",
            "User-Agent": "TrainerTest",
        },
        header_resolver=client._inject_vault_cookies,
    )
    assert resp.status == 200
    assert len(seen_hops) == 3

    hop1_url, hop1_headers = seen_hops[0]
    assert hop1_url == "https://alpha.example/start"
    assert "origin_secret=alpha-secret" in hop1_headers.get("cookie", "")
    assert "beta_session" not in hop1_headers.get("cookie", "")
    assert hop1_headers.get("authorization") == "Bearer top-secret"

    # Cross-origin hop to beta.example strips alpha Authorization/Cookie and injects ONLY beta cookie.
    hop2_url, hop2_headers = seen_hops[1]
    assert hop2_url == "https://beta.example/next"
    assert "authorization" not in hop2_headers
    assert "proxy-authorization" not in hop2_headers
    assert "origin_secret" not in hop2_headers.get("cookie", "")
    assert "beta_session=beta-token" in hop2_headers.get("cookie", "")

    # HTTPS -> HTTP downgrade strips Referer and MUST NOT attach Secure alpha cookie over plaintext HTTP.
    hop3_url, hop3_headers = seen_hops[2]
    assert hop3_url == "http://alpha.example/downgraded"
    assert "referer" not in hop3_headers
    assert "authorization" not in hop3_headers
    assert "origin_secret" not in hop3_headers.get("cookie", "")
    assert "beta_session" not in hop3_headers.get("cookie", "")


# ---------------------------------------------------------------------------
# BUG-03: Exclusive managed browser profile cookie isolation
# ---------------------------------------------------------------------------


def test_bug03_cdp_cookie_mutations_never_touch_user_chrome_or_clear_all_browser_cookies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import websockets.sync.client as ws_client

    # Even if user Chrome CDP is live on :9222, credential mutations ignore it when managed browser is not running.
    monkeypatch.setattr(
        browser_fetch,
        "discover_cdp_endpoint",
        lambda **_kwargs: ("http://127.0.0.1:9222", "ws://127.0.0.1:9222/devtools/browser/user-chrome"),
    )
    monkeypatch.setattr(browser_fetch._MANAGED_BROWSER, "live_ws_url", lambda: None)

    connected_urls: list[str] = []
    monkeypatch.setattr(ws_client, "connect", lambda url, **_kwargs: connected_urls.append(url))

    parsed = parse_cookies_input(
        [{"name": "sid", "value": "val", "domain": ".example.com", "path": "/"}]
    )
    assert browser_fetch._resolve_active_cdp_ws_url() is None
    assert browser_fetch.sync_cookies_to_cdp(parsed.cookies) is False
    assert browser_fetch.clear_cdp_cookies(cleared_cookies=parsed.cookies, clear_all=True) is False
    assert connected_urls == []

    # When Trainer's own managed headless browser IS running, clear_all=True still uses targeted
    # Network.deleteCookies and NEVER invokes Network.clearBrowserCookies.
    sent_methods: list[str] = []

    class _FakeWs:
        def __init__(self) -> None:
            self._queue: list[str] = []

        def __enter__(self) -> _FakeWs:
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

        def send(self, raw: str) -> None:
            msg = json.loads(raw)
            call_id = msg.get("id")
            method = str(msg.get("method") or "")
            sent_methods.append(method)
            if method == "Target.createTarget":
                self._queue.append(json.dumps({"id": call_id, "result": {"targetId": "tgt-managed"}}))
            elif method == "Target.attachToTarget":
                self._queue.append(json.dumps({"id": call_id, "result": {"sessionId": "sess-managed"}}))
            elif method != "Target.closeTarget":
                self._queue.append(json.dumps({"id": call_id, "result": {}}))

        def recv(self, timeout: float | None = None) -> str:
            del timeout
            return self._queue.pop(0)

    monkeypatch.setattr(
        browser_fetch._MANAGED_BROWSER,
        "live_ws_url",
        lambda: "ws://127.0.0.1:41234/devtools/browser/trainer-managed",
    )
    monkeypatch.setattr(ws_client, "connect", lambda _url, **_kwargs: _FakeWs())

    assert browser_fetch.clear_cdp_cookies(cleared_cookies=parsed.cookies, clear_all=True) is True
    assert "Network.deleteCookies" in sent_methods
    assert "Network.clearBrowserCookies" not in sent_methods


# ---------------------------------------------------------------------------
# BUG-04 + Coupled Retry Bypass: Pre-request CDP Fetch.requestPaused & fail-closed tool
# ---------------------------------------------------------------------------


def test_bug04_cdp_fetch_intercepts_ssrf_before_wire_for_documents_and_subresources(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import websockets.sync.client as ws_client

    monkeypatch.setattr(
        browser_fetch,
        "validate_public_http_target",
        lambda url: (
            (_ for _ in ()).throw(ControlledFetchError("blocked_address", "non-public"))
            if any(bad in url for bad in ("127.0.0.1", "169.254.169.254", "rebind.evil"))
            else url
        ),
    )

    class _InterceptSocket:
        def __init__(self, paused_events: list[dict[str, Any]]) -> None:
            self._paused_events = list(paused_events)
            self._responses: list[str] = []
            self.sent: list[dict[str, Any]] = []

        def __enter__(self) -> _InterceptSocket:
            return self

        def __exit__(self, *_exc: object) -> None:
            return None

        def send(self, raw: str) -> None:
            msg = json.loads(raw)
            self.sent.append(msg)
            call_id = msg.get("id")
            method = str(msg.get("method") or "")
            if method == "Target.createTarget":
                self._responses.append(json.dumps({"id": call_id, "result": {"targetId": "tgt-i"}}))
            elif method == "Target.attachToTarget":
                self._responses.append(json.dumps({"id": call_id, "result": {"sessionId": "sess-i"}}))
            elif method in {"Page.enable", "Runtime.enable", "Fetch.enable", "Network.enable"}:
                self._responses.append(json.dumps({"id": call_id, "result": {}}))
            elif method == "Page.navigate":
                for evt in self._paused_events:
                    self._responses.append(json.dumps(evt))
                self._responses.append(json.dumps({"id": call_id, "result": {"frameId": "f1"}}))
                self._responses.append(
                    json.dumps({"method": "Page.loadEventFired", "sessionId": "sess-i"})
                )
            elif method == "Runtime.evaluate":
                self._responses.append(
                    json.dumps(
                        {
                            "id": call_id,
                            "result": {
                                "result": {
                                    "type": "object",
                                    "value": {
                                        "final_url": "https://docs.example/page",
                                        "title": "Docs",
                                        "text": "Clean public documentation body.",
                                        "links": [],
                                        "auth_gate": "",
                                    },
                                }
                            },
                        }
                    )
                )

        def recv(self, timeout: float | None = None) -> str:
            del timeout
            if not self._responses:
                raise TimeoutError("done")
            return self._responses.pop(0)

    # 1) Document redirect to loopback/DNS-rebind target is failed pre-request and aborts navigation.
    doc_sock = _InterceptSocket(
        [
            {
                "method": "Fetch.requestPaused",
                "sessionId": "sess-i",
                "params": {
                    "requestId": "req-doc-evil",
                    "resourceType": "Document",
                    "request": {"url": "http://rebind.evil/secret"},
                },
            }
        ]
    )
    monkeypatch.setattr(ws_client, "connect", lambda *_a, **_kw: doc_sock)
    res_doc = browser_fetch._cdp_fetch_page(
        "ws://127.0.0.1:9222/devtools/browser/fake",
        "https://docs.example/start",
        via="chrome_cdp",
        timeout_seconds=5.0,
    )
    assert res_doc.ok is False
    assert res_doc.error.startswith("blocked_redirect_target")
    assert res_doc.text == ""
    assert any(
        m.get("method") == "Fetch.failRequest"
        and m.get("params", {}).get("requestId") == "req-doc-evil"
        and m.get("params", {}).get("errorReason") == "BlockedByClient"
        for m in doc_sock.sent
    )
    assert any(m.get("method") == "Page.stopLoading" for m in doc_sock.sent)

    # 2) Subresource request to metadata IP is blocked pre-request while public document continues.
    sub_sock = _InterceptSocket(
        [
            {
                "method": "Fetch.requestPaused",
                "sessionId": "sess-i",
                "params": {
                    "requestId": "req-doc-ok",
                    "resourceType": "Document",
                    "request": {"url": "https://docs.example/page"},
                },
            },
            {
                "method": "Fetch.requestPaused",
                "sessionId": "sess-i",
                "params": {
                    "requestId": "req-img-ssrf",
                    "resourceType": "Image",
                    "request": {"url": "http://169.254.169.254/latest/meta-data"},
                },
            },
        ]
    )
    monkeypatch.setattr(ws_client, "connect", lambda *_a, **_kw: sub_sock)
    res_sub = browser_fetch._cdp_fetch_page(
        "ws://127.0.0.1:9222/devtools/browser/fake",
        "https://docs.example/page",
        via="chrome_cdp",
        timeout_seconds=5.0,
    )
    assert res_sub.ok is True
    assert any(
        m.get("method") == "Fetch.continueRequest"
        and m.get("params", {}).get("requestId") == "req-doc-ok"
        for m in sub_sock.sent
    )
    assert any(
        m.get("method") == "Fetch.failRequest"
        and m.get("params", {}).get("requestId") == "req-img-ssrf"
        for m in sub_sock.sent
    )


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
# BUG-10 + Deadlock Fix: Singleton cookie vault & serialized revision-checked CDP sync
# ---------------------------------------------------------------------------


def test_bug10_cookie_vault_singleton_no_deadlock_and_serialized_revision_ordering(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("TRAINER_BROWSER_COOKIES_FILE", raising=False)
    vault_dir = tmp_path / "vault-runtime"

    # First call and concurrent calls must never deadlock and must return the same singleton.
    with ThreadPoolExecutor(max_workers=6) as pool:
        vaults = list(pool.map(lambda _i: get_cookie_vault(data_dir=vault_dir), range(12)))
    assert all(v is vaults[0] for v in vaults)
    vault = vaults[0]

    # Separate BrowserCookieVault pointing at the same path shares coordinator locks & revision.
    alias_vault = BrowserCookieVault(vault.vault_path)
    events: list[str] = []
    import_entered = threading.Event()
    release_import = threading.Event()

    def _slow_sync(_cookies: Any) -> bool:
        events.append("import_sync_start")
        import_entered.set()
        release_import.wait(timeout=2.0)
        events.append("import_sync_end")
        return True

    def _clear_sync(**_kwargs: Any) -> bool:
        events.append("clear_sync")
        return True

    t_import = threading.Thread(
        target=lambda: vault.import_and_sync_cdp(
            [{"name": "tok", "value": "v1", "domain": ".example.com"}],
            sync_fn=_slow_sync,
        )
    )
    t_import.start()
    assert import_entered.wait(timeout=2.0)

    t_clear = threading.Thread(
        target=lambda: alias_vault.clear_and_sync_cdp(clear_fn=_clear_sync)
    )
    t_clear.start()
    time.sleep(0.05)
    # Clear MUST wait for import_and_sync_cdp's lock before running its CDP clear.
    assert events == ["import_sync_start"]
    release_import.set()
    t_import.join(timeout=2.0)
    t_clear.join(timeout=2.0)
    assert events == ["import_sync_start", "import_sync_end", "clear_sync"]
    assert vault.status()["total_count"] == 0

    # Stale revision check prevents an older sync from re-applying after a newer mutation.
    stale_rev = vault.current_revision - 1
    ran_stale = {"called": False}
    assert (
        vault.sync_cdp_for_revision(
            stale_rev,
            lambda: (ran_stale.__setitem__("called", True) or True),
        )
        is False
    )
    assert ran_stale["called"] is False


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

    # 2. Giant page (>40,960pt, where old `max(0.1, ...)` violated the 4096px cap!)
    #    must be strictly bounded to <= 4096px on BOTH sides.
    assert pdf_viewer.compute_safe_render_scale(60000.0, 50000.0, 4.0) * 60000.0 <= 4096.0
    huge_pdf = tmp_path / "huge_60k.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=60000, height=50000)
    page.insert_text((500, 500), "Huge CAD Sheet", fontsize=120)
    huge_pdf.write_bytes(doc.tobytes())
    doc.close()

    huge_target = pdf_viewer.ResolvedPdfTarget(pdf_path=huge_pdf, display_path=str(huge_pdf))
    png_bytes, width_pt, height_pt = pdf_viewer.render_pdf_page_png_with_dimensions(
        huge_target, page=1, scale=4.0
    )
    assert width_pt == 60000.0 and height_pt == 50000.0
    with pymupdf.open(stream=png_bytes, filetype="png") as img_doc:
        rect = img_doc.load_page(0).rect
        assert max(rect.width, rect.height) <= 4096.0
        assert min(rect.width, rect.height) >= 1.0

    # 3. Concurrent viewer + export calls from 8 threads execute cleanly through serialized worker.
    sample_pdf = tmp_path / "concurrent.pdf"
    doc2 = pymupdf.open()
    for idx in range(3):
        p = doc2.new_page(width=612, height=792)
        p.insert_text((72, 72), f"Concurrent page {idx + 1} invariant token-{idx}", fontsize=14)
    sample_pdf.write_bytes(doc2.tobytes())
    doc2.close()
    sample_target = pdf_viewer.ResolvedPdfTarget(pdf_path=sample_pdf, display_path=str(sample_pdf))

    def _run_mixed(i: int) -> bool:
        if i % 4 == 0:
            return pdf_viewer.read_pdf_info(sample_target)["page_count"] == 3
        if i % 4 == 1:
            data, _, _ = pdf_viewer.render_pdf_page_png_with_dimensions(sample_target, page=1, scale=1.2)
            return data.startswith(b"\x89PNG")
        if i % 4 == 2:
            return "token-1" in pdf_viewer.extract_pdf_page_text(sample_target, page=2)["text"]
        pdf_out = render_markdown_pdf_bytes("Concurrent Export", f"# Note {i}\n\nHello **world**.")
        return pdf_out.startswith(b"%PDF-")

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_run_mixed, range(12)))
    assert all(results)

    # 4. Worker crash recovery: killing the worker process does not crash parent; next call respawns cleanly.
    if os.name != "nt":
        live_pid = pdf_worker.get_pdf_worker_pid()
        assert live_pid is not None
        os.kill(live_pid, signal.SIGKILL)
        # Give OS a moment to reap signal state, then verify next call succeeds with a fresh PID.
        time.sleep(0.05)
        info_after = pdf_viewer.read_pdf_info(sample_target)
        assert info_after["page_count"] == 3
        new_pid = pdf_worker.get_pdf_worker_pid()
        assert new_pid is not None and new_pid != live_pid

    # 5. _PDF_TEXT_CACHE enforces total byte budget as well as entry count.
    pdf_viewer.clear_pdf_text_cache()
    monkeypatch.setattr(pdf_viewer, "_MAX_PDF_TEXT_CACHE_BYTES", 3000)
    targets: list[pdf_viewer.ResolvedPdfTarget] = []
    for idx in range(3):
        p_path = tmp_path / f"cache_doc_{idx}.pdf"
        d = pymupdf.open()
        pg = d.new_page(width=612, height=792)
        pg.insert_textbox(pymupdf.Rect(36, 36, 576, 756), (f"doc{idx} " * 350), fontsize=8)
        p_path.write_bytes(d.tobytes())
        d.close()
        targets.append(pdf_viewer.ResolvedPdfTarget(pdf_path=p_path, display_path=str(p_path)))

    for idx, tgt in enumerate(targets):
        res = pdf_viewer.search_pdf_text(tgt, query=f"doc{idx}")
        assert res["ok"] is True
        assert pdf_viewer._PDF_TEXT_CACHE_TOTAL_BYTES <= 3000
    assert len(pdf_viewer._PDF_TEXT_CACHE) < 3

    # Single oversized doc exceeding budget must not be pinned in cache or exceed budget.
    big_path = tmp_path / "cache_huge.pdf"
    d_big = pymupdf.open()
    for p_idx in range(4):
        pg = d_big.new_page(width=612, height=792)
        pg.insert_textbox(pymupdf.Rect(36, 36, 576, 756), (f"huge{p_idx} " * 400), fontsize=8)
    big_path.write_bytes(d_big.tobytes())
    d_big.close()
    big_target = pdf_viewer.ResolvedPdfTarget(pdf_path=big_path, display_path=str(big_path))
    assert pdf_viewer.search_pdf_text(big_target, query="huge0")["ok"] is True
    assert pdf_viewer._PDF_TEXT_CACHE_TOTAL_BYTES <= 3000
    assert not any(key[0] == str(big_path) for key in pdf_viewer._PDF_TEXT_CACHE)
    pdf_viewer.clear_pdf_text_cache()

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
    from app.resources.search import SearchFilters, SearchIndex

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

    from app.resources.ingest import _extract_pdf_text
    from app.resources.models import IngestionRequest, ResourceKind
    from app.resources.preview import _convert_pdf_to_markdown, _structured_pdf_preview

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

    md_preview = _convert_pdf_to_markdown(str(sample))
    assert md_preview is not None
    assert "Isolated worker page 1" in md_preview
    assert "Isolated worker page 2" in md_preview

    structured = _structured_pdf_preview(str(sample), md_preview, max_bytes=16384)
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
    import socket

    from fastapi.testclient import TestClient

    from app.api.routes.browser_chat import _apply_browser_coaching_fields
    from app.browser_bridge.service import (
        PAIR_CODE_MAX_FAILED_ATTEMPTS,
        BrowserBridgeService,
        BrowserPairingError,
    )
    from app.core.config import SIDECAR_SECRET_ENV_VARS, child_process_environment
    from app.evaluator.hooks import FormulaStructureHook
    from app.evaluator.models import EvaluationRequest
    from app.evaluator.runner_process import run_bounded_sandboxed_command
    from app.evaluator.verifiers import CodeToolchainPlanner

    # 1. Host header DNS rebinding rejected on sidecar ASGI middleware
    from app.main import create_app
    from app.network_fetch import ControlledFetchError, ControlledHttpFetcher
    from app.project.symbols import walk_source_files
    from app.resources.browser_fetch import BrowserRelayHub, _validate_cdp_request_url
    from app.training.specs import TaskSpec

    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "host-check"))
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "host-check-token")
    with TestClient(create_app()) as client:
        rebinding = client.get("/health", headers={"Host": "rebind.attacker.example:8765"})
        assert rebinding.status_code == 403
        ok = client.get("/health", headers={"Host": "127.0.0.1:8765", "x-trainer-token": "host-check-token"})
        assert ok.status_code == 200

    # 2. NO_PROXY Fake-IP rejection + single-label hostname rejection + relay SSRF DNS check
    monkeypatch.setenv("NO_PROXY", "intranet.example")
    fetcher = ControlledHttpFetcher()
    assert fetcher._fake_ip_allowed("public.example") is True
    assert fetcher._fake_ip_allowed("intranet.example") is False
    with pytest.raises(ControlledFetchError):
        fetcher.fetch("http://metadata/latest", network_enabled=True)

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 80))],
    )
    hub = BrowserRelayHub()
    with pytest.raises(ControlledFetchError):
        hub.enqueue_task("fetch", "http://rebind.example/secret", timeout_seconds=5)
    assert _validate_cdp_request_url("data:text/javascript,alert(1)", resource_type="script")[0] is False
    assert _validate_cdp_request_url("blob:https://example.com/1", resource_type="fetch")[0] is False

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

