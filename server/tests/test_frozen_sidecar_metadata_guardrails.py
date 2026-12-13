"""Architecture guardrail: the frozen sidecar must carry metadata for what it imports (Phase 6).

PyInstaller bundles modules, not ``.dist-info`` directories. A distribution that
reads its own metadata while being imported (``importlib.metadata.version(...)``)
works in the virtualenv and dies in the packaged binary with
``PackageNotFoundError``, so every source-level gate stays green while the
shipped sidecar cannot boot at all. This suite replays the frozen environment: a
child interpreter in which only the distributions named in ``--copy-metadata``
still have metadata, importing exactly what the build script says the frozen
sidecar loads.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from importlib import metadata
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVER_ROOT = REPO_ROOT / "server"
BUNDLE_SCRIPT = REPO_ROOT / "extension" / "scripts" / "bundle-sidecar-binary.mjs"

# Runs in a child interpreter: a failed import leaves half-initialised modules
# in ``sys.modules``, which must never leak into the rest of the suite.
_METADATA_SIMULATION = """
import importlib, json, re, sys
from importlib import metadata

allowed = {re.sub(r"[-_.]+", "-", name).lower() for name in json.loads(sys.argv[1])}
modules = json.loads(sys.argv[2])
blocked = []


def _normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def _name_of(args, kwargs):
    if isinstance(kwargs.get("name"), str):
        return kwargs["name"]
    if args and isinstance(args[0], str):
        return args[0]
    return None


def _guard(original):
    def inner(*args, **kwargs):
        name = _name_of(args, kwargs)
        if name is None or _normalize(name) not in allowed:
            blocked.append(name or "<no-argument>")
            raise metadata.PackageNotFoundError(name or "<no-argument>")
        return original(*args, **kwargs)

    return inner


for _fn in ("version", "distribution", "metadata", "files"):
    setattr(metadata, _fn, _guard(getattr(metadata, _fn)))

_original_entry_points = metadata.entry_points


def _entry_points(*args, **kwargs):
    found = _original_entry_points(*args, **kwargs)
    kept = [
        entry
        for entry in found
        if _normalize(getattr(getattr(entry, "dist", None), "name", None) or "") in allowed
    ]
    return metadata.EntryPoints(kept)


metadata.entry_points = _entry_points

failures = []
for name in modules:
    try:
        importlib.import_module(name)
    except Exception as exc:
        failures.append(f"{name}: {type(exc).__name__}: {exc}")
print(json.dumps({"failures": failures, "blocked": sorted(set(blocked))}))
"""


def _bundle_config() -> tuple[set[str], set[str]]:
    text = BUNDLE_SCRIPT.read_text(encoding="utf-8")
    copied = set(re.findall(r'"--copy-metadata",\s*"([^"]+)"', text))
    hidden = set(re.findall(r'"--hidden-import",\s*"([^"]+)"', text))
    # Sentinels: if the build script is reshaped, this gate has to fail loudly
    # instead of quietly parsing nothing and passing forever.
    assert "app.main" in hidden, "could not parse --hidden-import entries from the bundle script"
    assert "pydantic_ai_slim" in copied, (
        "could not parse --copy-metadata entries from the bundle script"
    )
    return copied, hidden


def _installed(name: str) -> bool:
    try:
        metadata.distribution(name)
    except metadata.PackageNotFoundError:
        return False
    return True


def test_copy_metadata_entries_name_installed_distributions() -> None:
    copied, _hidden = _bundle_config()
    missing = sorted(name for name in copied if not _installed(name))

    assert not missing, (
        "--copy-metadata names distributions that are not installed, so the frozen "
        "sidecar would silently ship without their metadata:\n"
        + "\n".join(f"  - {item}" for item in missing)
    )


def test_frozen_sidecar_can_import_what_it_bundles() -> None:
    copied, hidden = _bundle_config()

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            _METADATA_SIMULATION,
            json.dumps(sorted(copied)),
            json.dumps(sorted(hidden)),
        ],
        capture_output=True,
        text=True,
        check=True,
        cwd=SERVER_ROOT,
    )
    payload = json.loads(result.stdout.strip().splitlines()[-1])

    assert not payload["failures"], (
        "the frozen sidecar cannot import what it bundles because distribution "
        "metadata is missing:\n"
        + "\n".join(f"  - {item}" for item in payload["failures"])
        + "\nblocked distributions: "
        + ", ".join(payload["blocked"])
        + "\nadd them to --copy-metadata in extension/scripts/bundle-sidecar-binary.mjs"
    )
