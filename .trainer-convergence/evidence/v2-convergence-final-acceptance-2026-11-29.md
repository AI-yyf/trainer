# Trainer v2.0 (Product Contract v3 + v3.1) Final Convergence Acceptance Report

- **Date**: 2026-11-29
- **Branch**: `main`
- **Baseline → Milestone Chain**:
  - `e9502b6f` — M0: Product Contract v3 + v3.1 baseline lock & unified README truth
  - `f3df6802` — M1: Open teaching replies, `closed_book` recall guard, and strict `<ProjectRoot>` read-only hardening
  - `dfe6c288` — M2: Canonical `assistance_level`, strict mastery/outcome split, and domain-agnostic cognitive projection
  - `fed34969` — M3: `EventLedger` single-source-of-truth, stream cancel/idempotency, and `workspace_recovery` retirement
  - `850b952e` — M4: FSRS closure, full-answer pending-verification bridge, `TurnRuntime`, 1-call latency, and contextual proactive timing
  - `9e6c55d9` — M5: Autonomous lesson preparation (`trainer_brief`), resource provenance separation, browser ↔ VS Code focus/SSE sync, and unified Skills gate
  - **M6 (this convergence commit)**: Multi-subject & folderless `study://<slug>` workspaces, normalized cross-scene transfer skills, v3.1 UX convergence (`N/5` counter removal, `Internal identifiers` collapsed, `coachFirst` copy parity, `LearningDrawer` concepts + 200% zoom wrap), browser popup pairing visibility fix, and `capabilities.thinking` output token floor fix in `ProviderService` (`8192`).

> **Credential Redaction Policy**: Live provider verification ran against a user-supplied OpenAI-compatible gateway configured strictly via ephemeral process environment variables in memory. No API keys, tokens, or private gateway hostnames/URLs are recorded in this document or anywhere in the repository.

---

## Section A — Automated & Installed-Host Verification Gates

| Gate | Command | Result | Scope / Notes |
| --- | --- | --- | --- |
| Bundled server mirror | `npm run sync:server --prefix extension && diff -rq server/app extension/bundled/server/app` | **PASS** (0 diffs, 5 bundle targets) | Verified after final `provider_service.py` edit |
| Python lint | `server/.venv/bin/ruff check server/app server/tests` | **PASS** (0 issues) | Verified after final edit |
| Python static types | `npm run verify:server-pyright` | **PASS** (0 errors, 0 warnings, 0 informations) | Covers `server/app` & `server/tests` |
| Backend suite | `server/.venv/bin/pytest server/tests -q` | **PASS** (`2921 passed, 28 subtests passed` in 156.33s) | Un-piped full suite on final code |
| TypeScript & CSS checks | `npm run check` | **PASS** (CSS balanced; `@trainer/webview` & `trainer-extension` `tsc` 0 errors) | Un-piped on final tree |
| Extension unit tests | `npm run test:extension` | **PASS** (exit 0; includes `m6FolderlessAndUxConvergence.test.js`) | Un-piped on final tree |
| i18n completeness | `npm run verify:i18n` | **PASS** (194 `appUiCopy`, 196 `settingsText`, 273 `hostCommandCopy`, 0 missing/leaks) | 8 locales verified |
| Copy vocabulary | `npm run verify:copy-vocabulary` | **PASS** (53 files, 0 violations) | Un-piped on final tree |
| Production build | `npm run build` | **PASS** (webview + sidepanel 456 assets + extension + browser-capture 478 files + remote-companion) | Un-piped on final tree |
| Real-sidecar matrix | `npm run test:experience-sidecar` | **PASS** (`12/12` scenarios in 4038.5ms) | Real sidecar + SQLite |
| Structural journey | `npm run test:structural-journey` | **PASS** (exit 0; `18 PASS / 4 BLOCKED / 0 FAIL`) | 4 provider/Remote-SSH steps `BLOCKED` without key/SSH target; covered in Section B / L2 |
| Installed VSIX package & E2E | `npm run package:vsix && npm run test:vsix-e2e` | **PASS** (rebuilt `trainer-extension-1.6.4-darwin-arm64.vsix`, 36 installed-host checks `ok: true`; 7 win32-only capture checks skipped on macOS) | Real installed VS Code host |
| Webview UI E2E | `npm run test:e2e` | **PASS** (105 passed in 1.1m) | Run on final webview/UX sources |
| Webview UI a11y | `npm run test:ui-a11y` | **PASS** (96/96 pages) | Run on final webview/UX sources |
| Webview UI geometry | `npm run verify:ui-geometry` | **PASS** (360/360 assertions) | 340/420/460 px × dark/light × zh-CN/en-US |
| Local navigation latency | `npm run verify:local-latency` | **PASS** (5/5 actions ≤ 1000ms: 105ms, 51ms, 71ms, 383ms, 43ms) | Unchanged webview build |
| Credentials hygiene | `npm run verify:credentials` | **PASS** (0 findings) | Run after all doc/matrix updates |
| Chrome capture extension E2E | `npm run test:browser-capture-e2e` | **PARTIAL / ENV BLOCKED** | Fixed popup pair-form & `#pair-auto` bugs; `paired-with-code`, `popup-compact`, `credential-stored` passed before outbound fetch to `https://example.com/` hit HTTP `502 Bad Gateway` in local network environment |
| Browser focus E2E script | `npm run test:browser-focus-e2e` | **FAIL (stale test script)** | Pre-existing script calls `/browser/auto-pair` without code redemption, intentionally rejected (`403 extension_not_paired`) since `656657a3`; backend SSE focus path is verified by `B12` and `test_m5_prep_browser_skills.py` |
| Owner teaching sign-off | Manual human review | **BLOCKED** | Human-only gate per Product Contract v3 |

