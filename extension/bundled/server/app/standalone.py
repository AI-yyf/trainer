"""Run Trainer without an editor.

With no arguments the browser gets its own conversations and library under
``~/.trainer/browser/study``. Its optional private model connection lives in
``~/.trainer/browser/provider.json``. An explicit ``--root`` opens a study
folder with the same runtime data and workspace identity as VS Code.
"""

from __future__ import annotations

import argparse
import asyncio
import ipaddress
import json
import logging
import os
import secrets
import socket
import sys
import tempfile
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import httpx
from pydantic import ValidationError

from .core.config import Settings
from .core.models import ProviderConfig
from .main import create_app

# How long the printed pairing code can be redeemed. The credential it buys is
# long-lived and remembers the browser, so this only matters the first time.
PAIR_CODE_TTL_SECONDS = 3600
PERSONAL_WORKSPACE_ID = "trainer-browser-personal"
DEFAULT_PORT = 8765
# The ports the browser extension probes after the default one
# (``SIDECAR.managedPortStart`` in browser-extension/shared.js). When an
# editor's sidecar already holds the default port, the standalone sidecar
# takes the next free one in this range, and the browser still finds it.
MANAGED_PORT_START = 34891
MANAGED_PORT_END = 34911
RUNTIME_DIR_NAME = Path(".trainer") / "runtime"


@dataclass(frozen=True)
class StandaloneOptions:
    root: Path
    name: str
    port: int = DEFAULT_PORT
    host: str = "127.0.0.1"
    allow_non_loopback: bool = False
    provider_base_url: str = ""
    provider_model: str = ""
    provider_protocol: str = ""
    api_key: str = ""
    # Headers every request to the model carries, for a gateway that needs
    # one (a tenant id, or a Host when it is reached by address).
    provider_extra_headers: dict[str, str] = field(default_factory=dict)
    # The unpacked browser extension directory, for pairing without a code.
    extension_dir: Path | None = None
    personal: bool = False
    ignore_system_proxy: bool = False


def port_is_free(host: str, port: int) -> bool:
    # The address family follows the host: `::1` is a valid loopback choice
    # and an IPv4 socket cannot even name it.
    try:
        family = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)[0][0]
    except socket.gaierror:
        return False
    with socket.socket(family, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.5)
        return probe.connect_ex((host, port)) != 0


def standalone_base_url(host: str, port: int) -> str:
    """Where the browser extension reaches this sidecar. An IPv6 address is
    bracketed: `http://::1:8765` names no host, `http://[::1]:8765` does."""
    netloc = f"[{host}]" if ":" in host and not host.startswith("[") else host
    return f"http://{netloc}:{port}"


def resolve_port(host: str, preferred: int) -> tuple[int, int | None]:
    """The port to listen on, and the preferred port it had to give up (if any)."""
    if port_is_free(host, preferred):
        return preferred, None
    for candidate in range(MANAGED_PORT_START, MANAGED_PORT_END + 1):
        if candidate != preferred and port_is_free(host, candidate):
            return candidate, preferred
    raise SystemExit(
        f"Port {preferred} is already in use and no port from {MANAGED_PORT_START} "
        f"to {MANAGED_PORT_END} is free. Close the other Trainer sidecar or pass --port."
    )


LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost", "localhost.localdomain")


def validate_host(host: str, *, allow_non_loopback: bool) -> str:
    """A loopback address, or an explicit opt-in to another interface.

    The pairing code is six digits and every conversation is on the wire here:
    on another interface both are offered to that whole network, so that is
    never the default and never an accident.
    """
    value = str(host or "").strip().strip("[]").lower()
    if value in LOOPBACK_HOSTS:
        return value
    try:
        if ipaddress.ip_address(value).is_loopback:
            return value
    except ValueError:
        pass
    if allow_non_loopback:
        print(
            f"WARNING: listening on {value}: the pairing code and every conversation "
            "are reachable from that network.",
            file=sys.stderr,
        )
        return value
    raise SystemExit(
        f"--host {host} is not a loopback address. The study sidecar keeps its pairing "
        "code and conversations on this machine; pass --allow-non-loopback to offer "
        "them to that network on purpose."
    )


