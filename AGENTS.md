# AGENTS.md — Trainer Engineering & Architecture Guide

Trainer is a VS Code learning coach built on a **Pi-inspired minimal runtime spine** paired with **Trainer-native pedagogical primitives**:

1. **Asymmetric Dual-Space Authority**:
   - `<ProjectRoot>` (learner's codebase): **strictly read-only** (`project_read`, `project_verify`). The learner authors project edits; Trainer inspects, diagnoses, and verifies. `CodeToolchainPlanner` (`server/app/evaluator/verifiers.py`) dispatches real read-only verification across Python, TypeScript, JavaScript, Go, Rust, C, and C++ with all compiler/build caches forced inside `<LibraryRoot>` so `<ProjectRoot>` stays byte-clean; `EvaluationPipeline.evaluate` (`server/app/evaluator/service.py`) always runs inside an owned `TemporaryDirectory` while `run_bounded_sandboxed_command` (`server/app/evaluator/runner_process.py`) wraps `CheckCommand.project_root` in a read-only OS kernel sandbox (`sandbox-exec` / `bwrap`); `LocalRubricReviewer` grades strictly against learner submissions (never anchor text).
   - `<LibraryRoot>` (managed study sandbox): **full autonomous read/write/edit/exec** (`library_read`, `library_write`, `library_exec`) with soft-delete recovery (`trash/<timestamp>-<id>/` in the sandbox lane, `.trash/` in the library carrier lane) and automatic SQLite FTS5 indexing.
   - Outside both spaces the coach gets only `web_fetch` (network) and `learning_inspect` / `learning_action` (learning state). These 8 names are the complete tool surface; each takes an `action` argument.
   - `library_exec` runs **only under an OS kernel sandbox** (macOS `sandbox-exec` Seatbelt / Linux `bwrap`) and fails closed when neither exists — a bare `echo` is the sole exception, because the PEP 578 `sys.addaudithook` guard is ordinary Python inside the child's own process and cannot bound an interpreter. The kernel profile also refuses helpers that act through system daemons (`open`, `launchctl`, `security`, …) and keeps trash read-only; treat both the hook and the static command validator as defense-in-depth, never as the boundary.
   - Timeout and cancellation stop the whole process group (`os.killpg`, even after the leader exited) and drain its pipes for a bounded time; output is capped while it is read, and a stream that overruns the cap stops the process early.
   - The host's real backend is reported, never assumed: `library_exec_capability()` (`server/app/llm/tool_primitives.py`) is the single source of truth, the `library_exec` tool schema states the limitation when no kernel sandbox exists (so the model does not plan around a command it cannot run), and the sandbox capability summary (`server/app/sandbox/operations.py`) reports `skill_manifest_status` / `skill_runtime_status` as `unavailable` with `kernel_sandbox_unavailable` instead of advertising an exec lane the host does not have.
2. **Pi-Style Harness & Prompt Discipline**:
   - The session-invariant prefix (`build_static_coaching_prefix`, defined in `server/app/llm/prompt_domains/messages_and_turn_signals.py` and re-exported by `llm/prompts.py`) sits at byte 0 of `messages[0]` so LLM Prompt KV Caches stay warm across turns and skill activations. "Invariant" means *no per-turn state*: the prefix is a pure function of `(SOUL.md contents, response_language, agent_loop_enabled)`, while per-turn `answer_mode` overrides render in Tier 3 (`## Turn Answer Mode Override`) without mutating Tier 2 durable `answer_policy`. The resource-composer `analyze` lane is a known exception — it builds its own system prompt from the retrieved excerpts and never prepends this prefix, so it has no prefix cache.
   - `server/app/llm/harness.py` & `server/app/llm/agent_loop.py` split tool outputs into `{ llm_content, ui_details }`, apply 65%/35% Head+Tail truncation, feed real 4-protocol `ProviderUsage` (`OpenAI`, `Responses`, `Anthropic`, `Gemini`) into compaction, and support mid-batch `steering` interruption.
   - `server/app/llm/harness_memory_extraction.py` and `server/app/memory/personal_memory.py` extract all 5 `PersonalMemoryKind` categories over 65%/35% Head+Tail conversation excerpts, record dedup digests only after successful extraction, and consolidate bilingual near-duplicates / supersede conflicting `model_inferred` entries automatically.
   - `server/app/api/routes/browser_chat.py` dispatches allowlisted paired-bearer requests directly in-process over ASGI (`_build_inprocess_scope` + `dispatch_json`) without `httpx.ASGITransport` self-proxy roundtrips.
   - Streaming paths keep only minimal safety holdback for incomplete tokens/tags (`_stream_holdback_chars` in `llm/coaching_replies.py`: 8 for Chinese, 12 otherwise), while normal teaching responses freely show full derivations and code and only explicit `closed_book` recall turns withhold spoilers.
3. **Lean Frontend & Bundled Sidecar Parity**:
   - `extension/webview/tsconfig.json` compiles the full `src/` tree (`"include": ["src"]`).
   - Browser-only preview mocks (`browserSidecar.ts` / `browserPreviewHarness.ts`) are reachable only through separate Vite entries (`vscode-preview.html`, the side panel, the test entry), never from the VS Code webview entry; `.vscodeignore` keeps their chunks out of the VSIX.
   - Whenever files under `server/` change, mirror them into `extension/bundled/server/` via `npm run sync:server --prefix extension`.

## Repository Layout

- `server/app/` — FastAPI sidecar (`llm/`, `evaluator/`, `training/`, `memory/`, `resources/`, `sandbox/`, `skills/`).
- `extension/src/` — VS Code Extension Host lifecycle, commands, and sidecar process manager.
- `extension/webview/src/` — React Webview UI (Chat, Resources, Training/Plan drawer, Settings).
- `shared/src/` — Shared TypeScript types and cross-surface contracts.
- `remote-extension/` — Lightweight Remote-SSH workspace companion.

## Standard Verification Gates

```bash
# 1. Mirror server sources into extension/bundled/server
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
