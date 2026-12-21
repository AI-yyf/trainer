"""Install the built personal browser service for the current macOS login."""

from __future__ import annotations

import json
import os
import platform
import plistlib
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from subprocess import CalledProcessError


PERSONAL_SERVICE_LABEL = "local.trainer.browser"
PERSONAL_SERVICE_PORT = "34880"


def personal_launch_agent_job(runtime: Path) -> dict[str, object]:
    """The LaunchAgent job that keeps the personal browser service running.

    This service exists so the browser can add what it shows to the library, and
    the extension forwards only the URL: the sidecar does the downloading. Say
    so explicitly instead of inheriting the sidecar's server default, which
    would make every capture fail.
    """
    logs_dir = runtime.parent / "logs"
    return {
        "Label": PERSONAL_SERVICE_LABEL,
        "ProgramArguments": [str(runtime / "trainer-sidecar"), "--standalone", "--port", PERSONAL_SERVICE_PORT],
        "EnvironmentVariables": {"TRAINER_ENABLE_NETWORK_FETCH": "1"},
        "StandardOutPath": str(logs_dir / "sidecar.out.log"),
        "StandardErrorPath": str(logs_dir / "sidecar.err.log"),
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 10,
        "Umask": 0o077,
    }


BOOTSTRAP_ATTEMPTS = 6
# launchd answers 5 while the job it just booted out is still going away and 17 while the
# label is still held; both clear on their own, so both are worth waiting out.
BOOTSTRAP_RETRYABLE = (5, 17)


def _launchctl_failure(verb: str, result: subprocess.CompletedProcess[str]) -> str:
    """What launchd said, or at least which verb failed and with what code."""
    detail = str(result.stderr or "").strip()
    return f"launchctl {verb} failed ({result.returncode})" + (f": {detail}" if detail else "")


def _replace_plist(plist: Path, data: bytes) -> str:
    """Swap the plist's contents in one step; return "" or why that could not be done.

    ``os.replace`` either swaps the whole file or leaves the old one in place, so a
    reason returned here means nothing on disk changed — and the temporary file this
    wrote is removed rather than left beside the plist launchd reads. A plist that is
    a symlink keeps its link: the file it points at is the one that gets swapped.
    """
    target = plist.resolve()
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as temp:
        temp.write(data)
    try:
        os.replace(temp.name, target)
    except OSError as error:
        Path(temp.name).unlink(missing_ok=True)
        return str(error.strerror or error)
    return ""


def _bootstrap(launchctl: str, domain: str, plist: Path) -> subprocess.CompletedProcess[str]:
    """Register the plist on disk, waiting out launchd's delay in releasing the label."""
    for attempt in range(BOOTSTRAP_ATTEMPTS):
        result = subprocess.run([launchctl, "bootstrap", domain, str(plist)], capture_output=True, text=True)
        if result.returncode not in BOOTSTRAP_RETRYABLE:
            return result
        if attempt < BOOTSTRAP_ATTEMPTS - 1:
            # bootout can return before launchd has finished releasing the label.
            time.sleep(1)
    return result


def _is_registered(launchctl: str, target: str) -> bool:
    """Whether launchd has this job right now, whatever the plist on disk says."""
    return subprocess.run([launchctl, "print", target], capture_output=True).returncode == 0


def _previous_job_problem(previous: bytes, label: str) -> str:
    """Why the plist this run replaced could not be registered again, or "" when it could."""
    try:
        job = plistlib.loads(previous)
    except Exception as error:  # plistlib raises unrelated types for XML, binary and junk
        return f"it is not a readable plist ({type(error).__name__})"
    if not isinstance(job, dict):
        return "it is not a job definition"
    if job.get("Label") != label:
        return f"it defines {job.get('Label')!r} rather than {label}"
    arguments = job.get("ProgramArguments")
    if "ProgramArguments" in job and not isinstance(arguments, list):
        return f"its ProgramArguments {arguments!r} is not a list"
    # launchd runs ProgramArguments when both keys are present; Program is deprecated.
    program = arguments[0] if isinstance(arguments, list) and arguments else job.get("Program")
    if not isinstance(program, str) or not program.strip():
        return f"its program {program!r} is not a path"
    if not Path(program).is_absolute():
        return f"its program {program!r} is not an absolute path"
    if not Path(program).is_file():
        return f"its program {program!r} is not on disk"
    if not os.access(program, os.X_OK):
        return f"its program {program!r} is not executable"
    return ""


