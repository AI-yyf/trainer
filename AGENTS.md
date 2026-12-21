# AGENTS.md — Trainer Engineering & Architecture Guide

Trainer is a VS Code learning coach built on a **Pi-inspired minimal runtime spine** paired with **Trainer-native pedagogical primitives**:

1. **Asymmetric Dual-Space Authority**:
   - `<ProjectRoot>` (learner's codebase): **strictly read-only** (`project_read`, `project_verify`). The learner authors project edits; Trainer inspects, diagnoses, and verifies. `CodeToolchainPlanner` (`server/app/features/verify/verifiers.py`) dispatches real read-only verification across Python, TypeScript, JavaScript, Go, Rust, C, and C++ with all compiler/build caches forced inside `<LibraryRoot>` so `<ProjectRoot>` stays byte-clean; `EvaluationPipeline.evaluate` (`server/app/features/verify/pipeline.py`) always runs inside an owned `TemporaryDirectory` while `run_bounded_sandboxed_command` (`server/app/features/verify/runner_process.py`) wraps `CheckCommand.project_root` in a read-only OS kernel sandbox on macOS (`sandbox-exec`), Linux (`bwrap`), and Windows when `trainer-win-sandbox.exe` passes `--probe` with `ephemeral-sid-v2` (otherwise honestly reporting `sandbox_backend="none"` — temp-directory isolation only); `LocalRubricReviewer` and `StructuredLLMRubricReviewer` grade strictly against learner submissions (never anchor text).
   - `<LibraryRoot>` (managed study sandbox): **full autonomous read/write/edit/exec** (`library_read`, `library_write`, `library_exec`) with soft-delete recovery (`trash/<timestamp>-<id>/` in the sandbox lane, `.trash/` in the library carrier lane) and non-destructive SQLite FTS5 indexing (preserving original code/source files on disk).
   - Outside both spaces the coach gets focused tools (`web_fetch`, `learning_inspect`, and dedicated learning-state tools).
   - `library_exec` runs **only under an OS kernel sandbox** (macOS `sandbox-exec` Seatbelt / Linux `bwrap` / Windows `trainer-win-sandbox.exe` `ephemeral-sid-v2` AppContainer with per-run SID, pre-created `--deny` dirs, and `REVOKE_ACCESS` drop cleanup) and fails closed when none passes probe — a bare `echo` is the sole exception, because the PEP 578 `sys.addaudithook` guard is ordinary Python inside the child's own process and cannot bound an interpreter. The kernel profile also refuses helpers that act through system daemons (`open`, `launchctl`, `security`, …) and keeps trash read-only; treat both the hook and the static command validator as defense-in-depth, never as the boundary.
   - Timeout and cancellation stop the whole process group (`os.killpg`, even after the leader exited) and drain its pipes for a bounded time; output is capped while it is read, and a stream that overruns the cap stops the process early.
   - The host's real backend is reported, never assumed: `library_exec_capability()` (`server/app/llm/tool_primitives.py`) is the single source of truth, the `library_exec` tool schema states the limitation when no kernel sandbox exists (so the model does not plan around a command it cannot run), and the sandbox capability summary (`server/app/features/library/sandbox/operations.py`) reports `skill_manifest_status`, `skill_runtime_status`, and `network_execution_status` as `unavailable` with `kernel_sandbox_unavailable` instead of advertising an exec lane the host does not have.
2. **Pi-Style Harness & Prompt Discipline**:
   - The session-invariant prefix (`build_static_coaching_prefix`, defined in `server/app/llm/prompt_domains/messages_and_turn_signals.py` and re-exported by `llm/prompts.py`) sits at byte 0 of `messages[0]` so LLM Prompt KV Caches stay warm across turns and skill activations. "Invariant" means *no per-turn state*: the prefix is a pure function of `(SOUL.md contents, response_language, agent_loop_enabled)`, while per-turn `answer_mode` overrides render in Tier 3 (`## Turn Answer Mode Override`) without mutating Tier 2 durable `answer_policy`. The resource-composer `analyze` lane is a known exception — it builds its own system prompt from the retrieved excerpts and never prepends this prefix, so it has no prefix cache.
   - `server/app/llm/harness.py` & `server/app/llm/agent_loop.py` split tool outputs into `{ llm_content, ui_details }`, apply 65%/35% Head+Tail truncation, feed real 4-protocol `ProviderUsage` (`OpenAI`, `Responses`, `Anthropic`, `Gemini`) into compaction, and support mid-batch `steering` interruption.
   - `server/app/llm/harness_memory_extraction.py` and `server/app/features/learning/memory/personal_memory.py` extract all 5 `PersonalMemoryKind` categories over 65%/35% Head+Tail conversation excerpts, record dedup digests only after successful extraction, and consolidate bilingual near-duplicates / supersede conflicting `model_inferred` entries automatically.
   - `server/app/api/routes/browser_chat.py` dispatches allowlisted paired-bearer requests directly in-process over ASGI (`_build_inprocess_scope` + `dispatch_json`) without `httpx.ASGITransport` self-proxy roundtrips.
   - Streaming paths keep only minimal safety holdback for incomplete tokens/tags (`_stream_holdback_chars` in `llm/coaching_replies.py`: 8 for Chinese, 12 otherwise), while normal teaching responses freely show full derivations and code and only explicit `closed_book` recall turns withhold spoilers.
3. **Lean Frontend & Bundled Sidecar Parity**:
   - `extension/webview/tsconfig.json` compiles the production `src/` tree (`"include": ["src"]`), while `extension/webview/tsconfig.preview.json` typechecks the relocated dev/test preview harness under `extension/webview/preview/`.
   - Browser-only preview mocks (`extension/webview/preview/browserSidecar.ts` / `browserPreviewHarness.ts`) are kept outside `extension/webview/src/` and reachable only through separate Vite entries (`vscode-preview.html`, the side panel, the test entry), never from the VS Code webview entry; `.vscodeignore` keeps them out of the VSIX.
   - `extension/bundled/server/` is a gitignored build artifact mirrored from `server/` via `npm run sync:server --prefix extension` (and `npm run build`).

## Repository Layout

- `packages/contract/` — Generated OpenAPI 3.1 contract (`openapi.v1.json`) and `openapi-typescript` / `openapi-fetch` client (`src/schema.d.ts`, `src/client.ts`) for converged `/v1/<feature>/*` routes (`<= 60` routes, zero overlap).
- `server/app/` — FastAPI sidecar organized around pure infrastructure (`platform/`: `db.py`, `http_safe.py`, `llm_client.py`, `locking.py`, `process.py`, `singleflight.py`, `version.py`) and 7 vertical slices (`features/`: `coach/`, `learning/`, `library/`, `verify/`, `workspace/`, `providers/`, `browser_bridge/`) alongside ongoing consolidation from `api/`, `llm/`, and `core/`. `pydantic-ai-slim` is used for schema-validated structured LLM calls (`features/verify/rubric_agent.py`) and the opt-in structured lane (`platform/llm_client.py`). Server-side Cookie vault and headless CDP browser (`browser_cookies.py`, `browser_fetch.py`) and `python-lsp-server` (`analysis_adapter.py`) are permanently removed.
- `extension/src/` — Zero-`node_modules` self-contained VS Code Extension Host (`host/`: `webviewHostController.ts`, zero-dependency `sidecarManager.ts`, `languageFeatures.ts`, `workspaceTrustAndRoots.ts`; `features/pdf/` powered by staged `dist/pdfjs/{pdf.mjs,pdf.worker.mjs}` from `pdfjs-dist`).
- `extension/webview/src/` — React Webview UI (Zustand + Zod + Shiki + KaTeX + Mermaid + `@tanstack/react-table` + `features/coach/coachUiStore.ts`, being migrated slice-by-slice onto `@trainer/contract` with zero dual-track leftovers).
- `shared/src/` — Shared TypeScript types and cross-surface contracts.
- `remote-extension/` — Lightweight Remote-SSH workspace companion with strict allowlist verification runner and encoded URI multi-root resolution.
- `scripts/verify-architecture-guardrails.mjs` — CI guardrail enforcing `/v1/` route ceiling (`<= 60`), zero `# type: ignore`, OpenAPI schema presence, and permanent removal of deprecated/high-risk legacy modules.

## Standard Verification Gates

```bash
# 1. Stage gitignored build-time sidecar mirror into extension/bundled/server
npm run sync:server --prefix extension

# 2. Python lint, static types, and backend unit/integration suite
server/.venv/bin/ruff check server/app server/tests
npm run verify:server-pyright  # pyright over server/app and server/tests: zero errors, no type: ignore
server/.venv/bin/pytest server/tests -q

# 3. Full TypeScript check (Webview + Extension), i18n, copy vocabulary, production build, then extension host tests
npm run check
npm run verify:i18n
npm run verify:copy-vocabulary
npm run build
npm run test:extension
```

`npm run build` has to precede `npm run test:extension`: the host tests load `extension/dist`, so running them against a stale `dist` produces failures that no source change explains. `npm run verify` (`scripts/verify-workspace.mjs`) and CI (`.github/workflows/cross-platform-verify.yml`) already run them in this order; `npm run check` also runs the stale-source-artifact gate, which fails when a compiled `.js`/`.d.ts` sits beside the authored TypeScript source it shadows.

Run each gate un-piped (or check `$pipestatus`): a trailing `| tail` hides a non-zero exit, and a piped `npm run test:extension` reported success while one test had failed.

## Architecture Guardrails (Phase 6)

`npm run check` runs three architecture gates before the TypeScript checks, so a contract or size regression fails on the same command that already guards stale artifacts:

- `scripts/verify-architecture-guardrails.mjs` — `/v1/` contract stays within the 60-route budget with zero duplicate operations, the generated `packages/contract/src/schema.d.ts` exists, no `# type: ignore` reappears in `server/app` or `server/tests`, and the removed legacy modules (Cookie vault, headless CDP, `analysis_adapter.py`, `pdf_viewer.py`, …) stay deleted.
- `scripts/verify-new-code-file-size.mjs` — new code is capped at 400 lines per file across every authored source root (`server/app`, `server/tests`, `shared/src`, `extension/src`, `extension/webview/src`, `remote-extension/src`, `browser-extension`). Pre-existing oversized files are recorded in `scripts/source-file-size-baseline.json` and may only shrink; `--update` tightens a ceiling, `--bootstrap` writes the first baseline and refuses to run twice. Files this refactor itself added above the ceiling are listed under `refactorDebt` and stay capped until they are split.
- `scripts/verify-contract-drift.mjs` — regenerates `schema.d.ts` from `openapi.v1.json` with the repository's own `openapi-typescript` (offline, cross-platform) and fails on any drift.

The backend suite carries the dependency half of the same guardrail in `server/tests/test_architecture_dependency_guardrails.py`: every third-party import in `server/app` must come from a distribution `server/pyproject.toml` declares, every declared dependency must be installed at a satisfying version, `server/requirements.txt` (the install path the READMEs document) must match `pyproject.toml`, and any `pydantic_ai.*` submodule the app imports must actually import — which is what catches a half-migrated LLM layer whose provider extra is missing.

`server/tests/test_frozen_sidecar_packaging_guardrails.py` closes the same loop for the packaged binary, parsing the real `extension/scripts/bundle-sidecar-binary.mjs`: a module the app only reaches through `importlib.import_module` / `optional_import` must be a `--hidden-import` (or statically imported somewhere), an optional import of something no declared dependency provides is dead code, and no declared dependency may need a module the build passes to `--exclude-module` at import time. That last rule is what keeps `trafilatura` and `markitdown` importable in the frozen sidecar.

`server/tests/test_frozen_sidecar_metadata_guardrails.py` covers the metadata half of the same loop: PyInstaller bundles modules but not `.dist-info`, so a distribution that reads its own metadata while being imported dies with `PackageNotFoundError` in the frozen sidecar while every source-level gate stays green. The test simulates that frozen environment and requires every such distribution to be named in `--copy-metadata`.