def _extra_headers(raw: str) -> dict[str, str]:
    """Header names and values from a JSON object; anything else is refused."""
    text = str(raw or "").strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except ValueError as exc:
        raise SystemExit(f"--provider-extra-headers must be a JSON object: {exc}") from exc
    if not isinstance(parsed, dict) or not all(
        isinstance(key, str) and isinstance(value, str) for key, value in parsed.items()
    ):
        raise SystemExit("--provider-extra-headers must be a JSON object of string values.")
    return {key.strip(): value for key, value in parsed.items() if key.strip()}


def standalone_data_dir(root: Path) -> Path:
    """Where an editor would put this folder's Trainer data."""
    return root / RUNTIME_DIR_NAME


def parse_args(argv: list[str] | None = None) -> StandaloneOptions:
    parser = argparse.ArgumentParser(
        prog="python -m app.standalone",
        description="Run Trainer for the personal browser library or an explicit study folder.",
    )
    parser.add_argument("--root", help="use a particular study folder instead of the personal browser library")
    parser.add_argument("--name", default="", help="the subject as the coach should call it")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument(
        "--allow-non-loopback",
        action="store_true",
        help="allow --host on another interface: the pairing code and every conversation "
        "are then reachable from that network",
    )
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument(
        "--provider-base-url",
        default=os.getenv("TRAINER_PROVIDER_BASE_URL", ""),
        help="model endpoint; TRAINER_PROVIDER_BASE_URL when omitted",
    )
    parser.add_argument(
        "--provider-model",
        default=os.getenv("TRAINER_PROVIDER_MODEL", ""),
        help="model name; TRAINER_PROVIDER_MODEL when omitted",
    )
    parser.add_argument(
        "--provider-protocol",
        default=os.getenv("TRAINER_PROVIDER_PROTOCOL", ""),
        help="provider protocol; the OpenAI-compatible default when omitted",
    )
    parser.add_argument(
        "--provider-extra-headers",
        default=os.getenv("TRAINER_PROVIDER_EXTRA_HEADERS", ""),
        help='a JSON object of headers every model request carries; '
        "TRAINER_PROVIDER_EXTRA_HEADERS when omitted",
    )
    parser.add_argument(
        "--extension-dir",
        default="",
        help="an unpacked Trainer browser extension folder: pairing then needs no code",
    )
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535:
        # 0 would bind an ephemeral port while the banner still says ":0".
        parser.error("--port must be between 1 and 65535")
    personal = args.root is None
    home = Path.home() / ".trainer" / "browser"
    root = Path(args.root).expanduser().resolve() if args.root else home / "study"
    private_config: dict[str, Any] = {}
    config_path = home / "provider.json"
    if personal and config_path.is_file():
        if os.name != "nt" and config_path.stat().st_mode & 0o077:
            parser.error(f"Use chmod 600 on {config_path} before starting the browser service")
        try:
            config = json.loads(config_path.read_text(encoding="utf-8"))
        except (ValueError, OSError):
            parser.error(f"Could not read the JSON model connection in {config_path}")
        if (
            not isinstance(config, dict)
            or not all(isinstance(config.get(k, ""), str) for k in ("baseUrl", "model", "protocol", "apiKey"))
            or not isinstance(config.get("ignoreSystemProxy", False), bool)
        ):
            parser.error(f"Invalid model connection in {config_path}")
        private_config = config
    extension_dir = Path.home() / ".trainer" / "browser-capture" if personal else None
    if args.extension_dir:
        extension_dir = Path(args.extension_dir).expanduser().resolve()
    return StandaloneOptions(
        root=root,
        name=(args.name or "").strip() or ("Trainer" if personal else root.name),
        personal=personal,
        ignore_system_proxy=private_config.get("ignoreSystemProxy", False),
        port=args.port,
        host=validate_host(args.host, allow_non_loopback=args.allow_non_loopback),
        allow_non_loopback=args.allow_non_loopback,
        provider_base_url=args.provider_base_url.strip() or private_config.get("baseUrl", "").strip(),
        provider_model=args.provider_model.strip() or private_config.get("model", "").strip(),
        provider_protocol=args.provider_protocol.strip() or private_config.get("protocol", "").strip(),
        api_key=os.getenv("TRAINER_PROVIDER_API_KEY", "").strip() or private_config.get("apiKey", "").strip(),
        provider_extra_headers=_extra_headers(args.provider_extra_headers),
        extension_dir=extension_dir,
    )


