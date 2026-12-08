# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Train Your AI · Grow With Your AI · Where AI and Humans Grow Together" width="100%" />

**A long-term coding & learning coach living in your VS Code sidebar — and your browser side panel.**

**It teaches freely in chat, keeps your project repo strictly read-only, verifies against real code across 7 languages, and only counts independent mastery.**

**// Engineering Pass ≠ Independent Mastery // Verify + Recall = Growth**

English · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#installation)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#quality-gates)
[![Providers](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#three-steps-no-fourth)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--eight-languages)

[Why Trainer](#why-trainer-exists) ·
[Highlights](#at-a-glance) ·
[Installation](#installation) ·
[Three Steps](#three-steps-no-fourth) ·
[Mechanics](#core-mechanics) ·
[Browser Companion](#browser-companion--auto-updating-extension) ·
[Two Destinations](#two-destinations--one-conversation) ·
[Remote-SSH](#remote-ssh-companion) ·
[Comparison](#comparison) ·
[5-Min Demo](#five-minute-demo) ·
[Architecture](#architecture) ·
[Safety](#safety-model) ·
[Quality](#quality-gates) ·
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

It is not a chat wrapper — it is a coach with long-term memory, a staged curriculum, an OS-sandboxed study space, and an honest exam policy:

- It **plans** your learning in stages and tracks where you actually stand — not where you feel you stand
- It **trains** you with flashcards, principle derivations, and inline scenario exercises grounded in your real project
- It **verifies** mastery against your actual code across 7 languages — talking about FastAPI or Rust lifetimes counts for nothing until your file passes real checks
- It **remembers** you across sessions, projects, and weeks, scheduling reviews on the **FSRS** forgetting curve
- It **never edits your repository for you** — it teaches freely in chat (including full derivations and code), keeps `<ProjectRoot>` strictly read-only, and separates guided engineering passes from independent mastery

**And the discipline travels beyond code.** The same "verify first" loop covers close reading, math derivations, concept lectures, and literature/language study via dedicated verifier packs and capability dimensions rather than disguised code checks.

<div align="center">

| vibe coding · today's default | Trainer · how it should be |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# did you understand it?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| output = forgetting | output + memory + recall = growth |

</div>

---

## At a Glance

| Pillar | What Ships in `v1.6.7` |
|---|---|
| **Asymmetric Dual-Space Authority** | `<ProjectRoot>` stays **strictly read-only** (zero repo writes or caches); `<LibraryRoot>` gives the coach autonomous read/write/edit + OS kernel-sandboxed exec (`sandbox-exec` / `bwrap`) with recoverable trash |
| **7-Language Read-Only Verification** | `CodeToolchainPlanner` runs real checks for **Python** (auto-discovering project `.venv`/`venv`), **TypeScript** (Windows `tsc.cmd` aware), **JavaScript, Go, Rust, C, and C++** with all compiler/build caches forced inside `<LibraryRoot>`, plus multi-subject math/reading hooks and VS Code Testing API attestation |
| **48 Provider Presets · 4 Native Protocols** | `OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages` (auto `thinking.type="adaptive"` + `output_config.effort`), and `Gemini` — including **OpenCode Go**, **OpenRouter**, **DeepSeek**, **Ollama**, paste-to-autofill relay JSON, Direct Proxy Bypass, manual `tools`/`vision` overrides (auto-reset on model switch), and smart vision/chat model filtering |
| **Auto-Updating Browser Extension & Side Panel** | Load the fixed `~/.trainer/browser-capture` folder **once** via *Load unpacked* — every future Trainer upgrade silently syncs files with a SHA-256 `contentHash` and safely self-reloads (`chrome.runtime.reload()`, loop-guarded, zero extra permissions, defers while Side Panel is open with a 1-click **Reload now** button); 1-click Desktop `.zip` drag-and-drop & **1-click site login cookie sync** also included |
| **Unified `<LibraryRoot>` + `SOUL.md` Memory** | Single human-browsable folder holding `Identity/SOUL.md` SSOT (`0o444` projections), `Trainer Library/` (built-in PDF Study Reader, DOCX, Markdown notes, web clips), and `.trainer/runtime/` (SQLite FTS5, Qdrant, `py-fsrs`, `EventLedger`) |
| **Remote-SSH Local Brain / Remote Hands** | Keeps API keys, Python sidecar, and `<LibraryRoot>` on your laptop while `remote-extension/` runs read-only inspection and test verification on remote Linux/SSH workspaces |

---

## Installation

### 1. VS Code Extension (Prebuilt VSIX — Recommended)

Grab the `.vsix` matching your OS and architecture (`darwin-arm64` / `linux-x64` / `win32-x64`) from [Releases](https://github.com/AI-yyf/trainer/releases/latest):

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

Or inside VS Code: Extensions view → `···` → *Install from VSIX...* → reload window.  
Full packaging, data-directory, and troubleshooting notes live in [`extension/README.install.md`](extension/README.install.md).

### 2. Browser Extension & Side Panel (Install Once, Auto-Updates Forever)

After opening Trainer in VS Code:

1. Open **Settings → Browser Extension & Side Panel** and click **Prepare Auto-Update Folder (Recommended: install once)** — Trainer syncs `~/.trainer/browser-capture` (with a single-use zero-code handshake + SHA-256 `contentHash`), opens that folder, copies its path, **and opens `chrome://extensions` (or `edge://extensions`) automatically**
2. Turn on **Developer Mode** (top-right), click **Load unpacked**, and select `~/.trainer/browser-capture` — the extension connects automatically with zero pairing code, and **every future Trainer upgrade silently syncs and hot-reloads the extension automatically** (deferring while the Side Panel is open, with a 1-click **Reload now** button in the popup)

*(Works in Chrome, Edge, Arc, Brave, Opera, and Vivaldi. One-click Desktop `.zip` drag-and-drop is also available right next to it in Settings.)*

### 3. From Source

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Open this repository in VS Code and press `F5` (Extension Development Host), or build a local VSIX with `npm run package:vsix`.

**Requirements:** VS Code `≥ 1.96` · Python `3.12` (source builds only; release `.vsix` bundles a self-contained frozen PyInstaller sidecar) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Three Steps, No Fourth

Cold start requires **zero upfront setup wall**: open Trainer and you land directly in Chat. When you connect a model:

1. Open **Settings → Connection** (gear icon at top-right)
2. Pick from **48 built-in provider templates** (`OpenAI`, `Anthropic`, `Gemini`, `OpenCode Go`, `OpenRouter`, `DeepSeek`, `Kimi`, `MiniMax`, `Zhipu GLM`, `Qwen`, `Azure AI Foundry`, `AWS Bedrock`, `Ollama`, `LM Studio`, custom gateways — or paste a relay JSON blob to autofill URL + key), pick a declared wire protocol (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`, or `Azure OpenAI`), and save your **API Key** (stored strictly in OS Keychain via VS Code `SecretStorage`)
3. If local proxy environment variables (`HTTP_PROXY` / `HTTPS_PROXY`) cause `502` or timeouts, switch **Network proxy** to **Ignore system proxy (Direct)** and click **Test Connection**

Trainer pulls the live model catalog, probes real streaming + tool-calling + reasoning + vision capabilities, promotes verified test results & fetched models cleanly on Save with zero redundant network roundtrips, filters non-chat (`embedding` / `decision`) models out of the Composer switcher with honest per-model vision badges, and reports failures candidly (`invalid_key_or_permission`, `network`, or empty-stream rejection — never a fake ready badge).

<p align="center">
  <img src="assets/screenshots/en-US/settings-connected.png" alt="Settings Connection Summary" width="380" />
  <img src="assets/screenshots/en-US/settings-quick-setup.png" alt="Settings Connection Edit Form with Direct Proxy Bypass" width="380" />
</p>

---

## Core Mechanics

### ① Verification Gates — you write the code, the code proves it

A training card never advances until verification runs against your real code; there is no manual "mark as done" button.

<p align="center"><img src="assets/feat-verify.png" alt="Verification gates" width="720" /></p>

- **7-language read-only `CodeToolchainPlanner`** (`server/app/evaluator/verifiers.py`, `service.py`): dispatches real verification across **Python, TypeScript, JavaScript, Go, Rust, C, and C++** with all compiler and build caches forced inside `<LibraryRoot>` so `<ProjectRoot>` stays byte-clean, scoring each `acceptance_criteria` + `expected_symbols` item individually (`LocalRubricReviewer` grades strictly against learner submissions, never anchor text)
- **Fail-closed multi-subject deterministic hooks** (`server/app/evaluator/hooks.py`): `combine_verdict()` holds `PENDING` whenever any deterministic hook is `SKIPPED` or `PENDING`, extending deterministic verification beyond code to math derivations (`FormulaStructureHook`), paper/reading citations (`CitationReferenceHook`), word-count windows, banned phrases, paragraph structure, and quote balance
- **Monotonic assistance ledger** (`server/app/training/attempt_store.py`): active attempts monotonically merge `assistance_level` across retries (`independent` → `hint` → `guided` → `demonstrated`), so assisted engineering passes never silently downgrade back to `independent` mastery
- **VS Code Testing API attestation** (`extension/src/testing/`): real test pass/fail results attest directly to `/training/verification/attest` — unknown or interrupted runs never fabricate a pass
- **Remote-SSH read/verify proxy**: verifies files on remote hosts without moving API keys or your Trainer library off your local machine

### ② Human-Centric Identity, Long-Term Memory & Unified `<LibraryRoot>`

Everything Trainer knows about you, every resource you collect, and every lecture note it saves lives inside **one unified `<LibraryRoot>` directory** you choose — keeping your coding repositories 100% clean (`git status` zero pollution).

<p align="center"><img src="assets/feat-memory.png" alt="Long-term memory" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + read-only (0o444) USER.md / MEMORY.md / TEACHING.md projections
├── Trainer Library/          # Your browsable resources, folders & auto-saved Markdown lecture notes
│   ├── Lecture Notes/        # Generated via `library_write(action="save_lecture_note")`
│   └── Papers/               # Imported PDFs, extracted web pages, DOCX & reference sheets
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), Qdrant semantic index, checkpoints & audit logs
```

- **Cross-project `IdentityService` (`SOUL.md` SSOT)** (`server/app/core/identity.py`): maintains `<LibraryRoot>/Identity/SOUL.md` as the single source of truth alongside auto-generated read-only (`0o444`) projections (`USER.md`, `MEMORY.md`, `TEACHING.md`), so Trainer knows the same learner across workspaces and subjects while keeping each subject's verified mastery earned on its own evidence
- **`PersonalMemoryService` (5 categories · FTS5 · bilingual consolidation)** (`server/app/memory/personal_memory.py`, `server/app/llm/harness_memory_extraction.py`): extracts all 5 `PersonalMemoryKind` categories over 65%/35% Head+Tail conversation excerpts, records dedup digests only after successful extraction, consolidates bilingual near-duplicates / supersedes conflicting `model_inferred` entries automatically, and surfaces a quiet inline **Memory Updated** pill in chat (view/undo in one click, zero boilerplate appended to replies)
- **Spaced repetition & live-flow protection**: structured SQLite state + semantic retrieval (`Qdrant` with local fallback) scheduled on **`py-fsrs`** forgetting curves (`server/app/memory/review_scheduler.py`), pausing due reviews while an active coding thread is in flight and requiring multi-workspace evidence for cross-project skill transfer (`server/app/memory/transfer_skills.py`)

### ③ RethinkFun State-Flow Training Loop — fast coding, deep lectures, honest recall

Trainer's state-flow teaching philosophy is inspired by technical educator **[RethinkFun](https://rethink.fun)** ("intuitive first principles before formalism, step-by-step state transitions without textbook hand-waving, and tying runnable code straight back to understanding"). Training lives inside the conversation rather than behind detached CRUD forms:

<p align="center"><img src="assets/feat-training.png" alt="The training loop" width="720" /></p>

- **Three calibrated pedagogy lanes** (`server/app/pedagogy/` + `server/app/llm/`):
  - **Fast implementation guidance**: anchors on concrete symbols/failing checks without lecturing unnecessarily
  - **Deep concept lectures (`save_lecture_note`)**: derives equations and runtime state step-by-step with zero textbook filler ("obviously / trivially"), pairs minimal runnable code with theory, and saves clean `.md` notes into `<LibraryRoot>/Trainer Library/`
  - **Grounded status & reasoning review (`inspect_learning_truth`)**: answers plan/mastery queries directly from server-verified facts without leaking internal UUIDs or JSON keys — and stays honest when zero evidence exists; only explicit `closed_book` recall turns withhold spoilers
- **5-phase handoff state machine** (`LEARN → TRY → VERIFY → REFLECT → RETURN` in `server/app/training/handoff.py`) backed by allowlisted verification sources only

### ④ Pi-Style Minimal Agent Loop, Live Reasoning & Read-Only `<ProjectRoot>`

The coach inspects open files, diagnostics, and project structure on your behalf — while production edits stay strictly in your hands (`extension/src/` and `server/app/workspace/authority.py` enforce read-only source boundaries).

<p align="center"><img src="assets/feat-youwrite.png" alt="You write, coach guides" width="720" /></p>

- **Unified `_execute_turn_events` agent loop & Pi-style harness** (`server/app/llm/agent_loop.py`, `harness.py`): streams over **8 orthogonal tool primitives** (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), places a session-invariant prefix (`build_static_coaching_prefix`) at byte 0 of `messages[0]` so LLM prompt KV caches stay warm across turns, splits tool outputs into `{ llm_content, ui_details }`, applies 65%/35% Head+Tail truncation, and supports mid-batch `steering` interruption
- **Live collapsible Thinking block + multi-step Tool Timeline**: streams incremental `reasoning_delta` into a collapsible Thinking block (auto-folding once reply text arrives, with persisted `reasoning` parts never leaking into visible answer text) alongside a live multi-step Tool Timeline with step statuses and clickable workspace/library targets
- **Kernel-sandboxed `library_exec`**: commands inside `<LibraryRoot>` run **only under an OS kernel sandbox** (macOS `sandbox-exec` Seatbelt / Linux `bwrap`) and fail closed when neither exists (bare `echo` is the sole exception), with full process-group (`os.killpg`) teardown and capped stream reads; `<ProjectRoot>` stays strictly read-only

### ⑤ Compaction Honesty, Adaptive Thinking & Real Token Telemetry

Long sessions stay truthful, fast, and transparent:

- **Strict compaction honesty** (`structured_compaction_summary` in `server/app/llm/harness.py`): separates succeeded tool runs (`### Done`) from failed or steering-skipped runs (`### Failed / Skipped`) and preserves `### Cognitive State / Misconceptions` so conceptual blind spots are never erased or misreported as done
- **Real 4-protocol `ProviderUsage` Context Ring**: streams real `prompt_tokens`, `completion_tokens`, `cached_tokens`, and `total_tokens` across OpenAI Chat, OpenAI Responses, Anthropic Messages, and Gemini directly into the Composer Context Ring and session snapshots — showing true context occupancy and KV-cache hits
- **6-level Thinking & Adaptive Wire Negotiation** (`server/app/llm/provider/thinking.py`): supports `auto` / `off` / `low` / `medium` / `high` / `xhigh` + optional custom token budgets from both Settings and the Composer model menu, automatically negotiating Anthropic `thinking.type="adaptive"` + `output_config.effort`, OpenAI Responses reasoning effort, and Gemini thinking budgets per verified model capability

---

## Browser Companion & Auto-Updating Extension

Trainer ships a complete Chromium MV3 browser extension (`browser-extension/`, bundled directly inside the VS Code VSIX) covering **Chrome, Edge, Arc, Brave, Opera, and Vivaldi** across all 8 languages:

- **Install Once, Auto-Update Forever (`~/.trainer/browser-capture`)**: click **Prepare Auto-Update Folder** in Trainer Settings and select `~/.trainer/browser-capture` once via *Load unpacked*. On every subsequent VS Code Trainer upgrade, the host silently syncs changed files (writing `manifest.json` and `trainer-browser-capture.json` `contentHash` last for atomicity), the sidecar advertises `staged_extension_version` / `staged_extension_hash`, and the unpacked extension safely self-reloads via `chrome.runtime.reload()` (using `chrome.management.getSelf()` with zero extra MV3 permissions, a storage loop guard, automatic deferral while the Side Panel is open, and a 1-click **Reload now** button in the popup). One-click Desktop `.zip` drag-and-drop remains available alongside it.
- **Web / PDF / GitHub Capture + Full Browser Side Panel**: clip web pages, arXiv/PDFs, GitHub/Gitee/GitLab repos, or selected text straight into `<LibraryRoot>/Trainer Library/` or your VS Code Composer draft, backed by offline FIFO queues and a full-conversation Browser Side Panel (live reasoning streaming, real token usage, inline memory updates, session management, and direct in-process ASGI chat dispatch)
- **Effortless Website Sign-In & Top-Level 1-Click Cookie Sync**: read gated papers, courses, or internal docs with zero cookie file exports — click **Sign In Directly on Site (Recommended)** in VS Code to sign in normally inside Trainer's persistent browser (password, QR code, or SSO), **or** click the top-level **Import site login cookies** button directly on Trainer's browser extension popup on any signed-in tab; stored strictly in `~/.trainer/runtime/` (`0o600`), never written to your project repo
- **Standalone Personal Mode (`npm run standalone`)**: keep chatting and studying in the Browser Side Panel even when VS Code is closed, with automatic live focus handoff when VS Code opens

<p align="center">
  <img src="assets/screenshots/en-US/browser-capture.png" alt="Trainer Capture Browser Extension Popup" width="320" />
</p>

See [`browser-extension/README.md`](browser-extension/README.md) for architecture, offline queue semantics, and personal standalone setup.

---

## Two Destinations + One Conversation

> Stable, calm architecture: **Chat** and **Resources** in the top bar; **Learning Drawer**, **Session History**, and **Settings** in the header utility trio; **one persistent Composer** across every surface.

| Surface | Role | What Lives Here |
|---|---|---|
| **Chat** (`coach`) | Primary workspace | Streaming RethinkFun replies, live collapsible **Thinking** block (with Markdown & KaTeX), multi-step **Tool Timeline**, truncated/stopped partial-reply persistence with instant **Continue** CTA, clean regenerate branching with nested branch hierarchy in Session History (**rename, delete & Markdown/PDF export**), subtle inline **Memory Updated** pill, real `ProviderUsage` **Context Ring**, code soft-wrap, image preview lightbox, full IME guards across every input, collapsible **FocusedPractice** cards (zero second textarea), `$` skill palette |
| **Resources** (`resources`) | Library & reader | Unified `<LibraryRoot>` folder tree (`Trainer Library/` + custom folders & project links), built-in **PDF Study Reader (`trainer.pdfViewer`)**, rendered Markdown preview with images/KaTeX/Mermaid, canonical Markdown + PDF markdown fallback preview, DOCX/URL ingest, recoverable Trash |
| **Learning Drawer** (`plan` / `training` / `progress` aliases) | Read-only memory sheet | Modal drawer floating above Chat (Composer stays mounted underneath) with three calm cards: **Current goal**, **Due practice**, and **Mastery** (one **4-segment capability bar**, zero percentages) |
| **Settings** (`settings`) | Configuration hub | 48 provider templates + 5-protocol Connection + **Direct Proxy Bypass** + **Endpoint Speed Test** + **6-level thinking** + manual `tools`/`vision` overrides, Coach style + `SOUL.md` Identity + Personal Memory + `$` Skills, **Auto-Updating Browser Extension Wizard** (fixed folder + Desktop `.zip`) + **1-Click Login Cookie Sync**, **Workspace `<LibraryRoot>`** + Remote Companion, Language & Telemetry opt-in |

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
| Verifies mastery against real code | ❌ | ❌ | ❌ | ✅ 7-lang sandbox + VS Code Testing + Remote-SSH |
| Persists across sessions & restarts | ⚠️ window context | ⚠️ summaries | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` under `<LibraryRoot>` |
| Keeps your git repo untouched | ⚠️ mixes artifacts | ⚠️ | n/a | ✅ single `<LibraryRoot>`, zero repo writes |
| Spaced repetition on FSRS | ❌ | ❌ | ✅ | ✅ with live-flow review suppression |
| Browser side panel & capture | ❌ | ❌ | ⚠️ clippers | ✅ Auto-updating fixed folder / `.zip` + Side Panel + Cookie Sync |
| Workspace permission & OS sandbox | ❌ | ⚠️ basic trust | ❌ | ✅ 6-tier ladder + `sandbox-exec`/`bwrap` + Remote-SSH lock |
| Open automated test suite | closed | closed | closed | ✅ **5,095 cases** (`3,077` pytest + `1,883` host + `135` E2E) |
| Localization | ⚠️ | ⚠️ | ⚠️ | ✅ **8 languages** verified by CI completeness gate |

> Other tools help you produce code faster; **Trainer makes sure you actually own what you build.**

---

## Five-Minute Demo

1. **T+0:00 — Open Trainer**: Click the Trainer icon in the Activity Bar. You land straight in **Chat** — no forced configuration maze.
2. **T+0:30 — Connect Your Model**: Open **Settings → Connection**, pick one of 48 presets (or paste a relay JSON blob), toggle **Ignore system proxy (Direct)** if behind local proxy vars, and run **Test Connection** (or **Endpoint Speed Test**).
3. **T+1:15 — Auto-Updating Browser Extension (Optional)**: Click **Prepare Auto-Update Folder** — Trainer syncs `~/.trainer/browser-capture` and opens `chrome://extensions` / `edge://extensions` automatically; pick it once via *Load unpacked* (or drag the optional Desktop `.zip`) to clip papers or chat from your browser Side Panel with automatic updates on every future Trainer upgrade.
4. **T+2:00 — Ask for Deep Principle or Code Help**: Ask *"Derive why Scaled Dot-Product Attention divides by sqrt(d_k) using state flow and save a Markdown note."* Trainer walks through every state transition and writes the note directly into `<LibraryRoot>/Trainer Library/`.
5. **T+3:30 — Open Inline Practice & Verify**: Turn a concept or file gap into an inline **FocusedPractice** card inside Chat. Iterate directly in your real code and click **Verify current file** (or run tests via VS Code Testing / Remote-SSH) to advance mastery across **Comprehension / Implementation / Debugging / Transfer** and schedule the next FSRS review.
6. **T+5:00 — Open Learning Drawer**: Click the top-right book icon to see your **Current goal**, **Due practice**, and unified **4-segment Mastery bar** in one glance.

---

## Why It Feels Different

### Honest Failure, Proxy Resilience & Endpoint Speed Test
- Unknown API gateways are never silently guessed as OpenAI-compatible
- **Direct Proxy Bypass (`ignoreSystemProxy`)** lets requests bypass broken local `HTTP_PROXY` / `HTTPS_PROXY` environment variables per connection profile
- Race candidate API base URLs in parallel (with warm-up exclusion) and adopt the fastest healthy endpoint in one click
- Empty streams, auth failures, and malformed tool calls surface actionable recovery states instead of spinner loops

<p align="center"><img src="assets/feat-speed.png" alt="Endpoint speed test" width="720" /></p>

### Full-Power Unified Library & PDF Study Reader
- Drag in PDFs (`PyMuPDF` + built-in VS Code `trainer.pdfViewer` + canonical Markdown fallback preview), web pages (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`), or auto-save coach Markdown lecture notes into `<LibraryRoot>/Trainer Library/`
- Organize with custom Library Folders, instant local search, rendered Markdown preview with images/KaTeX/Mermaid, recoverable Trash (`move to trash`), conversation Markdown export, and one-click **"Ask about this resource"** grounding

<p align="center"><img src="assets/feat-library.png" alt="Unified Trainer Library" width="720" /></p>

### MCP Integration (`docs/mcp.md`)
- Minimal opt-in stdio **Model Context Protocol** client (`TRAINER_MCP_SERVERS`) exposing external tools (e.g., GitHub / Gitee MCP servers) inside the unified agent loop (`mcp_<server>_<tool>`), governed by the same fail-closed 6-tier workspace authority ladder — see [`docs/mcp.md`](docs/mcp.md)

---

## Architecture

### System Topology

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Trainer Sidebar / Editor    │    │  Remote-SSH Workspace (Remote) │ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Resources + Drawer   │◄──►│  Read / Search / Diagnostics / │ │
│  └──────────────┬───────────────┘    │  Verified Test Execution Only  │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (OS Keychain Keys)   │
│  │  CommandRegistry · Workspace │  • Testing API → Verification Attest  │
│  │  Gateway · Sidecar Manager   │  • 1-Click Desktop .zip MV3 Bridge    │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + SSE stream                         │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  FastAPI Sidecar (Python)    │───►│  Single Unified <LibraryRoot>  │ │
│  │  • Pi Harness + 8-Tool Loop  │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + 5-Kind Memory  │    │  • Trainer Library/ (Notes/PDF)│ │
│  │  • 4-Proto Thinking + Usage  │    │  • .trainer/runtime/           │ │
│  │  • 7-Lang Verifiers + FSRS   │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • OS Sandbox + In-Proc ASGI │    │    Checkpoints · EventLedger   │ │
│  └──────────────▲───────────────┘    └────────────────────────────────┘ │
└─────────────────┼───────────────────────────────────────────────────────┘
                  │ loop-back auto-pair / direct ASGI
┌─────────────────┴───────────────────────────────────────────────────────┐
│  Chromium MV3 Companion (`browser-extension/` · Chrome/Edge/Arc/Brave)  │
│  1-Click Capture · Full Side Panel · 1-Click Site Cookie Sync · Offline │
└─────────────────────────────────────────────────────────────────────────┘
```

### Directory Layout

| Directory | Contents | Measured Size (`v1.6.7`) |
|---|---|---|
| `extension/src/` | VS Code Extension Host: commands, SecretStorage providers, WorkspaceGateway, SidecarProcessManager, Desktop `.zip` packager | `99` TS files (`59,845` lines) |
| `extension/webview/src/` | React workbench: Two Destinations, Learning Drawer, Single Composer, Thinking & Tool Timeline, Shiki/KaTeX/Mermaid, 8 locales | `247` TS/TSX/CSS files (`128,728` lines) |
| `extension/tests/` | Node test suite (`node:test`): host, webview governance, i18n, browser-capture auto-update & `.zip`, security | `212` test files · **`1,883` tests** |
| `server/app/` | FastAPI sidecar: Pi harness & 8-tool loop, IdentityService (`SOUL.md`), 5-kind PersonalMemory, FSRS, 7-lang verifiers, OS kernel sandbox | `260` Python files (`178,627` lines) |
| `server/tests/` | Backend `pytest` suite covering API routes, Pi harness, identity/memory, pedagogy, 4-protocol probes, verifiers, authority | `148` test files (`156` `.py`) · **`3,077` tests** |
| `shared/src/` | Shared deterministic TypeScript governance, 48-template provider catalog & protocol contracts reused across Host, Webview & Tests | `52` TS files (`23,248` lines) |
| `remote-extension/src/` | Remote-SSH Companion (`extensionKind: ["workspace"]`) for remote file & verification ops | `2` TS files (`1,450` lines) |
| `browser-extension/` | Chromium MV3 Capture popup, auto-reload updater, offline queues, context menus, 1-click Cookie sync & synced Side Panel client | `8` source files (`7,900+` lines) |
| `extension/bundled/` | Slimmed frozen PyInstaller sidecar runtime & bundled `trainer-workspace-companion.vsix` | Packaged VSIX ~`86 MB` (`darwin-arm64`) |

### Canonical Snapshot Contract (`WorkbenchSnapshot`)

All primary state-carrying HTTP routes return the canonical **`WorkbenchSnapshot`** (`39` top-level fields in `server/app/core/models.py`, including real `latest_token_usage`, identity maturity, and learning state), synchronized incrementally via `snapshot_revision` across `extension/src/`, `shared/src/`, and the React store.

---

## Safety Model

- **API keys stay in OS Keychain / VS Code `SecretStorage`** — never written into workspaces, `<LibraryRoot>`, snapshots, or logs (`npm run verify:credentials` scans all `6,089` tracked files)
- **VS Code Workspace Trust enforced fail-closed** — untrusted windows block inspection and remote verification actions
- **Asymmetric dual-space authority & fail-closed OS kernel sandbox** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`): `<ProjectRoot>` stays strictly read-only by default (and Remote-SSH workspaces lock out structural writes unconditionally); `library_exec` inside `<LibraryRoot>` runs exclusively under OS kernel sandboxing (`sandbox-exec` on macOS / `bwrap` on Linux) and fails closed when unavailable, refusing daemon helpers (`open`, `launchctl`, `security`, …), keeping trash read-only, tearing down entire process groups (`os.killpg`), and capping stream reads
- **Owner-only runtime secrets (`0o600`)**: imported site login cookies (`~/.trainer/runtime/browser-cookies.json`) and short-lived single-use bootstrap handshakes (`bootstrap-pair.json` / Desktop `.zip`) are written with `0o600` permissions and never touch your coding repository
- **Unified `<LibraryRoot>` + Recoverable Trash**: deletions move resources cleanly into recoverable trash (`trash/` / `.trash/`) rather than unrecoverable raw deletion; user coding repos receive **zero** Trainer dotfiles or caches
- **Pure-JSON Skill Sharing**: `$` skills undergo schema/length validation with zero dynamic code execution
- **Telemetry strictly opt-in and off by default**: exports only coarse local event counts when explicitly enabled — never source code, file paths, or prompts

---

## Quality Gates

> Every figure below reflects live verified workspace checks on `main` (`v1.6.7`):

| Gate | Scope & Verified Result | Command |
|---|---|---|
| **Server Tests (`pytest`)** | **148 test files (`156` `.py`) · 3,077 tests** (`0` failures) | `npm run test:server` |
| **Extension & Shared (`node:test`)** | **212 test files · 1,883 tests** (`1,883` passed, `0` failed) | `npm run test:extension` |
| **Playwright & Browser E2E** | **14 spec files · 135 E2E cases** + **29/29** real Chromium extension checks + **361/361** UI geometry assertions | `npm run test:e2e && npm run test:browser-capture-e2e` |
| **Static Analysis & Types** | `ruff check` (`0` errors) · `pyright` (`0` errors over `server/app` **and** `server/tests`, zero `type: ignore`) · CSS + stale-artifact + source-size ratchet + `tsc` (`0` errors) | `npm run check && npm run verify:server-pyright` |
| **i18n Completeness Gate** | **181** `appUiCopy` (235 entries) + **196** `settingsText` (229 entries) + **306** `hostCommandCopy` (350 entries + 24 localized tables) + **675** locale-keyed host blocks across **8 languages** (`0` missing / `0` leaks / `0` stray literals) | `npm run verify:i18n` |
| **Copy Vocabulary & Secrets** | **369** source files clean (`0` banned-term violations) · **6,089** repo files clean (`0` plaintext credentials) | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Browser Extension Parity** | Source + staged artifact verification (`5` scripts parsed, `9` manifest assets, `8` locales, staged parity & `contentHash` OK) | `npm run verify:browser-extension:artifacts` |
| **CI Release Targets** | **3 native desktop targets**: `darwin-arm64`, `linux-x64`, `win32-x64` | `.github/workflows/release.yml` |

*(Note: Manual human pedagogy sign-off `T-0028` remains tracked in [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md) and `.trainer-convergence/acceptance-matrix.json` as human-gated.)*

---

## i18n · Eight Languages

Full UI copy, settings, host commands, browser capture extension (popup, context menus, notifications, Side Panel, `_locales/`), and README documentation live in parallel across **8 languages**:

`zh-CN` (简体中文) · `en-US` (English) · `es-ES` (Español) · `fr-FR` (Français) · `de-DE` (Deutsch) · `ja-JP` (日本語) · `ko-KR` (한국어) · `pt-BR` (Português)

Verified automatically by `npm run verify:i18n` with cross-script leak, missing-locale, and stray host literal guards.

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
  note   = {v1.6.7}
}
```

---

<div align="center">

**// Train Your AI · Grow With Your AI**

`v1.6.7` · Made with coffee, FSRS, RethinkFun state-flow pedagogy, 5,095 automated tests, and a coach that teaches freely without ever modifying your repository.

</div>
