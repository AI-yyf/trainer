"""The sidecar on its own: a study folder, a browser, and no editor.

``python -m app.standalone`` opens one folder the way an editor would — the
same data directory, the same workspace identity — so the coach, the library
and the learner state are the same ones an editor shows later.
"""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import plistlib
import re
import socket
import subprocess
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType

import pytest
from fastapi.testclient import TestClient
from provider_fixtures import verified_capability_result

from app.core.config import Settings
from app.core.models import ProviderTestResponse
from app.features.library.resources.ingest import ExtractedContent
from app.llm.provider_service import ProviderService
from app.main import create_app
from app.standalone import (
    DEFAULT_PORT,
    MANAGED_PORT_END,
    MANAGED_PORT_START,
    PAIR_CODE_TTL_SECONDS,
    PERSONAL_WORKSPACE_ID,
    StandaloneOptions,
    format_banner,
    parse_args,
    port_is_free,
    prepare_standalone,
    reconnect_personal_provider,
    resolve_port,
    standalone_base_url,
    standalone_data_dir,
    standalone_network_fetch_enabled,
    validate_host,
)

WORKSPACE_NAME = "线性代数"


def _options(root: Path, **overrides) -> StandaloneOptions:
    fields = {
        "root": root,
        "name": WORKSPACE_NAME,
        "port": 8765,
        "host": "127.0.0.1",
        "provider_base_url": "",
        "provider_model": "",
        "provider_protocol": "",
        "api_key": "",
        "provider_extra_headers": {},
        "extension_dir": None,
    }
    fields.update(overrides)
    return StandaloneOptions(**fields)


def _token(app) -> str:
    return str(app.state.standalone["token"])


def _pair(client, code: str) -> dict[str, str]:
    paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": code})
    assert paired.status_code == 200, paired.text
    return {"Authorization": f"Bearer {paired.json()['credential']}"}


def test_the_study_folder_is_the_workspace_and_its_data_lives_in_the_folder(tmp_path: Path) -> None:
    root = tmp_path / "线性代数"
    app = prepare_standalone(_options(root), instance_token="standalone-test-token")

    # Where an editor would put it: opening the folder later finds it.
    assert standalone_data_dir(root) == root / ".trainer" / "runtime"
    assert (standalone_data_dir(root) / "trainer.sqlite3").is_file()
    assert app.state.standalone["workspace_id"] == str(root.resolve())
    assert app.state.standalone["session_id"]

    with TestClient(app) as client:
        headers = {"x-trainer-token": _token(app)}
        # Core routes answer only to the per-instance token, as under the editor.
        assert client.get("/v1/coach/sessions", params={"workspace_id": str(root)}).status_code == 401
        listed = client.get("/v1/coach/sessions", params={"workspace_id": str(root)}, headers=headers)
        assert listed.status_code == 200, listed.text
        assert [item["workspace_id"] for item in listed.json()["sessions"]] == [str(root.resolve())]
        assert listed.json()["sessions"][0]["workspace_name"] == WORKSPACE_NAME


def test_the_browser_pairs_with_the_printed_code_and_reads_the_study(tmp_path: Path) -> None:
    root = tmp_path / "papers"
    app = prepare_standalone(_options(root), instance_token="standalone-test-token")
    code = app.state.standalone["pair_code"]
    assert len(code) == 6 and code.isdigit()

    from fastapi.testclient import TestClient

    with TestClient(app) as client:
        # The probe the browser extension makes needs no token: any answer
        # says Trainer is here.
        assert client.get("/v1/coach/health").status_code == 401
        auth = _pair(client, code)
        # One code, one redemption.
        assert client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": code}).status_code != 200

        bootstrapped = client.get("/v1/coach/snapshot?view=bootstrap", headers=auth)
        assert bootstrapped.status_code == 200, bootstrapped.text
        assert bootstrapped.json()["memory"]["workspace"]["workspace_id"] == str(root.resolve())
        status = client.get("/v1/browser-bridge/status", headers=auth)
        assert status.status_code == 200, status.text
        assert status.json()["workspace_name"] == WORKSPACE_NAME