def _undo_this_run(
    launchctl: str,
    domain: str,
    label: str,
    plist: Path,
    previous: bytes | None,
    *,
    was_registered: bool,
    still_loaded: bool,
) -> str:
    """Take back what this run changed, and say what state that leaves the service in.

    ``previous`` is the plist as it was on disk, which is not proof of what launchd
    had loaded: it can be missing, unreadable, a different job, or point at a
    program that is gone. Each of those leaves the service somewhere different, so
    each gets its own sentence instead of a promise that it is running again.
    ``was_registered`` is whether launchd had the job before this run and
    ``still_loaded`` whether it has it now; a job that was never registered is not
    started on the user's behalf.
    """
    put_back = ""
    if previous is None:
        on_disk = "the plist on disk is the one this run wrote, which launchd has not loaded"
    else:
        put_back = _replace_plist(plist, previous)
        on_disk = (
            f"the previous plist could not be put back ({put_back}), so the plist on disk is the one this run wrote"
            if put_back
            else "the previous plist is back on disk"
        )
    if still_loaded:
        return f"launchd still runs the definition it already had, and {on_disk}"
    if previous is None:
        return f"{label} is not registered, and there was no plist on disk to put back"
    if put_back:
        # Registering now would register this run's definition, which is not what was asked.
        return f"{label} is not registered: {on_disk}"
    problem = _previous_job_problem(previous, label)
    if problem:
        return f"{label} is not registered: {on_disk} but it cannot run as this job ({problem})"
    if not was_registered:
        return f"{label} is not registered: {on_disk}, and it was not registered before this run either"
    restored = _bootstrap(launchctl, domain, plist)
    if restored.returncode == 0:
        return f"the previous definition of {label} is registered again"
    return (
        f"{label} is not registered: {on_disk} but launchd refused it "
        f"({_launchctl_failure('bootstrap', restored)})"
    )


def register_personal_service(
    launchctl: str,
    domain: str,
    label: str,
    plist: Path,
    *,
    previous: bytes | None = None,
) -> None:
    """Make the plist on disk the job launchd actually runs.

    ``launchctl kickstart`` restarts the definition launchd already loaded and
    never reads the file again, so a plist that was edited and only kickstarted
    keeps its old environment — and this installer would print success while
    every capture still failed. Re-registering from disk is the only way to make
    the written job the loaded job, so it is the only path here.

    Booting the job out is what makes that possible, so every failure undoes what
    this run changed — ``previous`` goes back on disk, and a job this run took out
    is registered again from it — and then says where that left the service.
    """
    target = f"{domain}/{label}"
    was_registered = _is_registered(launchctl, target)
    if was_registered:
        released = subprocess.run([launchctl, "bootout", target], capture_output=True, text=True)
        if released.returncode != 0:
            # A bootout also fails when the job is already gone, so ask again rather
            # than tell the user launchd runs a definition it no longer has.
            raise SystemExit(
                f"{_launchctl_failure('bootout', released)}; the definition this run wrote is not in effect. "
                + _undo_this_run(
                    launchctl,
                    domain,
                    label,
                    plist,
                    previous,
                    was_registered=True,
                    still_loaded=_is_registered(launchctl, target),
                )
            )
    result = _bootstrap(launchctl, domain, plist)
    if result.returncode != 0:
        # A refused bootstrap can also mean launchd still has the job (it reports 17
        # for an existing label), so ask again rather than assume it is unregistered.
        raise SystemExit(
            f"{_launchctl_failure('bootstrap', result)}; the definition this run wrote is not in effect. "
            + _undo_this_run(
                launchctl,
                domain,
                label,
                plist,
                previous,
                was_registered=was_registered,
                still_loaded=_is_registered(launchctl, target),
            )
        )


