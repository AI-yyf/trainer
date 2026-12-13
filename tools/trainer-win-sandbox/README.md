# `trainer-win-sandbox`

Native Windows OS kernel sandbox helper for Trainer's `library_exec` and `project_verify` lanes.

## Security Model

- Runs child processes under a Windows **AppContainer** security token (`CreateAppContainerProfile` + `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES`) with **zero capabilities** (`CapabilityCount = 0`), blocking all outbound and loopback (`127.0.0.1`) network access at the Windows kernel level.
- Grants explicit minimal NTFS ACLs only to the scoped `--ro` / `--rw` paths and applies explicit `DENY_ACCESS` ACEs to protected subpaths (`Identity/`, `.trash/`, `.trainer-runtime/`).
- Binds the child process tree into a Win32 **Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS`) so timeouts and crashes terminate all descendants atomically.
- Zero external runtime dependencies (no Docker, no WSL2, no Administrator privileges required; works on Windows 10/11 Home & Pro).

## Build (Windows)

```bash
cargo build --release --manifest-path tools/trainer-win-sandbox/Cargo.toml
```

Place `trainer-win-sandbox.exe` next to `trainer-sidecar.exe` (handled automatically by `extension/scripts/bundle-sidecar-binary.mjs` and `.github/workflows/release.yml` on `windows-latest`).