def test_with_a_model_the_browser_can_be_coached_with_no_editor(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "language"

    async def _reply(*_args: object, **_kwargs: object) -> str:
        return "教练回复：从这篇文章的第一段开始。"

    monkeypatch.setattr(ProviderService, "coaching_reply", _reply)
    # The launcher tests the connection once at startup, as the editor does.
    monkeypatch.setattr(
        ProviderService, "test", lambda *_args, **_kwargs: verified_capability_result(tools=False)
    )
    app = prepare_standalone(
        _options(
            root,
            provider_base_url="http://127.0.0.1:9/v1",
            provider_model="study-model",
            api_key="sk-standalone",
        ),
        instance_token="standalone-test-token",
    )
    assert app.state.standalone["provider_state"] == "ok"
    with TestClient(app) as client:
        auth = _pair(client, app.state.standalone["pair_code"])
        # The model says it is ready for this browser, with no key on show.
        provider = client.get("/v1/coach/snapshot?view=bootstrap", headers=auth).json()["workspace_provider"]
        assert provider["configured"] is True
        assert provider["model"] == "study-model"
        # The key itself is never on show; only the fact that there is one.
        assert "sk-standalone" not in json.dumps(provider)
        assert "api_key" not in provider

        said = client.post(
            "/v1/coach/messages",
            json={"message": "这篇论文的主张是什么？", "response_language": "zh-CN"},
            headers=auth,
        )
        assert said.status_code == 200, said.text
        assert said.json()["reply"]["content"] == "教练回复：从这篇文章的第一段开始。"


def test_without_a_whole_model_connection_the_sidecar_runs_and_says_so(tmp_path: Path) -> None:
    root = tmp_path / "reading"
    # A key with no endpoint is not a connection.
    app = prepare_standalone(_options(root, api_key="sk-half-configured"), instance_token="t")
    assert app.state.standalone["provider_state"] == "unconfigured"
    banner = format_banner(app.state.standalone, "127.0.0.1", 8765)
    assert "not configured" in banner
    assert "TRAINER_PROVIDER_API_KEY" in banner
    assert f"pairing code {app.state.standalone['pair_code']}" in banner
    assert "opening this folder in VS Code shows the same conversations" in banner


def test_opening_the_same_folder_later_shows_the_same_study(tmp_path: Path) -> None:
    root = tmp_path / "proofs"
    app = prepare_standalone(_options(root), instance_token="standalone-test-token")
    from fastapi.testclient import TestClient

    # Close the first sidecar's connection before the editor's opens the same file.
    app.state.runtime.repository.close()

    # An editor arriving afterwards starts its own sidecar on the same data.
    editor_app = create_app(Settings(data_dir=standalone_data_dir(root)))
    with TestClient(editor_app) as editor:
        listed = editor.get(
            "/v1/coach/sessions",
            params={"workspace_id": str(root)},
            headers={"x-trainer-token": os.environ["TRAINER_SIDECAR_TOKEN"]},
        )
        assert listed.status_code == 200, listed.text
        assert [item["session_id"] for item in listed.json()["sessions"]] == [app.state.standalone["session_id"]]

    # And the standalone sidecar itself resumes rather than starting over.
    again = prepare_standalone(_options(root), instance_token="standalone-test-token-2")
    assert again.state.standalone["session_id"] == app.state.standalone["session_id"]


def test_the_unpacked_extension_can_be_seeded_to_pair_without_a_code(tmp_path: Path) -> None:
    root = tmp_path / "seeded"
    extension_dir = tmp_path / "browser-extension"
    app = prepare_standalone(
        _options(root, extension_dir=extension_dir, port=8765), instance_token="t"
    )
    seed = json.loads((extension_dir / "bootstrap-pair.json").read_text(encoding="utf-8"))
    assert seed["code"] == app.state.standalone["pair_code"]
    assert seed["baseUrl"] == "http://127.0.0.1:8765"
    assert seed["workspaceId"] == str(root.resolve())
    assert seed["workspaceName"] == WORKSPACE_NAME
    # The extension compares this with Date.now(): it is milliseconds, and it
    # lies in the future. (In seconds every seed read as already expired.)
    assert seed["expiresAt"] > time.time() * 1000
    assert seed["expiresAt"] < (time.time() + PAIR_CODE_TTL_SECONDS + 5) * 1000
    # The seed is a handshake secret: only its owner may read it on POSIX;
    # Windows does not implement POSIX 0o600 mode bits (reports 0o666).
    seed_file = extension_dir / "bootstrap-pair.json"
    assert seed_file.is_file()
    if os.name == "nt":
        assert os.access(seed_file, os.R_OK | os.W_OK)
    else:
        assert (seed_file.stat().st_mode & 0o777) == 0o600


def test_personal_browser_uses_its_private_connection_and_its_own_library(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    for name in ("API_KEY", "BASE_URL", "PROTOCOL", "MODEL"):
        monkeypatch.delenv(f"TRAINER_PROVIDER_{name}", raising=False)
    personal = tmp_path / ".trainer" / "browser"
    personal.mkdir(parents=True)
    config = personal / "provider.json"
    key = "private-browser-test-key"
    config.write_text(json.dumps({
        "apiKey": key, "baseUrl": "http://127.0.0.1/v1", "model": "personal", "ignoreSystemProxy": True,
    }))
    config.chmod(0o600)
    options = parse_args([])
    assert options.api_key == key
    assert options.extension_dir is not None
    options.extension_dir.mkdir()
    editor_seed = options.extension_dir / "bootstrap-pair.json"
    editor_seed.write_text("editor seed")
    monkeypatch.setattr(ProviderService, "test", lambda *_args, **_kwargs: verified_capability_result(tools=False))
    app = prepare_standalone(options)
    assert app.state.runtime.resolve_workspace_path(PERSONAL_WORKSPACE_ID) is None
    assert app.state.runtime.resolve_library_carrier_root(PERSONAL_WORKSPACE_ID) == personal / "study"
    provider = app.state.runtime.workspace_provider_service(PERSONAL_WORKSPACE_ID)
    assert provider is not None and provider._config.ignore_system_proxy
    assert editor_seed.read_text() == "editor seed"
    descriptor = options.extension_dir / "browser-home.json"
    seed = json.loads(descriptor.read_text())
    assert key not in descriptor.read_text()
    assert seed["workspaceId"] == PERSONAL_WORKSPACE_ID
    with TestClient(app) as client:
        bootstrap = client.get("/v1/coach/snapshot?view=bootstrap", headers=_pair(client, seed["code"]))
        assert bootstrap.status_code == 200
        assert bootstrap.json()["workspace_provider"]["model"] == "personal"
        assert key not in bootstrap.text
    assert not parse_args(["--root", str(tmp_path / "project")]).api_key
    if os.name != "nt":
        assert descriptor.stat().st_mode & 0o777 == 0o600
        config.chmod(0o644)
        with pytest.raises(SystemExit):
            parse_args([])


def test_personal_model_recovers_when_login_precedes_the_network(tmp_path: Path, monkeypatch) -> None:
    options = _options(
        tmp_path / "study", personal=True, api_key="private-test-key",
        provider_base_url="http://localhost/v1", provider_model="personal-model",
    )
    results = iter([
        ProviderTestResponse(ok=False, error_category="network", detail="Connection refused"),
        verified_capability_result(tools=False),
    ])
    monkeypatch.setattr(ProviderService, "test", lambda *_args, **_kwargs: next(results))
    app = prepare_standalone(options)
    assert app.state.standalone["provider_state"] == "failed"
    assert app.state.runtime.workspace_provider_service(PERSONAL_WORKSPACE_ID) is not None

    async def skip_delay(_delay: float) -> None:
        pass

    monkeypatch.setattr(asyncio, "sleep", skip_delay)
    asyncio.run(reconnect_personal_provider(app, options, _token(app)))
    assert app.state.standalone["provider_state"] == "ok"


def test_arguments_come_from_the_command_line_or_the_environment(monkeypatch) -> None:
    monkeypatch.setenv("TRAINER_PROVIDER_API_KEY", " sk-from-env ")
    monkeypatch.setenv("TRAINER_PROVIDER_MODEL", "env-model")
    monkeypatch.delenv("TRAINER_PROVIDER_BASE_URL", raising=False)
    home = Path.home()

    from_flags = parse_args(["--root", "~/Trainer/日语", "--provider-base-url", "http://x/v1"])
    assert from_flags.root == (home / "Trainer" / "日语").resolve()
    assert from_flags.name == "日语"
    assert from_flags.provider_model == "env-model"
    assert from_flags.provider_base_url == "http://x/v1"
    assert from_flags.api_key == "sk-from-env"
    assert from_flags.port == 8765

    named = parse_args(["--root", str(home / "Trainer"), "--name", "Attention Papers", "--port", "9000"])
    assert named.name == "Attention Papers"
    assert named.port == 9000

    assert parse_args([]).personal
    assert parse_args([]).root == home / ".trainer" / "browser" / "study"


@pytest.fixture(autouse=True)
def _restore_instance_token(monkeypatch) -> Iterator[None]:
    """The launcher keeps its token in the process environment; a test must not leak it."""
    previous = os.environ.get("TRAINER_SIDECAR_TOKEN")
    yield
    if previous is None:
        os.environ.pop("TRAINER_SIDECAR_TOKEN", None)
    else:
        os.environ["TRAINER_SIDECAR_TOKEN"] = previous


def test_the_token_stays_in_the_process_environment(tmp_path: Path) -> None:
    # The browser lane's proxy reads it there on every forwarded request.
    app = prepare_standalone(_options(tmp_path / "env"), instance_token="standalone-token")
    assert os.environ["TRAINER_SIDECAR_TOKEN"] == "standalone-token"
    assert app.state.instance_token == "standalone-token"


def test_without_a_given_token_one_is_minted_per_launch(tmp_path: Path) -> None:
    first = prepare_standalone(_options(tmp_path / "a"))
    second = prepare_standalone(_options(tmp_path / "b"))
    assert first.state.standalone["token"] and second.state.standalone["token"]
    assert first.state.standalone["token"] != second.state.standalone["token"]


def test_a_model_that_does_not_answer_is_reported_as_failed(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "broken-model"

    def _refused(*_args: object, **_kwargs: object):
        return verified_capability_result(tools=False).model_copy(
            update={"ok": False, "detail": "401 from the provider: the key was rejected"}
        )

    monkeypatch.setattr(ProviderService, "test", _refused)
    app = prepare_standalone(
        _options(
            root,
            provider_base_url="http://127.0.0.1:9/v1",
            provider_model="study-model",
            api_key="sk-wrong",
        ),
        instance_token="t",
    )
    assert app.state.standalone["provider_state"] == "failed"
    banner = format_banner(app.state.standalone, "127.0.0.1", 8765)
    assert "model     connection failed" in banner
    assert "restart" in banner
    # The sidecar is still up for the browser; the coach just is not ready.
    assert f"pairing code {app.state.standalone['pair_code']}" in banner


def test_a_busy_port_moves_to_one_the_browser_extension_probes() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen(1)
        busy = holder.getsockname()[1]
        port, displaced = resolve_port("127.0.0.1", busy)
        # The preferred port had to be given up for one the browser also probes.
        assert displaced == busy
        assert MANAGED_PORT_START <= port <= MANAGED_PORT_END
        assert port_is_free("127.0.0.1", port)
        banner = format_banner({"workspace_name": "s", "data_dir": "d"}, "127.0.0.1", port, displaced)
        assert f"http://127.0.0.1:{port}  ({busy} was in use" in banner
        busy = holder.getsockname()[1]
    # Once nothing listens there any more, the port is the preferred one again.
    assert resolve_port("127.0.0.1", busy) == (busy, None)


def test_the_probed_range_is_the_one_the_browser_extension_scans() -> None:
    constants = (
        Path(__file__).resolve().parents[2] / "browser-extension" / "src" / "shared" / "constants.ts"
    ).read_text(encoding="utf-8")
    start_match = re.search(r"managedPortStart:\s*(\d+)", constants)
    end_match = re.search(r"managedPortEnd:\s*(\d+)", constants)
    default_match = re.search(r"""defaultBaseUrl:\s*["']http://127\.0\.0\.1:(\d+)["']""", constants)
    assert start_match and end_match and default_match, "constants.ts no longer states the probed ports"
    start, end, default = int(start_match.group(1)), int(end_match.group(1)), int(default_match.group(1))
    assert (start, end, default) == (MANAGED_PORT_START, MANAGED_PORT_END, DEFAULT_PORT)


def test_extra_headers_reach_the_model_requests_as_declared(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "host-routed-gateway"
    # The launcher tests the connection at startup, as the editor does.
    monkeypatch.setattr(
        ProviderService, "test", lambda *_args, **_kwargs: verified_capability_result(tools=False)
    )
    app = prepare_standalone(
        _options(
            root,
            provider_base_url="http://10.0.0.9/v1",
            provider_model="study-model",
            api_key="sk-standalone",
            provider_extra_headers={"Host": "gateway.example"},
        ),
        instance_token="t",
    )
    service = app.state.runtime.workspace_provider_service(app.state.standalone["workspace_id"])
    assert service is not None
    # And nothing else rides along with them.
    assert service._config.request_defaults == {"extra_headers": {"Host": "gateway.example"}}


def test_extra_headers_come_from_the_flag_or_the_environment_and_must_be_an_object(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("TRAINER_PROVIDER_EXTRA_HEADERS", '{"X-Tenant": "study"}')
    from_env = parse_args(["--root", str(tmp_path / "a")])
    assert from_env.provider_extra_headers == {"X-Tenant": "study"}
    from_flag = parse_args(["--root", str(tmp_path / "b"), "--provider-extra-headers", '{"Host": "h"}'])
    assert from_flag.provider_extra_headers == {"Host": "h"}
    monkeypatch.delenv("TRAINER_PROVIDER_EXTRA_HEADERS")
    assert parse_args(["--root", str(tmp_path / "c")]).provider_extra_headers == {}
    for bad in ["not json", "[1, 2]", '{"X": 1}']:
        with pytest.raises(SystemExit):
            parse_args(["--root", str(tmp_path / "d"), "--provider-extra-headers", bad])


@pytest.mark.parametrize("host", ["127.0.0.1", "127.0.0.2", "::1", "localhost", "[::1]", "LOCALHOST"])
def test_loopback_addresses_are_the_default_and_need_no_flag(host: str) -> None:
    assert validate_host(host, allow_non_loopback=False) == host.strip("[]").lower()


@pytest.mark.parametrize("host", ["0.0.0.0", "192.168.1.5", "example.com", "::", "10.0.0.1:8765"])
def test_another_interface_is_refused_unless_asked_for_in_as_many_words(host: str, capsys) -> None:
    # The pairing code is six digits: on another interface the whole network
    # is offered the study.
    with pytest.raises(SystemExit) as refused:
        validate_host(host, allow_non_loopback=False)
    assert "--allow-non-loopback" in str(refused.value)
    assert capsys.readouterr().err == ""
    assert validate_host(host, allow_non_loopback=True) == host.strip("[]").lower()
    assert "reachable from that network" in capsys.readouterr().err


def test_the_flag_is_what_lets_a_non_loopback_host_through(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        parse_args(["--root", str(tmp_path / "lan"), "--host", "0.0.0.0"])
    allowed = parse_args(["--root", str(tmp_path / "lan"), "--host", "0.0.0.0", "--allow-non-loopback"])
    assert allowed.host == "0.0.0.0" and allowed.allow_non_loopback is True
    app = prepare_standalone(_options(tmp_path / "lan", host="0.0.0.0", allow_non_loopback=True), instance_token="t")
    assert "WARNING   reachable from other machines" in format_banner(app.state.standalone, "0.0.0.0", 8765)
    # And never on the default, loopback run.
    quiet = prepare_standalone(_options(tmp_path / "quiet"), instance_token="t")
    assert "reachable from other machines" not in format_banner(quiet.state.standalone, "127.0.0.1", 8765)



def test_the_ipv6_loopback_is_probed_on_its_own_address_family() -> None:
    """`--host ::1` is an allowed loopback choice; its port probe must not
    assume an IPv4 address, which cannot even name it."""
    try:
        holder = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
        holder.bind(("::1", 0))
        holder.listen(1)
    except OSError:
        pytest.skip("no IPv6 loopback on this machine")
    with holder:
        busy = holder.getsockname()[1]
        assert port_is_free("::1", busy) is False
    assert port_is_free("::1", busy) is True
    assert port_is_free("no-such-host.invalid", busy) is False


def test_a_port_outside_range_is_refused_before_anything_listens() -> None:
    # 0 would bind an ephemeral port while the banner still says ":0".
    for port in (0, -1, 70000):
        with pytest.raises(SystemExit):
            parse_args(["--root", "study", "--port", str(port)])
    assert parse_args(["--root", "study", "--port", "34891"]).port == 34891


def test_a_malformed_loopback_is_refused_as_not_loopback() -> None:
    # `127.0.0.999` is not an address: it must not pass as "starts with 127.".
    with pytest.raises(SystemExit, match="not a loopback address"):
        validate_host("127.0.0.999", allow_non_loopback=False)
    for host in ("127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost"):
        assert validate_host(host, allow_non_loopback=False) == host.strip("[]")


def test_an_ipv6_host_is_bracketed_where_the_extension_reads_a_url() -> None:
    assert standalone_base_url("::1", 8765) == "http://[::1]:8765"
    assert standalone_base_url("127.0.0.1", 8765) == "http://127.0.0.1:8765"
    banner = format_banner({"workspace_name": "s", "data_dir": "d"}, "::1", 8765)
    assert "http://[::1]:8765" in banner


# ---------------------------------------------------------------------------
# The browser lane has to do the fetching: the extension forwards only a URL.
# ---------------------------------------------------------------------------

CAPTURED_URL = "https://docs.example.com/rotation"


def _scripted_page_fetch(monkeypatch) -> None:
    """Answer the sidecar's own fetch from a script, as the browser lane does it."""

    def fake_extract(value: str, *, network_enabled: bool = False) -> ExtractedContent:
        return ExtractedContent(
            title="Rotation notes",
            text="The rotation guard runs before the retry queue drains.",
            author=None,
            date=None,
            url=value,
        )

    monkeypatch.setattr("app.features.library.resources.capture_network.extract_from_url", fake_extract)


def test_the_browser_lane_downloads_the_source_it_is_handed(tmp_path: Path, monkeypatch) -> None:
    """Adding a page from the browser side panel must land in the library.

    The extension is a pure data channel: it sends the URL, title and selection
    and the sidecar performs every fetch. With the sidecar's server default
    (fetching off) this lane could never add anything, and the learner was told
    only that Trainer "has network fetching disabled".
    """
    monkeypatch.delenv("TRAINER_ENABLE_NETWORK_FETCH", raising=False)
    _scripted_page_fetch(monkeypatch)
    app = prepare_standalone(_options(tmp_path / "captured"), instance_token="t")
    assert app.state.runtime.resource_service.enable_network_fetch is True

    with TestClient(app) as client:
        auth = _pair(client, app.state.standalone["pair_code"])
        captured = client.post(
            "/v1/library/resources/action",
            json={"op": "capture", "url": CAPTURED_URL, "kind": "web", "title": "Rotation notes"},
            headers=auth,
        )

    assert captured.status_code == 200, captured.text
    body = captured.json()
    assert body["deduped"] is False
    resource_id = body.get("resource_id") or body["id"]
    stored = app.state.runtime.repository.get_resource(app.state.standalone["workspace_id"], resource_id)
    assert stored is not None
    # A real page, not the placeholder a refused fetch would have stored.
    assert "network_disabled" not in (stored.quality_flags or [])


def test_an_explicit_opt_out_still_refuses_to_download(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("TRAINER_ENABLE_NETWORK_FETCH", "0")

    def must_not_fetch(value: str, *, network_enabled: bool = False) -> ExtractedContent:
        raise AssertionError(f"a lane with fetching off must not reach the network: {value}")

    monkeypatch.setattr("app.features.library.resources.capture_network.extract_from_url", must_not_fetch)
    app = prepare_standalone(_options(tmp_path / "offline"), instance_token="t")
    assert app.state.runtime.resource_service.enable_network_fetch is False

    with TestClient(app) as client:
        auth = _pair(client, app.state.standalone["pair_code"])
        refused = client.post(
            "/v1/library/resources/action",
            json={"op": "capture", "url": CAPTURED_URL, "kind": "web"},
            headers=auth,
        )

    assert refused.status_code == 409, refused.text
    # Exactly the code the browser extension turns into its own message.
    assert refused.json()["detail"]["code"] == "network_disabled"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, True),
        ("", True),
        ("1", True),
        ("true", True),
        ("YES", True),
        (" on ", True),
        ("0", False),
        ("false", False),
        ("No", False),
        ("OFF", False),
        # Anything unrecognized keeps the lane's own default, which is on.
        ("maybe", True),
    ],
)
def test_the_lane_fetches_unless_the_environment_says_not_to(monkeypatch, value, expected) -> None:
    if value is None:
        monkeypatch.delenv("TRAINER_ENABLE_NETWORK_FETCH", raising=False)
    else:
        monkeypatch.setenv("TRAINER_ENABLE_NETWORK_FETCH", value)
    assert standalone_network_fetch_enabled() is expected


def _installer_module() -> ModuleType:
    script = Path(__file__).resolve().parents[2] / "scripts" / "install-personal-browser.py"
    spec = importlib.util.spec_from_file_location("install_personal_browser", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _no_process(*args: object, **kwargs: object) -> object:
    """Nothing in the installer may start a process except through the stubbed subprocess."""
    raise AssertionError("the installer started a process outside the stubbed subprocess")


@pytest.fixture(autouse=True)
def _the_real_installation_is_never_touched() -> Iterator[None]:
    """A test that reaches the developer's own home is a bug, not a failure to debug.

    The installer is exercised with a redirected home, but a regression that makes it
    ask for the real one installs for real instead of failing, so the two files only
    the installer writes are fingerprinted around every test in this file.
    """
    watched = [
        Path.home() / "Library" / "LaunchAgents" / "local.trainer.browser.plist",
        Path.home() / ".trainer" / "browser" / "runtime" / "trainer-sidecar",
    ]
    before = [(path.stat().st_mtime_ns, path.stat().st_size) if path.exists() else None for path in watched]
    yield
    after = [(path.stat().st_mtime_ns, path.stat().st_size) if path.exists() else None for path in watched]
    assert before == after, f"a test wrote to the real personal service installation: {watched}"


def test_the_personal_service_is_installed_with_fetching_on() -> None:
    """The whole job is spelled out, so nothing launchd loads can drift unnoticed.

    It must not inherit a default that makes every capture fail, must run the sidecar
    this build synced, and must carry the label its own file name says.
    """
    module = _installer_module()
    runtime = Path("/tmp/trainer-browser-runtime")
    logs = runtime.parent / "logs"
    assert module.personal_launch_agent_job(runtime) == {
        "Label": "local.trainer.browser", "ProgramArguments": [str(runtime / "trainer-sidecar"), "--standalone", "--port", "34880"],
        "EnvironmentVariables": {"TRAINER_ENABLE_NETWORK_FETCH": "1"}, "RunAtLoad": True, "KeepAlive": True,
        "StandardOutPath": str(logs / "sidecar.out.log"), "StandardErrorPath": str(logs / "sidecar.err.log"),
        "ThrottleInterval": 10, "Umask": 0o077,
    }


class _LaunchctlResult:
    def __init__(self, returncode: int, stderr: str = "") -> None:
        self.returncode = returncode
        self.stderr = stderr


class _RecordedLaunchctl:
    """Stands in for both ``subprocess`` and ``time`` inside the installer.

    It keeps launchd's own state: a successful ``bootout`` unregisters the job and
    a successful ``bootstrap`` registers it, so a ``print`` after a failure answers
    what launchd would answer. Every ``bootstrap`` records the plist as it was on
    disk at that moment. The tests assert the verb sequence and those recorded
    bytes; a call the test supplied no code for raises only to make it loud.
    """

    def __init__(
        self,
        *,
        loaded: bool,
        bootstrap_codes: list[int],
        bootout_code: int = 0,
        stderr: str = "Bootstrap failed: 5: Input/output error",
        loaded_after_failed_bootout: bool | None = None,
        loaded_after_failed_bootstrap: bool | None = None,
        real_rsync: bool = False,
        rsync_code: int = 0,
    ) -> None:
        self.calls: list[list[str]] = []
        self.bootstrapped: list[bytes | None] = []
        self.slept: list[float] = []
        self.registered = loaded
        self._bootstrap_codes = list(bootstrap_codes)
        self._bootout_code = bootout_code
        self._stderr = stderr
        self._loaded_after_failed_bootout = loaded_after_failed_bootout
        self._loaded_after_failed_bootstrap = loaded_after_failed_bootstrap
        self._real_rsync = real_rsync
        self._rsync_code = rsync_code

    def run(self, argv: list[str], **kwargs: object) -> object:
        call = [str(part) for part in argv]
        self.calls.append(call)
        if call[0].endswith("rsync"):
            if self._rsync_code:
                raise subprocess.CalledProcessError(self._rsync_code, argv)
            if self._real_rsync:
                return subprocess.run(argv, check=bool(kwargs.get("check")))
            return _LaunchctlResult(0)
        verb = call[1]
        if verb == "print":
            return _LaunchctlResult(0 if self.registered else 1)
        if verb == "bootout":
            if self._bootout_code != 0:
                if self._loaded_after_failed_bootout is not None:
                    self.registered = self._loaded_after_failed_bootout
            else:
                self.registered = False
            return _LaunchctlResult(self._bootout_code, stderr=self._stderr)
        if verb == "bootstrap":
            plist = Path(call[3])
            self.bootstrapped.append(plist.read_bytes() if plist.is_file() else None)
            if not self._bootstrap_codes:
                raise AssertionError(f"launchctl bootstrap was not expected: {call}")
            code = self._bootstrap_codes.pop(0)
            if code == 0:
                self.registered = True
            elif self._loaded_after_failed_bootstrap is not None:
                self.registered = self._loaded_after_failed_bootstrap
            return _LaunchctlResult(code, stderr=self._stderr)
        raise AssertionError(f"unexpected launchctl verb: {verb}")

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)

    def verbs(self) -> list[str]:
        """The launchctl verbs this run used, in order."""
        return [call[1] for call in self.calls if call[0] == "/bin/launchctl"]


def _register(
    monkeypatch: pytest.MonkeyPatch,
    launchctl: _RecordedLaunchctl,
    *,
    plist: Path,
    previous: bytes | None = None,
) -> None:
    module = _installer_module()
    monkeypatch.setattr(module, "subprocess", launchctl)
    monkeypatch.setattr(module, "time", launchctl)
    module.register_personal_service(
        "/bin/launchctl", "gui/501", "local.trainer.browser", plist, previous=previous
    )


def _previous_job(tmp_path: Path, *, label: str = "local.trainer.browser", program: Path | None = None) -> bytes:
    """A plist that could really have been on disk before this run."""
    program = program if program is not None else tmp_path / "trainer-sidecar"
    return plistlib.dumps(
        {
            "Label": label,
            "ProgramArguments": [str(program), "--standalone", "--port", "34880"],
            "RunAtLoad": True,
            "KeepAlive": True,
        }
    )


def _executable(path: Path) -> Path:
    """A program launchd could really exec."""
    path.write_bytes(b"binary")
    path.chmod(0o755)
    return path


def _unexecutable(tmp_path: Path) -> Path:
    """A program file that exists but cannot be run."""
    program = tmp_path / "not-executable"
    program.write_bytes(b"binary")
    program.chmod(0o644)
    return program


def _relative_program(tmp_path: Path) -> bytes:
    """A previous job whose program only resolves from this directory."""
    _executable(tmp_path / "trainer-sidecar")
    return _previous_job(tmp_path, program=Path("trainer-sidecar"))


def _previous_job_with_both_program_keys(tmp_path: Path) -> bytes:
    """A plist carrying both keys: launchd runs ProgramArguments, not the deprecated Program."""
    job = plistlib.loads(_previous_job(tmp_path))
    job["Program"] = str(_executable(tmp_path / "decoy"))
    return plistlib.dumps(job)


def _previous_job_whose_program_is_not_a_path(tmp_path: Path) -> bytes:
    """A plist whose first argument is not a path at all, so no path check can describe it."""
    job = plistlib.loads(_previous_job(tmp_path))
    job["ProgramArguments"] = [{"not": "a path"}]
    return plistlib.dumps(job)


def _previous_job_whose_program_is_blank(tmp_path: Path) -> bytes:
    """A plist whose first argument is an empty string, which names nothing."""
    job = plistlib.loads(_previous_job(tmp_path))
    job["ProgramArguments"] = [""]
    return plistlib.dumps(job)


def _previous_job_without_any_program(tmp_path: Path) -> bytes:
    """A plist that names no program at all, in either key."""
    job = plistlib.loads(_previous_job(tmp_path))
    del job["ProgramArguments"]
    return plistlib.dumps(job)


def _previous_job_whose_arguments_are_not_a_list(tmp_path: Path) -> bytes:
    """A plist whose ProgramArguments is a string, which launchd would not read as arguments."""
    job = plistlib.loads(_previous_job(tmp_path))
    job["ProgramArguments"] = "--standalone"
    return plistlib.dumps(job)


def _expected_job(home: Path) -> dict[str, object]:
    """The job this build installs, written out rather than produced by the code under test."""
    runtime = home / ".trainer" / "browser" / "runtime"
    logs = runtime.parent / "logs"
    return {
        "Label": "local.trainer.browser", "ProgramArguments": [str(runtime / "trainer-sidecar"), "--standalone", "--port", "34880"],
        "EnvironmentVariables": {"TRAINER_ENABLE_NETWORK_FETCH": "1"}, "RunAtLoad": True, "KeepAlive": True,
        "StandardOutPath": str(logs / "sidecar.out.log"), "StandardErrorPath": str(logs / "sidecar.err.log"),
        "ThrottleInterval": 10, "Umask": 0o077,
    }


def test_the_personal_service_is_registered_from_disk_not_from_launchd_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """kickstart restarts the definition launchd already loaded and reads no file."""
    plist = tmp_path / "from-disk.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    _register(monkeypatch, launchctl, plist=plist)

    # The stub refuses any verb it was given no code for, so this sequence is the
    # whole story: nothing in it can be a kickstart.
    assert launchctl.verbs() == ["print", "bootout", "bootstrap"]
    # The job that gets registered is the file this run wrote, not some other one.
    assert launchctl.calls[-1] == ["/bin/launchctl", "bootstrap", "gui/501", str(plist)]
    assert launchctl.bootstrapped == [b"new-definition"]


def test_the_personal_service_waits_for_launchd_to_release_the_label(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[5, 5, 0])
    _register(monkeypatch, launchctl, plist=plist)

    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "bootstrap", "bootstrap"]
    assert launchctl.slept == [1, 1]
    assert launchctl.bootstrapped == [b"new-definition"] * 3


def test_an_error_that_is_not_a_held_label_is_not_retried(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Only the codes that mean the label is still held (5, 17) are worth waiting for."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3])
    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist)

    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "print"]
    assert launchctl.slept == []
    assert "launchctl bootstrap failed (3)" in str(failure.value)
    # With no plist to put back, the failure has to say the service is down.
    assert "local.trainer.browser is not registered" in str(failure.value)
    assert plist.read_bytes() == b"new-definition"


def test_a_first_install_does_not_boot_out_a_job_that_was_never_loaded(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=False, bootstrap_codes=[0])
    _register(monkeypatch, launchctl, plist=plist)

    assert launchctl.verbs() == ["print", "bootstrap"]
    # Nothing was booted out, and what got registered is the file this run wrote.
    assert launchctl.bootstrapped == [b"new-definition"]
    assert launchctl.calls[-1] == ["/bin/launchctl", "bootstrap", "gui/501", str(plist)]


def test_a_service_that_never_registers_reports_launchd_s_own_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[5] * 6)
    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist)

    assert "Bootstrap failed" in str(failure.value)
    assert len(launchctl.slept) == 5


