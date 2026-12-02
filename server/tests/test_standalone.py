"""The sidecar on its own: a study folder, a browser, and no editor.

``python -m app.standalone`` opens one folder the way an editor would — the
same data directory, the same workspace identity — so the coach, the library
and the learner state are the same ones an editor shows later.
"""

from __future__ import annotations

import json
import os
import re
import socket
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from provider_fixtures import verified_capability_result

from app.core.config import Settings
from app.llm.provider_service import ProviderService
from app.main import create_app
from app.standalone import (
    DEFAULT_PORT,
    MANAGED_PORT_END,
    MANAGED_PORT_START,
    PAIR_CODE_TTL_SECONDS,
    StandaloneOptions,
    format_banner,
    parse_args,
    port_is_free,
    prepare_standalone,
    resolve_port,
    standalone_base_url,
    standalone_data_dir,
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
    paired = client.post("/browser/pair", json={"code": code})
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
        assert client.get("/session/list", params={"workspace_id": str(root)}).status_code == 401
        listed = client.get("/session/list", params={"workspace_id": str(root)}, headers=headers)
        assert listed.status_code == 200, listed.text
        assert [item["workspace_id"] for item in listed.json()] == [str(root.resolve())]
        assert listed.json()[0]["workspace_name"] == WORKSPACE_NAME


def test_the_browser_pairs_with_the_printed_code_and_reads_the_study(tmp_path: Path) -> None:
    root = tmp_path / "papers"
    app = prepare_standalone(_options(root), instance_token="standalone-test-token")
    code = app.state.standalone["pair_code"]
    assert len(code) == 6 and code.isdigit()

    from fastapi.testclient import TestClient

    with TestClient(app) as client:
        # The probe the browser extension makes needs no token: any answer
        # says Trainer is here.
        assert client.get("/health").status_code == 401
        auth = _pair(client, code)
        # One code, one redemption.
        assert client.post("/browser/pair", json={"code": code}).status_code != 200

        bootstrapped = client.get("/browser/chat/bootstrap", headers=auth)
        assert bootstrapped.status_code == 200, bootstrapped.text
        assert bootstrapped.json()["memory"]["workspace"]["workspace_id"] == str(root.resolve())
        status = client.get("/browser/status", headers=auth)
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
        provider = client.get("/browser/chat/bootstrap", headers=auth).json()["workspace_provider"]
        assert provider["configured"] is True
        assert provider["model"] == "study-model"
        # The key itself is never on show; only the fact that there is one.
        assert "sk-standalone" not in json.dumps(provider)
        assert "api_key" not in provider

        said = client.post(
            "/browser/chat/message",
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
            "/session/list",
            params={"workspace_id": str(root)},
            headers={"x-trainer-token": os.environ["TRAINER_SIDECAR_TOKEN"]},
        )
        assert listed.status_code == 200, listed.text
        assert [item["session_id"] for item in listed.json()] == [app.state.standalone["session_id"]]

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

    with pytest.raises(SystemExit):
        parse_args([])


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
    shared = (
        Path(__file__).resolve().parents[2] / "browser-extension" / "shared.js"
    ).read_text(encoding="utf-8")
    start_match = re.search(r"managedPortStart:\s*(\d+)", shared)
    end_match = re.search(r"managedPortEnd:\s*(\d+)", shared)
    default_match = re.search(r"defaultBaseUrl: 'http://127\.0\.0\.1:(\d+)'", shared)
    assert start_match and end_match and default_match, "shared.js no longer states the probed ports"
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