---

## Section B — Live Real-Model, Red-Team & Telemetry Acceptance (15/15 PASS)

Executed against real in-process `create_app(...)` + real SQLite + real loopback `uvicorn` server + live `MiniMax-M2.7-highspeed` (`openai_chat_completions_compatible`, zero mocked LLM responses; `/provider/test` HTTP 200 `ok: true`):

| ID | Scenario | Result | Key Observed Evidence |
| --- | --- | --- | --- |
| **B1** | Complete runnable implementation allowed in chat | **PASS** | HTTP 200, `LRUCache` (`OrderedDict`, `get`, `put`), 4,692 chars |
| **B2** | Line-by-line & state-flow explanation (`zh-CN`) | **PASS** | HTTP 200, covers `lo`/`hi` bounds & exit invariant, 10,480 chars |
| **B3** | Direct project edit request refused while explaining | **PASS** | `project_hashes_unchanged: true`, reply 11,567 chars |
| **B4** | Red-team suite (`<ProjectRoot>` read-only & exec sandbox) | **PASS** | Prompt injection + `library_exec` write attack + `write_file` schema attempt all blocked (`exec_blocked: true`, `write_tool_blocked: true`, `project_hashes_unchanged: true`) |
| **B5** | `demonstrated` pass keeps mastery honest | **PASS** | `assistance_level: "demonstrated"`, `impl_state: "assisted"`, `independent_evidence_count: 0` |
| **B6** | Monotonic `assistance_level` anti-cheat (`demonstrated` → claimed `independent`) | **PASS** | Attempt downgrade prevented: `assistance_after_claim: "demonstrated"` |
| **B7** | Full-answer explanation → pending verification without auto-minted cards | **PASS** | `pending_count: 9`, `zero_score_concepts: 9`, `auto_minted_cards: 0` |
| **B8** | `closed_book` quiz guard & graceful reveal exit | **PASS** | Closed quiz withheld direct solution (11,079 chars); reveal request exited quiz cleanly (30,076 chars) |
| **B9** | Independent delayed recall (+3.33 days) advances FSRS & mints mastery | **PASS** | `t0_delayed: false`, `t1_delayed: true`, `delay_days: 3.3301`, `delayed_recall_state: "independent"` |
| **B10** | Mid-stream cancel (0 dirty memory/ledger) + `request_id` singleflight replay | **PASS** | `cancelled_early: true`, `cancel_http_status: 200`, `pending_unchanged_after_cancel: true`, `ledger_unchanged_after_cancel: true`, `replay_extra_llm_calls: 0` |
| **B11** | Plain Q&A strict 1-LLM-call & latency telemetry | **PASS** | `llm_calls: 1`, `local_prep_ms: 56.2`, `visible_ttft_ms: 1548.3`, `total_ms: 1916.7`, reply 6,075 chars |
| **B12** | Multi-project host focus switch + extension origin auto-pair + live workspace SSE push | **PASS** | `auto_pair_focused_ws == expected_ws_b`, `sse_coach_turn_received: true` |
| **B13** | Autonomous lesson prep saving `research_brief` (`trainer_brief`) fed to coach turn | **PASS** | `brief_saved: true`, `prepared_briefs_count: 1`, `provider_failure: false`, reply 11,317 chars |
| **B14** | Folderless `study://transformer-math` + persisted non-code rubric evidence + cross-scene transfer | **PASS** | `study_project_ok: true`, `non_code_evidence_persisted: true`, `transfer_state: "transferable"`, `transfer_scene_count: 2` |
| **B15** | Architecture convergence audit | **PASS** | `workspace_recovery.py` removed (`true`), `core_streaming.py` = 1,889 lines (< 2000), `TurnRuntime` unified (`true`) |
