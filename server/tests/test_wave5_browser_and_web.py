"""Wave 5 regression tests: BrowserRelayHub, /browser/relay/* & /browser/profile/open routes,
browser_fetch.py discovery/CDP/auth-gate handling, and WebSearchClient OpenAlex+arXiv/browser fallback.
"""

from __future__ import annotations

import json
import stat
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app
from app.network_fetch import ControlledFetchError, ControlledFetchResponse
from app.resources import browser_fetch
from app.resources.browser_fetch import (
    BrowserFetchResult,
    BrowserRelayHub,
    _cdp_fetch_page,
    discover_browser_executable,
    discover_cdp_endpoint,
    fetch_page_via_browser,
    get_browser_relay_hub,
)
from app.resources.web_research import WebSearchClient


@pytest.fixture(autouse=True)
def _reset_global_relay_hub() -> Iterator[None]:
    get_browser_relay_hub().reset()
    yield
    get_browser_relay_hub().reset()


def _make_settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer Wave 5 Browser Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-wave5-browser.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def _pair_extension(
    client: TestClient,
    *,
    workspace_id: str,
    host_headers: dict[str, str],
    code: str = "654321",
) -> str:
    started = client.post(
        "/session/start",
        headers=host_headers,
        json={"workspace_id": workspace_id, "workspace_name": "Wave 5 Browser WS"},
    )
    assert started.status_code == 200, started.text
    session_id = str(started.json()["session_id"])

    reg = client.post(
        "/browser/pair-code",
        headers=host_headers,
        json={
            "code": code,
            "expires_in": 600,
            "session_id": session_id,
            "workspace_id": workspace_id,
        },
    )
    assert reg.status_code == 200, reg.text

    paired = client.post("/browser/pair", json={"code": code})
    assert paired.status_code == 200, paired.text
    return str(paired.json()["credential"])


# ---------------------------------------------------------------------------
# 1. BrowserRelayHub unit tests
# ---------------------------------------------------------------------------


def test_browser_relay_hub_round_trip_heartbeat_and_unknown_task() -> None:
    hub = BrowserRelayHub()
    assert hub.is_connected() is False
    assert hub.last_heartbeat_at is None

    delivered: list[BrowserFetchResult] = []

    def _caller() -> None:
        delivered.append(
            hub.submit_task("fetch", "https://docs.example/guide", timeout_seconds=5.0)
        )

    worker = threading.Thread(target=_caller, daemon=True)
    worker.start()

    polled = hub.poll_next(wait_seconds=2.0)
    assert polled is not None
    assert polled["kind"] == "fetch"
    assert polled["url"] == "https://docs.example/guide"
    assert isinstance(polled["task_id"], str) and polled["task_id"]
    assert isinstance(polled["timeout_ms"], int) and polled["timeout_ms"] >= 1000
    assert hub.is_connected() is True
    assert hub.last_heartbeat_at is not None

    accepted = hub.submit_result(
        str(polled["task_id"]),
        {
            "ok": True,
            "final_url": "https://docs.example/guide/v2",
            "title": "Guide v2",
            "text": "Clean extracted body from Chrome relay.",
            "links": [
                {
                    "title": "Reference Spec",
                    "url": "https://spec.example/v2",
                    "snippet": "Canonical reference",
                }
            ],
            "status_code": 200,
        },
    )
    assert accepted is True
    # Duplicate delivery for an already-completed task is rejected cleanly.
    assert hub.submit_result(str(polled["task_id"]), {"ok": True}) is False
    assert hub.submit_result("relay_does_not_exist", {"ok": True}) is False

    worker.join(timeout=3.0)
    assert len(delivered) == 1
    res = delivered[0]
    assert res.ok is True
    assert res.via == "chrome_relay"
    assert res.final_url == "https://docs.example/guide/v2"
    assert res.title == "Guide v2"
    assert "Clean extracted body" in res.text
    assert res.links == [
        {
            "title": "Reference Spec",
            "url": "https://spec.example/v2",
            "snippet": "Canonical reference",
        }
    ]
    assert res.status_code == 200


