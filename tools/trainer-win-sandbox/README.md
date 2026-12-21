# `trainer-win-sandbox` (`ephemeral-sid-v2`)

Native Windows OS kernel sandbox helper for Trainer's `library_exec` and `project_verify` lanes.

## Security Contract (`ephemeral-sid-v2`)

- **Fresh Ephemeral AppContainer SID**: Every invocation creates a unique profile (`Trainer.<mode>.<scope>.<pid>.<nonce>`, capped at 64 ASCII characters) via `CreateAppContainerProfile` — zero global SID reuse across workspaces or lanes.
- **Pre-created Deny Targets**: Missing `--deny` directories whose parent already exists are pre-created via `precreate_deny_dir` before applying explicit NTFS `DENY_ACCESS` ACEs so the child process cannot create `.trash`, `Identity`, or `.trainer-runtime` after launch.
- **Deterministic Cleanup (`AclGuard`)**: On normal exit, spawn error, or console ctrl signal (`SetConsoleCtrlHandler`), `Drop` revokes the ephemeral SID via `REVOKE_ACCESS`, removes any empty placeholder `--deny` directories it created, deletes the AppContainer profile (`DeleteAppContainerProfile`), and frees the SID.
- **Kill-on-close Job Object**: Limits active processes to `64` and terminates the entire child process tree on exit or cancellation.
- **Fail-closed Probe Gate**: `server/app/platform/process.py` (`windows_appcontainer_bin()`) and `extension/scripts/bundle-sidecar-binary.mjs` both require `trainer-win-sandbox.exe --probe` to exit `0` and emit `ephemeral-sid-v2` on stdout. If missing or outdated, `library_exec` fails closed (bare `echo` only) and `project_verify` reports `sandbox_backend: "none"`.

## Build & Verify (Windows)

```bash
cargo test --manifest-path tools/trainer-win-sandbox/Cargo.toml
cargo build --release --manifest-path tools/trainer-win-sandbox/Cargo.toml
tools/trainer-win-sandbox/target/release/trainer-win-sandbox.exe --probe
```

CI on `windows-latest` compiles, unit-tests, probes `ephemeral-sid-v2`, validates `--rw`/`--ro`/`--deny` enforcement, and checks `icacls` leaves zero residual ephemeral SIDs.
