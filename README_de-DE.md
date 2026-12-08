# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Trainiere deine KI · Wachse mit deiner KI · Wo KI und Menschen zusammen wachsen" width="100%" />

**Ein langfristiger Coding- und Lern-Coach direkt in deiner VS-Code-Sidebar — und im Side Panel deines Browsers.**

**Er lehrt frei im Chat, hält dein Projekt-Repository strikt schreibgeschützt, verifiziert an echtem Code in 7 Sprachen und zählt nur eigenständige Beherrschung.**

**// Engineering-Pass ≠ Eigenständige Beherrschung // Verifizieren + Wiederholen = Wachstum**

[English](README.md) · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · Deutsch · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#installation)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#qualitätsgates)
[![Provider](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#drei-schritte-kein-vierter)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--acht-sprachen)

[Warum](#warum-es-trainer-gibt) ·
[Installation](#installation) ·
[Drei Schritte](#drei-schritte-kein-vierter) ·
[Mechaniken](#kernmechaniken) ·
[Zwei Ziele](#zwei-ziele--ein-gespräch) ·
[Remote-SSH](#remote-ssh-companion) ·
[Vergleich](#vergleich) ·
[5-Min-Demo](#fünf-minuten-demo) ·
[Design](#warum-es-sich-anders-anfühlt) ·
[Architektur](#architektur) ·
[Sicherheit](#sicherheitsmodell) ·
[Qualität](#qualitätsgates) ·
[Danksagungen](#danksagungen) ·
[🎭 Die Crew](docs/CAST.md)

</div>

---

## Warum es Trainer gibt

> Entwickler bleiben nicht hängen, weil es an Tutorials mangelt.
> Sie bleiben hängen, weil nichts die Lernschleife schließt.

Ein Chat mit einem LLM verdampft in dem Moment, in dem er endet; Videos sind passiv; das Konzept, das du am Dienstag halb verstanden hattest, ist am Freitag weg.

Schlimmer noch: **vibe coding** — drei Monate lang Code von der KI schreiben lassen, während du nichts davon verstehst.

**Trainer löst das direkt im Editor.**

Er ist kein Chat-Wrapper — er ist ein Coach mit Gedächtnis, Lehrplan und Prüfungsordnung:

- Er **plant** dein Lernen in Etappen und verfolgt, wo du wirklich stehst — nicht, wo du dich nur fühlst
- Er **trainiert** dich mit Lernkarten, Theorie-Drills und eingebetteten Übungen direkt an deinem echten Projekt
- Er **verifiziert** dein Können an deinem realen Code — über FastAPI reden zählt nichts, solange deine aktuelle Datei es nicht beweist
- Er **erinnert** sich über Sitzungen, Projekte und Wochen hinweg und plant Wiederholungen auf der **FSRS**-Vergessenskurve
- Er **bearbeitet niemals dein Repository für dich** — er erklärt frei im Chat (inklusive vollständiger Herleitungen und Code), hält `<ProjectRoot>` strikt schreibgeschützt und trennt angeleitete Durchläufe sauber von eigenständiger Beherrschung

**Und diese Disziplin geht über Code hinaus.** Dieselbe „erst verifizieren“-Schleife trägt auch Close Reading, Prinzipien-Vorlesungen und geistes- oder sprachwissenschaftliches Lernen mit eigenen Verifier-Paketen und Fähigkeitsdimensionen.

<div align="center">

| vibe coding · der heutige Standard | Trainer · wie es sein sollte |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# hast du es verstanden?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| Output = Vergessen | Output + Gedächtnis + Wiederholung = Wachstum |

</div>

---

## Installation

**Per vorgebautem VSIX (drei CI-geprüfte Desktop-Plattformen):**

Lade die `.vsix` passend zu Betriebssystem und Architektur (`darwin-arm64` / `linux-x64` / `win32-x64`) aus den [Releases](https://github.com/AI-yyf/trainer/releases/latest):

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

Oder im VS-Code-Extensions-Panel → `···` → *Aus VSIX installieren…* → Fenster neu laden. Hinweise zu Paketierung und Speicherpfaden stehen in [`extension/README.install.md`](extension/README.install.md).

**Browser-Erweiterung & Side Panel (1× laden, automatische Updates):**

1. Öffne in VS Code **Einstellungen → Browser-Erweiterung & Side Panel** und klicke auf **Auto-Update-Ordner vorbereiten (Empfohlen: 1× laden)** — Trainer synchronisiert `~/.trainer/browser-capture` (inkl. Einmal-Handshake & SHA-256-`contentHash`), öffnet den Ordner **und öffnet automatisch `chrome://extensions` (oder `edge://extensions`)**
2. Aktiviere oben rechts den **Entwicklermodus**, klicke auf **Entpackte Erweiterung laden** und wähle einmalig `~/.trainer/browser-capture` — automatische Verbindung ohne Code, und künftige Trainer-Updates synchronisieren und laden sich selbst neu (inkl. **Jetzt neu laden** im Popup bei geöffnetem Side Panel; Desktop-`.zip` bleibt als Option erhalten)

**Aus dem Quellcode:**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Öffne das Repo in VS Code und drücke `F5` (Extension Development Host) oder baue lokal ein `.vsix` mit `npm run package:vsix`.

**Voraussetzungen:** VS Code `≥ 1.96` · Python `3.12` (für Quellcode-Builds; VSIX enthält den eigenständig gefrorenen Sidecar) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Drei Schritte, kein vierter

Kaltstart **ohne Konfigurationsmauer**: Öffne Trainer und lande direkt im Chat. Zum Verbinden eines Modells genügen drei Schritte:

1. Öffne **Einstellungen → Verbindung** (Zahnrad oben rechts)
2. Wähle aus **48 integrierten Provider-Vorlagen** (`OpenAI`, `Anthropic`, `Gemini`, `OpenCode Go`, `OpenRouter`, `DeepSeek`, `Ollama` oder füge Relay-JSON ein) mit deklariertem Protokoll (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini` oder `Azure OpenAI`), trage deinen **API-Schlüssel** (ausschließlich im OS-Schlüsselbund über VS Code `SecretStorage`) und das **Modell** ein
3. Falls lokale Proxy-Variablen (`HTTP_PROXY` / `HTTPS_PROXY`) `502` oder Timeouts auslösen, schalte **Netzwerk-Proxy** auf **System-Proxy ignorieren (Direkt)** und klicke auf **Verbindung testen**

Trainer lädt die Modellliste, prüft Streaming, Tool-Calling und Denkfähigkeit und meldet Fehler ehrlich (`invalid_key_or_permission`, `network` oder Abweisung leerer Streams).

<p align="center">
  <img src="assets/screenshots/de-DE/settings-connected.png" alt="Verbindungszusammenfassung in den Einstellungen" width="380" />
  <img src="assets/screenshots/de-DE/settings-quick-setup.png" alt="Verbindungsformular mit System-Proxy-Bypass" width="380" />
</p>

---

## Kernmechaniken

### ① Verifikationsgates — du schreibst den Code, der Code beweist es

Eine Trainingskarte rückt niemals weiter, bevor die Verifikation gegen deinen echten Code gelaufen ist; einen manuellen „als erledigt markieren“-Button gibt es absichtlich nicht.

<p align="center"><img src="assets/feat-verify.png" alt="Verifikationsgates" width="720" /></p>

- **Schreibgeschützter 7-Sprachen-`CodeToolchainPlanner`** (`server/app/evaluator/verifiers.py`, `service.py`): führt echte Prüfungen für **Python, TypeScript, JavaScript, Go, Rust, C und C++** aus, zwingt alle Compiler- und Build-Caches nach `<LibraryRoot>` (null Spuren in `<ProjectRoot>`) und bewertet jedes Kriterium in `acceptance_criteria` + `expected_symbols`
- **Fail-closed deterministische Multi-Fach-Hooks** (`server/app/evaluator/verifiers.py`, `hooks.py`): `combine_verdict()` hält den Status `PENDING`, sobald ein deterministischer Hook `SKIPPED` oder `PENDING` ist (niemals stilles Bestehen ohne menschliche Übernahme), und erweitert deterministische Prüfungen über Code hinaus auf Mathematik-Herleitungen (`FormulaStructureHook`), Literatur-/Quellenbelege (`CitationReferenceHook`), Wortzahlfenster, verbotene Phrasen, Absatzstruktur und Zitatbalance
- **Monotones Assistenz-Protokoll** (`server/app/training/attempt_store.py`): laufende Versuche führen `assistance_level` streng monoton zusammen (`independent` → `hint` → `guided` → `demonstrated`), sodass unterstützte Durchläufe niemals stillschweigend zu eigenständiger Beherrschung herabgestuft werden
- **VS Code Testing API Attestation** (`extension/src/testing/`): echte Test-Resultate testieren direkt an `/training/verification/attest` — unbekannte oder abgebrochene Läufe fälschen niemals ein Bestehen
- **Remote-SSH Lese-/Prüf-Proxy**: verifiziert Dateien auf Remote-Hosts, ohne API-Keys oder deine Bibliothek vom lokalen Rechner wegzubewegen

### ② Projektübergreifende Identität, Langzeitgedächtnis & Einheitliches `<LibraryRoot>`

Deine Identitätsdatei, dein persönliches Gedächtnis, alle gesammelten Materialien und gespeicherten Vorlesungsnotizen liegen in **einem einzigen `<LibraryRoot>`-Verzeichnis** deiner Wahl — deine Code-Repositories bleiben zu 100 % sauber (`git status` ohne Fremddateien).

<p align="center"><img src="assets/feat-memory.png" alt="Langzeitgedächtnis und einheitliches LibraryRoot" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + schreibgeschützte (0o444) USER.md / MEMORY.md / TEACHING.md
├── Trainer Library/          # Durchsuchbare Ressourcen & automatisch gespeicherte Markdown-Notizen
│   ├── Vorlesungsnotizen/    # Von `library_write(action="save_lecture_note")` erzeugt
│   └── Papers/               # Importierte PDFs, Webseiten-Snapshots & Referenzblätter
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), Qdrant-Vektorindex, Checkpoints & Audit-Logs
```

- **Menschzentrierter `IdentityService` (`SOUL.md` SSOT)** (`server/app/core/identity.py`): pflegt `<LibraryRoot>/Identity/SOUL.md` als zentrale Quelle sowie automatisch erzeugte schreibgeschützte (`0o444`) Projektionen (`USER.md`, `MEMORY.md`, `TEACHING.md`), damit Trainer denselben Lernenden projekt- und fachübergreifend kennt, während jede fachliche Beherrschung eigenständig nachgewiesen wird
- **`PersonalMemoryService` (FTS5 + `EventLedger` + nicht-blockierende Extraktion)** (`server/app/memory/personal_memory.py`): indexiert Vorlieben, Denkgewohnheiten und Korrekturen in SQLite FTS5 mit vollständiger `EventLedger`-Nachvollziehbarkeit, extrahiert neue Erinnerungen asynchron nach jedem Zug und zeigt im Chat nur eine dezente **Erinnerung aktualisiert**-Pille (Ansehen/Rückgängig mit einem Klick, ohne Floskeln im Antworttext)
- **Spaced Repetition & Live-Flow-Schutz**: strukturierter SQLite-Zustand + semantischer Abruf (`Qdrant` mit lokalem Fallback) auf der **`py-fsrs`**-Vergessenskurve (`server/app/memory/review_scheduler.py`); fällige Wiederholungen pausieren während aktiver Implementierung, und projektübergreifender Transfer erfordert Nachweise über mehrere Workspaces (`server/app/memory/transfer_skills.py`)

### ③ RethinkFun State-Flow Trainingsschleife

Die zustandsbasierte, intuitionsgeleitete Lehrmethode von Trainer ist direkt vom Tech-Blogger und KI-Pädagogen **[RethinkFun](https://rethink.fun)** inspiriert (Problemkontext zuerst, lückenlose Herleitung ohne „offensichtlich“-Füllwörter und direkte Rückbindung zwischen Code und Theorie). Das Training lebt unmittelbar in der Konversation statt hinter verstreuten Verwaltungs-Tabellen:

<p align="center"><img src="assets/feat-training.png" alt="Die Trainingsschleife" width="720" /></p>

- **Drei kalibrierte Unterrichtspfade** (`server/app/pedagogy/` + `server/app/llm/`):
  - **Schnelle Umsetzungsführung**: orientiert an konkreten Symbolen und fehlgeschlagenen Checks ohne unnötiges Dozieren
  - **Tiefe Konzept-Vorlesungen (`save_lecture_note`)**: leitet Gleichungen und Zustandsübergänge Schritt für Schritt her, verbindet minimalen ausführbaren Code mit Theorie und speichert sauberes Markdown in `<LibraryRoot>/Trainer Library/`
  - **Geerdete Status- & Evidenzabfrage (`inspect_learning_truth`)**: beantwortet Fortschrittsfragen direkt aus verifizierten Server-Fakten ohne interne UUIDs oder JSON-Felder zu leaken
- **5-Phasen-Zustandsmaschine** (`LEARN → TRY → VERIFY → REFLECT → RETURN` in `server/app/training/handoff.py`)

### ④ Einheitliche Agent-Schleife, Live-Thinking & Schreibgeschütztes `<ProjectRoot>`

Der Coach liest Dateien, Diagnostics und Workspace-Struktur für dich — produktive Edits bleiben immer in deinen Händen (`server/app/workspace/authority.py` erzwingt schreibgeschützte Quell-Boundaries).

<p align="center"><img src="assets/feat-youwrite.png" alt="Du schreibst, der Coach führt" width="720" /></p>

- **Einheitliche `_execute_turn_events`-Agent-Schleife & Pi-Harness** (`server/app/llm/agent_loop.py`, `harness.py`): führt eine durchgängige Streaming-Schleife über 8 orthogonale Tool-Primitive (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), hält einen sitzungsinvarianten Prompt-Präfix ab Byte 0 (`build_static_coaching_prefix`) für warme KV-Caches, nutzt 65%/35%-Head+Tail-Kürzung und unterstützt `steering`-Unterbrechungen mitten im Tool-Batch
- **Live-einklappbarer Thinking-Block + mehrstufige Tool-Timeline**: streamt inkrementelle `reasoning_delta`-Ereignisse in einen ruhigen einklappbaren Thinking-Block (klappt automatisch ein, sobald der Antworttext startet; persistierte `reasoning`-Teile gelangen niemals in den sichtbaren Antworttext) neben einer Live-Tool-Timeline mit Schrittstatus und klickbaren Zielen
- **Kernel-gesandboxtes `library_exec`**: Befehle in `<LibraryRoot>` laufen fail-closed in einer OS-Kernel-Sandbox (macOS `sandbox-exec` / Linux `bwrap`), während `<ProjectRoot>` strikt schreibgeschützt bleibt

### ⑤ Grounding, ehrliche Kompaktierung & echte Token-Telemetrie

- **Strikte Kompaktierungs-Ehrlichkeit** (`structured_compaction_summary` in `server/app/llm/harness.py`): trennt erfolgreiche Tool-Läufe (`### Done`) sauber von fehlgeschlagenen oder abgebrochenen Läufen (`### Failed / Skipped`) und bewahrt `### Cognitive State / Misconceptions`, damit aufgedeckte Wissenslücken niemals verloren gehen oder als erledigt gelten
- **Echter 4-Protokoll-`ProviderUsage`-Kontext-Ring**: speist reale `prompt_tokens`, `completion_tokens`, `cached_tokens` und `total_tokens` über OpenAI Chat, OpenAI Responses, Anthropic Messages und Gemini direkt in den Composer-Kontext-Ring und Sitzungs-Snapshots
- **Deterministische Antwort-Kontinuitäts- und Recovery-Guards** (`coaching_recovery.py`, `coaching_replies.py`): fangen leere Streams, fehlerhafte Tool-Antworten und Sprachdrift zuverlässig ab

---

## Zwei Ziele + Ein Gespräch

> Ruhige, feste Shell: **Chat** und **Materialien** in der Kopfzeile; **Lernen-Schublade**, **Sitzungsverlauf** und **Einstellungen** rechts oben; **ein einziges Eingabefeld (Single-Composer-Souveränität)** über alle Ansichten hinweg.

| Oberfläche | Rolle | Inhalt |
|---|---|---|
| **Chat** (`coach`) | Hauptarbeitsfläche | Streaming-Antworten im State-Flow, Live-einklappbarer **Thinking**-Block, mehrstufige **Tool-Timeline**, dezente **Erinnerung aktualisiert**-Pille, realer `ProviderUsage`-**Kontext-Ring**, 6-Stufen-Thinking-Auswahl im Modellmenü, Sitzungsverlauf mit **Umbenennen & Löschen**, einklappbare **Inline-Übungskarten** (ohne zweites Textfeld), `$`-Skill-Palette |
| **Materialien** (`resources`) | Bibliothek & Reader | Einheitlicher `<LibraryRoot>`-Ordnerbaum, lokaler Schnellfilter, gerenderte VS-Code-Markdown-Vorschau mit Bildern & KaTeX/Shiki/Mermaid, PDF/DOCX/URL-Ingest, wiederherstellbarer Papierkorb |
| **Lernen-Schublade** (`plan` / `training` / `progress`) | Schreibgeschütztes Gedächtnis | Modales Panel über dem Chat (Entwurf bleibt erhalten) mit drei ruhigen Karten: **Aktuelles Ziel**, **Fällige Übung** und **Beherrschung** (ein **4-Segment-Kompetenzbalken**, ohne Prozente) |
| **Einstellungen** (`settings`) | Zentrale Konsole | 5-Protokoll-Verbindung + **Direkter Proxy-Bypass** + **6-Stufen-Thinking-Intensität** (mit optionalem Token-Budget), Coach-Stil + `SOUL.md`-Identität + persönliches Gedächtnis + `$`-Skills, **Workspace `<LibraryRoot>`** + Remote Companion, 8 Sprachen & Telemetrie-Opt-in |

*(Alle sechs internen Kompatibilitätsrouten — `coach`, `plan`, `resources`, `training`, `progress`, `settings` — bleiben für Deep Links und Wiederherstellung gültig.)*

<p align="center">
  <img src="assets/screenshots/de-DE/chat-first-run.png" alt="Leerer Startzustand im Chat" width="255" />
  <img src="assets/screenshots/de-DE/coach-teach.png" alt="State-Flow-Vorlesung, Notizspeicherung und Nachrichtenaktionen" width="255" />
  <img src="assets/screenshots/de-DE/plan.png" alt="Lernen-Schublade mit 4-Segment-Kompetenzbalken" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/de-DE/training.png" alt="Erweiterte Inline-Übungskarte mit einzigem Eingabefeld" width="255" />
  <img src="assets/screenshots/de-DE/resources.png" alt="Bibliothek unter LibraryRoot" width="255" />
  <img src="assets/screenshots/de-DE/coach-narrow.png" alt="Kompaktes 340px-Seitenleistenlayout" width="215" />
</p>

### Eigene `$`-Skills — erstellen, teilen, installieren

Tippe `$` im einzigen Eingabefeld für sofortigen Zugriff auf integrierte und eigene Prompt-Skills. Verwaltung unter **Einstellungen → Coach → Skills** — reine JSON-Daten ohne `eval()` und mit Schutz der Standard-Trigger.

<p align="center">
  <img src="assets/screenshots/de-DE/skill-deck.png" alt="$-Skill-Palette im Eingabefeld" width="380" />
  <img src="assets/screenshots/de-DE/skill-manager.png" alt="Skill-Verwaltung in den Einstellungen" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="Eigene Skills" width="720" /></p>

---

## Remote-SSH Companion

Für Remote-Linux/SSH-Workspaces trennt Trainer sauber zwischen **lokalem Gehirn und entfernten Händen**:

- **UI-Extension + Python-Sidecar + API-Keys + `<LibraryRoot>`** verbleiben stets lokal auf deinem Hauptrechner
- **`remote-extension/`** (`Trainer Workspace Companion`, gebündelt als `extension/bundled/remote/trainer-workspace-companion.vsix`) läuft auf dem Remote-Host für schreibgeschütztes Dateilesen, Symbolsuche, Diagnostics und gesteuerte Testausführung (`trainer.remote.verify`)
- **Harte Schreibsperre auf Remote-Quellcode**: Schreiboperationen auf dem Remote-Repo werden ausnahmslos abgewiesen

<p align="center">
  <img src="assets/screenshots/de-DE/settings-workspace.png" alt="Workspace-Einstellungen mit einheitlichem LibraryRoot" width="380" />
</p>

---

## Vergleich

| Dimension | Vibe-Tools | Chat-IDEs | Flashcard-Apps | **Trainer** |
|---|---|---|---|---|
| Ändert deine Repo-Dateien | ✅ | ✅ | ❌ | ❌ (strikt schreibgeschütztes `<ProjectRoot>`) |
| Verifiziert an realem Code | ❌ | ❌ | ❌ | ✅ 7-Sprachen-Sandbox + VS Code Testing + Remote-SSH |
| Langzeitgedächtnis | ⚠️ Kontextfenster | ⚠️ Kurz-Zusammenfassung | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` unter `<LibraryRoot>` |
| Hält dein Git-Repo sauber | ⚠️ mischt Dateien | ⚠️ | n/v | ✅ ein `<LibraryRoot>`, null Repo-Schreibzugriffe |
| Spaced Repetition nach FSRS | ❌ | ❌ | ✅ | ✅ inkl. Live-Flow-Unterdrückung |
| Browser Side Panel & Capture | ❌ | ❌ | ⚠️ Clipper | ✅ 1-Klick-Desktop-`.zip` + Side Panel + Cookie-Sync |
| Berechtigungen & OS-Sandbox | ❌ | ⚠️ Trust-Dialog | ❌ | ✅ 6 Stufen + `sandbox-exec`/`bwrap` + Remote-Sperre |
| Offene Testabdeckung | closed source | closed source | closed source | ✅ **5.095 Fälle** (`3.077` pytest + `1.883` Host + `135` E2E) |
| i18n | ⚠️ | ⚠️ | ⚠️ | ✅ **8 Sprachen** mit CI-Vollständigkeitsgate |

> Andere Tools lassen dich Code schneller ausspucken; **Trainer sorgt dafür, dass du wirklich beherrschst, was du baust.**

---

## Fünf-Minuten-Demo

1. **T+0:00 — Trainer öffnen**: Sidebar-Icon klicken und ohne Konfigurationsmauer direkt in **Chat** starten.
2. **T+0:30 — Modell verbinden**: Unter **Einstellungen → Verbindung** Protokoll, URL, Modell und Keychain-API-Schlüssel eintragen (bei Bedarf **System-Proxy ignorieren (Direkt)** aktivieren) und **Verbindung testen** drücken.
3. **T+1:30 — Tiefe Erklärung anfordern**: Beispiel: *„Erkläre mir mit State-Flow, warum Scaled Dot-Product Attention durch sqrt(d_k) teilt, und speichere eine Markdown-Notiz.“* — die Notiz landet sauber in `<LibraryRoot>/Trainer Library/`.
4. **T+2:30 — Inline-Übung bearbeiten**: Klappe die eingebettete **FocusedPractice**-Karte aus und schreibe direkt in deinem Projekt — alle Rückfragen und Antworten laufen durch dasselbe Eingabefeld.
5. **T+4:00 — Verifizieren & FSRS aktualisieren**: Klick auf **Aktuelle Datei prüfen** (oder führe Tests über VS Code Testing / Remote-SSH aus). Bestehende Checks schalten **Verständnis / Implementierung / Fehlersuche / Transfer** weiter und terminieren FSRS.
6. **T+5:00 — Lernen-Schublade öffnen**: Ein Klick auf das Buch-Icon zeigt Aktuelles Ziel, Fällige Übungen und den 4-Segment-Balken auf einen Blick.

---

## Warum es sich anders anfühlt

### Ehrliches Scheitern & Proxy-Bypass
- Unbekannte Gateways werden nie blind als OpenAI-kompatibel vermutet
- **System-Proxy ignorieren (Direkt)** umgeht störende lokale `HTTP_PROXY` / `HTTPS_PROXY`-Variablen pro Verbindungsprofil
- Leere Streams, Auth-Fehler und abgebrochene Tool-Calls zeigen sofort klare Recovery-Hinweise statt Endlos-Spinner

### Endpoint-Speedtest & 6-Stufen-Thinking-Steuerung
- Mehrere Kandidaten-Endpoints treten parallel mit Warm-up-Bereinigung gegeneinander an
- **6-Stufen-Thinking-Intensität** (`auto` / `off` / `low` / `medium` / `high` / `xhigh` + optionales eigenes Token-Budget) sauber auf alle 4 Wire-Protokolle (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`) abgebildet — umschaltbar in den Einstellungen und im Composer-Modellmenü, stets abgestimmt auf verifizierte Modellfähigkeiten

<p align="center"><img src="assets/feat-speed.png" alt="Endpoint-Speedtest" width="720" /></p>

### Einheitliche Bibliothek unter `<LibraryRoot>`
- Importiere PDFs (`PyMuPDF`), Webseiten (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`) oder speichere Vorlesungsnotizen direkt in `<LibraryRoot>/Trainer Library/`
- Mit lokalem Filter, gerendertem Markdown inkl. KaTeX/Shiki/Mermaid, wiederherstellbarem Papierkorb und Ein-Klick-Kontextübergabe an den Chat

<p align="center"><img src="assets/feat-library.png" alt="Einheitliche Bibliothek" width="720" /></p>

### Browser Quick Capture, 1-Klick-Desktop-`.zip` & Side Panel (`browser-extension/`)
- **Automatisiertes Desktop-`.zip`-Setup**: 1 Klick in den VS-Code-Einstellungen erzeugt `~/Desktop/trainer-browser-capture.zip` mit neustartsicherem Pairing-Handshake, zeigt es im Finder/Explorer an und öffnet automatisch `chrome://extensions` / `edge://extensions` zum direkten Drag-and-Drop ohne Pairing-Code
- **Web-/PDF-/GitHub-Capture + Side Panel**: Webseiten, arXiv-PDFs, GitHub-Repos oder markierten Text direkt nach `<LibraryRoot>/Trainer Library/` oder als Chat-Entwurf senden — inkl. Offline-FIFO-Warteschlange und vollständigem Side Panel in 8 Sprachen
- **Direkte Website-Anmeldung & 1-Klick-Cookie-Sync**: Melde dich für geschützte Kurse oder Paper direkt über VS Code auf der Website an (**Direkt auf der Website anmelden**) oder klicke im Haupt-Popup der Browser-Erweiterung auf **Login-Cookies dieser Seite importieren** (gespeichert mit `0o600` in `~/.trainer/runtime/`, kein JSON-Export nötig)

<p align="center">
  <img src="assets/screenshots/de-DE/browser-capture.png" alt="Trainer Capture Browser-Popup" width="320" />
</p>

### MCP-Integration (`docs/mcp.md`)
- Optionaler stdio-**MCP-Client** (`TRAINER_MCP_SERVERS`) bindet externe MCP-Server (z. B. GitHub / Gitee) über die gemeinsame 6-stufige Fail-closed-Berechtigungsleiter in den ReAct-Loop ein — Details unter [`docs/mcp.md`](docs/mcp.md)

---

## Architektur

### Systemtopologie

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Trainer-Sidebar (Lokal)     │    │  Remote-SSH Workspace (Remote) │ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Materialien + Drawer │◄──►│  Nur Lesen / Suche / Diagnose  │ │
│  └──────────────┬───────────────┘    │  & verifizierte Testausführung │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (OS-Schlüsselbund)   │
│  │  CommandRegistry · Workspace │  • Testing API → Verification Attest  │
│  │  Gateway · Sidecar Manager   │  • Browser-Extension MV3 Brücke       │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + SSE Stream                         │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  FastAPI Sidecar (Python)    │───►│  Einheitliches <LibraryRoot>   │ │
│  │  • Einheitl. Loop + Pi-Harn. │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (Notizen)  │ │
│  │  • 6-Stufen-Thinking + Usage │    │  • .trainer/runtime/           │ │
│  │  • FSRS + Monoton-Verifiers  │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • OS-Sandbox + Authority    │    │    Checkpoints · EventLedger   │ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### Verzeichnisstruktur

| Ordner | Inhalt | Gemessene Größe (`v1.6.7`) |
|---|---|---|
| `extension/src/` | VS Code Host: Commands, SecretStorage, WorkspaceGateway, SidecarProcessManager, Desktop-`.zip`-Packer | `99` TS-Dateien (`59.845` Zeilen) |
| `extension/webview/src/` | React-Workbench: 2 Ziele, Drawer, Single-Composer, Thinking & Tool-Timeline, Shiki/KaTeX/Mermaid, 8 Sprachen | `247` TS/TSX/CSS-Dateien (`128.728` Zeilen) |
| `extension/tests/` | `node:test`-Suite: Host, Governance, i18n, Browser-Auto-Update & `.zip`, Security | `212` Testdateien · **`1.883` Tests** |
| `server/app/` | FastAPI-Sidecar: einheitlicher `_execute_turn_events` + Pi-Harness, `IdentityService` (`SOUL.md`), `PersonalMemoryService` (5 Typen/FTS5), FSRS, 7-Sprachen-Verifier, OS-Sandbox | `260` Python-Dateien (`178.627` Zeilen) |
| `server/tests/` | Backend-`pytest`-Suite für API, Pi-Harness, Identität/Memory, Pädagogik, Protokolle & Authority | `148` Testdateien (`156` `.py`) · **`3.077` Tests** |
| `shared/src/` | Geteilte deterministische Governance-Module & 48-Provider-Katalog für Host, Webview & Tests | `52` TS-Dateien (`23.248` Zeilen) |
| `remote-extension/src/` | Remote-SSH Companion (`extensionKind: ["workspace"]`) | `2` TS-Dateien (`1.450` Zeilen) |
| `browser-extension/` | Chromium MV3 Popup, Offline-Queues, 1-Klick-Cookie-Sync, Kontextmenüs & Side Panel | `8` Quelldateien (`7.536` Zeilen) |
| `extension/bundled/` | Verschlankter PyInstaller-Sidecar & `trainer-workspace-companion.vsix` | Gepacktes VSIX ~`86 MB` (`darwin-arm64`) |

### Kanonischer Snapshot-Vertrag (`WorkbenchSnapshot`)

Alle zustandsführenden Haupt-HTTP-Routen liefern ein einheitliches **`WorkbenchSnapshot`** (`39` Top-Level-Felder in `server/app/core/models.py`, inkl. realem `latest_token_usage`, Identitätsreife und Lernzustand), inkrementell synchronisiert über `snapshot_revision`.

---

## Sicherheitsmodell

- **API-Keys ausschließlich in OS Keychain / VS Code `SecretStorage`** — nie in Workspaces, `<LibraryRoot>`, Snapshots oder Logs (`npm run verify:credentials`)
- **VS Code Workspace Trust wird fail-closed durchgesetzt** — nicht vertraute Fenster blockieren Inspektion und Verifikation
- **Asymmetrische Dual-Space-Authority & OS-Kernel-Sandbox** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`): `<ProjectRoot>` bleibt strikt read-only (und Remote-Workspaces sperren Schreibzugriffe vollständig); `library_exec` in `<LibraryRoot>` läuft fail-closed in einer OS-Kernel-Sandbox (macOS `sandbox-exec` / Linux `bwrap`) mit Prozessgruppen-Abbruch und begrenzten Streams
- **Wiederherstellbarer Papierkorb + `<LibraryRoot>`**: Löschungen verschieben sicher in den Papierkorb statt endgültig zu vernichten
- **Reines JSON-Skill-Sharing**: strikte Schema- und Längenlimits ohne dynamische Code-Ausführung
- **Telemetrie Opt-in (standardmäßig aus)**: überträgt ausschließlich grobe lokale Zähler — niemals Code, Pfade oder Inhalte

---

## Qualitätsgates

> Jede Kennzahl spiegelt reale Verifikationsläufe auf `main` (`v1.6.7`) wider:

| Gate | Umfang & Verifiziertes Ergebnis | Befehl |
|---|---|---|
| **Server-Tests (`pytest`)** | **148 Testdateien (`156` `.py`) · 3.077 Tests** (`0` Fehler) | `npm run test:server` |
| **Extension & Shared (`node:test`)** | **212 Testdateien · 1.883 Tests** (`1.883` bestanden, `0` Fehler) | `npm run test:extension` |
| **Playwright-E2E-Suite** | **14 Playwright-Specs · 135 E2E-Fälle** (`135` bestanden) | `npm run test:e2e` |
| **Statische Analyse & Typen** | `ruff check` (`0`) · `pyright` (`0`, über `server/app` & `server/tests`, null `type: ignore`) · CSS + `tsc` (`0`) | `npm run check && npm run verify:server-pyright` |
| **i18n-Vollständigkeitsgate** | **181** `appUiCopy` + **196** `settingsText` + **306** `hostCommandCopy` + **675** Host-Blöcke über **8 Sprachen** (`0` Lücken) | `npm run verify:i18n` |
| **Vokabular & Secrets** | **363** Quelldateien sauber · **6.089** Repo-Dateien ohne Klartext-Credentials | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Browser-Extension-Parität** | Quelle + Staged-Bundle geprüft (`5` Skripte, `9` Assets, `8` Sprachen, Parität OK) | `npm run verify:browser-extension:artifacts` |
| **CI-Release-Ziele** | **3 Desktop-Ziele**: `darwin-arm64`, `linux-x64`, `win32-x64` | `.github/workflows/release.yml` |

*(Hinweis: Die manuelle pädagogische Abnahme `T-0028` bleibt in [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md) als manuelles Gate geführt.)*

---

## i18n · Acht Sprachen

Oberfläche, Einstellungen, Host-Meldungen, Browser-Erweiterung und READMEs erscheinen parallel in **8 Sprachen**:

`zh-CN` · `en-US` · `es-ES` · `fr-FR` · `de-DE` · `ja-JP` · `ko-KR` · `pt-BR`

Automatisch abgesichert über `npm run verify:i18n` (`extension/webview/src/lib/i18n/copy.ts`).

---

## Danksagungen

- **Runtime & HTTP**: [FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **Gedächtnis, FSRS & Parsing**: [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **Frontend & Rendering**: [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **Testing & Paketierung**: [pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **Pädagogische Inspiration**: Lehrmethodik inspiriert vom Tech-Creator **[RethinkFun](https://rethink.fun)** (State-Flow-Intuition vor bloßen Formeln) · [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **Visuelle Assets**: Generiert mit **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** (`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`)

---

## Lizenz

[MIT](LICENSE)

---

## Trainer zitieren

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

**// Trainiere deine KI · Wachse mit deiner KI**

`v1.6.7` · Gemacht mit Kaffee, FSRS, RethinkFun State-Flow-Pädagogik, automatisierten Tests und einem Coach, der frei lehrt, ohne jemals dein Repository zu verändern.

</div>