def test_browser_relay_hub_enforces_public_urls_timeout_and_honest_auth_gate() -> None:
    hub = BrowserRelayHub()

    # Non-public URLs are rejected before enqueueing.
    for blocked_url in (
        "http://127.0.0.1/admin",
        "https://localhost/secret",
        "https://198.18.0.1/fake-ip-literal",
        "https://169.254.169.254/latest/meta-data/",
        "file:///etc/passwd",
    ):
        with pytest.raises(ControlledFetchError) as raised:
            hub.enqueue_task("fetch", blocked_url)
        assert raised.value.code in {"blocked_address", "unsupported_scheme"}, blocked_url

    # Unanswered task fails cleanly with relay_timeout.
    timed_out = hub.submit_task("fetch", "https://slow.example/page", timeout_seconds=0.12)
    assert timed_out.ok is False
    assert timed_out.via == "chrome_relay"
    assert timed_out.error == "relay_timeout"

    # Auth gate / CAPTCHA forces ok=False even if extension payload passed ok=True.
    gated: list[BrowserFetchResult] = []
    t = threading.Thread(
        target=lambda: gated.append(
            hub.submit_task("fetch", "https://protected.example/paper", timeout_seconds=5.0)
        ),
        daemon=True,
    )
    t.start()
    polled = hub.poll_next(wait_seconds=2.0)
    assert polled is not None
    assert hub.submit_result(
        str(polled["task_id"]),
        {
            "ok": True,
            "title": "Security Check",
            "text": "Please verify you are human.",
            "auth_gate": "captcha_required",
        },
    )
    t.join(timeout=3.0)
    assert len(gated) == 1
    assert gated[0].ok is False
    assert gated[0].auth_gate == "captcha_required"
    assert gated[0].error


# ---------------------------------------------------------------------------
# 2. HTTP routes: /browser/relay/* and /browser/profile/open
# ---------------------------------------------------------------------------


def test_browser_relay_routes_enforce_auth_and_deliver_round_trip(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    host_token = "host-token-wave5-relay"
    host_headers = {"x-trainer-token": host_token}
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)

    with TestClient(create_app(_make_settings(tmp_path))) as client:
        # 1. Missing auth is rejected with 401 across all relay & profile routes.
        assert client.get("/browser/relay/next", params={"wait_seconds": 0}).status_code == 401
        assert client.post("/browser/relay/task-1/result", json={"ok": True}).status_code == 401
        assert client.get("/browser/relay/status").status_code == 401
        assert client.post("/browser/profile/open", json={}).status_code == 401

        # 2. Invalid Bearer token is rejected with 401.
        bad_bearer = {"Authorization": "Bearer invalid-relay-credential"}
        assert (
            client.get("/browser/relay/next", params={"wait_seconds": 0}, headers=bad_bearer).status_code
            == 401
        )
        assert (
            client.post("/browser/relay/task-1/result", json={"ok": True}, headers=bad_bearer).status_code
            == 401
        )

        # 3. Pair a real browser extension credential.
        browser_cred = _pair_extension(client, workspace_id="ws-relay-auth", host_headers=host_headers)
        bearer_headers = {"Authorization": f"Bearer {browser_cred}"}

        # Status & profile routes stay host X-Trainer-Token only (Bearer must NOT unlock them).
        assert client.get("/browser/relay/status", headers=bearer_headers).status_code == 401
        assert client.post("/browser/profile/open", headers=bearer_headers, json={}).status_code == 401

        # Host X-Trainer-Token unlocks status and relay polling.
        status_res = client.get("/browser/relay/status", headers=host_headers)
        assert status_res.status_code == 200, status_res.text
        status_body = status_res.json()
        assert status_body["ok"] is True
        assert isinstance(status_body["relay_connected"], bool)
        assert isinstance(status_body["cdp_available"], bool)
        assert isinstance(status_body["profile_dir"], str) and status_body["profile_dir"]

        host_poll = client.get("/browser/relay/next", params={"wait_seconds": 0}, headers=host_headers)
        assert host_poll.status_code == 200, host_poll.text
        assert host_poll.json() == {"ok": True, "task": None}

        # 4. Full round-trip over paired Bearer auth.
        delivered: list[BrowserFetchResult] = []
        caller = threading.Thread(
            target=lambda: delivered.append(
                get_browser_relay_hub().submit_task(
                    "fetch",
                    "https://arxiv.org/abs/2409.18869",
                    timeout_seconds=5.0,
                )
            ),
            daemon=True,
        )
        caller.start()

        next_res = client.get(
            "/browser/relay/next",
            params={"wait_seconds": 2},
            headers=bearer_headers,
        )
        assert next_res.status_code == 200, next_res.text
        next_body = next_res.json()
        assert next_body["ok"] is True
        task = next_body["task"]
        assert isinstance(task, dict)
        assert task["kind"] == "fetch"
        assert task["url"] == "https://arxiv.org/abs/2409.18869"
        task_id = str(task["task_id"])

        submit_res = client.post(
            f"/browser/relay/{task_id}/result",
            headers=bearer_headers,
            json={
                "ok": True,
                "final_url": "https://arxiv.org/abs/2409.18869",
                "title": "Emu3: Next-Token Prediction is All You Need",
                "text": "Multimodal models trained solely with next-token prediction.",
                "links": [],
                "status_code": 200,
            },
        )
        assert submit_res.status_code == 200, submit_res.text
        assert submit_res.json() == {"ok": True, "task_id": task_id, "accepted": True}

        caller.join(timeout=3.0)
        assert len(delivered) == 1
        assert delivered[0].ok is True
        assert delivered[0].via == "chrome_relay"
        assert "Emu3" in delivered[0].title

        # Unknown / already-settled task returns 404 relay_task_not_found.
        missing_res = client.post(
            f"/browser/relay/{task_id}/result",
            headers=bearer_headers,
            json={"ok": True},
        )
        assert missing_res.status_code == 404, missing_res.text
        assert missing_res.json()["detail"]["code"] == "relay_task_not_found"


