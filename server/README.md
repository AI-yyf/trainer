# Trainer Sidecar (`server/`)

Local FastAPI Python 3.12 sidecar powering Trainer's coaching loop, pedagogy kernel, memory engine, FSRS scheduler, library ingestion, and host-attested verification.

## Package Layout

- `app/main.py` / `app/api/` — FastAPI app factory, `TrainerRuntime` wiring, and domain routers (`workspace`, `memory`, `learning`, `resources`, `provider`, `sandbox`, `research`, `training_handoff`, `mcp`, `browser`)
- `app/llm/` — ReAct coach agent loop (`agent_loop.py`), 5-protocol provider abstraction (`provider_service.py`), system-proxy bypass support, streaming reasoning/tool stage events, tool registry (`save_lecture_note`, `inspect_learning_truth`, `read_file`, etc.), and grounded reply recovery guards
- `app/features/learning/pedagogy/` — RethinkFun state-flow pedagogy kernel (`service.py`, `turn_decide.py`, `stage_composer.py`, `workspace_understanding.py`)
- `app/features/learning/training/` — FSRS spaced-repetition scheduler, card generator/router, and 5-phase handoff (`LEARN → TRY → VERIFY → REFLECT → RETURN`)
- `app/features/learning/memory/` & `app/features/*/repo/` — SQLite (`<LibraryRoot>/.trainer/runtime/trainer.sqlite3`) + bilingual SQLite FTS5 search + per-project fail-closed isolation
- `app/features/library/resources/` — Unified `<LibraryRoot>/Trainer Library/` management, PyMuPDF/Trafilatura/MarkItDown ingestion (`ingest*.py`), normalized Markdown + visual assets
- `app/features/workspace/` — Workspace classifier and fail-closed `WorkspaceAuthority` gate

## Local Development & Verification

```bash
cd server
uv sync --frozen --extra dev --python 3.12

# Run backend test suite
.venv/bin/pytest tests -q

# Static lint and type gates (must both exit 0)
.venv/bin/python -m ruff check app tests
.venv/bin/python -m pyright app
```

From the repository root, you can also run `npm run test:server` and `npm run verify:server-pyright`.

## Running Without VS Code

The sidecar can run on its own for study that needs no code editor — a paper, a proof, a language. `app/standalone.py` starts the ordinary sidecar bound to one study folder:

```bash
TRAINER_PROVIDER_API_KEY=… npm run standalone -- --root ~/Trainer/线性代数 --name 线性代数 \
  --provider-base-url https://api.example.com/v1 --provider-model some-model
```

- It listens on `127.0.0.1:8765` (the port the browser extension probes first) and prints a pairing code; enter it once in the Trainer browser popup, after which the browser pairs without a code. `--extension-dir <unpacked extension folder>` seeds `bootstrap-pair.json` there so even the first pairing needs no code.
- The model connection comes from the environment and the command line only (`TRAINER_PROVIDER_API_KEY`, `TRAINER_PROVIDER_BASE_URL`, `TRAINER_PROVIDER_MODEL`, optional `TRAINER_PROVIDER_PROTOCOL`). The key is never written to disk; the connection is tested once at startup, exactly as the editor's Settings do before a first send.
- The folder is used exactly as an editor would use it: data under `<folder>/.trainer/runtime`, and the workspace is the folder itself. Opening that same folder as the workspace folder in VS Code later shows the same conversations, library and learner state — nothing is merged afterwards because nothing was kept apart. (A Trainer *root* that owns several projects keeps its data under the root instead; standalone mode targets a single folder.) Core routes are guarded by a per-instance token generated at launch, as under the editor.