def standalone_network_fetch_enabled() -> bool:
    """Whether this lane may download the sources the browser captures.

    The browser extension forwards only the URL, title and selection the
    learner captured — the sidecar performs every fetch — so a standalone
    sidecar with fetching off can never add anything to the library, and the
    learner is told only that "Trainer has network fetching disabled". The
    editor host enables fetching by default (``trainer.research.networkEnabled``);
    this lane does the same, and an explicit ``TRAINER_ENABLE_NETWORK_FETCH=0``
    still turns it off. Controlled fetch keeps blocking private and local
    network targets either way.
    """
    raw = os.getenv("TRAINER_ENABLE_NETWORK_FETCH", "").strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return True


def build_standalone_app(options: StandaloneOptions, instance_token: str) -> Any:
    """The ordinary sidecar, on this folder's data."""
    return create_app(
        Settings(
            data_dir=standalone_data_dir(options.root),
            enable_network_fetch=standalone_network_fetch_enabled(),
        )
    )


def _provider_config(options: StandaloneOptions) -> ProviderConfig | None:
    """The model connection, when the learner supplied a whole one."""
    if not (options.provider_base_url and options.provider_model and options.api_key):
        return None
    payload: dict[str, Any] = {
        "name": "standalone-provider",
        "baseUrl": options.provider_base_url,
        # Only this reference belongs in the public provider configuration.
        "apiKeyRef": "trainer.standalone",
        "ignoreSystemProxy": options.ignore_system_proxy,
        "model": options.provider_model,
        **(
            {"requestDefaults": {"extra_headers": dict(options.provider_extra_headers)}}
            if options.provider_extra_headers
            else {}
        ),
    }
    if options.provider_protocol:
        payload["protocol"] = options.provider_protocol
    try:
        return ProviderConfig.model_validate(payload)
    except ValidationError as exc:
        raise SystemExit(f"Unknown --provider-protocol: {options.provider_protocol}") from exc


async def check_standalone_provider(
    client: httpx.AsyncClient, provider: ProviderConfig, api_key: str, workspace_id: str
) -> dict[str, Any]:
    tested = await client.post(
        "/provider/test",
        json={"provider": provider.model_dump(by_alias=True), "api_key": api_key, "workspace_id": workspace_id},
    )
    outcome = tested.json() if tested.status_code == 200 and tested.content else {}
    return outcome if isinstance(outcome, dict) else {}


async def bind_standalone_workspace(app: Any, options: StandaloneOptions, instance_token: str) -> dict[str, Any]:
    """Open the study folder in this sidecar, bind the model, and mint a pairing code.

    Every step goes through the sidecar's own routes, in process, exactly as the
    editor host would have asked for them — so a folder opened here is the same
    folder an editor opens later.
    """
    workspace_id = PERSONAL_WORKSPACE_ID if options.personal else str(options.root)
    headers = {"x-trainer-token": instance_token}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://standalone-sidecar",
        headers=headers,
        timeout=30,
    ) as client:
        started = await client.post(
            "/session/start",
            json={
                "workspace_id": workspace_id,
                "workspace_name": options.name,
                "workspace_path": None if options.personal else workspace_id,
                # The learner chose this folder and launched Trainer on it
                # themselves; there is no editor trust prompt to wait for.
                "workspace_trusted": not options.personal,
            },
        )
        started.raise_for_status()
        session_id = str(started.json().get("session_id") or "").strip()

        provider = _provider_config(options)
        provider_state = "unconfigured"
        provider_detail = ""
        outcome: dict[str, Any] = {}
        if provider is not None:
            outcome = await check_standalone_provider(client, provider, options.api_key, workspace_id)
            if options.personal and not outcome.get("ok"):
                # Keep the configured model when login precedes network availability.
                app.state.runtime.remember_workspace_provider(workspace_id, provider, options.api_key)
            provider_state = "ok" if outcome.get("ok") is True else "failed"
            provider_detail = str(outcome.get("detail") or "").strip()

        code, expires_at = await register_browser_pairing(client, options, workspace_id, session_id)
    return {
        "workspace_id": workspace_id,
        "workspace_name": options.name,
        "personal": options.personal,
        "session_id": session_id,
        "data_dir": str(standalone_data_dir(options.root)),
        "host_exposed": options.allow_non_loopback,
        "provider_state": provider_state,
        "provider_detail": provider_detail,
        "provider_error": outcome.get("error_category"),
        "provider_model": options.provider_model,
        "pair_code": code,
        "pair_expires_at": expires_at,
    }