def test_a_silent_launchd_still_names_the_verb_and_the_code(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """An empty stderr must not become an empty failure message."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3], stderr="")
    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist)

    assert str(failure.value).startswith("launchctl bootstrap failed (3)")


def test_a_failed_install_puts_the_previous_job_back_and_registers_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Booting the job out is what makes re-registering possible, so a failure must not keep it out."""
    plist = tmp_path / "local.trainer.browser.plist"
    # The file on disk is what this run just wrote; the definition to fall back
    # to is the one that was there before it.
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[5] * 6 + [0])

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    assert plist.read_bytes() == previous
    # Six attempts at the definition this run wrote, then one at the old one — in
    # that order, each asked to register what was on disk at that moment.
    assert launchctl.bootstrapped == [b"new-definition"] * 6 + [previous]
    assert "the previous definition of local.trainer.browser is registered again" in str(failure.value)


def test_the_previous_job_is_registered_with_the_same_patience_as_the_new_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The label launchd just released can still be held when the restore asks for it."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3, 5, 0])

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "print", "bootstrap", "bootstrap"]
    assert launchctl.bootstrapped == [b"new-definition", previous, previous]
    assert launchctl.slept == [1]
    assert "registered again" in str(failure.value)


def test_a_refused_bootstrap_that_leaves_the_job_loaded_does_not_restore_over_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """launchd answers 17 while the label is still loaded, so the job never went away."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(
        loaded=True,
        bootstrap_codes=[17] * 6,
        stderr="Bootstrap failed: 17: File exists",
        loaded_after_failed_bootstrap=True,
    )

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    message = str(failure.value)
    assert plist.read_bytes() == previous
    # The label is waited out, the state is asked for rather than assumed, and nothing
    # is registered over a job that is still live.
    assert launchctl.verbs() == ["print", "bootout"] + ["bootstrap"] * 6 + ["print"]
    assert launchctl.slept == [1] * 5
    assert "launchd still runs the definition it already had" in message
    assert "the previous plist is back on disk" in message


def test_a_label_launchd_still_holds_is_waited_out_like_one_that_is_releasing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """17 clears the way 5 does: bootout can return before launchd has let the label go."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[17, 0])
    _register(monkeypatch, launchctl, plist=plist)

    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "bootstrap"]
    assert launchctl.slept == [1]
    assert launchctl.bootstrapped == [b"new-definition"] * 2


