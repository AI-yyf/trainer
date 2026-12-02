# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Train Your AI · Grow With Your AI · Where AI and Humans Grow Together" width="100%" />

**A long-term coding & learning coach living in your VS Code sidebar.**

**It teaches freely in chat, keeps your project repo strictly read-only, verifies against real code, and only counts independent mastery.**

**// Engineering Pass ≠ Independent Mastery // Verify + Recall = Growth**

English · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.4-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#installation)
[![Tests](https://img.shields.io/badge/tests-4%2C398%20cases-F59E0B)](#quality-gates)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--eight-languages)

[Why Trainer](#why-trainer-exists) ·
[Installation](#installation) ·
[Three Steps](#three-steps-no-fourth) ·
[Mechanics](#core-mechanics) ·
[Two Destinations](#two-destinations--one-conversation) ·
[Remote-SSH](#remote-ssh-companion) ·
[Comparison](#comparison) ·
[5-Min Demo](#five-minute-demo) ·
[Design](#why-it-feels-different) ·
[Architecture](#architecture) ·
[Safety](#safety-model) ·
[Quality](#quality-gates) ·
[Acknowledgements](#acknowledgements) ·
[🎭 The Cast](docs/CAST.md)

</div>

---

## Why Trainer Exists

> Developers don't get stuck because there aren't enough tutorials.
> They get stuck because nothing closes the learning loop.

An LLM chat evaporates the moment it ends; videos are passive; the concept you half-understood on Tuesday is gone by Friday.

Worse: **vibe coding** — three months of letting an AI write code while you understand none of it.

Bookmarks pile up while output stays flat. Repos grow while your head empties.

**Trainer solves this from inside the editor.**

It is not a chat wrapper — it is a coach with memory, a curriculum, and an exam policy:

- It **plans** your learning in stages and tracks where you actually stand — not where you feel you stand
- It **trains** you with flashcards, theory drills, and inline scenario exercises grounded in your real project
- It **verifies** mastery against your actual code — talking about FastAPI counts for nothing until your current file proves it
- It **remembers** you across sessions, projects, and weeks, scheduling reviews on the **FSRS** forgetting curve
- It **never edits your repository for you** — it teaches freely in chat (including full explanations and code), keeps `<ProjectRoot>` strictly read-only, and separates guided/demonstrated engineering passes from independent mastery

**And the discipline travels beyond code.** The same "verify first" loop covers close reading, concept lectures, and literature/language study via dedicated verifier packs and capability dimensions rather than disguised code checks.

<div align="center">

| vibe coding · today's default | Trainer · how it should be |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# did you understand it?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| output = forgetting | output + memory + recall = growth |

</div>

---

## Installation

**From prebuilt VSIX (three CI-verified desktop platforms):**

Grab the `.vsix` matching your OS and architecture (`darwin-arm64` / `linux-x64` / `win32-x64`) from [Releases](https://github.com/AI-yyf/trainer/releases/latest).

```bash
code --install-extension trainer-extension-1.6.4-<platform>-<arch>.vsix --force
```

Or via VS Code: Extensions view → `···` → *Install from VSIX...* → reload window.  
Detailed installation and packaging instructions live in [`extension/README.install.md`](extension/README.install.md).

**From source:**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Open this repository in VS Code and press `F5` (Extension Development Host), or package a local VSIX with `npm run package:vsix`.

**Requirements:** VS Code `≥ 1.96` · Python `3.12` (when building from source; packaged `.vsix` bundles a self-contained frozen sidecar) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Three Steps, No Fourth

Cold start requires **zero upfront setup wall**: open Trainer and you land directly in Chat. When you connect a model or save durable materials:

1. Open **Settings → Connection** (gear icon at top-right)
2. Pick a declared protocol (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`, or `Azure OpenAI`), enter your **Service root URL**, **API Key** (stored strictly in OS Keychain via VS Code `SecretStorage`), and **Model**
3. If local proxy environment variables (`HTTP_PROXY` / `HTTPS_PROXY`) trigger `502` or timeouts, switch **Network proxy** to **Ignore system proxy (Direct)**, then click **Test Connection**

Trainer pulls the model list, probes real streaming + tool-calling + reasoning capabilities, and reports failures honestly (`invalid_key_or_permission`, `network`, or empty-stream rejection — never a fake ready badge).

<p align="center">
  <img src="assets/screenshots/en-US/settings-connected.png" alt="Settings Connection Summary" width="380" />
  <img src="assets/screenshots/en-US/settings-quick-setup.png" alt="Settings Connection Edit Form with Direct Proxy Bypass" width="380" />
</p>

---

## Core Mechanics

### ① Verification Gates — you write the code, the code proves it

A training card never advances until verification runs against your real code; there is no manual "mark as done" button.

<p align="center"><img src="assets/feat-verify.png" alt="Verification gates" width="720" /></p>

- **Local isolated sandbox** (`server/app/evaluator/service.py` — `EvaluatorService`): copies target files into a temporary directory, runs checks without polluting your repository with `.pytest_cache` or scratch artifacts, and scores each `acceptance_criteria` + `expected_symbols` item individually
- **Fail-closed multi-subject deterministic hooks** (`server/app/evaluator/verifiers.py`, `hooks.py`): `combine_verdict()` holds `PENDING` whenever any deterministic hook is `SKIPPED` or `PENDING` (never letting partial checks pass without explicit human adoption), extending deterministic checks beyond code to math derivations (`FormulaStructureHook`), paper/reading citations (`CitationReferenceHook`), word-count windows, banned phrases, paragraph structure, and quote balance
- **Monotonic assistance ledger** (`server/app/training/attempt_store.py`): active attempts monotonically merge `assistance_level` across retries (`independent` → `hint` → `guided` → `demonstrated`), so assisted engineering passes never silently downgrade back to `independent` mastery
- **VS Code Testing API attestation** (`extension/src/testing/`): real test pass/fail results attest directly to `/training/verification/attest` — unknown or interrupted runs never fabricate a pass
- **Remote-SSH read/verify proxy**: verifies files on remote hosts without moving API keys or your Trainer library off your local machine

### ② Human-Centric Identity, Long-Term Memory & Unified `<LibraryRoot>`

Everything Trainer knows about you, every resource you collect, and every lecture note it saves lives inside **one unified `<LibraryRoot>` directory** you choose — keeping your coding repositories 100% clean (`git status` zero pollution).

<p align="center"><img src="assets/feat-memory.png" alt="Long-term memory" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + read-only (0o444) USER.md / MEMORY.md / TEACHING.md projections
├── Trainer Library/          # Your browsable resources & auto-saved Markdown lecture notes
│   ├── Lecture Notes/        # Generated via `library_write(action="save_lecture_note")`
│   └── Papers/               # Imported PDFs, extracted web pages, and reference sheets
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), Qdrant semantic index, checkpoints & audit logs
```

- **Cross-project `IdentityService` (`SOUL.md` SSOT)** (`server/app/core/identity.py`): maintains `<LibraryRoot>/Identity/SOUL.md` as the single source of truth alongside auto-generated read-only (`0o444`) projections (`USER.md`, `MEMORY.md`, `TEACHING.md`), so Trainer knows the same learner across workspaces and subjects while keeping each subject's verified mastery earned on its own evidence
- **`PersonalMemoryService` (FTS5 + `EventLedger` + non-blocking extraction)** (`server/app/memory/personal_memory.py`): indexes preferences, cognitive habits, and coaching corrections in SQLite FTS5 with full `EventLedger` auditability, runs a non-blocking post-turn memory extraction hook, and surfaces a quiet inline **Memory Updated** pill in chat (view/undo in one click, zero boilerplate appended to replies)
- **Spaced repetition & live-flow protection**: structured SQLite state + semantic retrieval (`Qdrant` with local fallback) scheduled on **`py-fsrs`** forgetting curves (`server/app/memory/review_scheduler.py`), pausing due reviews while an active coding thread is in flight and requiring multi-workspace evidence for cross-project skill transfer (`server/app/memory/transfer_skills.py`)

### ③ RethinkFun State-Flow Training Loop — fast coding, deep lectures, honest recall

Trainer's state-flow teaching philosophy is directly inspired by the technical educator and creator **[RethinkFun](https://rethink.fun)** ("intuitive first principles before formalism, step-by-step state transitions without textbook hand-waving, and tying runnable code straight back to understanding"). Training lives inside the conversation rather than behind detached management CRUD tables:

<p align="center"><img src="assets/feat-training.png" alt="The training loop" width="720" /></p>

- **Three calibrated pedagogy lanes** (`server/app/pedagogy/` + `server/app/llm/`):
  - **Fast implementation guidance**: anchors on concrete symbols/failing checks without lecturing unnecessarily
  - **Deep concept lectures (`save_lecture_note`)**: derives equations and runtime state step-by-step with zero textbook filler ("obviously / trivially"), pairs minimal runnable code with theory, and saves clean `.md` notes into `<LibraryRoot>/Trainer Library/`
  - **Grounded status & reasoning review (`inspect_learning_truth`)**: answers plan/mastery queries directly from server-verified facts without leaking internal UUIDs or JSON keys — and stays honest when zero evidence exists
- **5-phase handoff state machine** (`LEARN → TRY → VERIFY → REFLECT → RETURN` in `server/app/training/handoff.py`) backed by allowlisted verification sources only

### ④ Unified Agent Loop, Live Reasoning & Read-Only `<ProjectRoot>`

The coach inspects open files, diagnostics, and project structure on your behalf — while production edits stay strictly in your hands (`extension/src/` and `server/app/workspace/authority.py` enforce read-only source boundaries).

<p align="center"><img src="assets/feat-youwrite.png" alt="You write, coach guides" width="720" /></p>

- **Single unified `_execute_turn_events` agent loop & Pi-style harness** (`server/app/llm/agent_loop.py`, `harness.py`): runs one streaming loop over 8 orthogonal tool primitives (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), keeps a byte-0 session-invariant prompt prefix (`build_static_coaching_prefix`) so LLM KV caches stay warm, applies 65%/35% Head+Tail tool truncation, and supports mid-batch steering interruption
- **Live collapsible Thinking block + multi-step Tool Timeline**: streams incremental `reasoning_delta` into a collapsible Thinking block (auto-folding once reply text arrives, with persisted `reasoning` parts never leaking into visible answer text) alongside a live multi-step Tool Timeline with step statuses and clickable workspace/library targets
- **Kernel-sandboxed `library_exec`**: commands inside `<LibraryRoot>` run fail-closed under OS kernel sandboxing (macOS `sandbox-exec` / Linux `bwrap`) while `<ProjectRoot>` remains strictly read-only

### ⑤ Grounding, Compaction Honesty & Real Token Telemetry

Long sessions stay truthful, grounded, and transparent:

- **Strict compaction honesty** (`structured_compaction_summary` in `server/app/llm/harness.py`): separates succeeded tool runs (`### Done`) from failed or steering-skipped runs (`### Failed / Skipped`) and preserves `### Cognitive State / Misconceptions` so conceptual blind spots are never erased or misreported as done
- **Real 4-protocol `ProviderUsage` Context Ring**: streams real `prompt_tokens`, `completion_tokens`, `cached_tokens`, and `total_tokens` across OpenAI Chat, OpenAI Responses, Anthropic Messages, and Gemini directly into the Composer Context Ring and session snapshots — showing true context occupancy and KV-cache hits
- **Deterministic continuity & recovery guards** (`server/app/llm/coaching_recovery.py`, `coaching_replies.py`): catch empty streams, broken payloads, language drift, and provider errors cleanly without silent retries or spinner loops

---

## Two Destinations + One Conversation

> Stable, calm architecture: **Chat** and **Resources** in the top bar; **Learning Drawer**, **Session History**, and **Settings** in the header utility trio; **one persistent Composer** across every surface.

| Surface | Role | What Lives Here |
|---|---|---|
| **Chat** (`coach`) | Primary workspace | Streaming RethinkFun replies, live collapsible **Thinking** block, multi-step **Tool Timeline**, subtle inline **Memory Updated** pill, real `ProviderUsage` **Context Ring**, 6-level thinking picker in the model menu, Session History **rename & delete**, collapsible **FocusedPractice** cards (zero second textarea), `$` skill palette |
| **Resources** (`resources`) | Library & reader | Unified `<LibraryRoot>` folder tree (`Trainer Library/` & project links), quick local filter, rendered VS Code Markdown preview with bundled images/math, PDF/DOCX/URL ingest, recoverable Trash |
| **Learning Drawer** (`plan` / `training` / `progress` aliases) | Read-only memory sheet | Modal drawer floating above Chat (Composer stays mounted underneath) with three calm cards: **Current goal**, **Due practice**, and **Mastery** (one **4-segment capability bar**, zero percentages) |
| **Settings** (`settings`) | Configuration hub | 5-protocol Connection + **Proxy Direct Bypass** + **6-level thinking intensity** (with optional custom token budget), Coach style + `SOUL.md` Identity + Personal Memory + `$` Skills, **Workspace `<LibraryRoot>`** + Remote Companion, Language & Telemetry opt-in |

*(All six internal compatibility routes — `coach`, `plan`, `resources`, `training`, `progress`, `settings` — remain valid for deep links, commands, and session restore.)*

<p align="center">
  <img src="assets/screenshots/en-US/chat-first-run.png" alt="First-run empty state in Chat" width="255" />
  <img src="assets/screenshots/en-US/coach-teach.png" alt="RethinkFun teaching turn and collapsed inline practice" width="255" />
  <img src="assets/screenshots/en-US/plan.png" alt="Modal Learning Drawer with 4-segment capability bar" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/en-US/training.png" alt="Expanded inline FocusedPractice card sharing the single composer" width="255" />
  <img src="assets/screenshots/en-US/resources.png" alt="Resources library unified under LibraryRoot" width="255" />
  <img src="assets/screenshots/en-US/coach-narrow.png" alt="Responsive 340px narrow VS Code sidebar layout" width="215" />
</p>

### Custom `$` Skills — create, share, install

Type `$` in the single Composer for instant access to built-in and custom skills. Manage skills in **Settings → Coach → Skills** — pure JSON (`{ trigger, title, prompt, keywords }`) with strict field bounds, zero `eval()`, and built-in trigger protection.

<p align="center">
  <img src="assets/screenshots/en-US/skill-deck.png" alt="$ skill palette in Composer" width="380" />
  <img src="assets/screenshots/en-US/skill-manager.png" alt="Settings Coach custom skill manager" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="Custom skills" width="720" /></p>

---

## Remote-SSH Companion

Trainer brings its full coaching and verification loop to remote Linux/SSH workspaces using a **Local Brain / Remote Hands** split:

- **UI extension + Python sidecar + API keys + `<LibraryRoot>`** always remain safely on your **local laptop/desktop**
- **`remote-extension/`** (`Trainer Workspace Companion`, `extensionKind: ["workspace"]`, bundled at `extension/bundled/remote/trainer-workspace-companion.vsix`) runs lightweight file inspection, symbol search, diagnostics reading, and command/test execution inside the remote host over VS Code's command bridge
- **Fail-closed remote write guard**: remote project directories remain strictly read-only for source writes; tests execute cleanly via `trainer.remote.verify` and attest verified evidence back locally

<p align="center">
  <img src="assets/screenshots/en-US/settings-workspace.png" alt="Settings Workspace & Unified LibraryRoot" width="380" />
</p>

---

## Comparison

| Dimension | Vibe Coding Tools | Chat IDEs | Flashcard Apps | **Trainer** |
|---|---|---|---|---|
| Modifies your repo files | ✅ | ✅ | ❌ | ❌ (strict read-only `<ProjectRoot>`) |
| Verifies mastery against real code | ❌ | ❌ | ❌ | ✅ local sandbox + VS Code Testing + Remote-SSH |
| Persists across sessions & restarts | ⚠️ window context | ⚠️ summaries | ✅ | ✅ SQLite + Qdrant under `<LibraryRoot>` |
| Keeps your git repo untouched | ⚠️ mixes artifacts | ⚠️ | n/a | ✅ single `<LibraryRoot>`, zero repo writes |
| Spaced repetition on FSRS | ❌ | ❌ | ✅ | ✅ with live-flow review suppression |
| Workspace permission model | ❌ | ⚠️ basic trust | ❌ | ✅ 6-tier ladder + hard Remote-SSH write lock |
| Open automated test suite | closed | closed | closed | ✅ **4,268 unit/integration + 130 E2E cases** |
| Localization | ⚠️ | ⚠️ | ⚠️ | ✅ **8 languages** verified by CI completeness gate |

> Other tools help you produce code faster; **Trainer makes sure you actually own what you build.**

---

## Five-Minute Demo

1. **T+0:00 — Open Trainer**: Click the Trainer icon in the Activity Bar. You land straight in **Chat** — no forced configuration maze.
2. **T+0:30 — Connect Your Model**: Open **Settings → Connection**, pick your protocol + URL + model + Keychain API key (toggle **Ignore system proxy (Direct)** if behind local proxy vars), and run **Test Connection**.
3. **T+1:30 — Ask for Deep Principle or Code Help**: Ask *"Derive why Scaled Dot-Product Attention divides by sqrt(d_k) using state flow and save a Markdown note."* Trainer walks through every state change and writes the note directly into `<LibraryRoot>/Trainer Library/`.
4. **T+2:30 — Open Inline Practice**: Turn a concept or file gap into an inline **FocusedPractice** card inside Chat. No second editor box appears — you iterate directly in your code and reply in the single Composer.
5. **T+4:00 — Verify & Lock FSRS Schedule**: Click **Verify current file** (or run tests via VS Code Testing / Remote-SSH). Passing verification advances mastery across **Comprehension / Implementation / Debugging / Transfer** and schedules the next FSRS review.
6. **T+5:00 — Open Learning Drawer**: Click the top-right book icon to see your **Current goal**, **Due practice**, and unified **4-segment Mastery bar** in one glance.

---

## Why It Feels Different

### Honest Failure & Proxy Resilience
- Unknown API gateways are never silently guessed as OpenAI-compatible
- **Direct Proxy Bypass (`ignoreSystemProxy`)** lets requests bypass broken local `HTTP_PROXY` / `HTTPS_PROXY` environment variables per connection profile
- Empty streams, auth failures, and malformed tool calls surface actionable recovery states instead of spinner loops

### Endpoint Speed Test & 6-Level Thinking Controls
- Race candidate API base URLs in parallel (with warm-up exclusion) and adopt the fastest healthy endpoint in one click
- **6-level model thinking intensity** (`auto` / `off` / `low` / `medium` / `high` / `xhigh` + optional custom token budget) mapped across all 4 wire protocols (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`) from both Settings and the Composer model menu — adapting per verified model capability rather than blindly sending unsupported wire parameters

<p align="center"><img src="assets/feat-speed.png" alt="Endpoint speed test" width="720" /></p>

### Full-Power Unified Library
- Drag in PDFs (`PyMuPDF`), web pages (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`), or auto-save coach Markdown lecture notes into `<LibraryRoot>/Trainer Library/`
- Instant local filter, VS Code rendered Markdown preview with images and KaTeX math, recoverable Trash (`move to trash`), and one-click **"Ask about this resource"** grounding

<p align="center"><img src="assets/feat-library.png" alt="Unified Trainer Library" width="720" /></p>

### Browser Quick Capture & Side Panel (`browser-extension/`)
- Chrome/Edge MV3 extension with **zero manual pairing codes** — auto-discovers the local Trainer sidecar (`127.0.0.1`)
- Capture web pages, arXiv/PDFs, GitHub repos (`README` or `with docs/`), or selected text directly into `<LibraryRoot>/Trainer Library/` or Composer draft, complete with offline FIFO delivery queues and a full-conversation Browser Side Panel in all 8 languages (including live reasoning streaming, real token usage, inline memory updates, and session rename/delete)

<p align="center">
  <img src="assets/screenshots/en-US/browser-capture.png" alt="Trainer Capture Browser Extension Popup" width="320" />
</p>

### MCP Integration (`docs/mcp.md`)
- Minimal opt-in stdio **Model Context Protocol** client (`TRAINER_MCP_SERVERS`) exposing external tools (e.g., GitHub / Gitee MCP servers) inside the ReAct agent loop (`mcp_<server>_<tool>`), governed by the same fail-closed 6-tier workspace authority ladder — see [`docs/mcp.md`](docs/mcp.md)

---

## Architecture

### System Topology

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Trainer Sidebar (UI Host)   │    │  Remote-SSH Workspace (Remote) │ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Resources + Drawer   │◄──►│  Read / Search / Diagnostics / │ │
│  └──────────────┬───────────────┘    │  Verified Test Execution Only  │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (OS Keychain Keys)   │
│  │  CommandRegistry · Workspace │  • Testing API → Verification Attest  │
│  │  Gateway · Sidecar Manager   │  • Browser Extension MV3 Bridge       │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + SSE stream                         │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  FastAPI Sidecar (Python)    │───►│  Single Unified <LibraryRoot>  │ │
│  │  • Unified Agent Loop + Pi   │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (Notes/PDF)│ │
│  │  • 6-Level Thinking + Usage  │    │  • .trainer/runtime/           │ │
│  │  • FSRS + Monotonic Verifiers│    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • OS Sandbox + Authority    │    │    Checkpoints · EventLedger   │ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### Directory Layout

| Directory | Contents | Measured Size |
|---|---|---|
| `extension/src/` | VS Code Extension Host: commands, SecretStorage providers, WorkspaceGateway, SidecarProcessManager | `89` TS files (`52,728` lines) |
| `extension/webview/src/` | React workbench: Two Destinations, Learning Drawer, Single Composer, Thinking & Tool Timeline, Shiki/KaTeX/Mermaid, 8 locales | `227` TS/TSX/CSS files (`121,231` lines) |
| `extension/tests/` | Node test suite (`node:test`): host, webview governance, i18n, browser-capture, security | `170` test files · **`1,526` tests** |
| `server/app/` | FastAPI sidecar: unified `_execute_turn_events` + Pi harness, IdentityService (`SOUL.md`), PersonalMemoryService (FTS5/EventLedger), FSRS, multi-subject verifiers, authority | `244` Python files (`169,165` lines) |
| `server/tests/` | Backend `pytest` suite covering API routes, Pi harness, identity/memory, pedagogy, provider transport, verifiers, authority | `109` test files (`117` `.py`) · **`2,742` tests** |
| `shared/src/` | Shared deterministic TypeScript governance & protocol modules reused across Host, Webview & Tests | `50` TS files (`23,281` lines) |
| `remote-extension/src/` | Remote-SSH Companion (`extensionKind: ["workspace"]`) for remote file & verification ops | `2` TS files (`1,080` lines) |
| `browser-extension/` | Chrome/Edge MV3 Capture popup, offline queues, context menus, and Side Panel client | `6` source files (`5,305` lines) |
| `extension/bundled/` | Frozen PyInstaller sidecar runtime & bundled `trainer-workspace-companion.vsix` | ~`270 MB` |

### Canonical Snapshot Contract (`WorkbenchSnapshot`)

All primary state-carrying HTTP routes return the canonical **`WorkbenchSnapshot`** (`39` top-level fields in `server/app/core/models.py`, including real `latest_token_usage`, identity maturity, and learning state), synchronized incrementally via `snapshot_revision` across `extension/src/`, `shared/src/`, and the React store.

---

## Safety Model

- **API keys stay in OS Keychain / VS Code `SecretStorage`** — never written into workspaces, `<LibraryRoot>`, snapshots, or logs (`npm run verify:credentials` scans every tracked file)
- **VS Code Workspace Trust enforced fail-closed** — untrusted windows block inspection and remote verification actions
- **Asymmetric dual-space authority & OS kernel sandbox** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`): `<ProjectRoot>` stays strictly read-only by default (and Remote-SSH workspaces lock out structural writes unconditionally); `library_exec` inside `<LibraryRoot>` runs fail-closed under OS kernel sandboxing (`sandbox-exec` on macOS / `bwrap` on Linux) with full process-group teardown and capped stream reads
- **Unified `<LibraryRoot>` + Recoverable Trash**: deletions move resources cleanly into recoverable trash rather than unrecoverable raw deletion; user coding repos receive **zero** Trainer dotfiles or caches
- **Pure-JSON Skill Sharing**: `$` skills undergo schema/length validation with zero dynamic code execution
- **Telemetry strictly opt-in and off by default**: exports only coarse local event counts when explicitly enabled — never source code, file paths, or prompts

---

## Quality Gates

> Every figure below reflects verified workspace checks on `main` (`v1.6.4`):

| Gate | Scope & Verified Result | Command |
|---|---|---|
| **Server Tests (`pytest`)** | **109 test files · 2,742 tests** (`2,742` passed, `0` failed; `28` subtests passed) | `npm run test:server` |
| **Extension & Shared (`node:test`)** | **170 test files · 1,526 tests** (`1,526` passed, `0` failed) | `npm run test:extension` |
| **Static Analysis & Types** | `ruff check` (`0` errors) · `pyright` (`0` errors, over `server/app` **and** `server/tests`) · CSS + `tsc` (`0` errors) | `npm run check && npm run verify:server-pyright` |
| **UI Geometry Matrix** | Single composer sovereignty, 2-destination shell, overflow checks (`340/420/460px`, dark/light, zh/en) | `npm run verify:ui-geometry` |
| **i18n Completeness Gate** | **174** `appUiCopy` + **194** `settingsText` + **280** `hostCommandCopy` call sites across **8 languages** (`0` missing / `0` leaks) | `npm run verify:i18n` |
| **Copy Vocabulary & Secrets** | **49** UI copy files clean (`0` internal jargon violations) · **5,957** repo files clean (`0` plaintext credentials) | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Playwright E2E & Remote-SSH** | **12** Playwright spec files (`130` test cases; `e2e/trainer-model-picker.spec.js` `6/6` verified locally) · Real-Sidecar Experience Matrix and Ubuntu Remote-SSH L2 (`20/20`) last verified 2026-11-22 | `npm run test:experience-matrix` · `npm run test:remote-ssh-e2e` |
| **CI Release Targets** | **3 native targets**: `win32-x64`, `darwin-arm64`, `linux-x64` (Windows/Linux ARM64 not yet CI-verified) | `.github/workflows/release.yml` |

*(Note: Manual human pedagogy sign-off `T-0028` remains tracked in [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md) and `.trainer-convergence/acceptance-matrix.json` as human-gated.)*

---

## i18n · Eight Languages

Full UI copy, settings, host commands, browser capture extension, and README documentation live in parallel across **8 languages**:

`zh-CN` (简体中文) · `en-US` (English) · `es-ES` (Español) · `fr-FR` (Français) · `de-DE` (Deutsch) · `ja-JP` (日本語) · `ko-KR` (한국어) · `pt-BR` (Português)

Verified cleanly by `npm run verify:i18n` with automated locale leak and missing-key guards (`extension/webview/src/lib/i18n/copy.ts`).

---

## Acknowledgements

- **Runtime & HTTP**: [FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **Memory, Spaced Repetition & Ingestion**: [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **Frontend & Rendering**: [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **Testing & Packaging**: [pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **Pedagogy & Methodological Inspiration**: Teaching methodology inspired by creator & AI educator **[RethinkFun](https://rethink.fun)** (state-flow intuition before formulas) · [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) / [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **Visual Assets**: Generated with **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** (`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`)

---

## License

[MIT](LICENSE)

---

## Citing Trainer

```bibtex
@software{trainer2026,
  title  = {Trainer: A Long-Term Coding Coach Living in Your Editor},
  author = {AI-yyf and contributors},
  year   = {2026},
  url    = {https://github.com/AI-yyf/trainer},
  note   = {v1.6.4}
}
```

---

<div align="center">

**// Train Your AI · Grow With Your AI**

`v1.6.4` · Made with coffee, FSRS, RethinkFun state-flow pedagogy, 4,398 automated tests, and a coach that teaches freely without ever modifying your repository.

</div>