def main() -> None:
    if sys.platform != "darwin":
        raise SystemExit("Use npm run standalone on this platform.")
    repo = Path(__file__).resolve().parents[1]
    arch = {"arm64": "arm64", "x86_64": "x64"}[platform.machine()]
    native = repo / "extension" / "bundled" / "bin" / f"darwin-{arch}"
    bundle = repo / "extension" / "browser-capture"
    if not (native / "trainer-sidecar").is_file() or not (bundle / "sidepanel" / "sidepanel.html").is_file():
        raise SystemExit("Build the extension and its native sidecar before installing.")

    trainer = Path.home() / ".trainer"
    personal = trainer / "browser"
    runtime = personal / "runtime"
    logs_dir = personal / "logs"
    capture = trainer / "browser-capture"
    # Only this login may walk into this tree: the pairing token, the captured pages
    # and the sidecar itself all live here, and mkdir's mode covers the leaf only.
    for directory in (trainer, personal, runtime, logs_dir, capture):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Reserve this installation for the personal service even during first startup.
    # The sidecar atomically publishes its actual port and pairing token when ready.
    descriptor = capture / "browser-home.json"
    if not descriptor.exists():
        with tempfile.NamedTemporaryFile("w", dir=capture, delete=False) as seed:
            json.dump(
                {"workspaceId": "trainer-browser-personal", "baseUrl": f"http://127.0.0.1:{PERSONAL_SERVICE_PORT}"},
                seed,
            )
        os.replace(seed.name, descriptor)
    # Keep rsync before plist replacement and launchd registration to preserve
    # the test_standalone.py failure-atomicity contract (launchctl is untouched
    # on rsync or plist write failure). Use --delay-updates where supported?
    # Note: macOS openrsync/rsync atomic temp-file swap minimizes mid-read windows.
    try:
        subprocess.run(["/usr/bin/rsync", "-a", "--delete", "--delay-updates", f"{native}/", f"{runtime}/"], check=True)
        subprocess.run([
            "/usr/bin/rsync", "-a", "--delete", "--exclude=browser-home.json", "--exclude=bootstrap-pair.json",
            f"{bundle}/", f"{capture}/",
        ], check=True)
    except CalledProcessError as error:
        # A half-synced tree is not something launchd should be pointed at, and a
        # traceback is not what the user needs to read.
        raise SystemExit(
            f"could not sync the personal service files ({error}); nothing was registered, "
            f"and the files under {trainer} may be partly replaced"
        ) from None
    finally:
        # rsync -a restores the modes of what it copies, so the tree is tightened after
        # the sync rather than before it — and after a failed one too, because half of
        # it may already be this build's. Tightening is best effort: an OSError here
        # would replace the sentence above with a traceback, which is worse.
        for directory in (trainer, personal, runtime, logs_dir, capture):
            try:
                os.chmod(directory, 0o700)
            except OSError:
                pass
    # The restored definition is checked before it is registered; the one this run
    # installs gets the same check, so a build that cannot be exec'd is not registered.
    sidecar = runtime / "trainer-sidecar"
    if not sidecar.is_file() or not os.access(sidecar, os.X_OK):
        raise SystemExit(
            f"{sidecar} is not an executable file after the sync; nothing was registered, "
            f"but the files under {trainer} were already replaced"
        )

    label = PERSONAL_SERVICE_LABEL
    domain = f"gui/{os.getuid()}"
    agents = Path.home() / "Library" / "LaunchAgents"
    agents.mkdir(parents=True, exist_ok=True)
    plist = agents / f"{label}.plist"
    previous = plist.read_bytes() if plist.is_file() else None
    written = _replace_plist(plist, plistlib.dumps(personal_launch_agent_job(runtime)))
    if written:
        # The sidecar files above were already synced, so only the job is untouched.
        raise SystemExit(
            f"could not write {plist} ({written}); the job definition and its registration are unchanged, "
            f"but the files under {trainer} were already synced"
        )
    try:
        register_personal_service("/bin/launchctl", domain, label, plist, previous=previous)
    except SystemExit as failure:
        # launchd was asked only after the files were replaced, so say so here too:
        # the undo inside the registrar puts the job back, not the files.
        if not isinstance(failure.code, str):
            raise
        raise SystemExit(f"{failure}; the files under {trainer} were already synced") from None
    print(f"Personal service registered. Browser extension: {capture}")


if __name__ == "__main__":
    main()