def test_a_restore_that_launchd_refuses_is_reported_as_a_service_that_is_down(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The code the user needs is the one from the restore, not from the first failure."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3] + [5] * 6, stderr="Bootstrap failed: 5")

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    message = str(failure.value)
    assert plist.read_bytes() == previous
    assert launchctl.bootstrapped == [b"new-definition"] + [previous] * 6
    assert "local.trainer.browser is not registered" in message
    assert message.endswith("launchd refused it (launchctl bootstrap failed (5): Bootstrap failed: 5)")


@pytest.mark.parametrize(
    ("previous_of", "reason"),
    [
        (lambda tmp_path: b"not a plist at all", "not a readable plist"),
        (lambda tmp_path: plistlib.dumps(["not", "a", "job"]), "not a job definition"),
        (lambda tmp_path: _previous_job(tmp_path, label="local.trainer.other"), "local.trainer.other"),
        (lambda tmp_path: _previous_job(tmp_path, program=tmp_path / "gone"), "is not on disk"),
        (lambda tmp_path: _previous_job_with_both_program_keys(tmp_path), "is not on disk"),
        (lambda tmp_path: _relative_program(tmp_path), "is not an absolute path"),
        (lambda tmp_path: _previous_job_whose_program_is_not_a_path(tmp_path), "is not a path"),
        (lambda tmp_path: _previous_job_whose_program_is_blank(tmp_path), "is not a path"),
        (lambda tmp_path: _previous_job_without_any_program(tmp_path), "is not a path"),
        (lambda tmp_path: _previous_job_whose_arguments_are_not_a_list(tmp_path), "is not a list"),
        pytest.param(
            lambda tmp_path: _previous_job(tmp_path, program=_unexecutable(tmp_path)),
            "is not executable",
            marks=pytest.mark.skipif(
                os.name == "nt",
                reason="Windows has no POSIX execute bit: os.access(X_OK) is true for any file",
            ),
        ),
    ],
)
def test_a_previous_plist_that_cannot_run_this_job_is_not_registered(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    previous_of: Callable[[Path], bytes],
    reason: str,
) -> None:
    """The file is the user's, so it goes back; launchd is not asked to run a job that cannot work."""
    # A relative program would resolve from here, which is not where launchd runs it.
    monkeypatch.chdir(tmp_path)
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    previous = previous_of(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3])

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    message = str(failure.value)
    assert plist.read_bytes() == previous
    # One bootstrap for the definition this run wrote, and none for the old one.
    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "print"]
    assert "local.trainer.browser is not registered" in message
    assert reason in message


