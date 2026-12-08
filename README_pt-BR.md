# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer — Treine sua IA · Cresça com sua IA · Onde IA e humanos crescem juntos" width="100%" />

**Um coach técnico e de programação de longo prazo que vive na barra lateral do seu VS Code — e no painel lateral do seu navegador.**

**Ele ensina livremente no chat, mantém seu repositório estritamente em somente leitura, verifica contra código real em 7 linguagens e só conta domínio independente.**

**// Aprovação técnica ≠ Domínio independente // Verificar + Revisar = Crescimento**

[English](README.md) · [简体中文](README_zh-CN.md) · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · Português

[![Versão](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![Licença](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Plataformas](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#instalação)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#portões-de-qualidade)
[![Provedores](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#três-passos-não-quatro)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--oito-idiomas)

[Por quê](#por-que-o-trainer-existe) ·
[Instalação](#instalação) ·
[Três passos](#três-passos-não-quatro) ·
[Mecânicas](#mecânicas-centrais) ·
[Dois destinos](#dois-destinos--uma-conversa) ·
[Remote-SSH](#remote-ssh-companion) ·
[Comparação](#comparação) ·
[Demo de 5 min](#demo-de-cinco-minutos) ·
[Design](#por-que-parece-diferente) ·
[Arquitetura](#arquitetura) ·
[Segurança](#modelo-de-segurança) ·
[Qualidade](#portões-de-qualidade) ·
[Agradecimentos](#agradecimentos) ·
[🎭 O elenco](docs/CAST.md)

</div>

---

## Por que o Trainer existe

> Desenvolvedores não travam por falta de tutoriais.
> Eles travam porque nada fecha o ciclo de aprendizagem.

Um chat com um LLM evapora no instante em que termina; vídeos são passivos; o conceito que você quase entendeu na terça-feira já sumiu na sexta.

Pior: **vibe coding** — meses deixando a IA escrever código enquanto você não compreende mais como nada funciona.

**O Trainer resolve isso de dentro do editor.**

Não é uma casca de chat — é um coach com memória duradoura, currículo em etapas e critério rigoroso de verificação:

- **Planeja** seu aprendizado em etapas e acompanha onde você está de verdade — não onde acha que está
- **Treina** com cartões, exercícios teóricos e práticas integradas ao seu projeto real
- **Verifica** o domínio frente ao seu código real — falar de FastAPI não vale nada até o arquivo atual comprovar
- **Lembra** entre sessões, projetos e semanas, agendando revisões na curva de esquecimento **FSRS**
- **Nunca modifica seu repositório por você** — ensina livremente no chat (incluindo explicações e código completo), mantém `<ProjectRoot>` estritamente em somente leitura e separa aprovações guiadas do domínio independente

**E essa disciplina vai além de código.** O mesmo ciclo de «verificar primeiro» sustenta leitura atenta, deduções conceituais e estudo de idiomas via pacotes dedicados de verificação e dimensões de progresso.

<div align="center">

| vibe coding · o padrão atual | Trainer · como deveria ser |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# você entendeu?` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| output = esquecimento | output + memória + recordação = crescimento |

</div>

---

## Instalação

**Via VSIX pré-compilado (três plataformas verificadas em CI):**

Baixe o `.vsix` compatível com o seu sistema e arquitetura (`darwin-arm64` / `linux-x64` / `win32-x64`) em [Releases](https://github.com/AI-yyf/trainer/releases/latest):

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

Ou no painel de Extensões do VS Code → `···` → *Instalar do VSIX…* → recarregue a janela. Veja mais detalhes em [`extension/README.install.md`](extension/README.install.md).

**Extensão de navegador e Side Panel (instale uma vez, atualiza automaticamente):**

1. No VS Code, abra **Configurações → Extensão de navegador e Side Panel** e clique em **Preparar pasta com atualização automática (Recomendado)** — o Trainer sincroniza `~/.trainer/browser-capture` (com handshake único e `contentHash` SHA-256), abre a pasta **e abre automaticamente `chrome://extensions` (ou `edge://extensions`)**
2. Ative o **Modo do desenvolvedor** no canto superior direito, clique em **Carregar sem compactação** e selecione `~/.trainer/browser-capture` uma única vez — conecta automaticamente sem código e futuras atualizações do Trainer sincronizam e recarregam sozinhas (com botão **Recarregar agora** no popup se o painel lateral estiver aberto; o `.zip` da Área de Trabalho continua disponível)

**A partir do código-fonte:**

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

Abra o repositório no VS Code e pressione `F5` (Extension Development Host) ou gere um VSIX local com `npm run package:vsix`.

**Requisitos:** VS Code `≥ 1.96` · Python `3.12` (apenas para build do código-fonte; o `.vsix` empacota o sidecar congelado) · macOS (`arm64`) / Linux (`x64`) / Windows (`x64`).

---

## Três passos, não quatro

Inicialização a frio **sem barreira obrigatória**: abra o Trainer e entre direto no **Chat**. Ao conectar um modelo:

1. Abra **Configurações → Conexão** (ícone de engrenagem no canto superior direito)
2. Escolha entre **48 modelos integrados de provedores** (`OpenAI`, `Anthropic`, `Gemini`, `OpenCode Go`, `OpenRouter`, `DeepSeek`, `Ollama`, ou cole JSON de gateway) com protocolo declarado (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini` ou `Azure OpenAI`), informe sua **API Key** (armazenada apenas no cofre do sistema operacional via `SecretStorage`) e o **Modelo**
3. Se variáveis de proxy locais (`HTTP_PROXY` / `HTTPS_PROXY`) causarem erros `502` ou timeouts, altere **Proxy de rede** para **Ignorar proxy do sistema (Direto)** e clique em **Testar conexão**

O Trainer obtém os modelos reais, testa streaming, chamadas de ferramentas e raciocínio, reportando falhas com transparência (`invalid_key_or_permission`, `network` ou rejeição de stream vazio).

<p align="center">
  <img src="assets/screenshots/pt-BR/settings-connected.png" alt="Resumo da conexão nas Configurações" width="380" />
  <img src="assets/screenshots/pt-BR/settings-quick-setup.png" alt="Formulário de conexão com bypass direto de proxy" width="380" />
</p>

---

## Mecânicas centrais

### ① Portões de verificação — você escreve o código, o código prova

Um cartão de prática nunca avança antes que a verificação rode sobre o seu arquivo real; não existe botão manual de «marcar como concluído».

<p align="center"><img src="assets/feat-verify.png" alt="Portões de verificação" width="720" /></p>

- **`CodeToolchainPlanner` somente leitura em 7 linguagens** (`server/app/evaluator/verifiers.py`, `service.py`): executa verificações reais para **Python, TypeScript, JavaScript, Go, Rust, C e C++** forçando todos os caches de compilação dentro de `<LibraryRoot>` para manter `<ProjectRoot>` limpo até o último byte e pontuando cada item de `acceptance_criteria` + `expected_symbols`
- **Hooks determinísticos multi-disciplina fail-closed** (`server/app/evaluator/verifiers.py`, `hooks.py`): `combine_verdict()` mantém `PENDING` sempre que qualquer hook determinístico retorna `SKIPPED` ou `PENDING` (nunca aprova verificações parciais sem adoção humana explícita), estendendo verificações determinísticas além de código para derivações matemáticas (`FormulaStructureHook`), citações de artigos e leituras (`CitationReferenceHook`), faixas de palavras, frases proibidas, estrutura de parágrafos e equilíbrio de aspas
- **Registro monotônico de assistência** (`server/app/training/attempt_store.py`): tentativas ativas mesclam `assistance_level` de forma estritamente monotônica (`independent` → `hint` → `guided` → `demonstrated`), garantindo que execuções assistidas nunca voltem silenciosamente para domínio independente
- **Atestação via VS Code Testing API** (`extension/src/testing/`): resultados reais de testes atestam direto em `/training/verification/attest` — execuções desconhecidas ou interrompidas nunca falsificam aprovação
- **Proxy de leitura e verificação Remote-SSH**: verifica arquivos em máquinas remotas sem enviar suas API Keys ou sua biblioteca para fora do computador local

### ② Identidade entre projetos, memória de longo prazo e `<LibraryRoot>` unificado

Sua identidade, sua memória pessoal, cada recurso capturado e cada nota salva vivem em **uma única pasta `<LibraryRoot>`** de sua escolha — mantendo seus repositórios de código 100% limpos (`git status` zerado).

<p align="center"><img src="assets/feat-memory.png" alt="Memória de longo prazo e raiz única LibraryRoot" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md SSOT + projeções somente leitura (0o444) USER.md / MEMORY.md / TEACHING.md
├── Trainer Library/          # Recursos navegáveis e notas Markdown salvas automaticamente
│   ├── Notas de aula/        # Geradas via `library_write(action="save_lecture_note")`
│   └── Papers/               # PDFs importados, páginas web extraídas e referências
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`), índice Qdrant, checkpoints e logs de auditoria
```

- **`IdentityService` centrado na pessoa (`SOUL.md` SSOT)** (`server/app/core/identity.py`): mantém `<LibraryRoot>/Identity/SOUL.md` como fonte única de verdade ao lado de projeções automáticas somente leitura (`0o444`: `USER.md`, `MEMORY.md`, `TEACHING.md`), reconhecendo o mesmo aprendiz entre projetos e disciplinas sem transferir domínio sem evidência própria
- **`PersonalMemoryService` (FTS5 + `EventLedger` + extração não bloqueante)** (`server/app/memory/personal_memory.py`): indexa preferências, hábitos cognitivos e correções em SQLite FTS5 com auditoria completa no `EventLedger`, destila memórias de forma não bloqueante ao final de cada turno e exibe no chat apenas uma cápsula discreta **Memória atualizada** (ver ou desfazer em um clique, sem texto repetitivo nas respostas)
- **Repetição espaçada e proteção de foco**: estado SQLite estruturado + recuperação semântica (`Qdrant` com fallback local) agendados pela curva **`py-fsrs`** (`server/app/memory/review_scheduler.py`); revisões pendentes aguardam durante implementação ativa e a transferência entre projetos exige evidência em múltiplos workspaces (`server/app/memory/transfer_skills.py`)

### ③ Ciclo pedagógico RethinkFun State-Flow

A metodologia de ensino por fluxo de estado do Trainer foi inspirada diretamente no criador e educador técnico **[RethinkFun](https://rethink.fun)** (partir do ponto exato em que a abordagem anterior trava, deduzir passo a passo sem atalhos do tipo «é óbvio» e ligar cada linha mínima de código diretamente à teoria). O treino acontece dentro da própria conversa em vez de telas CRUD desconectadas:

<p align="center"><img src="assets/feat-training.png" alt="Ciclo de treino" width="720" /></p>

- **Três faixas pedagógicas calibradas** (`server/app/pedagogy/` + `server/app/llm/`):
  - **Guia rápido de código**: ancorado em símbolos reais e falhas concretas, sem sermões desnecessários
  - **Aulas profundas por fluxo de estado (`save_lecture_note`)**: deduz equações e transições passo a passo, une código mínimo à teoria e grava `.md` limpos em `<LibraryRoot>/Trainer Library/`
  - **Consulta de verdade verificada (`inspect_learning_truth`)**: responde sobre etapas e evidências diretamente do servidor sem vazar UUIDs internos ou JSON bruto
- **Máquina de estados em 5 fases** (`LEARN → TRY → VERIFY → REFLECT → RETURN` em `server/app/training/handoff.py`)

### ④ Loop unificado de agente, raciocínio ao vivo e `<ProjectRoot>` somente leitura

O coach lê arquivos, diagnósticos e estrutura do workspace, enquanto edições reais ficam exclusivamente nas suas mãos (`server/app/workspace/authority.py` garante acesso somente leitura aos seus repositórios).

<p align="center"><img src="assets/feat-youwrite.png" alt="Você escreve, o coach orienta" width="720" /></p>

- **Loop unificado `_execute_turn_events` e harness estilo Pi** (`server/app/llm/agent_loop.py`, `harness.py`): executa um único loop em streaming sobre 8 primitivas ortogonais (`project_read`, `project_verify`, `library_read`, `library_write`, `library_exec`, `web_fetch`, `learning_inspect`, `learning_action`), mantém um prefixo invariante no byte 0 (`build_static_coaching_prefix`) para preservar o cache KV do LLM, aplica truncamento 65%/35% Head+Tail e suporta interrupção `steering` no meio do lote
- **Bloco Thinking recolhível ao vivo + linha do tempo de ferramentas**: transmite `reasoning_delta` ao vivo em um bloco recolhível (recolhe automaticamente ao iniciar a resposta visível; partes `reasoning` persistidas nunca vazam para o texto da resposta) junto a uma linha do tempo multipasso com status de cada etapa e alvos clicáveis
- **`library_exec` em sandbox de kernel do SO**: comandos dentro de `<LibraryRoot>` rodam em fail-closed sob sandbox de kernel (macOS `sandbox-exec` / Linux `bwrap`), mantendo `<ProjectRoot>` estritamente em somente leitura

### ⑤ Ancoragem factual, compactação honesta e telemetria real de tokens

- **Honestidade estrita na compactação** (`structured_compaction_summary` em `server/app/llm/harness.py`): separa execuções bem-sucedidas (`### Done`) de chamadas com falha ou ignoradas por interrupção (`### Failed / Skipped`) e preserva `### Cognitive State / Misconceptions` para não apagar lacunas conceituais nem relatar erros como concluídos
- **Anel de contexto com `ProviderUsage` real nos 4 protocolos**: alimenta o anel de contexto do compositor e os snapshots com `prompt_tokens`, `completion_tokens`, `cached_tokens` e `total_tokens` reais de OpenAI Chat, OpenAI Responses, Anthropic Messages e Gemini
- **Guardas determinísticos de continuidade e recuperação** (`coaching_recovery.py`, `coaching_replies.py`): barram streams vazios, payloads de ferramenta inválidos, erros de gateway e desvios de idioma sem loops silenciosos

---

## Dois destinos + Uma conversa

> Arquitetura serena e estável: **Chat** e **Recursos** no topo; **Gaveta de Aprendizado**, **Histórico** e **Configurações** no utilitário superior direito; **um único campo de entrada** em toda a interface.

| Superfície | Papel | Conteúdo |
|---|---|---|
| **Chat** (`coach`) | Espaço principal | Respostas em streaming State-Flow, bloco **Thinking** recolhível ao vivo, **linha do tempo de ferramentas** multipasso, cápsula discreta **Memória atualizada**, **anel de contexto** com `ProviderUsage` real, seletor rápido de 6 níveis de pensamento no menu de modelo, histórico com **renomear e excluir**, cartões **FocusedPractice** recolhíveis (sem segunda caixa de texto) e paleta `$` |
| **Recursos** (`resources`) | Biblioteca e leitor | Árvore unificada `<LibraryRoot>`, filtro local instantâneo, preview Markdown nativo com imagens e KaTeX/Shiki/Mermaid, ingestão PDF/DOCX/URL e lixeira recuperável |
| **Gaveta de Aprendizado** (`plan` / `training` / `progress`) | Memória somente leitura | Folha modal sobre o Chat (mantém rascunho inferior) com três cartões uniformes: **Objetivo atual**, **Prática pendente** e **Domínio** (uma **barra de 4 segmentos**, zero percentuais) |
| **Configurações** (`settings`) | Console de controle | Conexão 5 protocolos + **Bypass direto de proxy** + **intensidade de pensamento em 6 níveis** (com orçamento opcional de tokens), estilo do coach + identidade `SOUL.md` + memória pessoal + `$` Skills, **Workspace `<LibraryRoot>`** + Remote Companion, 8 idiomas e telemetria opt-in |

*(Todas as seis rotas internas — `coach`, `plan`, `resources`, `training`, `progress`, `settings` — seguem válidas para atalhos e restauração.)*

<p align="center">
  <img src="assets/screenshots/pt-BR/chat-first-run.png" alt="Estado inicial limpo no Chat" width="255" />
  <img src="assets/screenshots/pt-BR/coach-teach.png" alt="Aula State-Flow, nota salva e ações por mensagem" width="255" />
  <img src="assets/screenshots/pt-BR/plan.png" alt="Gaveta de Aprendizado com barra de domínio de 4 segmentos" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/pt-BR/training.png" alt="Cartão de prática em linha compartilhando o compositor único" width="255" />
  <img src="assets/screenshots/pt-BR/resources.png" alt="Biblioteca unificada sob LibraryRoot" width="255" />
  <img src="assets/screenshots/pt-BR/coach-narrow.png" alt="Layout responsivo em barra lateral estreita de 340px" width="215" />
</p>

### `$` Skills personalizados — criar, compartilhar, instalar

Digite `$` no compositor único para abrir a paleta instantaneamente. Gerencie suas skills em **Configurações → Coach → Skills** — formato JSON puro sem `eval()` e protegendo os gatilhos nativos.

<p align="center">
  <img src="assets/screenshots/pt-BR/skill-deck.png" alt="Paleta de skills $ no compositor" width="380" />
  <img src="assets/screenshots/pt-BR/skill-manager.png" alt="Gerenciador de skills nas Configurações" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="Skills personalizados" width="720" /></p>

---

## Remote-SSH Companion

Para projetos em Linux/SSH remotos, o Trainer divide **cérebro local e mãos remotas**:

- **A UI, o sidecar Python, as API Keys e o `<LibraryRoot>`** permanecem sempre no seu **computador local**
- **`remote-extension/`** (`Trainer Workspace Companion`, empacotada em `extension/bundled/remote/trainer-workspace-companion.vsix`) executa leitura de código, busca, diagnósticos e validação controlada de testes (`trainer.remote.verify`) no servidor remoto
- **Bloqueio rígido de escrita remota**: o repositório remoto permanece estritamente protegido contra edições pelo agente

<p align="center">
  <img src="assets/screenshots/pt-BR/settings-workspace.png" alt="Configurações de Workspace e LibraryRoot unificado" width="380" />
</p>

---

## Comparação

| Dimensão | Ferramentas Vibe | IDEs com Chat | Apps de Flashcards | **Trainer** |
|---|---|---|---|---|
| Modifica arquivos do seu repo | ✅ | ✅ | ❌ | ❌ (`<ProjectRoot>` estritamente somente leitura) |
| Verifica contra seu código real | ❌ | ❌ | ❌ | ✅ sandbox 7 linguagens + VS Code Testing + Remote-SSH |
| Persistência entre sessões | ⚠️ janela | ⚠️ resumos | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` sob `<LibraryRoot>` |
| Mantém seu repo git intacto | ⚠️ mistura arquivos | ⚠️ | n/a | ✅ `<LibraryRoot>` único, zero escrita no repo |
| Repetição espaçada FSRS | ❌ | ❌ | ✅ | ✅ com supressão em fluxo ativo |
| Painel do navegador e captura | ❌ | ❌ | ⚠️ clippers | ✅ `.zip` 1 clique + Side Panel + sincronização de Cookies |
| Permissões e sandbox de SO | ❌ | ⚠️ Trust básico | ❌ | ✅ 6 níveis + `sandbox-exec`/`bwrap` + trava remota |
| Suíte de testes aberta | fechada | fechada | fechada | ✅ **5.095 casos** (`3.077` pytest + `1.883` host + `135` E2E) |
| Internacionalização | ⚠️ | ⚠️ | ⚠️ | ✅ **8 idiomas** com gate automático em CI |

> Outras ferramentas fazem você gerar código mais rápido; **o Trainer garante que você domine o que constrói.**

---

## Demo de cinco minutos

1. **T+0:00 — Abrir o Trainer**: Clique no ícone da barra lateral e caia direto no **Chat**, sem telas obrigatórias de bloqueio.
2. **T+0:30 — Conectar modelo**: Em **Configurações → Conexão**, configure protocolo, URL, modelo e API Key no cofre (ative **Ignorar proxy do sistema (Direto)** se necessário) e clique em **Testar conexão**.
3. **T+1:30 — Pedir explicação profunda**: Pergunte *"Explique com fluxo de estado por que Scaled Dot-Product Attention divide por sqrt(d_k) e salve uma nota Markdown"* — salva direto em `<LibraryRoot>/Trainer Library/`.
4. **T+2:30 — Praticar na conversa**: Expanda o cartão **FocusedPractice** dentro do Chat, edite seu código e responda ou peça dicas pelo compositor único inferior.
5. **T+4:00 — Verificar e agendar FSRS**: Clique em **Verificar arquivo atual** (ou rode testes via Testing API / Remote-SSH) para avançar em **Compreensão / Implementação / Depuração / Transferência**.
6. **T+5:00 — Abrir Gaveta de Aprendizado**: Clique no ícone de livro no topo direito para conferir **Objetivo atual**, **Prática pendente** e a barra de 4 segmentos.

---

## Por que parece diferente

### Falhas honestas e bypass de proxy
- Gateways desconhecidos nunca são assumidos silenciosamente como compatíveis com OpenAI
- **Ignorar proxy do sistema (Direto)** contorna variáveis `HTTP_PROXY` / `HTTPS_PROXY` locais por perfil de conexão
- Streams vazios ou falhas de autenticação exibem ações claras de recuperação

### Teste de velocidade e intensidade de pensamento em 6 níveis
- Disputa endpoints candidatos em paralelo com exclusão de cold-start e aplica o mais rápido em um clique
- **Intensidade de pensamento em 6 níveis** (`auto` / `off` / `low` / `medium` / `high` / `xhigh` + orçamento personalizado de tokens) mapeada nos 4 protocolos (`OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Gemini`) tanto nas Configurações quanto no menu de modelo do compositor, adaptando-se às capacidades realmente verificadas

<p align="center"><img src="assets/feat-speed.png" alt="Teste de velocidade de endpoints" width="720" /></p>

### Biblioteca completa unificada em `<LibraryRoot>`
- Importe PDF (`PyMuPDF`), páginas web (`Trafilatura`), DOCX (`mammoth` / `MarkItDown`) ou notas geradas em `<LibraryRoot>/Trainer Library/`
- Filtro local instantâneo, preview Markdown rico com KaTeX e Mermaid, lixeira recuperável e envio direto para o Chat

<p align="center"><img src="assets/feat-library.png" alt="Biblioteca completa" width="720" /></p>

### Captura rápida no navegador, `.zip` em 1 clique e Side Panel (`browser-extension/`)
- **Setup automatizado `.zip` na área de trabalho**: 1 clique nas Configurações do VS Code gera `~/Desktop/trainer-browser-capture.zip` com pareamento pré-semeado resiliente a reinícios, destaca o arquivo no Finder/Explorer e abre `chrome://extensions` / `edge://extensions` para arrastar e soltar sem códigos manuais
- **Captura web/PDF/GitHub + Side Panel completo**: envie páginas, PDFs arXiv, repositórios GitHub ou seleções de texto direto para `<LibraryRoot>/Trainer Library/` ou para o compositor do Chat, com filas FIFO offline e Side Panel nos 8 idiomas
- **Login direto no site e sincronização de Cookies em 1 clique**: faça login normalmente em cursos ou artigos protegidos pelo VS Code (**Entrar diretamente no site**) ou clique em **Importar cookies de login deste site** diretamente no cartão principal do popup da extensão (armazenado em `~/.trainer/runtime/` com `0o600`, sem exportar JSON)

<p align="center">
  <img src="assets/screenshots/pt-BR/browser-capture.png" alt="Popup da extensão Trainer Capture" width="320" />
</p>

### Integração MCP (`docs/mcp.md`)
- Cliente stdio opcional para **Model Context Protocol** (`TRAINER_MCP_SERVERS`) integrando servidores externos (ex.: GitHub / Gitee) no loop ReAct sob a mesma escada fail-closed de 6 níveis — veja [`docs/mcp.md`](docs/mcp.md)

---

## Arquitetura

### Topologia do sistema

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Sidebar Trainer (Host UI)   │    │  Workspace Remote-SSH (Remoto) │ │
│  │  React 18 + Zustand (8 i18n) │    │  remote-extension (Companion)  │ │
│  │  Chat / Recursos + Gaveta    │◄──►│  Leitura / Busca / Diagnóst.   │ │
│  └──────────────┬───────────────┘    │  e Execução Verificada de Test │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage (Cofre do SO)        │
│  │  CommandRegistry · Workspace │  • Testing API → Atestação Real       │
│  │  Gateway · Sidecar Manager   │  • Ponte Extensão Navegador MV3       │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + stream SSE                         │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  Sidecar FastAPI (Python)    │───►│  Raiz Única <LibraryRoot>      │ │
│  │  • Loop Unificado + Pi Harn. │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • Identity + PersonalMemory │    │  • Trainer Library/ (Notas/PDF)│ │
│  │  • Thinking 6 Nív. + Usage   │    │  • .trainer/runtime/           │ │
│  │  • FSRS + Verif. Monotônicos │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • Sandbox SO + Autoridade   │    │    Checkpoints · EventLedger   │ │
│  └──────────────────────────────┘    └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### Estrutura de diretórios

| Pasta | Conteúdo | Tamanho medido (`v1.6.7`) |
|---|---|---|
| `extension/src/` | Host VS Code: comandos, SecretStorage, WorkspaceGateway, SidecarProcessManager, empacotador `.zip` | `99` arquivos TS (`59.845` linhas) |
| `extension/webview/src/` | Workbench React: 2 destinos, gaveta, compositor único, Thinking e Tool Timeline, Shiki/KaTeX/Mermaid, 8 idiomas | `247` arquivos TS/TSX/CSS (`128.728` linhas) |
| `extension/tests/` | Suíte `node:test`: host, governança compartilhada, i18n, auto-atualização e `.zip` de captura web, segurança | `212` arquivos de teste · **`1.883` testes** |
| `server/app/` | Sidecar FastAPI: loop unificado `_execute_turn_events` + harness Pi, `IdentityService` (`SOUL.md`), `PersonalMemoryService` (5 categorias/FTS5), FSRS, verificadores 7 linguagens, sandbox SO | `260` arquivos Python (`178.627` linhas) |
| `server/tests/` | Suíte backend `pytest` de rotas API, harness Pi, identidade/memória, pedagogia, protocolos e autoridade | `148` arquivos de teste (`156` `.py`) · **`3.077` testes** |
| `shared/src/` | Módulos TypeScript puros determinísticos e catálogo de 48 provedores compartilhados entre Host, Webview e Testes | `52` arquivos TS (`23.248` linhas) |
| `remote-extension/src/` | Companion Remote-SSH (`extensionKind: ["workspace"]`) | `2` arquivos TS (`1.450` linhas) |
| `browser-extension/` | Extensão Chromium MV3: popup, filas offline, Cookies 1 clique, menus de contexto e Side Panel | `8` arquivos fonte (`7.536` linhas) |
| `extension/bundled/` | Binário PyInstaller enxuto + `trainer-workspace-companion.vsix` | VSIX empacotado ~`86 MB` (`darwin-arm64`) |

### Contrato canônico (`WorkbenchSnapshot`)

Todas as rotas HTTP principais de estado retornam o objeto único **`WorkbenchSnapshot`** (`39` campos de nível superior em `server/app/core/models.py`, incluindo `latest_token_usage` real, maturidade de identidade e estado de aprendizado), sincronizado incrementalmente via `snapshot_revision`.

---

## Modelo de segurança

- **API Keys no cofre do SO / VS Code `SecretStorage`** — nunca gravadas em workspaces, `<LibraryRoot>`, snapshots ou logs (`npm run verify:credentials`)
- **Workspace Trust do VS Code fail-closed** — janelas não confiáveis bloqueiam inspeção e verificação remota
- **Autoridade assimétrica de espaço duplo e sandbox de kernel do SO** (`server/app/workspace/authority.py`, `server/app/llm/tool_primitives.py`): `<ProjectRoot>` permanece estritamente em somente leitura (com bloqueio total de escrita no Remote-SSH), enquanto `library_exec` dentro de `<LibraryRoot>` roda fail-closed sob sandbox de kernel (macOS `sandbox-exec` / Linux `bwrap`) com encerramento de todo o grupo de processos e limites de leitura de fluxo
- **Lixeira recuperável + `<LibraryRoot>`**: exclusões movem para lixeira recuperável sem criar dotfiles ocultos no seu projeto git
- **Compartilhamento de Skills puro JSON**: validação rígida de esquema/tamanho sem execução dinâmica de código
- **Telemetria opt-in desligada por padrão**: nunca exporta código-fonte, caminhos ou conversas

---

## Portões de qualidade

> Todos os números refletem verificações reais na branch `main` (`v1.6.7`):

| Portão | Escopo e resultado verificado | Comando |
|---|---|---|
| **Testes do servidor (`pytest`)** | **148 arquivos de teste (`156` `.py`) · 3.077 testes** (`0` falhas) | `npm run test:server` |
| **Testes da extensão (`node:test`)** | **212 arquivos de teste · 1.883 testes** (`1.883` aprovados, `0` falhas) | `npm run test:extension` |
| **Suíte Playwright E2E** | **14 specs Playwright · 135 casos E2E** (`135` aprovados) | `npm run test:e2e` |
| **Análise estática e tipos** | `ruff check` (`0`) · `pyright` (`0`, em `server/app` & `server/tests`, zero `type: ignore`) · CSS + `tsc` (`0`) | `npm run check && npm run verify:server-pyright` |
| **Completude i18n** | **181** `appUiCopy` + **196** `settingsText` + **306** `hostCommandCopy` + **675** blocos host em **8 idiomas** (`0` faltas) | `npm run verify:i18n` |
| **Vocabulário e segredos** | **363** arquivos fonte limpos · **6.089** arquivos escaneados sem credenciais em texto claro | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **Paridade extensão navegador** | Verificação fonte + pacote staged (`5` scripts, `9` recursos, `8` idiomas, paridade OK) | `npm run verify:browser-extension:artifacts` |
| **Targets CI de release** | **3 plataformas desktop**: `darwin-arm64`, `linux-x64`, `win32-x64` | `.github/workflows/release.yml` |

*(Nota: o aceite pedagógico humano `T-0028` permanece registrado como portão manual em [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md).)*

---

## i18n · Oito idiomas

Toda a interface, configurações, comandos do host, extensão de navegador e documentação acompanham **8 idiomas**:

`zh-CN` · `en-US` · `es-ES` · `fr-FR` · `de-DE` · `ja-JP` · `ko-KR` · `pt-BR`

Verificado automaticamente via `npm run verify:i18n` (`extension/webview/src/lib/i18n/copy.ts`).

---

## Agradecimentos

- **Runtime & HTTP**: [FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **Memória, FSRS & ingestão**: [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **Frontend & renderização**: [React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **Testes & empacotamento**: [pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **Inspiração pedagógica**: Didática por fluxo de estado inspirada no criador técnico **[RethinkFun](https://rethink.fun)** (intuição antes da formalização) · [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **Ativos visuais**: Gerados com **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** (`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`)

---

## Licença

[MIT](LICENSE)

---

## Como citar o Trainer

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

**// Treine sua IA · Cresça com sua IA**

`v1.6.7` · Feito com café, FSRS, pedagogia RethinkFun State-Flow, testes automatizados e um coach que ensina livremente sem nunca modificar seu repositório.

</div>