def test_browser_profile_open_route_validates_public_url_and_reports_launch(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    host_token = "host-token-wave5-profile"
    host_headers = {"x-trainer-token": host_token}
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)

    with TestClient(create_app(_make_settings(tmp_path))) as client:
        # 1. Private / non-public URLs are rejected with 422 invalid_url.
        for bad_url in (
            "http://127.0.0.1/secret",
            "https://198.18.0.1/fake-ip",
            "https://localhost/admin",
            "javascript:alert(1)",
        ):
            bad_res = client.post(
                "/browser/profile/open",
                headers=host_headers,
                json={"url": bad_url},
            )
            assert bad_res.status_code == 422, (bad_url, bad_res.text)
            assert bad_res.json()["detail"]["code"] == "invalid_url"

        # 2. Public URL delegates to open_persistent_browser_profile cleanly.
        seen_urls: list[str | None] = []

        def fake_open_profile(url: str | None = None) -> dict[str, Any]:
            seen_urls.append(url)
            return {
                "ok": True,
                "launched": True,
                "browser_path": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "profile_dir": str(tmp_path / "browser-profile"),
                "url": url or "",
                "pid": 43210,
            }

        monkeypatch.setattr(
            "app.api.routes.browser.open_persistent_browser_profile",
            fake_open_profile,
        )
        ok_res = client.post(
            "/browser/profile/open",
            headers=host_headers,
            json={"url": "https://arxiv.org/abs/2409.18869"},
        )
        assert ok_res.status_code == 200, ok_res.text
        ok_body = ok_res.json()
        assert ok_body["ok"] is True
        assert ok_body["launched"] is True
        assert ok_body["pid"] == 43210
        assert seen_urls == ["https://arxiv.org/abs/2409.18869"]

        # 3. Missing browser returns 503 browser_not_found.
        monkeypatch.setattr(
            "app.api.routes.browser.open_persistent_browser_profile",
            lambda url=None: {
                "ok": False,
                "launched": False,
                "error": "browser_not_found",
                "message": "No supported Chromium browser was found.",
            },
        )
        missing_res = client.post("/browser/profile/open", headers=host_headers, json={})
        assert missing_res.status_code == 503, missing_res.text
        assert missing_res.json()["detail"]["code"] == "browser_not_found"


# ---------------------------------------------------------------------------
# 3. browser_fetch.py discovery, CDP extraction mocking & CAPTCHA/login gates
# ---------------------------------------------------------------------------