def test_a_failed_install_with_no_previous_plist_says_the_service_is_down(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A first install, or a plist that was deleted, has nothing to put back."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3])

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=None)

    message = str(failure.value)
    assert "local.trainer.browser is not registered, and there was no plist on disk to put back" in message
    assert plist.read_bytes() == b"new-definition"
    # Nothing may be registered from a definition that was never on disk.
    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "print"]


def test_a_failed_install_that_booted_nothing_out_only_puts_the_file_back(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=False, bootstrap_codes=[3])

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    assert plist.read_bytes() == previous
    # Nothing was registered before this run, so nothing is registered now.
    assert launchctl.verbs() == ["print", "bootstrap", "print"]
    assert "local.trainer.browser is not registered" in str(failure.value)
    assert "was not registered before this run either" in str(failure.value)


def test_a_bootout_that_fails_is_reported_instead_of_raising_a_traceback(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(
        loaded=True,
        bootstrap_codes=[],
        bootout_code=3,
        stderr="Boot-out failed",
        loaded_after_failed_bootout=True,
    )

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    message = str(failure.value)
    # launchd never let go of the label, so the disk has to match what it runs.
    assert plist.read_bytes() == previous
    # The claim that launchd still has the job is checked, not assumed.
    assert launchctl.verbs() == ["print", "bootout", "print"]
    assert message.startswith("launchctl bootout failed (3): Boot-out failed")
    assert "launchd still runs the definition it already had" in message
    assert "the previous plist is back on disk" in message


def test_a_bootout_that_fails_because_the_job_is_gone_puts_the_previous_job_back(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A bootout also fails when the job is already gone; then the service really is down."""
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(
        loaded=True,
        bootstrap_codes=[0],
        bootout_code=3,
        stderr="No such process",
        loaded_after_failed_bootout=False,
    )

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=previous)

    message = str(failure.value)
    assert plist.read_bytes() == previous
    assert launchctl.verbs() == ["print", "bootout", "print", "bootstrap"]
    assert launchctl.bootstrapped == [previous]
    assert "launchd still runs the definition it already had" not in message
    assert "the previous definition of local.trainer.browser is registered again" in message


def test_a_bootout_that_fails_with_no_previous_plist_says_what_the_file_holds(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(
        loaded=True,
        bootstrap_codes=[],
        bootout_code=3,
        stderr="Boot-out failed",
        loaded_after_failed_bootout=True,
    )

    with pytest.raises(SystemExit) as failure:
        _register(monkeypatch, launchctl, plist=plist, previous=None)

    message = str(failure.value)
    assert plist.read_bytes() == b"new-definition"
    assert launchctl.verbs() == ["print", "bootout", "print"]
    assert "the plist on disk is the one this run wrote, which launchd has not loaded" in message


def test_the_plist_is_swapped_in_one_step(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """A reader that opens the plist mid-write must never see a half-written job."""
    module = _installer_module()
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"old-definition")
    replaced: list[tuple[str, str]] = []
    real_replace = os.replace

    def record(source: str, target: str) -> None:
        replaced.append((str(source), str(target)))
        real_replace(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", record)
        reason = module._replace_plist(plist, b"new-definition")

    assert reason == ""
    assert plist.read_bytes() == b"new-definition"
    [(source, target)] = replaced
    assert target == str(plist.resolve())
    assert source != target
    assert Path(source).parent == plist.resolve().parent
    # The temporary file is gone: the directory holds only the plist.
    assert [path.name for path in tmp_path.iterdir()] == [plist.name]


def test_a_symlinked_plist_keeps_its_link_and_swaps_the_file_it_points_at(tmp_path: Path) -> None:
    """Putting the user's file back has to mean the file, not the link that names it."""
    module = _installer_module()
    real = tmp_path / "real-plist.plist"
    real.write_bytes(b"old-definition")
    plist = tmp_path / "local.trainer.browser.plist"
    plist.symlink_to(real)

    assert module._replace_plist(plist, b"new-definition") == ""

    assert plist.is_symlink()
    assert real.read_bytes() == b"new-definition"
    assert {path.name for path in tmp_path.iterdir()} == {real.name, plist.name}


def test_a_plist_that_cannot_be_replaced_changes_nothing_and_leaves_no_temporary_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A failed swap must not leave this run's definition half-written, or a stray file beside it."""
    module = _installer_module()
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"old-definition")

    def refuse(source: str, target: str) -> None:
        raise OSError(1, "Operation not permitted")

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", refuse)
        reason = module._replace_plist(plist, b"new-definition")

    assert reason == "Operation not permitted"
    assert plist.read_bytes() == b"old-definition"
    assert [path.name for path in tmp_path.iterdir()] == [plist.name]


def test_a_restore_that_cannot_write_the_previous_plist_says_the_service_is_down(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Registering after a failed put-back would register the definition that just failed."""
    module = _installer_module()
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3])
    monkeypatch.setattr(module, "subprocess", launchctl)
    monkeypatch.setattr(module, "time", launchctl)

    def refuse(source: str, target: str) -> None:
        raise OSError(1, "Operation not permitted")

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", refuse)
        with pytest.raises(SystemExit) as failure:
            module.register_personal_service(
                "/bin/launchctl", "gui/501", "local.trainer.browser", plist, previous=previous
            )

    message = str(failure.value)
    assert plist.read_bytes() == b"new-definition"
    assert launchctl.verbs() == ["print", "bootout", "bootstrap", "print"]
    assert "local.trainer.browser is not registered" in message
    assert "the previous plist could not be put back (Operation not permitted)" in message
    assert {path.name for path in tmp_path.iterdir()} == {plist.name, "trainer-sidecar"}


def test_the_restore_swaps_the_previous_plist_back_in_one_step(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    module = _installer_module()
    plist = tmp_path / "local.trainer.browser.plist"
    plist.write_bytes(b"new-definition")
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3])
    monkeypatch.setattr(module, "subprocess", launchctl)
    monkeypatch.setattr(module, "time", launchctl)
    replaced: list[tuple[str, str]] = []
    real_replace = os.replace

    def record(source: str, target: str) -> None:
        replaced.append((str(source), str(target)))
        real_replace(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", record)
        with pytest.raises(SystemExit):
            module.register_personal_service(
                "/bin/launchctl",
                "gui/501",
                "local.trainer.browser",
                plist,
                previous=b"previous-definition",
            )

    assert plist.read_bytes() == b"previous-definition"
    assert [pair for pair in replaced if pair[1] == str(plist.resolve()) and pair[0] != str(plist.resolve())]


def _prepare_main(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, launchctl: _RecordedLaunchctl
) -> tuple[ModuleType, Path]:
    """Point the installer at a throwaway repo and home; return its module and LaunchAgents."""
    module = _installer_module()
    repo = tmp_path / "repo"
    native = repo / "extension" / "bundled" / "bin" / "darwin-arm64"
    native.mkdir(parents=True)
    _executable(native / "trainer-sidecar")
    sidepanel = repo / "extension" / "browser-capture" / "sidepanel"
    sidepanel.mkdir(parents=True)
    (sidepanel / "sidepanel.html").write_text("<!doctype html>")
    home = tmp_path / "home"
    agents = home / "Library" / "LaunchAgents"
    agents.mkdir(parents=True)
    # What the stubbed rsync would have put in place: an executable sidecar.
    runtime = home / ".trainer" / "browser" / "runtime"
    runtime.mkdir(parents=True)
    _executable(runtime / "trainer-sidecar")
    monkeypatch.setattr(module, "__file__", str(repo / "scripts" / "install-personal-browser.py"))
    monkeypatch.setattr(module.Path, "home", classmethod(lambda cls: home))
    # Patching Path.home alone is not a boundary: a regression that asks for the home
    # directory through os.path.expanduser or $HOME, or that starts a process without
    # subprocess, would reach the real machine, so those are redirected too.
    monkeypatch.setenv("HOME", str(home))
    # Windows resolves the home directory from USERPROFILE (or HOMEDRIVE+HOMEPATH) and
    # never from HOME, so redirect that too or expanduser reaches the real profile.
    monkeypatch.setenv("USERPROFILE", str(home))
    for name in ("system", "popen", "execv", "execve", "spawnv", "spawnve"):
        monkeypatch.setattr(module.os, name, _no_process)
    monkeypatch.setattr(module.platform, "machine", lambda: "arm64")
    monkeypatch.setattr(module.sys, "platform", "darwin")
    # main() names the launchd domain from the login uid, and Windows has no os.getuid,
    # so this simulated macOS run needs one or the installer stops with a traceback.
    monkeypatch.setattr(module.os, "getuid", lambda: 501, raising=False)
    monkeypatch.setattr(module, "subprocess", launchctl)
    monkeypatch.setattr(module, "time", launchctl)
    return module, agents


def test_main_hands_the_plist_it_replaced_to_the_registrar(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The registrar can only put back what main read before it wrote."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    handed: list[bytes | None] = []
    real_register = module.register_personal_service

    def spy(launchctl_path: str, domain: str, label: str, path: Path, *, previous: bytes | None = None) -> None:
        handed.append(previous)
        real_register(launchctl_path, domain, label, path, previous=previous)

    monkeypatch.setattr(module, "register_personal_service", spy)
    module.main()

    home = agents.parent.parent
    expected = _expected_job(home)
    registered = [job for job in launchctl.bootstrapped if job is not None]
    assert handed == [previous]
    assert plistlib.loads(plist.read_bytes()) == expected
    # launchd was asked to register exactly what this run wrote, in this user's domain.
    assert [plistlib.loads(job) for job in registered] == [expected]
    assert launchctl.calls[-1] == ["/bin/launchctl", "bootstrap", f"gui/{getattr(os, 'getuid', lambda: -1)()}", str(plist)]
    # Nothing but the plist is left in the directory launchd reads.
    assert [path.name for path in agents.iterdir()] == [plist.name]


def test_a_failed_main_run_leaves_the_launch_agent_directory_as_it_was(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[3, 0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)

    with pytest.raises(SystemExit) as failure:
        module.main()

    home = agents.parent.parent
    registered = [job for job in launchctl.bootstrapped if job is not None]
    assert plist.read_bytes() == previous
    # What launchd was asked to register, in order: this run's definition, then the old one.
    assert [plistlib.loads(job) for job in registered] == [_expected_job(home), plistlib.loads(previous)]
    assert "the previous definition of local.trainer.browser is registered again" in str(failure.value)
    # The registrar puts the job back; it cannot put the already-synced files back.
    assert str(failure.value).endswith(f"; the files under {home / '.trainer'} were already synced")


def test_main_reports_a_plist_it_cannot_write_and_leaves_the_job_untouched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A plist that cannot be written must not be registered, and must not leave a stray file."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    # main seeds the browser descriptor first; keep that write out of the way.
    capture = agents.parent.parent / ".trainer" / "browser-capture"
    capture.mkdir(parents=True)
    (capture / "browser-home.json").write_text("{}")
    real_replace = os.replace

    def refuse_plist(source: str, target: str) -> None:
        if str(target).endswith(".plist"):
            raise OSError(1, "Operation not permitted")
        real_replace(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", refuse_plist)
        with pytest.raises(SystemExit) as failure:
            module.main()

    home = agents.parent.parent
    assert str(failure.value) == (
        f"could not write {plist} (Operation not permitted); the job definition and its registration are "
        f"unchanged, but the files under {home / '.trainer'} were already synced"
    )
    assert plist.read_bytes() == previous
    assert launchctl.verbs() == []
    assert [path.name for path in agents.iterdir()] == [plist.name]


def test_main_refuses_to_register_a_sidecar_that_is_not_executable(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A build launchd could not exec must not be registered, and must not be reported as installed."""
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    home = agents.parent.parent
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(b"previous-definition")
    # The synced sidecar exists but cannot be run. Windows has no POSIX execute bit, so
    # os.access(X_OK) is true for any file there and a path that is not a file at all is
    # what reaches the same refusal.
    sidecar = home / ".trainer" / "browser" / "runtime" / "trainer-sidecar"
    if os.name == "nt":
        sidecar.unlink()
        sidecar.mkdir()
    else:
        sidecar.chmod(0o644)

    with pytest.raises(SystemExit) as failure:
        module.main()

    assert str(failure.value) == (
        f"{sidecar} is not an executable file after the sync; nothing was registered, "
        f"but the files under {home / '.trainer'} were already replaced"
    )
    assert plist.read_bytes() == b"previous-definition"
    assert launchctl.verbs() == []


@pytest.mark.skipif(not Path("/usr/bin/rsync").is_file(), reason="the installer syncs with /usr/bin/rsync")
def test_the_files_main_says_it_already_synced_really_are_the_new_ones(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The message must not claim nothing changed when the sidecar files were already replaced."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], real_rsync=True)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    home = agents.parent.parent
    capture = home / ".trainer" / "browser-capture"
    capture.mkdir(parents=True)
    (capture / "browser-home.json").write_text("{}")
    # Both destinations start out holding something else, so "this build is already in
    # place" can only be true if rsync really ran before the plist write failed.
    native = tmp_path / "repo" / "extension" / "bundled" / "bin" / "darwin-arm64" / "trainer-sidecar"
    sidecar = home / ".trainer" / "browser" / "runtime" / "trainer-sidecar"
    sidecar.write_bytes(b"the sidecar from the previous build")
    leftover = home / ".trainer" / "browser" / "runtime" / "a-file-an-older-build-left"
    leftover.write_bytes(b"stale")
    assert not (capture / "sidepanel" / "sidepanel.html").exists()
    real_replace = os.replace

    def refuse_plist(source: str, target: str) -> None:
        if str(target).endswith(".plist"):
            raise OSError(1, "Operation not permitted")
        real_replace(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "replace", refuse_plist)
        with pytest.raises(SystemExit):
            module.main()

    # rsync really ran before the plist write failed: the runtime holds this build's
    # sidecar and side panel, not what was there before the run, and nothing older
    # is left beside them.
    assert sidecar.read_bytes() == native.read_bytes()
    assert not leftover.exists()
    assert (capture / "sidepanel" / "sidepanel.html").read_text() == "<!doctype html>"
    assert plist.read_bytes() == previous
    assert launchctl.verbs() == []


def _refuse_the_plist_write(module: ModuleType, monkeypatch: pytest.MonkeyPatch) -> None:
    """Let main get as far as the plist, then refuse that one write."""
    real_replace = os.replace

    def refuse_plist(source: str, target: str) -> None:
        if str(target).endswith(".plist"):
            raise OSError(1, "Operation not permitted")
        real_replace(source, target)

    monkeypatch.setattr(module.os, "replace", refuse_plist)


@pytest.mark.skipif(not Path("/usr/bin/rsync").is_file(), reason="the installer syncs with /usr/bin/rsync")
def test_the_sync_keeps_the_files_the_browser_extension_pairs_with(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """--delete must not take the descriptor or the pairing token with it."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], real_rsync=True)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    home = agents.parent.parent
    capture = home / ".trainer" / "browser-capture"
    capture.mkdir(parents=True)
    (capture / "browser-home.json").write_text('{"kept": "descriptor"}')
    (capture / "bootstrap-pair.json").write_text('{"kept": "pairing token"}')

    with monkeypatch.context() as patch:
        _refuse_the_plist_write(module, patch)
        with pytest.raises(SystemExit):
            module.main()

    # The side panel really landed, and both files the extension pairs with survived.
    assert (capture / "sidepanel" / "sidepanel.html").read_text() == "<!doctype html>"
    assert (capture / "browser-home.json").read_text() == '{"kept": "descriptor"}'
    assert (capture / "bootstrap-pair.json").read_text() == '{"kept": "pairing token"}'
    # The protection is in the command itself, not in what happened to be on disk.
    syncs = [call for call in launchctl.calls if call[0].endswith("rsync")]
    assert len(syncs) == 2
    assert all("--delete" in call for call in syncs)
    assert "--exclude=browser-home.json" in syncs[1]
    assert "--exclude=bootstrap-pair.json" in syncs[1]


@pytest.mark.skipif(not Path("/usr/bin/rsync").is_file(), reason="the installer syncs with /usr/bin/rsync")
def test_the_browser_descriptor_is_seeded_with_the_address_of_this_service(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The extension finds the personal service through this file, so it has to say where it is."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], real_rsync=True)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    home = agents.parent.parent
    capture = home / ".trainer" / "browser-capture"
    capture.mkdir(parents=True)
    assert not (capture / "browser-home.json").exists()

    with monkeypatch.context() as patch:
        _refuse_the_plist_write(module, patch)
        with pytest.raises(SystemExit):
            module.main()

    assert json.loads((capture / "browser-home.json").read_text()) == {
        "workspaceId": "trainer-browser-personal",
        "baseUrl": "http://127.0.0.1:34880",
    }


def test_a_sync_that_fails_says_so_instead_of_showing_a_traceback(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A half-synced tree is not something launchd should be pointed at."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], rsync_code=23)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)

    with pytest.raises(SystemExit) as failure:
        module.main()

    home = agents.parent.parent
    message = str(failure.value)
    assert message.startswith("could not sync the personal service files (")
    assert "returned non-zero exit status 23" in message
    assert message.endswith(
        f"nothing was registered, and the files under {home / '.trainer'} may be partly replaced"
    )
    assert plist.read_bytes() == previous
    assert launchctl.verbs() == []
    # Half a sync is still this build's files, so the tree is tightened anyway.
    trainer = home / ".trainer"
    if os.name == "nt":
        # Windows does not implement POSIX mode bits: a directory reports 0o777 whatever
        # chmod asked for, so only this login's reach into the tree is checkable there.
        assert trainer.is_dir()
        assert os.access(trainer, os.R_OK | os.W_OK)
    else:
        assert trainer.stat().st_mode & 0o777 == 0o700


@pytest.mark.parametrize("missing", ["sidepanel", "sidecar"])
def test_an_unbuilt_extension_is_refused_before_anything_is_touched(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, missing: str
) -> None:
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    repo = tmp_path / "repo"
    built = (
        repo / "extension" / "browser-capture" / "sidepanel" / "sidepanel.html"
        if missing == "sidepanel"
        else repo / "extension" / "bundled" / "bin" / "darwin-arm64" / "trainer-sidecar"
    )
    built.unlink()

    with pytest.raises(SystemExit) as failure:
        module.main()

    assert str(failure.value) == "Build the extension and its native sidecar before installing."
    assert launchctl.calls == []
    assert not (agents / "local.trainer.browser.plist").exists()


@pytest.mark.skipif(not Path("/usr/bin/rsync").is_file(), reason="the installer syncs with /usr/bin/rsync")
def test_the_service_tree_is_readable_only_by_this_login(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The pairing token, the captured pages and the sidecar itself all live in here."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], real_rsync=True)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)
    home = agents.parent.parent
    tree = [
        home / ".trainer",
        home / ".trainer" / "browser",
        home / ".trainer" / "browser" / "runtime",
        home / ".trainer" / "browser-capture",
    ]
    (home / ".trainer" / "browser-capture").mkdir(parents=True)
    # A tree left behind by an older installer is wide open.
    for directory in tree:
        directory.chmod(0o755)

    with monkeypatch.context() as patch:
        _refuse_the_plist_write(module, patch)
        with pytest.raises(SystemExit):
            module.main()

    assert [directory.stat().st_mode & 0o777 for directory in tree] == [0o700] * 4


def test_a_registered_service_tells_the_user_where_the_extension_is(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)

    module.main()

    home = agents.parent.parent
    assert capsys.readouterr().out == (
        f"Personal service registered. Browser extension: {home / '.trainer' / 'browser-capture'}\n"
    )


def test_the_installer_refuses_a_platform_launchd_cannot_serve(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A broken guard must fail the test, not install into the developer's own home.

    Everything main() can reach is redirected here, so if the platform check ever
    regresses the run stays inside tmp_path with a stubbed launchctl.
    """
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    monkeypatch.setattr(module.sys, "platform", "linux")

    with pytest.raises(SystemExit) as failure:
        module.main()

    assert str(failure.value) == "Use npm run standalone on this platform."
    assert launchctl.calls == []
    assert not (agents / "local.trainer.browser.plist").exists()


def test_the_harness_redirects_every_way_of_asking_for_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Patching Path.home alone is not a boundary; every other way must land in tmp too."""
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)

    home = agents.parent.parent
    assert module.Path.home() == home
    assert os.path.expanduser("~") == str(home)
    assert Path("~").expanduser() == home
    assert os.environ["HOME"] == str(home)


def test_the_harness_refuses_to_start_a_process_outside_subprocess(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A regression that shells out must fail loudly here instead of running for real."""
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)

    calls: dict[str, tuple[object, ...]] = {
        "system": ("true",),
        "popen": ("true",),
        "execv": ("/usr/bin/true", ["/usr/bin/true"]),
        "execve": ("/usr/bin/true", ["/usr/bin/true"], {}),
        "spawnv": (0, "/usr/bin/true", ["/usr/bin/true"]),
        "spawnve": (0, "/usr/bin/true", ["/usr/bin/true"], {}),
    }
    for name, args in calls.items():
        if not hasattr(module.os, name):
            continue
        with pytest.raises(AssertionError):
            getattr(module.os, name)(*args)


def test_a_tree_that_cannot_be_tightened_still_reports_the_sync_failure(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Tightening is best effort: an OSError there must not replace the sentence."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[], rsync_code=23)
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)

    def refuse_chmod(path: object, mode: int) -> None:
        raise OSError(1, "Operation not permitted")

    with monkeypatch.context() as patch:
        patch.setattr(module.os, "chmod", refuse_chmod)
        with pytest.raises(SystemExit) as failure:
            module.main()

    message = str(failure.value)
    assert message.startswith("could not sync the personal service files (")
    assert "may be partly replaced" in message


def test_a_registrar_that_exits_with_a_code_keeps_that_code(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """An exit code is not a sentence, so it must not be turned into one."""
    _executable(tmp_path / "trainer-sidecar")
    previous = _previous_job(tmp_path)
    launchctl = _RecordedLaunchctl(loaded=True, bootstrap_codes=[0])
    module, agents = _prepare_main(monkeypatch, tmp_path, launchctl)
    plist = agents / "local.trainer.browser.plist"
    plist.write_bytes(previous)

    def exit_with_a_code(*args: object, **kwargs: object) -> None:
        raise SystemExit(3)

    monkeypatch.setattr(module, "register_personal_service", exit_with_a_code)

    with pytest.raises(SystemExit) as failure:
        module.main()

    assert failure.value.code == 3