async def register_browser_pairing(
    client: httpx.AsyncClient, options: StandaloneOptions, workspace_id: str, session_id: str
) -> tuple[str, int]:
    code = f"trbp-{secrets.token_hex(24)}" if options.personal else f"{secrets.randbelow(1000000):06d}"
    paired = await client.post(
        "/browser/pair-code",
        json={
            "code": code,
            "session_id": session_id,
            "workspace_id": workspace_id,
            "workspace_name": options.name,
            "expires_in": PAIR_CODE_TTL_SECONDS,
        },
    )
    paired.raise_for_status()
    registration = paired.json()

    expires_at = int(registration.get("expires_at") or registration.get("expiresAt") or 0)
    if options.extension_dir is not None and code:
        write_bootstrap_seed(
            options.extension_dir,
            {
                "code": code,
                "baseUrl": standalone_base_url(options.host, options.port),
                "workspaceId": workspace_id,
                "workspaceName": options.name,
                # The extension reads this against ``Date.now()``: milliseconds,
                # as the editor's host writes them. In seconds every seed reads
                # as already expired, and pairing asks for the code anyway.
                "expiresAt": expires_at * 1000,
            },
            personal=options.personal,
        )
    return code, expires_at


async def reconnect_personal_provider(app: Any, options: StandaloneOptions, token: str) -> None:
    provider = _provider_config(options)
    if provider is None:
        return
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://standalone-sidecar", headers={"x-trainer-token": token}
    ) as client:
        delay = 15
        summary = app.state.standalone
        while summary["provider_state"] == "failed" and summary["provider_error"] in {
            "network", "timeout", "upstream_unavailable", "unknown",
        }:
            await asyncio.sleep(delay)
            outcome = await check_standalone_provider(client, provider, options.api_key, PERSONAL_WORKSPACE_ID)
            summary.update(
                provider_state="ok" if outcome.get("ok") else "failed",
                provider_error=outcome.get("error_category"),
                provider_detail=str(outcome.get("detail") or ""),
            )
            delay = min(600, delay * 2)


async def renew_personal_pairing(app: Any, options: StandaloneOptions, token: str, session_id: str) -> None:
    """A browser opened hours after login can still pair with the private installation."""
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://standalone-sidecar",
        headers={"x-trainer-token": token},
    ) as client:
        delay = PAIR_CODE_TTL_SECONDS // 2
        while True:
            await asyncio.sleep(delay)
            try:
                await register_browser_pairing(client, options, PERSONAL_WORKSPACE_ID, session_id)
                delay = PAIR_CODE_TTL_SECONDS // 2
            except (OSError, httpx.HTTPError):
                logging.getLogger(__name__).warning("Could not refresh the personal browser pairing file")
                delay = 30


def write_bootstrap_seed(extension_dir: Path, seed: dict[str, Any], *, personal: bool = False) -> Path:
    """Publish the pairing descriptor atomically; editor seeds have a separate lifetime."""
    extension_dir.mkdir(parents=True, exist_ok=True)
    seed_path = extension_dir / ("browser-home.json" if personal else "bootstrap-pair.json")
    with tempfile.NamedTemporaryFile(mode="w", dir=extension_dir, delete=False, encoding="utf-8") as staging:
        json.dump(seed, staging, ensure_ascii=False)
    try:
        os.replace(staging.name, seed_path)
    finally:
        Path(staging.name).unlink(missing_ok=True)
    return seed_path