def test_browser_discovery_honors_env_override_and_loopback_cdp_boundary(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_chrome = tmp_path / "fake-chrome"
    fake_chrome.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_chrome.chmod(fake_chrome.stat().st_mode | stat.S_IXUSR)

    monkeypatch.setenv("TRAINER_BROWSER_EXECUTABLE", str(fake_chrome))
    assert discover_browser_executable() == str(fake_chrome)

    # Non-loopback CDP endpoints are refused to prevent remote attach SSRF.
    monkeypatch.setenv("TRAINER_BROWSER_CDP_URL", "http://192.168.1.50:9222")
    assert discover_cdp_endpoint(timeout_seconds=0.1) == (None, None)

    # Valid loopback ws:// CDP URL is accepted directly.
    monkeypatch.setenv("TRAINER_BROWSER_CDP_URL", "ws://127.0.0.1:9222/devtools/browser/test")
    assert discover_cdp_endpoint(timeout_seconds=0.1) == (
        "ws://127.0.0.1:9222/devtools/browser/test",
        "ws://127.0.0.1:9222/devtools/browser/test",
    )


class _ScriptedCdpSocket:
    """Minimal in-memory CDP WebSocket mock driving _cdp_fetch_page end-to-end."""

    def __init__(self, evaluate_value: dict[str, Any]) -> None:
        self._evaluate_value = evaluate_value
        self._responses: list[str] = []
        self.sent_methods: list[str] = []
        self.closed_targets: list[str] = []

    def __enter__(self) -> _ScriptedCdpSocket:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def send(self, raw: str) -> None:
        msg = json.loads(raw)
        call_id = msg.get("id")
        method = str(msg.get("method") or "")
        self.sent_methods.append(method)
        if method == "Target.createTarget":
            self._responses.append(json.dumps({"id": call_id, "result": {"targetId": "tgt-1"}}))
        elif method == "Target.attachToTarget":
            self._responses.append(json.dumps({"id": call_id, "result": {"sessionId": "cdp-sess-1"}}))
        elif method in {"Page.enable", "Runtime.enable", "Fetch.enable"}:
            self._responses.append(json.dumps({"id": call_id, "result": {}}))
        elif method == "Page.navigate":
            self._responses.append(json.dumps({"id": call_id, "result": {"frameId": "frame-1"}}))
            self._responses.append(
                json.dumps({"method": "Page.loadEventFired", "sessionId": "cdp-sess-1"})
            )
        elif method == "Runtime.evaluate":
            self._responses.append(
                json.dumps(
                    {
                        "id": call_id,
                        "result": {"result": {"type": "object", "value": self._evaluate_value}},
                    }
                )
            )
        elif method == "Target.closeTarget":
            params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
            self.closed_targets.append(str(params.get("targetId") or ""))

    def recv(self, timeout: float | None = None) -> str:
        del timeout
        if not self._responses:
            raise TimeoutError("no more scripted CDP responses")
        return self._responses.pop(0)


def test_cdp_fetch_page_extracts_dom_and_always_closes_target_tab(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import websockets.sync.client as ws_client

    fake_ws = _ScriptedCdpSocket(
        {
            "final_url": "https://docs.example/rendered",
            "title": "Rendered SPA Docs",
            "text": "This content was hydrated dynamically by client JavaScript.",
            "links": [
                {
                    "title": "API Reference",
                    "url": "https://docs.example/api",
                    "snippet": "Full endpoint guide",
                }
            ],
            "auth_gate": "",
        }
    )
    connect_kwargs: dict[str, Any] = {}

    def fake_connect(ws_url: str, **kwargs: Any) -> _ScriptedCdpSocket:
        connect_kwargs["ws_url"] = ws_url
        connect_kwargs.update(kwargs)
        return fake_ws

    monkeypatch.setattr(ws_client, "connect", fake_connect)

    res = _cdp_fetch_page(
        "ws://127.0.0.1:9222/devtools/browser/fake",
        "https://docs.example/rendered",
        via="headless_chrome",
        timeout_seconds=5.0,
    )
    assert res.ok is True
    assert res.via == "headless_chrome"
    assert res.title == "Rendered SPA Docs"
    assert "hydrated dynamically" in res.text
    assert res.links[0]["url"] == "https://docs.example/api"
    assert connect_kwargs.get("proxy") is None
    assert "Target.closeTarget" in fake_ws.sent_methods
    assert fake_ws.closed_targets == ["tgt-1"]


@pytest.mark.parametrize("gate_kind", ["captcha_required", "login_required"])
def test_cdp_fetch_page_reports_captcha_and_login_gates_honestly(
    monkeypatch: pytest.MonkeyPatch,
    gate_kind: str,
) -> None:
    import websockets.sync.client as ws_client

    fake_ws = _ScriptedCdpSocket(
        {
            "final_url": "https://gated.example/article",
            "title": "Access Check",
            "text": "Sign in or verify you are human to continue.",
            "links": [],
            "auth_gate": gate_kind,
        }
    )
    monkeypatch.setattr(ws_client, "connect", lambda *_args, **_kwargs: fake_ws)

    res = _cdp_fetch_page(
        "ws://127.0.0.1:9222/devtools/browser/fake",
        "https://gated.example/article",
        via="chrome_cdp",
        timeout_seconds=5.0,
    )
    assert res.ok is False
    assert res.via == "chrome_cdp"
    assert res.auth_gate == gate_kind
    assert res.error
    assert res.links == []
    assert fake_ws.closed_targets == ["tgt-1"]


def test_fetch_page_via_browser_rejects_non_public_urls_before_channels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    touched: list[str] = []
    monkeypatch.setattr(
        browser_fetch,
        "discover_cdp_endpoint",
        lambda **_kwargs: (touched.append("cdp") or None, None),
    )

    res = fetch_page_via_browser("http://127.0.0.1/internal", timeout_seconds=2.0)
    assert res.ok is False
    assert res.via == "none"
    assert "blocked_address" in res.error
    assert touched == []


# ---------------------------------------------------------------------------
# 4. WebSearchClient: OpenAlex + arXiv dedup & HTTP -> browser fallback
# ---------------------------------------------------------------------------


def test_web_search_client_search_papers_parses_and_dedupes_arxiv_and_openalex(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    arxiv_atom_xml = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/2409.18869v1</id>
    <published>2024-09-27T12:00:00Z</published>
    <title>Emu3: Next-Token Prediction is All You Need</title>
    <summary>Emu3 trains a single transformer with next-token prediction over images, text, and video.</summary>
    <author><name>Xinlong Wang</name></author>
    <author><name>Xiaosong Zhang</name></author>
    <link title="pdf" href="http://arxiv.org/pdf/2409.18869v1" type="application/pdf"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2405.12345v2</id>
    <published>2024-05-15T00:00:00Z</published>
    <title>Discrete Video Tokenization</title>
    <summary>A compact visual tokenizer for unified multimodal modeling.</summary>
    <author><name>Ada Researcher</name></author>
  </entry>
</feed>
""".encode("utf-8")

    openalex_json = json.dumps(
        {
            "results": [
                {
                    "id": "https://openalex.org/W111",
                    "display_name": "Emu3: Next-Token Prediction is All You Need",
                    "publication_year": 2024,
                    "doi": "https://doi.org/10.48550/arxiv.2409.18869",
                    "cited_by_count": 312,
                    "authorships": [{"author": {"display_name": "Xinlong Wang"}}],
                    "primary_location": {
                        "landing_page_url": "https://arxiv.org/abs/2409.18869",
                        "source": {"display_name": "Nature"},
                    },
                    "open_access": {"oa_url": "https://arxiv.org/pdf/2409.18869.pdf"},
                    "abstract_inverted_index": {
                        "Unified": [0],
                        "next-token": [1],
                        "prediction": [2],
                        "across": [3],
                        "modalities.": [4],
                    },
                },
                {
                    "id": "https://openalex.org/W222",
                    "display_name": "Autoregressive World Models at Scale",
                    "publication_year": 2025,
                    "doi": "https://doi.org/10.1145/9999999.1",
                    "cited_by_count": 48,
                    "authorships": [
                        {"author": {"display_name": "Grace Hopper"}},
                        {"author": {"display_name": "Alan Turing"}},
                    ],
                    "primary_location": {
                        "landing_page_url": "https://dl.acm.org/doi/10.1145/9999999.1",
                        "pdf_url": "https://dl.acm.org/doi/pdf/10.1145/9999999.1",
                        "source": {"display_name": "ICML"},
                    },
                    "abstract_inverted_index": {
                        "Scaling": [0],
                        "autoregressive": [1],
                        "world": [2],
                        "models": [3],
                        "improves": [4],
                        "planning.": [5],
                    },
                },
            ]
        }
    ).encode("utf-8")

    def fake_fetch(url: str, **_kwargs: Any) -> ControlledFetchResponse:
        if "export.arxiv.org" in url:
            return ControlledFetchResponse(
                body=arxiv_atom_xml,
                final_url=url,
                status=200,
                headers={"content-type": "application/atom+xml"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        if "api.openalex.org" in url:
            return ControlledFetchResponse(
                body=openalex_json,
                final_url=url,
                status=200,
                headers={"content-type": "application/json"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        if "semanticscholar.org" in url:
            return ControlledFetchResponse(
                body=b'{"data": []}',
                final_url=url,
                status=200,
                headers={"content-type": "application/json"},
                fetched_at="2026-12-02T00:00:00+00:00",
            )
        raise AssertionError(f"Unexpected paper search URL: {url}")

    monkeypatch.setattr("app.resources.web_research.fetch_url", fake_fetch)

    papers = WebSearchClient(network_enabled=True).search_papers("Emu3 next-token prediction", limit=5)
    assert len(papers) == 3, papers
    assert [p["rank"] for p in papers] == [1, 2, 3]

    emu3 = papers[0]
    assert emu3["arxiv_id"] == "2409.18869"
    assert emu3["doi"] == "10.48550/arxiv.2409.18869"
    assert emu3["venue"] == "Nature"
    assert emu3["cited_by_count"] == 312
    assert emu3["pdf_url"].startswith("https://arxiv.org/pdf/2409.18869")

    openalex_unique = next(p for p in papers if p["title"] == "Autoregressive World Models at Scale")
    assert openalex_unique["authors"] == ["Grace Hopper", "Alan Turing"]
    assert openalex_unique["year"] == 2025
    assert openalex_unique["venue"] == "ICML"
    assert openalex_unique["abstract"] == "Scaling autoregressive world models improves planning."


def test_web_search_client_fetch_page_excerpt_browser_fallback_on_403_js_shell_and_ssrf_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    browser_calls: list[str] = []

    # 1. HTTP 403 escalates to browser fallback and returns clean content.
    def fake_fetch_403(_url: str, **_kwargs: Any) -> ControlledFetchResponse:
        raise ControlledFetchError("http_status", "URL request returned HTTP 403.", status_code=403)

    def fake_browser_ok(url: str, **_kwargs: Any) -> BrowserFetchResult:
        browser_calls.append(url)
        return BrowserFetchResult(
            ok=True,
            via="headless_chrome",
            url=url,
            final_url=url,
            title="Protected Docs",
            text="Full documentation extracted via headless Chrome.",
        )

    monkeypatch.setattr("app.resources.web_research.fetch_url", fake_fetch_403)
    monkeypatch.setattr("app.resources.web_research.fetch_page_via_browser", fake_browser_ok)

    client = WebSearchClient(network_enabled=True)
    res_403 = client.fetch_page_excerpt("https://protected.example/docs")
    assert res_403["via"] == "headless_chrome"
    assert res_403["title"] == "Protected Docs"
    assert "Full documentation extracted" in res_403["content"]
    assert res_403["auth_gate"] == ""
    assert browser_calls == ["https://protected.example/docs"]

    # 2. Empty JS SPA shell escalates to browser fallback.
    browser_calls.clear()
    spa_html = (
        b"<html><head><title>SPA App</title></head>"
        b'<body><div id="root"></div><noscript>Please enable JavaScript to run this app.</noscript></body></html>'
    )
    monkeypatch.setattr(
        "app.resources.web_research.fetch_url",
        lambda url, **_kwargs: ControlledFetchResponse(
            body=spa_html,
            final_url=url,
            status=200,
            headers={"content-type": "text/html"},
            fetched_at="2026-12-02T00:00:00+00:00",
        ),
    )
    monkeypatch.setattr(
        "app.resources.web_research.fetch_page_via_browser",
        lambda url, **_kwargs: BrowserFetchResult(
            ok=True,
            via="chrome_relay",
            url=url,
            final_url=url,
            title="Hydrated SPA Page",
            text="Rendered React documentation body after hydration.",
        ),
    )
    res_spa = client.fetch_page_excerpt("https://spa.example/guide")
    assert res_spa["via"] == "chrome_relay"
    assert res_spa["title"] == "Hydrated SPA Page"
    assert "Rendered React documentation body" in res_spa["content"]

    # 3. Login gate on browser fallback is surfaced honestly with auth_hint.
    monkeypatch.setattr("app.resources.web_research.fetch_url", fake_fetch_403)
    monkeypatch.setattr(
        "app.resources.web_research.fetch_page_via_browser",
        lambda url, **_kwargs: BrowserFetchResult(
            ok=False,
            via="headless_chrome",
            url=url,
            final_url=url,
            title="Sign in",
            text="Please log in.",
            auth_gate="login_required",
            error="Sign in required.",
        ),
    )
    res_login = client.fetch_page_excerpt("https://members.example/paper")
    assert res_login["auth_gate"] == "login_required"
    assert res_login["auth_hint"]
    assert res_login["via"] == "headless_chrome"

    # 4. SSRF blocked_address MUST NEVER escalate to the browser engine.
    ssrf_browser_calls: list[str] = []
    monkeypatch.setattr(
        "app.resources.web_research.fetch_url",
        lambda _url, **_kwargs: (_ for _ in ()).throw(
            ControlledFetchError("blocked_address", "URL host resolved to a non-public address.")
        ),
    )
    monkeypatch.setattr(
        "app.resources.web_research.fetch_page_via_browser",
        lambda url, **_kwargs: ssrf_browser_calls.append(url)
        or BrowserFetchResult(ok=False, via="none", url=url),
    )
    with pytest.raises(ControlledFetchError) as ssrf_err:
        client.fetch_page_excerpt("http://127.0.0.1/admin")
    assert ssrf_err.value.code == "blocked_address"
    assert ssrf_browser_calls == []


def test_web_search_client_search_falls_back_to_browser_on_zero_http_hits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def empty_http_fetch(url: str, **_kwargs: Any) -> ControlledFetchResponse:
        if "api.github.com" in url or "wikipedia.org" in url:
            body = b"{}"
            ctype = "application/json"
        elif "export.arxiv.org" in url:
            body = b"<feed xmlns='http://www.w3.org/2005/Atom'></feed>"
            ctype = "application/atom+xml"
        else:
            body = b"<html><body><div class='empty'></div></body></html>"
            ctype = "text/html"
        return ControlledFetchResponse(
            body=body,
            final_url=url,
            status=200,
            headers={"content-type": ctype},
            fetched_at="2026-12-02T00:00:00+00:00",
        )

    browser_queries: list[str] = []

    def fake_browser_search(query: str, *, limit: int = 5, **_kwargs: Any) -> list[dict[str, Any]]:
        browser_queries.append(query)
        return [
            {
                "title": "Emu3 Official Project Page",
                "url": "https://emu.baai.ac.cn/about",
                "source": "emu.baai.ac.cn",
                "snippet": "Next-token prediction across modalities.",
                "rank": 1,
                "via": "headless_chrome",
            },
            {
                "title": "Emu3 Paper on arXiv",
                "url": "https://arxiv.org/abs/2409.18869",
                "source": "arxiv.org",
                "snippet": "Multimodal next-token prediction.",
                "rank": 2,
                "via": "headless_chrome",
            },
        ][:limit]

    monkeypatch.setattr("app.resources.web_research.fetch_url", empty_http_fetch)
    monkeypatch.setattr("app.resources.web_research.search_web_via_browser", fake_browser_search)

    results = WebSearchClient(network_enabled=True).search("Emu3 next-token prediction", limit=2)
    assert browser_queries == ["Emu3 next-token prediction"]
    assert len(results) == 2
    assert results[0]["url"] == "https://emu.baai.ac.cn/about"
    assert results[0]["via"] == "headless_chrome"
    assert results[1]["url"] == "https://arxiv.org/abs/2409.18869"
