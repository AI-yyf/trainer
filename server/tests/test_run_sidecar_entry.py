"""The sidecar launcher, as the packaged binary runs it.

``run_sidecar.py --standalone …`` hands everything after the flag to the
standalone study mode, so an installed build can run without an editor and
without a Python environment in front of it.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SERVER_ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = SERVER_ROOT / "run_sidecar.py"


def load_launcher():
    sys.path.insert(0, str(SERVER_ROOT))
    spec = importlib.util.spec_from_file_location("run_sidecar_launcher", LAUNCHER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_standalone_flag_hands_the_rest_of_the_command_line_to_that_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    launcher = load_launcher()
    import app.standalone

    seen: list[list[str]] = []
    monkeypatch.setattr(
        app.standalone, "main", lambda argv: seen.append(list(argv)) or 3
    )
    with pytest.raises(SystemExit) as exit_info:
        launcher.main(
            [
                "--host",
                "127.0.0.1",
                "--standalone",
                "--root",
                str(tmp_path / "study"),
                "--name",
                "Proofs",
                "--port",
                "34905",
            ]
        )

    assert exit_info.value.code == 3, "the mode's own exit status is passed through"
    # Only what followed the flag: the mode has its own --host and --port.
    assert seen == [["--root", str(tmp_path / "study"), "--name", "Proofs", "--port", "34905"]]


def test_without_the_flag_the_launcher_still_parses_its_own_arguments() -> None:
    launcher = load_launcher()
    args = launcher.parse_args(["--host", "127.0.0.1", "--port", "8765"])
    assert (args.host, args.port, args.reload) == ("127.0.0.1", 8765, False)


def test_the_standalone_mode_is_reachable_through_the_launcher_help() -> None:
    launcher = load_launcher()
    with pytest.raises(SystemExit) as exit_info:
        launcher.main(["--standalone", "--help"])
    assert exit_info.value.code == 0


def test_the_packaged_binary_names_the_standalone_module() -> None:
    bundle_script = SERVER_ROOT.parent / "extension" / "scripts" / "bundle-sidecar-binary.mjs"
    assert '"app.standalone"' in bundle_script.read_text(encoding="utf-8")
