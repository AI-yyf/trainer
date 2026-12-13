# Privacy Policy — Trainer & Trainer Capture

Trainer is a **local-first, open-source** learning coach for VS Code and Chromium-based browsers (Edge, Chrome, Brave, Arc, Vivaldi).

## 1. Zero Developer Telemetry & Zero Cloud Accounts
- Trainer does **not** operate any developer-hosted backend, analytics server, or telemetry endpoint.
- Your conversations, study library, PDF annotations, learning plans, FSRS spaced-repetition schedules, and mastery records stay strictly on your own machine (inside your local workspace/library directory and SQLite database).

## 2. Model Provider Requests (User-Configured Only)
- When you ask Trainer a coaching question, your local Trainer sidecar (`127.0.0.1`) sends only the necessary prompt context directly to the LLM API endpoint **you explicitly configured** (for example OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, or a local Ollama server).
- API keys are stored in VS Code SecretStorage (in VS Code) or your operating system keychain (macOS Keychain, Windows DPAPI, Linux Secret Service in standalone mode) and are never sent to Trainer's authors.

## 3. Browser Companion (`Trainer Capture`) Permissions & Data Boundary
- **Loopback-only backend**: The browser companion communicates exclusively with your local Trainer sidecar on `http://127.0.0.1/*` and `http://localhost/*`.
- **No cookie harvesting**: Trainer Capture does **not** read, export, sync, or store browser cookies or login credentials.
- **Explicit user-triggered capture**: Page text, selections, or PDF URLs are extracted and sent to your local sidecar **only** when you explicitly invoke capture, click the floating selection/PDF action, or ask a question in the Trainer side panel.
- **Minimal permissions**: Mandatory `host_permissions` are restricted to loopback (`http://127.0.0.1/*`, `http://localhost/*`); broader page origins remain optional (`optional_host_permissions`) or active-tab scoped (`activeTab`, `scripting`).

## 4. Read-Only Project Guarantee
- Trainer treats your active codebase (`<ProjectRoot>`) as strictly read-only. Automated verification runs inside OS kernel sandboxes (macOS Seatbelt, Linux `bwrap`, Windows AppContainer + Job Object) with outbound network access disabled.

## 5. Contact & Source Transparency
- Full source code and build provenance attestations are publicly auditable at: <https://github.com/AI-yyf/trainer>
- Report privacy or security issues via GitHub Security Advisories on the repository.
