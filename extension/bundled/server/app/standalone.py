"""Run the Trainer sidecar on its own, with no editor attached.

The learner who wants to work through a paper, a proof, or a language needs no
code editor — only the coach, the library and the review queue, all of which
live in the sidecar. This module starts that sidecar bound to one study
folder::

    TRAINER_PROVIDER_API_KEY=… python -m app.standalone --root ~/Trainer/线性代数

It listens on the default port (the one the browser extension probes first) and
prints a pairing code for the browser, once.

The folder is used exactly as an editor would use it: the data lives under
``<folder>/.trainer/runtime`` and the workspace is the folder itself. Opening
the same folder in VS Code later therefore opens the same conversations, library
and learner state — nothing is imported or merged afterwards, because nothing
was ever kept apart.

The model connection comes from the environment and the command line, never
from a file Trainer writes: ``TRAINER_PROVIDER_API_KEY`` together with
``--provider-base-url`` and ``--provider-model`` (or their ``TRAINER_PROVIDER_*``
counterparts).
"""

from __future__ import annotations

import argparse
import asyncio
import ipaddress
import json
import os
import secrets
import socket
import sys
import time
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
        description="Run the Trainer sidecar for one study folder, with no editor attached.",
    )
    parser.add_argument("--root", required=True, help="the study folder (created if missing)")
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
    root = Path(args.root).expanduser().resolve()
    return StandaloneOptions(
        root=root,
        name=(args.name or "").strip() or root.name,
        port=args.port,
        host=validate_host(args.host, allow_non_loopback=args.allow_non_loopback),
        allow_non_loopback=args.allow_non_loopback,
        provider_base_url=args.provider_base_url.strip(),
        provider_model=args.provider_model.strip(),
        provider_protocol=args.provider_protocol.strip(),
        api_key=os.getenv("TRAINER_PROVIDER_API_KEY", "").strip(),
        provider_extra_headers=_extra_headers(args.provider_extra_headers),
        extension_dir=Path(args.extension_dir).expanduser().resolve() if args.extension_dir else None,
    )


def build_standalone_app(options: StandaloneOptions, instance_token: str) -> Any:
    """The ordinary sidecar, on this folder's data."""
    return create_app(Settings(data_dir=standalone_data_dir(options.root)))


def _provider_config(options: StandaloneOptions) -> ProviderConfig | None:
    """The model connection, when the learner supplied a whole one."""
    if not (options.provider_base_url and options.provider_model and options.api_key):
        return None
    payload: dict[str, Any] = {
        "name": "standalone-provider",
        "baseUrl": options.provider_base_url,
        # A reference, not the key: the key itself stays in the environment.
        "apiKeyRef": "trainer.standalone",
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


async def bind_standalone_workspace(app: Any, options: StandaloneOptions, instance_token: str) -> dict[str, Any]:
    """Open the study folder in this sidecar, bind the model, and mint a pairing code.

    Every step goes through the sidecar's own routes, in process, exactly as the
    editor host would have asked for them — so a folder opened here is the same
    folder an editor opens later.
    """
    workspace_id = str(options.root)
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
                "workspace_path": workspace_id,
                # The learner chose this folder and launched Trainer on it
                # themselves; there is no editor trust prompt to wait for.
                "workspace_trusted": True,
            },
        )
        started.raise_for_status()
        session_id = str(started.json().get("session_id") or "").strip()

        provider = _provider_config(options)
        provider_state = "unconfigured"
        provider_detail = ""
        if provider is not None:
            # The launcher stands where the editor host stands: it is the one
            # party that chooses the model for this workspace. And it does what
            # the editor's Settings do before a first send — tests the
            # connection once — so the first question is answered, not refused.
            tested = await client.post(
                "/provider/test",
                json={
                    "provider": provider.model_dump(by_alias=True),
                    "api_key": options.api_key,
                    "workspace_id": workspace_id,
                },
            )
            outcome = tested.json() if tested.status_code == 200 and tested.content else {}
            if not isinstance(outcome, dict):
                outcome = {}
            provider_state = "ok" if outcome.get("ok") is True else "failed"
            provider_detail = str(outcome.get("detail") or "").strip()

        # The editor host shows a code of its own choosing; here it is printed.
        code = f"{secrets.randbelow(1000000):06d}"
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
        )
    return {
        "workspace_id": workspace_id,
        "workspace_name": options.name,
        "session_id": session_id,
        "data_dir": str(standalone_data_dir(options.root)),
        "host_exposed": options.allow_non_loopback,
        "provider_state": provider_state,
        "provider_detail": provider_detail,
        "provider_model": options.provider_model,
        "pair_code": code,
        "pair_expires_at": expires_at,
    }


def write_bootstrap_seed(extension_dir: Path, seed: dict[str, Any]) -> Path:
    """Seed the unpacked extension so its first run pairs without a code."""
    extension_dir.mkdir(parents=True, exist_ok=True)
    seed_path = extension_dir / "bootstrap-pair.json"
    seed_path.write_text(f"{json.dumps(seed, indent=2)}\n", encoding="utf-8")
    seed_path.chmod(0o600)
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
    if summary.get("pair_code"):
        lines.append(
            f"  browser   pairing code {summary['pair_code']}"
            + (f" (until {expires})" if expires else "")
            + " — enter it once in the Trainer popup; later pairings need no code"
        )
    lines += [
        "  editor    opening this folder in VS Code shows the same conversations and library",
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
        uvicorn.run(app, host=options.host, port=options.port, log_level="warning")
    finally:
        release_standalone_lock(lock_handle)
    return 0


if __name__ == "__main__":
    sys.exit(main())