def prepare_standalone(options: StandaloneOptions, instance_token: str | None = None) -> Any:
    """The sidecar with its study folder already open: what ``main`` runs."""
    options.root.mkdir(parents=True, exist_ok=True)
    standalone_data_dir(options.root).mkdir(parents=True, exist_ok=True)
    # Every core route answers only to this token, as it does under the editor.
    # It stays in this process's environment for as long as the sidecar runs:
    # the browser lane's in-process proxy reads it there when it forwards a
    # paired request to a core route.
    token = instance_token or secrets.token_urlsafe(24)
    os.environ["TRAINER_SIDECAR_TOKEN"] = token
    app = build_standalone_app(options, token)
    summary = asyncio.run(bind_standalone_workspace(app, options, token))
    if options.personal:
        original_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def personal_lifespan(application: Any):
            async with original_lifespan(application) as state:
                renew = asyncio.create_task(renew_personal_pairing(application, options, token, summary["session_id"]))
                reconnect = asyncio.create_task(reconnect_personal_provider(application, options, token))
                try:
                    yield state
                finally:
                    renew.cancel()
                    reconnect.cancel()
                    await asyncio.gather(renew, reconnect, return_exceptions=True)

        app.router.lifespan_context = personal_lifespan
    app.state.standalone = {"token": token, **summary}
    return app


def format_banner(summary: dict[str, Any], host: str, port: int, displaced_from: int | None = None) -> str:
    expires = (
        time.strftime("%H:%M", time.localtime(int(summary["pair_expires_at"])))
        if summary.get("pair_expires_at")
        else ""
    )
    lines = [
        "",
        f"Trainer · {summary['workspace_name']}",
        f"  sidecar   {standalone_base_url(host, port)}"
        + (f"  ({displaced_from} was in use; the browser extension probes this port too)" if displaced_from else ""),
        f"  data      {summary['data_dir']}",
    ]
    if summary.get("provider_state") == "ok":
        lines.append(f"  model     connected ({summary.get('provider_model', '')})")
    elif summary.get("provider_state") == "failed":
        detail = str(summary.get("provider_detail") or "").strip()
        lines.append(
            "  model     connection failed"
            + (f": {detail}" if detail else "")
            + " — fix the provider settings and restart"
        )
    else:
        lines.append(
            "  model     not configured — restart with TRAINER_PROVIDER_API_KEY, "
            "--provider-base-url and --provider-model"
        )
    if summary.get("pair_code") and not summary.get("personal"):
        lines.append(
            f"  browser   pairing code {summary['pair_code']}"
            + (f" (until {expires})" if expires else "")
            + " — enter it once in the Trainer popup; later pairings need no code"
        )
    lines += [
        ("  browser   personal library" if summary.get("personal") else
         "  editor    opening this folder in VS Code shows the same conversations and library"),
        *(["  WARNING   reachable from other machines on this network"] if summary.get("host_exposed") else []),
        "",
    ]
    return "\n".join(lines)


def acquire_standalone_lock(data_dir: Path) -> Any:
    """Acquire a non-blocking single-instance advisory lock for ``data_dir``."""
    data_dir.mkdir(parents=True, exist_ok=True)
    lock_path = data_dir / "standalone.lock"
    handle = lock_path.open("a+", encoding="utf-8")
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            if lock_path.stat().st_size == 0:
                handle.write("0")
                handle.flush()
                handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        handle.close()
        raise SystemExit(
            f"Another Trainer standalone sidecar is already using {data_dir}. "
            "Close the other process or pass a different --root."
        ) from exc
    handle.seek(0)
    handle.truncate()
    handle.write(f"{os.getpid()}\n")
    handle.flush()
    return handle


def release_standalone_lock(handle: Any) -> None:
    if handle is None:
        return
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass
    finally:
        try:
            handle.close()
        except OSError:
            pass


def main(argv: list[str] | None = None) -> int:
    import uvicorn

    options = parse_args(argv)
    lock_handle = acquire_standalone_lock(standalone_data_dir(options.root))
    try:
        port, displaced_from = resolve_port(options.host, options.port)
        options = replace(options, port=port)
        app = prepare_standalone(options)
        app.state.standalone_lock = lock_handle
        print(
            format_banner(app.state.standalone, options.host, options.port, displaced_from),
            flush=True,
        )
        uvicorn.run(
            app,
            host=options.host,
            port=options.port,
            log_level="warning",
            loop="asyncio",
            http="h11",
            ws="none",
        )
    finally:
        release_standalone_lock(lock_handle)
    return 0


if __name__ == "__main__":
    sys.exit(main())
