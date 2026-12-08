# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Entrena a tu IA · Crece con tu IA · Donde la IA y los humanos crecen juntos" width="100%" />

**Un coach técnico y de programación a largo plazo que vive en la barra lateral de VS Code — y en el panel lateral de tu navegador.**

**Enseña libremente en el chat, mantiene tu repositorio estrictamente en solo lectura, verifica contra tu código real en 7 lenguajes y solo reconoce el dominio independiente.**

**// Aprobado técnico ≠ Dominio independiente // Verificar + Repasar = Crecimiento**

[English](README.md) · [简体中文](README_zh-CN.md) · Español · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Versión](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![Licencia](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Plataformas](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#instalación)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#compuertas-de-calidad)
[![Proveedores](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#tres-pasos-sin-cuarto)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--ocho-idiomas)

[Por qué](#por-qué-existe-trainer) ·
[Instalación](#instalación) ·
[Tres pasos](#tres-pasos-sin-cuarto) ·
[Mecánicas](#mecánicas-centrales) ·
[Dos destinos](#dos-destinos--una-conversación) ·
[Remote-SSH](#remote-ssh-companion) ·
[Comparativa](#comparativa) ·
[Demo de 5 min](#demo-de-cinco-minutos) ·
[Diseño](#por-qué-se-siente-distinto) ·
[Arquitectura](#arquitectura) ·
[Seguridad](#modelo-de-seguridad) ·
[Calidad](#compuertas-de-calidad) ·
[Agradecimientos](#agradecimientos) ·
[🎭 El reparto](docs/CAST.md)

</div>

---

## Por qué existe Trainer

> Los desarrolladores no se atascan por falta de tutoriales.
> Se atascan porque nada cierra el bucle de aprendizaje.

Una charla con un LLM se evapora al cerrarse; los vídeos son pasivos; el concepto que medio entendiste el martes desaparece el viernes.

Peor aún: **vibe coding** — pasar meses dejando que la IA escriba el código sin entender realmente cómo funciona.

**Trainer resuelve esto desde dentro del editor.**

No es una carcasa de chat: es un coach con memoria persistente, plan de etapas y disciplina de verificación:

- **Planifica** tu aprendizaje por etapas y sigue dónde estás de verdad — no dónde crees estar
- Te **entrena** con tarjetas, ejercicios de teoría y prácticas integradas sobre tu proyecto real
- **Verifica** el dominio frente a tu código real — hablar de FastAPI no basta hasta que el archivo actual lo demuestre
- Te **recuerda** entre sesiones, proyectos y semanas, programando repasos en la curva de olvido **FSRS**
- **Nunca modifica tu repositorio por ti** — enseña libremente en el chat (incluidas explicaciones y código completo), mantiene `<ProjectRoot>` estrictamente en solo lectura y separa los pases guiados del dominio independiente

**Y esta disciplina va más allá del código.** El mismo bucle de «verificar primero» cubre lectura profunda, demostraciones teóricas y humanidades o idiomas con sus propios verificadores y dimensiones de dominio.

<div align="center">

| vibe coding · la norma actual | Trainer · cómo debería ser |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# ¿lo entendiste?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| output = olvido | output + memoria + repaso = crecimiento |

</div>

---

## Instalación

**Desde VSIX precompilado (tres plataformas verificadas por CI):**

Descarga el `.vsix` correspondiente a tu sistema y arquitectura (`darwin-arm64` / `linux-x64` / `win32-x64`) en [Releases](https://github.com/AI-yyf/trainer/releases/latest):

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

O en el panel de Extensiones de VS Code → `···` → *Instalar desde VSIX…* → recarga la ventana. Consulta más detalles en [`extension/README.install.md`](extension/README.install.md).

**Extensión de navegador y Side Panel (instala una vez, actualización automática):**

1. En VS Code abre **Ajustes → Extensión de navegador y Side Panel** y pulsa **Preparar carpeta autoactualizable (Recomendado)** — Trainer sincroniza `~/.trainer/browser-capture` (con handshake único y `contentHash` SHA-256), abre esa carpeta **y abre automáticamente `chrome://extensions` (o `edge://extensions`)**
2. Activa el **Modo desarrollador** arriba a la derecha, pulsa **Cargar descomprimida** y selecciona `~/.trainer/browser-capture` una sola vez — se conecta automáticamente sin código y cada futura actualización de Trainer se sincroniza y recarga sola (con botón **Recargar ahora** en el popup si el panel lateral está abierto; también sigue disponible el `.zip` de escritorio)

**Desde el código fuente:**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Abre el repositorio en VS Code y pulsa `F5` (Extension Development Host) o empaqueta el VSIX con `npm run package:vsix`.

**Requisitos:** VS Code `≥ 1.96` · Python `3.12` (solo compilación desde fuente; el `.vsix` incluye el sidecar congelado) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Tres pasos, sin cuarto

Arranque en frío **sin muro de configuración**: al abrir Trainer entras directo en el Chat. Para conectar tu modelo:

1. Abre **Ajustes → Conexión** (icono de engranaje arriba a la derecha)
2. Elige entre **48 plantillas de proveedor integradas** (`OpenAI`, `Anthropic`, `Gemini`, `OpenCode Go`, `OpenRouter`, `DeepSeek`, `Ollama` o pega JSON de pasarela) con protocolo declarado (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini` o `Azure OpenAI`), introduce tu **API Key** (almacenada exclusivamente en el llavero del SO mediante `SecretStorage`) y el **Modelo**
3. Si las variables de proxy locales (`HTTP_PROXY` / `HTTPS_PROXY`) causan errores `502` o timeouts, cambia **Proxy de red** a **Ignorar proxy del sistema (Directo)** y pulsa **Probar conexión**

Trainer obtiene los modelos en vivo, verifica streaming, llamadas a herramientas y capacidad de razonamiento, e informa fallos con honestidad (`invalid_key_or_permission`, `network` o rechazo de stream vacío).

<p align="center">
  <img src="assets/screenshots/es-ES/settings-connected.png" alt="Resumen de conexión en Ajustes" width="380" />
  <img src="assets/screenshots/es-ES/settings-quick-setup.png" alt="Edición de conexión con bypass directo de proxy" width="380" />
</p>

---

## Mecánicas centrales

### ① Compuertas de verificación — tú escribes el código, el código lo demuestra

Una tarjeta de práctica nunca avanza sin ejecutar verificación sobre tu archivo real; no existe ningún botón manual de «marcar como completado».

<p align="center"><img src="assets/feat-verify.png" alt="Compuertas de verificación" width="720" /></p>

- **`CodeToolchainPlanner` solo lectura en 7 lenguajes** (`server/app/evaluator/verifiers.py`, `service.py`): ejecuta verificaciones reales para **Python, TypeScript, JavaScript, Go, Rust, C y C++** forzando todas las cachés de compilación dentro de `<LibraryRoot>` para mantener `<ProjectRoot>` limpio al byte y evaluando cada criterio de `acceptance_criteria` + `expected_symbols`
- **Hooks deterministas multi-disciplina fail-closed** (`server/app/evaluator/verifiers.py`, `hooks.py`): `combine_verdict()` mantiene `PENDING` si cualquier hook determinista termina en `SKIPPED` o `PENDING` (nunca aprueba verificaciones incompletas sin adopción humana explícita), ampliando las comprobaciones deterministas más allá del código hacia demostraciones matemáticas (`FormulaStructureHook`), citas de artículos y lecturas (`CitationReferenceHook`), rangos de palabras, frases prohibidas, estructura de párrafos y balance de comillas
- **Registro monótono de asistencia** (`server/app/training/attempt_store.py`): al reutilizar un intento activo, `assistance_level` se fusiona de forma estrictamente monótona (`independent` → `hint` → `guided` → `demonstrated`) para que un paso guiado jamás vuelva a degradarse silenciosamente a dominio independiente
- **Atestación vía VS Code Testing API** (`extension/src/testing/`): los resultados reales de tests atestiguan directamente en `/training/verification/attest` — ejecuciones desconocidas o interrumpidas nunca simulan un aprobado
- **Proxy de lectura y verificación Remote-SSH**: verifica en máquinas remotas sin sacar API Keys ni tu biblioteca del equipo local

### ② Identidad entre proyectos, memoria a largo plazo y `<LibraryRoot>` unificado

Tu identidad, tu memoria personal, cada material importado y cada apunte en Markdown viven en **una única carpeta `<LibraryRoot>`** de tu elección — manteniendo tus repositorios de código 100 % limpios (`git status` intacto).

<p align="center"><img src="assets/feat-memory.png" alt="Memoria a largo plazo y raíz única LibraryRoot" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + proyecciones de solo lectura (0o444) USER.md / MEMORY.md / TEACHING.md
├── Trainer Library/          # Recursos explorables y apuntes Markdown autoguardados
│   ├── Apuntes/              # Generados por `library_write(action="save_lecture_note")`
│   └── Papers/               # PDFs importados, páginas web extraídas y referencias
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), índice Qdrant, checkpoints y registros de auditoría
```

- **`IdentityService` centrado en la persona (`SOUL.md` SSOT)** (`server/app/core/identity.py`): gestiona `<LibraryRoot>/Identity/SOUL.md` como fuente única de verdad junto con proyecciones autogeneradas de solo lectura (`0o444`: `USER.md`, `MEMORY.md`, `TEACHING.md`), reconociendo al mismo aprendiz entre proyectos y materias sin transferir dominio sin evidencia propia
- **`PersonalMemoryService` (FTS5 + `EventLedger` + extracción no bloqueante)** (`server/app/memory/personal_memory.py`): indexa preferencias, hábitos cognitivos y correcciones en SQLite FTS5 con auditoría completa en `EventLedger`, destila memoria de forma no bloqueante al cerrar cada turno y muestra en el chat solo una discreta cápsula **Memoria actualizada** (ver o deshacer en un clic, sin texto de relleno en las respuestas)
- **Repaso espaciado y protección de flujo**: estado estructurado en SQLite + búsqueda semántica (`Qdrant` con fallback local) planificados sobre curvas de olvido **`py-fsrs`** (`server/app/memory/review_scheduler.py`); los repasos pendientes esperan durante la implementación activa y la transferencia entre proyectos exige evidencia en múltiples workspaces (`server/app/memory/transfer_skills.py`)

### ③ Bucle pedagógico RethinkFun State-Flow

La pedagogía guiada por flujo de estado de Trainer está inspirada directamente en el divulgador técnico **[RethinkFun](https://rethink.fun)** (intuición y problema previo antes de fórmulas abstractas, deducción paso a paso sin saltos retóricos y código mínimo siempre conectado a la teoría). La práctica sucede dentro de la propia conversación y no en paneles separados de gestión CRUD:

<p align="center"><img src="assets/feat-training.png" alt="Bucle de entrenamiento" width="720" /></p>

- **Tres carriles pedagógicos calibrados** (`server/app/pedagogy/` + `server/app/llm/`):
  - **Guía rápida de código**: anclada en símbolos concretos y pruebas fallidas, sin rodeos innecesarios
  - **Explicaciones profundas por flujo de estado (`save_lecture_note`)**: deduce cada transición sin muletillas vacías, une código mínimo con teoría y guarda apuntes limpios en `<LibraryRoot>/Trainer Library/`
  - **Consulta de verdad verificada (`inspect_learning_truth`)**: responde sobre etapas y evidencias reales del servidor sin filtrar IDs internos ni JSON crudo
- **Máquina de estados de 5 fases** (`LEARN → TRY → VERIFY → REFLECT → RETURN` en `server/app/training/handoff.py`)

### ④ Bucle unificado de agente, razonamiento en vivo y `<ProjectRoot>` solo lectura

El coach lee archivos, diagnósticos y estructura del workspace, mientras las ediciones reales permanecen siempre bajo tu control (`server/app/workspace/authority.py` impone solo lectura sobre el código fuente).

<p align="center"><img src="assets/feat-youwrite.png" alt="Tú escribes, el coach guía" width="720" /></p>

- **Bucle unificado `_execute_turn_events` y arnés estilo Pi** (`server/app/llm/agent_loop.py`, `harness.py`): ejecuta un único bucle en streaming sobre 8 primitivas ortogonales (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), fija un prefijo invariante en el byte 0 (`build_static_coaching_prefix`) para mantener caliente la caché KV del LLM, aplica truncado 65%/35% Head+Tail e interrupción `steering` a mitad de lote
- **Bloque de pensamiento plegable en vivo + línea temporal de herramientas**: transmite `reasoning_delta` en vivo en un bloque plegable (se contrae automáticamente al iniciar la respuesta visible; los fragmentos `reasoning` guardados nunca se filtran al texto final) junto a una línea temporal multipaso con estado de cada herramienta y enlaces clicables a archivos/recursos
- **`library_exec` aislado por kernel del SO**: los comandos en `<LibraryRoot>` se ejecutan fail-closed bajo sandbox de kernel (macOS `sandbox-exec` / Linux `bwrap`), manteniendo `<ProjectRoot>` estrictamente en solo lectura

### ⑤ Anclaje real, compactación honesta y telemetría real de tokens

- **Compactación estrictamente honesta** (`structured_compaction_summary` en `server/app/llm/harness.py`): separa las ejecuciones exitosas (`### Done`) de las fallidas u omitidas por interrupción (`### Failed / Skipped`) y conserva `### Cognitive State / Misconceptions` para no borrar puntos ciegos ni presentar errores como tareas completadas
- **Anillo de contexto con `ProviderUsage` real de 4 protocolos**: alimenta el anillo de contexto del compositor y los snapshots con `prompt_tokens`, `completion_tokens`, `cached_tokens` y `total_tokens` reales de OpenAI Chat, OpenAI Responses, Anthropic Messages y Gemini
- **Guardias deterministas de continuidad y recuperación** (`coaching_recovery.py`, `coaching_replies.py`): detectan streams vacíos, respuestas de herramienta malformadas, fallos de proveedor y deriva idiomática sin bucles silenciosos

---

## Dos destinos + Una conversación

> Arquitectura estable y serena: **Chat** y **Recursos** en la navegación superior; **Cajón de Aprendizaje**, **Historial** y **Ajustes** en la esquina superior derecha; **un único cuadro de entrada** en toda la interfaz.

| Superficie | Rol | Contenido |
|---|---|---|
| **Chat** (`coach`) | Espacio principal | Respuestas en streaming State-Flow, bloque **Thinking** plegable en vivo, **línea temporal de herramientas** multipaso, discreta cápsula **Memoria actualizada**, **anillo de contexto** con `ProviderUsage` real, selector rápido de 6 niveles de pensamiento en el menú de modelo, historial con **renombrar y eliminar**, tarjetas **FocusedPractice** plegables (sin segundo editor) y paleta `$` |
| **Recursos** (`resources`) | Biblioteca y lector | Árbol unificado de `<LibraryRoot>`, filtro rápido local, vista previa Markdown nativa en VS Code con imágenes y KaTeX/Shiki/Mermaid, ingesta PDF/DOCX/URL y papelera recuperable |
| **Cajón de Aprendizaje** (`plan` / `training` / `progress`) | Memoria solo lectura | Hoja modal flotante sobre el Chat (conserva tu borrador inferior) con tres tarjetas uniformes: **Objetivo actual**, **Práctica pendiente** y **Dominio** (una **barra de 4 segmentos**, cero porcentajes) |
| **Ajustes** (`settings`) | Consola central | Conexión 5 protocolos + **Bypass directo de proxy** + **intensidad de pensamiento en 6 niveles** (con presupuesto opcional de tokens), estilo del coach + identidad `SOUL.md` + memoria personal + `$` Skills, **Workspace `<LibraryRoot>`** + Remote Companion, 8 idiomas y telemetría opt-in |

*(Las seis rutas internas — `coach`, `plan`, `resources`, `training`, `progress`, `settings` — siguen plenamente válidas para enlaces profundos y restauración.)*

<p align="center">
  <img src="assets/screenshots/es-ES/chat-first-run.png" alt="Estado inicial limpio en Chat" width="255" />
  <img src="assets/screenshots/es-ES/coach-teach.png" alt="Explicación State-Flow, nota guardada y acciones por mensaje" width="255" />
  <img src="assets/screenshots/es-ES/plan.png" alt="Cajón de Aprendizaje con barra de dominio de 4 segmentos" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/es-ES/training.png" alt="Tarjeta de práctica desplegada compartiendo el compositor único" width="255" />
  <img src="assets/screenshots/es-ES/resources.png" alt="Biblioteca unificada bajo LibraryRoot" width="255" />
  <img src="assets/screenshots/es-ES/coach-narrow.png" alt="Diseño adaptable en barra lateral estrecha de 340px" width="215" />
</p>

### `$` Skills personalizados — crea, comparte, instala

Escribe `$` en el compositor único para lanzar la paleta al instante. Gestiona tus skills en **Ajustes → Coach → Skills** — formato JSON puro sin `eval()` ni ejecución arbitraria, protegiendo siempre los disparadores integrados.

<p align="center">
  <img src="assets/screenshots/es-ES/skill-deck.png" alt="Paleta de skills $ en el compositor" width="380" />
  <img src="assets/screenshots/es-ES/skill-manager.png" alt="Gestor de skills en Ajustes" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="Skills personalizados" width="720" /></p>

---

## Remote-SSH Companion

En proyectos sobre Linux/SSH remotos, Trainer divide **cerebro local y manos remotas**:

- **La UI, el sidecar Python, las API Keys y tu `<LibraryRoot>`** permanecen siempre en tu **equipo local**
- **`remote-extension/`** (`Trainer Workspace Companion`, empaquetada en `extension/bundled/remote/trainer-workspace-companion.vsix`) ejecuta lectura de código, búsqueda, diagnósticos y pruebas controladas (`trainer.remote.verify`) en el host remoto vía puente de comandos
- **Bloqueo duro de escritura remota**: los repositorios remotos quedan estrictamente protegidos contra modificaciones desde el agente

<p align="center">
  <img src="assets/screenshots/es-ES/settings-workspace.png" alt="Ajustes de Workspace y LibraryRoot único" width="380" />
</p>

---

## Comparativa

| Dimensión | Herramientas Vibe | IDEs con Chat | Apps de Flashcards | **Trainer** |
|---|---|---|---|---|
| Modifica archivos de tu repo | ✅ | ✅ | ❌ | ❌ (`<ProjectRoot>` estrictamente en solo lectura) |
| Verifica contra tu código real | ❌ | ❌ | ❌ | ✅ sandbox 7 lenguajes + VS Code Testing + Remote-SSH |
| Persistencia entre sesiones | ⚠️ ventana | ⚠️ resúmenes | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` bajo `<LibraryRoot>` |
| Mantiene tu repo git intacto | ⚠️ mezcla archivos | ⚠️ | n/a | ✅ un único `<LibraryRoot>`, cero escrituras en tu repo |
| Repaso espaciado FSRS | ❌ | ❌ | ✅ | ✅ con supresión en flujo vivo |
| Panel lateral y captura web | ❌ | ❌ | ⚠️ clippers | ✅ `.zip` 1 clic + Side Panel + sincronización de Cookies |
| Niveles de permiso y sandbox SO | ❌ | ⚠️ Trust básico | ❌ | ✅ 6 niveles + `sandbox-exec`/`bwrap` + bloqueo remoto |
| Suite de tests abierta | cerrada | cerrada | cerrada | ✅ **5.095 casos** (`3.077` pytest + `1.883` host + `135` E2E) |
| Internacionalización | ⚠️ | ⚠️ | ⚠️ | ✅ **8 idiomas** con gate automático en CI |

> Otras herramientas aceleran la escritura de código; **Trainer garantiza que realmente domines lo que construyes.**

---

## Demo de cinco minutos

1. **T+0:00 — Abrir Trainer**: Pulsa el icono en la barra de actividad y empieza directo en **Chat** sin formularios obligatorios.
2. **T+0:30 — Conectar modelo**: En **Ajustes → Conexión**, selecciona protocolo, URL, modelo y API Key en llavero (activa **Ignorar proxy del sistema (Directo)** si usas proxy local) y ejecuta **Probar conexión**.
3. **T+1:30 — Pedir explicación profunda**: Solicita *"Explica con flujo de estado por qué Scaled Dot-Product Attention divide entre sqrt(d_k) y guarda una nota Markdown"* — se guarda directo en `<LibraryRoot>/Trainer Library/`.
4. **T+2:30 — Practicar en línea**: Despliega la tarjeta **FocusedPractice** dentro del Chat, edita tu archivo real y responde o pide pistas desde el único compositor inferior.
5. **T+4:00 — Verificar y programar FSRS**: Pulsa **Verificar archivo actual** (o ejecuta tests por Testing API / Remote-SSH) para actualizar **Comprensión / Implementación / Depuración / Transferencia**.
6. **T+5:00 — Revisar Cajón de Aprendizaje**: Abre el icono del libro arriba a la derecha para ver **Objetivo actual**, **Práctica pendiente** y la barra unificada de 4 segmentos.

---

## Por qué se siente distinto

### Fallos honestos y bypass de proxy
- Las pasarelas desconocidas nunca se asumen compatibles con OpenAI en silencio
- **Ignorar proxy del sistema (Directo)** evita errores 502 o timeouts causados por variables `HTTP_PROXY` / `HTTPS_PROXY` por perfil
- Los streams vacíos o cortes de red muestran estados de recuperación accionables

### Test de velocidad y control de pensamiento en 6 niveles
- Mide múltiples endpoints en paralelo con exclusión de arranque en frío y elige el más rápido en un clic
- **Intensidad de pensamiento en 6 niveles** (`auto` / `off` / `low` / `medium` / `high` / `xhigh` + presupuesto personalizado de tokens) mapeada con precisión en los 4 protocolos (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`) desde Ajustes y desde el menú de modelo del compositor, adaptándose siempre a las capacidades verificadas

<p align="center"><img src="assets/feat-speed.png" alt="Test de velocidad de endpoints" width="720" /></p>

### Biblioteca potente unificada en `<LibraryRoot>`
- Importa PDF (`PyMuPDF`), páginas web (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`) o apuntes generados en `<LibraryRoot>/Trainer Library/`
- Búsqueda instantánea, vista previa Markdown enriquecida con fórmulas KaTeX y diagramas Mermaid, papelera recuperable y acceso contextual al Chat

<p align="center"><img src="assets/feat-library.png" alt="Biblioteca completa" width="720" /></p>

### Captura rápida desde el navegador, `.zip` en 1 clic y Side Panel (`browser-extension/`)
- **Instalación automatizada `.zip` desde el escritorio**: 1 clic en Ajustes de VS Code genera `~/Desktop/trainer-browser-capture.zip` con emparejamiento presembrado tolerante a reinicios, lo resalta en Finder/Explorer y abre `chrome://extensions` / `edge://extensions` para arrastrar y soltar sin códigos manuales
- **Captura web/PDF/GitHub + Side Panel completo**: envía páginas, PDFs de arXiv, repositorios GitHub o selecciones directo a `<LibraryRoot>/Trainer Library/` o al borrador del Chat, con colas FIFO offline y Side Panel en 8 idiomas
- **Inicio de sesión directo en sitios y sincronización de Cookies en 1 clic**: inicia sesión normalmente en sitios de cursos/artículos desde VS Code (**Iniciar sesión directamente en el sitio**) o pulsa **Importar cookies de sesión de este sitio** en la tarjeta principal del popup de la extensión (guardado en `~/.trainer/runtime/` con `0o600`, sin exportar archivos JSON)

<p align="center">
  <img src="assets/screenshots/es-ES/browser-capture.png" alt="Extensión de captura rápida en navegador" width="320" />
</p>

### Integración MCP (`docs/mcp.md`)
- Cliente stdio opcional para **Model Context Protocol** (`TRAINER_MCP_SERVERS`) que expone servidores externos (p. ej. GitHub / Gitee) dentro del bucle ReAct bajo la misma escalera fail-closed de 6 niveles — ver [`docs/mcp.md`](docs/mcp.md)

---

## Arquitectura

### Topología del sistema

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Barra Trainer (Host UI)     │    │  Workspace Remote-SSH (Remoto) │ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Recursos + Cajón     │◄──►│  Lectura / Búsqueda / Diagnóst.│ │
│  └──────────────┬───────────────┘    │  y Ejecución de Tests Verif.   │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (Llavero del SO)     │
│  │  CommandRegistry · Workspace │  • Testing API → Atestación Real      │
│  │  Gateway · Sidecar Manager   │  • Puente Extensión Navegador MV3     │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + stream SSE                         │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  Sidecar FastAPI (Python)    │───►│  Raíz Única <LibraryRoot>      │ │
│  │  • Bucle Unificado + Pi Harn.│    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (Apuntes)  │ │
│  │  • Thinking 6 Niv. + Usage   │    │  • .trainer/runtime/           │ │
│  │  • FSRS + Verif. Monótonos   │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • Sandbox SO + Autoridad    │    │    Checkpoints · EventLedger   │ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### Estructura de directorios

| Carpeta | Contenido | Tamaño medido (`v1.6.7`) |
|---|---|---|
| `extension/src/` | Host VS Code: comandos, SecretStorage, WorkspaceGateway, SidecarProcessManager, empaquetador `.zip` | `99` archivos TS (`59.845` líneas) |
| `extension/webview/src/` | Workbench React: 2 destinos, cajón, compositor único, Thinking y Tool Timeline, Shiki/KaTeX/Mermaid, 8 idiomas | `247` archivos TS/TSX/CSS (`128.728` líneas) |
| `extension/tests/` | Suite `node:test`: host, gobernanza compartida, i18n, autoactualización y `.zip` de captura web, seguridad | `212` archivos de test · **`1.883` tests** |
| `server/app/` | Sidecar FastAPI: bucle unificado `_execute_turn_events` + arnés Pi, `IdentityService` (`SOUL.md`), `PersonalMemoryService` (5 categorías/FTS5), FSRS, verificadores 7 lenguajes, sandbox SO | `260` archivos Python (`178.627` líneas) |
| `server/tests/` | Suite backend `pytest` de rutas API, arnés Pi, identidad/memoria, pedagogía, protocolos y autoridad | `148` archivos de test (`156` `.py`) · **`3.077` tests** |
| `shared/src/` | Módulos TypeScript puros deterministas y catálogo de 48 plantillas compartidos entre Host, Webview y Tests | `52` archivos TS (`23.248` líneas) |
| `remote-extension/src/` | Companion Remote-SSH (`extensionKind: ["workspace"]`) | `2` archivos TS (`1.450` líneas) |
| `browser-extension/` | Extensión Chromium MV3: popup, colas offline, Cookies 1 clic, menús contextuales y Side Panel | `8` archivos fuente (`7.536` líneas) |
| `extension/bundled/` | Binario PyInstaller aligerado + `trainer-workspace-companion.vsix` | VSIX empaquetado ~`86 MB` (`darwin-arm64`) |

### Contrato canónico (`WorkbenchSnapshot`)

Todas las rutas HTTP de estado devuelven el contrato único **`WorkbenchSnapshot`** (`39` campos de nivel superior en `server/app/core/models.py`, incluyendo `latest_token_usage` real, madurez de identidad y estado de aprendizaje), sincronizado de forma incremental vía `snapshot_revision`.

---

## Modelo de seguridad

- **Claves en el llavero del SO / VS Code `SecretStorage`** — jamás en repositorios, `<LibraryRoot>`, snapshots ni logs (`npm run verify:credentials`)
- **Workspace Trust de VS Code fail-closed** — las ventanas no confiables bloquean inspección y verificación remota
- **Autoridad asimétrica de doble espacio y sandbox de kernel del SO** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`): `<ProjectRoot>` permanece en solo lectura por defecto (con bloqueo absoluto de escrituras en Remote-SSH), mientras `library_exec` dentro de `<LibraryRoot>` se ejecuta fail-closed en un sandbox del kernel (macOS `sandbox-exec` / Linux `bwrap`) con cierre completo de grupos de procesos y límites de lectura de flujo
- **Papelera recuperable + `<LibraryRoot>`**: eliminar un recurso lo mueve a la papelera en vez de borrarlo en bruto; cero archivos ocultos en tu proyecto git
- **Compartición de Skills solo JSON**: validación estricta de esquema/longitud sin ejecución de código
- **Telemetría opt-in desactivada por defecto**: nunca incluye rutas, código fuente ni conversaciones

---

## Compuertas de calidad

> Todas las métricas reflejan verificaciones reales en `main` (`v1.6.7`):

| Compuerta | Alcance y resultado verificado | Comando |
|---|---|---|
| **Tests del servidor (`pytest`)** | **148 archivos de test (`156` `.py`) · 3.077 tests** (`0` fallos) | `npm run test:server` |
| **Tests de extensión (`node:test`)** | **212 archivos de test · 1.883 tests** (`1.883` aprobados, `0` fallos) | `npm run test:extension` |
| **Suite Playwright E2E** | **14 specs Playwright · 135 tests E2E** (`135` aprobados) | `npm run test:e2e` |
| **Análisis estático y tipos** | `ruff check` (`0`) · `pyright` (`0`, en `server/app` y `server/tests`, sin `type: ignore`) · CSS + `tsc` (`0`) | `npm run check && npm run verify:server-pyright` |
| **Completitud i18n** | **181** `appUiCopy` + **196** `settingsText` + **306** `hostCommandCopy` + **675** bloques host en **8 idiomas** (`0` faltantes) | `npm run verify:i18n` |
| **Vocabulario y secretos** | **363** archivos fuente limpios · **6.089** archivos del repo sin credenciales en texto plano | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Paridad extensión navegador** | Verificación fuente + paquete staged (`5` scripts, `9` recursos, `8` idiomas, paridad OK) | `npm run verify:browser-extension:artifacts` |
| **Targets CI de lanzamiento** | **3 plataformas de escritorio**: `darwin-arm64`, `linux-x64`, `win32-x64` | `.github/workflows/release.yml` |

*(Nota: la validación pedagógica humana `T-0028` sigue registrada como compuerta manual en [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md).)*

---

## i18n · Ocho idiomas

Toda la interfaz, ajustes, comandos del host, extensión de navegador y documentación están disponibles en **8 idiomas**:

`zh-CN` · `en-US` · `es-ES` · `fr-FR` · `de-DE` · `ja-JP` · `ko-KR` · `pt-BR`

Verificado automáticamente por `npm run verify:i18n` (`extension/webview/src/lib/i18n/copy.ts`).

---

## Agradecimientos

- **Runtime y HTTP**: [FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **Memoria, FSRS e ingesta**: [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **Frontend y renderizado**: [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **Tests y empaquetado**: [pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **Inspiración pedagógica**: Enfoque didáctico inspirado en el creador técnico **[RethinkFun](https://rethink.fun)** (intuición por flujo de estado antes de memorizar fórmulas) · [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **Recursos visuales**: Generados con **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** (`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`)

---

## Licencia

[MIT](LICENSE)

---

## Citar Trainer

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

**// Entrena a tu IA · Crece con tu IA**

`v1.6.7` · Hecho con café, FSRS, pedagogía RethinkFun State-Flow, tests automatizados y un coach que enseña libremente sin modificar jamás tu repositorio.

</div>
