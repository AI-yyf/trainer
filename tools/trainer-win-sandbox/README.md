# `trainer-win-sandbox`

Native Windows OS kernel sandbox helper for Trainer's `library_exec` and `project_verify` lanes.

## Current Fail-Closed Status (`ephemeral-sid-v2` Required)

`server/app/platform/process.py` (`windows_appcontainer_bin()`) currently **fails closed** (`return None`) unless `trainer-win-sandbox.exe --probe` exits `0` AND prints `ephemeral-sid-v2` on stdout.

The legacy `v1` helper in `src/main.rs` is **disabled by default** because it:
- reuses a single machine-wide AppContainer SID (`Trainer.KernelSandbox.v1`),
- mutates NTFS DACLs permanently without revoking them on exit (enabling cross-lane `project_verify` → `library_exec` reads and cross-workspace `<LibraryRoot>` access), and
- silently skips `--deny` for protected directories (`.trash`, `trash`, `Identity`, `.trainer/runtime`) that do not exist yet.

Before re-enabling on Windows CI, `src/main.rs` must be upgraded to `ephemeral-sid-v2`:
1. Create a per-run ephemeral AppContainer profile SID (and delete it on exit).
2. Snapshot/apply minimal ACLs and reliably `REVOKE_ACCESS` in a drop guard on exit/error.
3. Pre-create or explicitly protect non-existent `--deny` targets and emit `ephemeral-sid-v2` on `--probe`.

## Build (Windows)

```bash
cargo build --release --manifest-path tools/trainer-win-sandbox/Cargo.toml
```

Place `trainer-win-sandbox.exe` next to `trainer-sidecar.exe` (handled automatically by `extension/scripts/bundle-sidecar-binary.mjs` and `.github/workflows/release.yml` on `windows-latest`).
