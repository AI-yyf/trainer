"""Phase 1 platform wheels & Cookie/CDP removal regression tests."""

from __future__ import annotations

import importlib
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import psutil
import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app
from app.network_fetch import ControlledFetchError, ControlledHttpFetcher, fetch_url
from app.platform.db import immediate_transaction
from app.platform.http_safe import HttpValidationError, validate_public_url_components
from app.platform.locking import advisory_file_lock
from app.platform.process import (
    prepare_windows_command_argv,
    run_git_command,
    terminate_process_tree,
)


def test_http_safe_blocks_backslash_authority_localdomain_and_non_public_ipv6(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    blocked_urls = (
        r"http://127.0.0.1\.evil.com/",
        r"https://example.com\@127.0.0.1/",
        "http://localhost.localdomain/secret",
        "http://sub.localhost.localdomain/secret",
        "http://[fec0::1]/site-local",
        "http://[64:ff9b:1::127.0.0.1]/nat64-local",
        "http://[2001:db8::1]/doc-range",
        "http://100.64.0.1/cgnat",
    )
    for bad in blocked_urls:
        with pytest.raises(HttpValidationError):
            validate_public_url_components(bad)

    normalized, scheme, host, port, target = validate_public_url_components(
        "https://docs.python.org/3/library/ipaddress.html"
    )
    assert normalized == "https://docs.python.org/3/library/ipaddress.html"
    assert scheme == "https"
    assert host == "docs.python.org"
    assert port == 443
    assert target == "/3/library/ipaddress.html"

    # Proxy path fails closed on DNS failure instead of letting the proxy resolve internal hosts.
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:8888")
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:8888")

    def _fail_dns(*_args: Any, **_kwargs: Any) -> list[Any]:
        raise socket.gaierror("NXDOMAIN")

    monkeypatch.setattr(socket, "getaddrinfo", _fail_dns)
    fetcher = ControlledHttpFetcher(timeout_seconds=3.0, use_system_proxy=True)
    with pytest.raises(ControlledFetchError) as exc_info:
        fetcher.fetch("https://nonexistent.example/doc", network_enabled=True)
    assert exc_info.value.code == "dns_resolution_failed"

    with pytest.raises(ControlledFetchError) as top_err:
        fetch_url("https://nonexistent.example/doc", network_enabled=True, timeout_seconds=3.0)
    assert top_err.value.code == "dns_resolution_failed"


def test_process_tree_termination_kills_grandchild_and_windows_cmd_guard(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pid_file = tmp_path / "grandchild.pid"
    spawn_script = (
        "import pathlib, subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"pathlib.Path({str(pid_file)!r}).write_text(str(child.pid), encoding='utf-8')\n"
        "time.sleep(60)\n"
    )
    parent = subprocess.Popen(
        [sys.executable, "-c", spawn_script],
        start_new_session=(sys.platform != "win32"),
    )
    grandchild_pid = 0
    deadline = time.monotonic() + 5.0
    try:
        while time.monotonic() < deadline:
            if pid_file.exists():
                text = pid_file.read_text(encoding="utf-8").strip()
                if text.isdigit():
                    grandchild_pid = int(text)
                    break
            time.sleep(0.05)
        assert grandchild_pid > 0
        assert psutil.pid_exists(grandchild_pid)

        terminate_process_tree(parent.pid, timeout=2.0)
        parent.wait(timeout=3.0)

        wait_deadline = time.monotonic() + 3.0
        while time.monotonic() < wait_deadline and psutil.pid_exists(grandchild_pid):
            time.sleep(0.05)
        assert not psutil.pid_exists(grandchild_pid)
    finally:
        if parent.poll() is None:
            parent.kill()
            parent.wait(timeout=2.0)
        if grandchild_pid > 0 and psutil.pid_exists(grandchild_pid):
            try:
                psutil.Process(grandchild_pid).kill()
            except psutil.Error:
                pass

    # Windows .cmd shim guard rejects shell metacharacters and preserves spaces cleanly.
    monkeypatch.setattr("app.platform.process.os.name", "nt")
    with pytest.raises(ValueError, match="metacharacters"):
        prepare_windows_command_argv([r"C:\Program Files\tool\run.cmd", "arg&calc"])
    with pytest.raises(ValueError, match="metacharacters"):
        prepare_windows_command_argv([r"C:\Program Files\tool\run.bat", "%COMSPEC%"])

    wrapped = prepare_windows_command_argv(
        [r"C:\Program Files\My Tool\tool.cmd", r"C:\Users\Alice Smith\project\file.ts"]
    )
    assert wrapped[1:3] == ["/d", "/c"]
    assert "My Tool" in wrapped[3]
    assert "Alice Smith" in wrapped[3]


def test_run_git_command_enforces_no_symlinks_and_utf8(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        captured["cmd"] = list(cmd)
        captured["kwargs"] = dict(kwargs)
        return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

    monkeypatch.setattr("app.platform.process.subprocess.run", _fake_run)
    res = run_git_command(["status", "--short"], cwd="/tmp/repo")
    assert res.returncode == 0
    assert "-c" in captured["cmd"]
    assert "core.symlinks=false" in captured["cmd"]
    assert captured["kwargs"]["encoding"] == "utf-8"
    assert captured["kwargs"]["errors"] == "replace"


def test_advisory_file_lock_times_out_when_contended(tmp_path: Path) -> None:
    lock_path = tmp_path / "bridge.lock"
    acquired = threading.Event()
    release = threading.Event()

    def _holder() -> None:
        with advisory_file_lock(lock_path, timeout=5.0):
            acquired.set()
            release.wait(timeout=5.0)

    worker = threading.Thread(target=_holder, daemon=True)
    worker.start()
    try:
        assert acquired.wait(timeout=3.0)
        with pytest.raises(TimeoutError):
            with advisory_file_lock(lock_path, timeout=0.15):
                pass
    finally:
        release.set()
        worker.join(timeout=3.0)


def test_immediate_transaction_commits_rolls_back_and_closes(tmp_path: Path) -> None:
    db_path = tmp_path / "phase1.db"
    with immediate_transaction(db_path) as conn:
        conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)")
        conn.execute("INSERT INTO items (name) VALUES (?)", ("committed",))

    with pytest.raises(RuntimeError, match="abort"):
        with immediate_transaction(db_path) as conn:
            conn.execute("INSERT INTO items (name) VALUES (?)", ("rolled-back",))
            raise RuntimeError("abort")

    conn_check = sqlite3.connect(str(db_path))
    try:
        rows = [row[0] for row in conn_check.execute("SELECT name FROM items").fetchall()]
        assert rows == ["committed"]
    finally:
        conn_check.close()


def test_cookie_vault_and_headless_cdp_modules_and_routes_are_removed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for removed_mod in (
        "app.features.library.resources.cookie_crypto",
        "app.features.library.resources.browser_cookies",
        "app.features.library.resources.browser_fetch",
    ):
        with pytest.raises(ModuleNotFoundError):
            importlib.import_module(removed_mod)

    host_token = "phase1-removed-routes-token"
    host_headers = {"x-trainer-token": host_token}
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)

    settings = AppSettings(
        app_name="Trainer Phase 1 Removed Routes Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-phase1-routes.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        for method, path in (
            ("POST", "/browser/profile/open"),
            ("GET", "/browser/cookies/status"),
            ("POST", "/browser/cookies/import"),
            ("DELETE", "/browser/cookies"),
            ("GET", "/browser/relay/next"),
            ("GET", "/browser/relay/status"),
            ("POST", "/browser/chat/open-login-profile"),
            ("GET", "/browser/chat/cookies/status"),
            ("DELETE", "/browser/chat/cookies"),
        ):
            res = client.request(method, path, headers=host_headers)
            assert res.status_code == 404, f"{method} {path} returned {res.status_code}"
