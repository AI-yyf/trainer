# Trainer

<div align="center">

<img src="assets/banner.png" alt="Trainer —— 训练你的 AI · 与 AI 共同成长 · 人与 AI 共同成长的地方" width="100%" />

**一个住进 VS Code 侧边栏与浏览器侧边栏的长期技术与跨学科智能教练。**

**它在对话中自由讲透原理与代码实现，坚守代码仓库绝对只读边界，跨 7 种语言实证核验，只把独立验证过的能力记为真正掌握。**

**// 工程跑通 ≠ 独立掌握 // 独立验证 + 间隔复习 = 真正成长**

[English](README.md) · 简体中文 · [Español](README_es-ES.md) · [Français](README_fr-FR.md) · [Deutsch](README_de-DE.md) · [日本語](README_ja-JP.md) · [한국어](README_ko-KR.md) · [Português](README_pt-BR.md)

[![Release](https://img.shields.io/badge/source-v1.6.7-1f6feb)](https://github.com/AI-yyf/trainer/blob/main/extension/package.json)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20arm64%20%C2%B7%20Linux%20x64%20%C2%B7%20Windows%20x64-8b949e)](#安装)
[![Tests](https://img.shields.io/badge/tests-5%2C095%20cases-F59E0B)](#质量门禁)
[![Providers](https://img.shields.io/badge/providers-48%20presets%20%C2%B7%204%20protocols-06B6D4)](#三步上手没有第四步)
[![i18n](https://img.shields.io/badge/i18n-8%20languages-A78BFA)](#i18n--八种语言)

[为什么做](#为什么会有-trainer) ·
[核心亮点](#一眼看懂-trainer) ·
[安装](#安装) ·
[三步上手](#三步上手没有第四步) ·
[核心机制](#核心机制) ·
[浏览器扩展](#浏览器侧边栏与自动更新扩展) ·
[两入口一对话](#两入口一对话--唯一输入框) ·
[Remote-SSH](#remote-ssh-远端协同) ·
[对比](#横向对比) ·
[五分钟体验](#五分钟实操演示) ·
[系统架构](#系统架构) ·
[安全模型](#安全模型) ·
[质量门禁](#质量门禁) ·
[🎭 角色阵容](docs/CAST.md)

</div>

---

## 为什么会有 Trainer

> 开发者卡住，从来不是因为缺教程；
> 而是因为没有任何东西把“理解—动手—验证—复习”闭成环。

和大模型聊完，关掉窗口记忆就蒸发了；看视频永远是被动输入；周二似懂非懂的概念，到周五又彻底还给了屏幕。

更危险的是 **vibe coding** —— 连着三个月让 AI 帮你写代码，产出看似飞快，自己却什么都没真正掌握。

**Trainer 直接从编辑器内部解决这个问题。**

它不是又一个聊天套壳，而是一位自带长期记忆、阶段课程、内核级沙盒与严格验收纪律的教练：

- **规划路径**：围绕你的真实项目拆出阶段目标，记录你“真实做到”的位置，而不是自以为会的位置
- **精准训练**：通过内联练习卡片、原理深讲与推理型卡片，在真实工作流中刻意练习
- **实证核验**：跨 7 种语言只在你的真实代码与测试跑通后才推进掌握度——口头上把 FastAPI 或 Rust 生命周期讲得再明白，文件没通过验证也不算数
- **跨期记忆**：跨会话、跨项目、跨周记住你的薄弱点与突破，在 **FSRS 遗忘曲线** 临界点推送复习
- **绝不越权改写项目**：可在对话中自由讲透原理与完整代码实现，但代码仓库 `<ProjectRoot>` 始终严格只读，且严格区分「工程跑通」与「独立掌握」

**这套纪律并不止步于编程。** 同一套“先验证再推进”的闭环同样支持论文精读、数学推导、架构深讲与文理跨学科学习，各自走独立的核验逻辑与能力维度。

<div align="center">

| vibe coding · 今天的常态 | Trainer · 应有的方式 |
|:---:|:---:|
| `def ship(code):` <br> `    ai.write(code)` <br> `# 你真的懂了吗？` <br> `    return forget(code)` | `def ship(code):` <br> `    you.write(code)` <br> `    ai.verify(code)` <br> `    you.recall(code)` <br> `    return grown(code)` |
| 只有产出 = 快速遗忘 | 亲手产出 + 记忆 + 复现 = 真实成长 |

</div>

---

## 一眼看懂 Trainer

| 核心支柱 | `v1.6.7` 实际交付能力 |
|---|---|
| **非对称双空间权限** | `<ProjectRoot>`（你的代码仓）**绝对只读**、零文件/缓存污染；`<LibraryRoot>`（学习资料沙盒）赋予教练完整读写编辑与 OS 内核级沙盒执行（`sandbox-exec` / `bwrap`），删除进回收站可恢复 |
| **7 语言只读代码验证** | `CodeToolchainPlanner` 支持 **Python**（自动发现项目自有 `.venv`/`venv`）、**TypeScript**（Windows 优先 `tsc.cmd`）、**JavaScript、Go、Rust、C、C++** 真实检查，所有编译与构建缓存全部强制隔离在 `<LibraryRoot>` 内，外加数学/精读确定性钩子与 VS Code Testing API 实证回传 |
| **48 个服务商模板 · 4 原生协议** | 原生支持 `OpenAI Chat`、`OpenAI Responses`、`Anthropic Messages`（自动协商 `thinking.type="adaptive"` + `output_config.effort`）与 `Gemini`；内置 **OpenCode Go**、**OpenRouter**、**DeepSeek**、**Ollama** 等 48 个模板，支持中转站 JSON 粘贴自动填充、直连绕过本机代理、手动 `tools`/`vision` 能力覆盖（切模型自动重置）以及对话模型智能过滤与视觉能力标识 |
| **装一次永久自动更新的浏览器扩展** | 点击「准备自动更新目录」并用「加载已解压的扩展程序」选中固定目录 `~/.trainer/browser-capture` 一次，此后每次升级 Trainer 均由 VS Code 静默原子同步（含 SHA-256 `contentHash`）并触发扩展安全自重载（`chrome.runtime.reload()`，免额外 MV3 权限、防死循环、侧边栏打开时暂缓并在弹窗提供「立即热重载更新」）；亦保留一键桌面 `.zip` 拖入与 **1-Click 当前网站登录态 Cookie 同步** |
| **单根 `<LibraryRoot>` + `SOUL.md` 记忆** | 一个你自主选定、人类可读的目录统一承载 `Identity/SOUL.md` 单一真相源（`0o444` 只读投影）、`Trainer Library/`（内置 PDF 研读器、DOCX、Markdown 讲稿与网页摘录）及 `.trainer/runtime/`（SQLite FTS5、Qdrant、`py-fsrs`、`EventLedger`） |
| **Remote-SSH 本机大脑 / 远端双手** | API Key、Python sidecar 与 `<LibraryRoot>` 永留本机；远端仅运行轻量 `remote-extension/` 执行只读代码巡检与测试验证 |

---

## 安装

### 方式 A：直接安装预构建 VSIX（推荐，支持三大桌面平台）

从 [Releases](https://github.com/AI-yyf/trainer/releases/latest) 下载与你系统架构匹配的 `.vsix`（`darwin-arm64` / `linux-x64` / `win32-x64`）：

```bash
code --install-extension trainer-extension-1.6.7-<platform>-<arch>.vsix --force
```

或在 VS Code 扩展面板点击 `···` → **从 VSIX 安装** → 重载窗口即可。详细安装、打包与排障规范见 [`extension/README.install.md`](extension/README.install.md)。

### 方式 B：装一次永久自动更新浏览器扩展与侧边栏（推荐）

在 VS Code 中打开 Trainer 后：

1. 进入 **设置 → 浏览器扩展与侧边栏**，点击 **准备自动更新目录（推荐：装一次永久自动更新）** —— Trainer 会同步 `~/.trainer/browser-capture`（内置单次免密握手与 SHA-256 `contentHash`）、打开该目录并复制路径，同时**自动为你打开 Chromium 浏览器的 `chrome://extensions`（或 `edge://extensions`）页面**
2. 确认右上角 **「开发者模式」** 已开启，点 **「加载已解压的扩展程序」** 选中 `~/.trainer/browser-capture` —— 扩展自动免密连接；**以后每次升级 Trainer，VS Code 启动时都会自动静默同步该目录，浏览器扩展在后台自动安全热重载**（若侧边栏正开着对话则暂缓不打断，并在弹窗提供「立即热重载更新」按钮）

*（支持 Chrome、Edge、Arc、Brave、Opera、Vivaldi；旁边亦保留「一键生成桌面 `.zip` 拖入安装」备选方式。）*

### 方式 C：从源码运行与打包

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer && npm ci
cd server && uv sync --frozen --extra dev --python 3.12 && cd ..
npm run build
```

在 VS Code 中打开仓库按 `F5` 启动扩展开发宿主，或执行 `npm run package:vsix` 打出本地安装包。

**环境要求**：VS Code `≥ 1.96` · Python `3.12`（仅源码构建需要；发布版 VSIX 内置独立冻结 PyInstaller sidecar）· macOS (`arm64`) / Linux (`x64`) / Windows (`x64`)。

---

## 三步上手，没有第四步

冷启动**零拦截墙**：打开侧边栏直接就能进入**对话**；接入大模型只需三步：

1. 点击右上角齿轮进入 **设置 → 连接**
2. 从 **48 个内置服务商模板**（`OpenAI`、`Anthropic`、`Gemini`、`OpenCode Go`、`OpenRouter`、`DeepSeek`、`Kimi`、`MiniMax`、`Zhipu GLM`、`Qwen`、`Azure AI Foundry`、`AWS Bedrock`、`Ollama`、`LM Studio`、自定义网关——或直接粘贴中转站连接 JSON 自动填充 URL 与 Key）中择一配置，选定声明式协议（`OpenAI Chat`、`OpenAI Responses`、`Anthropic Messages`、`Gemini` 或 `Azure OpenAI`），保存 **API Key**（仅存系统钥匙串，不落代码仓）
3. 若本机代理环境变量导致 `502` 或超时，直接在表单中将 **网络代理** 切为 **忽略系统代理（直连）**，点击 **测试连接**

Trainer 会实时拉取模型目录、探测流式、工具调用、推理思考与视觉能力，保存草稿时零网络冗余直接继承已验证结果与模型清单，并在输入框模型切换器中自动过滤非对话模型（`embedding`/`decision`）及诚实标注每个模型的视觉能力；出错时直报根因（`invalid_key_or_permission`、网络阻断或空流拒收——绝不把半残响应伪装成已就绪）。

<p align="center">
  <img src="assets/screenshots/zh-CN/settings-connected.png" alt="设置页连接摘要卡片" width="380" />
  <img src="assets/screenshots/zh-CN/settings-quick-setup.png" alt="连接编辑与忽略系统代理直连开关" width="380" />
</p>

---

## 核心机制

### ① 验证门禁 —— 你写代码，代码自己作证

训练卡绝不会凭空推进，界面上**刻意不存在“手动标记已完成”按钮**，只有真实通过校验才能前进。

<p align="center"><img src="assets/feat-verify.png" alt="验证门禁" width="720" /></p>

- **7 语言只读验证工具链 (`CodeToolchainPlanner`)**（`server/app/evaluator/verifiers.py`、`service.py`）：针对 **Python、TypeScript、JavaScript、Go、Rust、C、C++** 调度真实检查，并将所有编译/构建缓存强制重定向到 `<LibraryRoot>` 内，确保 `<ProjectRoot>` 字节级干净；逐条核验 `acceptance_criteria` 与 `expected_symbols`（`LocalRubricReviewer` 严格基于学习者提交内容评分，绝不拿参考锚点充数）
- **Fail-Closed 跨学科确定性钩子**（`server/app/evaluator/hooks.py`）：`combine_verdict()` 在任一确定性钩子为 `SKIPPED` 或 `PENDING` 时坚决保持 `PENDING`，把确定性验证扩展到数学推导（`FormulaStructureHook`）、论文精读引用（`CitationReferenceHook`）、字数区间、禁用词、段落结构与引号平衡
- **单调递增辅助账本**（`server/app/training/attempt_store.py`）：同一次尝试跨轮次提交时单调归并 `assistance_level`（`independent` → `hint` → `guided` → `demonstrated`），确保靠提示或演示跑通的工程结果绝不会被悄悄洗白为“独立掌握”
- **VS Code Testing API 实证回传**（`extension/src/testing/`）：真实测试结果直通 `/training/verification/attest`，未知或中断运行绝不伪造通过
- **Remote-SSH 只读巡检与远端验证代理**：远端代码在远端跑真测试，API Key 与学习库全程不离本机

### ② 以人为本的统一身份、长期记忆与单根 `<LibraryRoot>`

Trainer 记住的关于你的偏好、收集的所有资料和为你生成的每一篇讲稿，全部落在一个**你自主选定的 `<LibraryRoot>` 目录**里，让你的代码项目仓保持 100% 干净（`git status` 零污染）。

<p align="center"><img src="assets/feat-memory.png" alt="长期记忆与统一学习库" width="720" /></p>

```text
<LibraryRoot>/
├── Identity/                 # SOUL.md 单一真相源 + 0o444 只读 USER.md / MEMORY.md / TEACHING.md 投影
├── Trainer Library/          # 可浏览资料库、自定义文件夹与自动保存的 Markdown 讲稿
│   ├── Lecture Notes/        # 由 `library_write(action="save_lecture_note")` 自动落盘
│   └── Papers/               # 导入的 PDF、网页摘录、DOCX 与速查笔记
└── .trainer/
    └── runtime/              # SQLite + FTS5 (`trainer.db`)、Qdrant 语义索引、检查点与审计账本
```

- **跨项目 `IdentityService`（`SOUL.md` 单一真相源）**（`server/app/core/identity.py`）：以 `<LibraryRoot>/Identity/SOUL.md` 为唯一真相源，自动派生只读（`0o444`）投影文件 `USER.md` / `MEMORY.md` / `TEACHING.md`；跨项目、跨学科持续认识同一个你，同时每个学科的掌握度严格由各自实证累积
- **`PersonalMemoryService`（5 类记忆 · FTS5 · 双语去重归并）**（`server/app/memory/personal_memory.py`、`server/app/llm/harness_memory_extraction.py`）：基于 65%/35% 首尾对话摘录异步提取全部 5 类 `PersonalMemoryKind` 记忆，仅在提取成功后记录去重摘要，自动合并中英双语近似条目并覆盖冲突的 `model_inferred` 条目，在对话内通过克制的 **已更新记忆** 胶囊支持一键查看或撤销（绝不往正文里塞样板话）
- **FSRS 间隔复习与心流保护**：结构化 SQLite 状态 + 语义检索（`Qdrant` 与本地回退）结合 **`py-fsrs`** 遗忘曲线（`server/app/memory/review_scheduler.py`），编码心流进行中自动暂缓打断式复习，跨项目能力迁移必须有跨工作区多源证据（`server/app/memory/transfer_skills.py`）

### ③ RethinkFun 状态流教学闭环 —— 快编码、深讲透、诚实复现

Trainer 的状态流讲法深受技术教育者 **[RethinkFun](https://rethink.fun)** 启发（“先直觉后公式、步步追踪状态变化而非教材跳步、让可运行代码直连底层理解”），训练自然融入对话流，而非塞进割裂的后台管理表：

<p align="center"><img src="assets/feat-training.png" alt="状态流训练闭环" width="720" /></p>

- **三档精准教学车道**（`server/app/pedagogy/` + `server/app/llm/`）：
  - **快节奏工程定位**：直击具体符号与报错检查，不废话不强行说教
  - **深度原理讲稿（`save_lecture_note`）**：零教材套话（杜绝“显而易见 / 易得”），一步步推导公式与运行时状态，并自动沉淀干净的 `.md` 讲稿到 `<LibraryRoot>/Trainer Library/`
  - **诚实进度与闭卷复现（`inspect_learning_truth`）**：严格按服务端已验证事实回答学习进度，不泄露内部 UUID 或 JSON 键，零证据时如实说明；仅在显式 `closed_book` 闭卷复现轮次中隐藏答案剧透
- **5 阶段交付状态机**（`LEARN → TRY → VERIFY → REFLECT → RETURN`，`server/app/training/handoff.py`），仅认可白名单验证来源

### ④ Pi 风格极简智能体循环、实时思考流与只读 `<ProjectRoot>`

教练可以主动读文件、看诊断、搜符号、核验代码，但**生产源码的每一行改动永远由你亲手写下**（`extension/src/` 与 `server/app/workspace/authority.py` 强制只读边界）。

<p align="center"><img src="assets/feat-youwrite.png" alt="你写代码，教练带练" width="720" /></p>

- **统一 `_execute_turn_events` 智能体循环与 Pi 风格 Harness**（`server/app/llm/agent_loop.py`、`harness.py`）：全链路仅暴露 **8 个正交工具原语**（`project_read`、`project_verify`、`library_read`、`library_write`、`library_exec`、`web_fetch`、`learning_inspect`、`learning_action`）；将跨轮不变的提示前缀（`build_static_coaching_prefix`）固定在 `messages[0]` 字节 0 以最大化 LLM KV Cache 命中；工具输出拆分为 `{ llm_content, ui_details }` 并采用 65%/35% 首尾截断，支持批中 `steering` 即时纠偏打断
- **实时可折叠思考块 + 多步工具时间线**：增量流式输出 `reasoning_delta` 到可折叠 Thinking 区块（正文开始输出后自动折叠，持久化的 `reasoning` 片段永不混入可见正文），同步展示多步工具调用状态与可点击跳转的工作区/资料库目标
- **OS 内核级沙盒 `library_exec`**：`<LibraryRoot>` 内的命令执行**强制运行在操作系统内核沙盒中**（macOS `sandbox-exec` Seatbelt / Linux `bwrap`），无内核沙盒时 Fail-Closed 拒绝执行（仅裸 `echo` 例外），禁用系统守护进程逃逸助手（`open`/`launchctl`/`security` 等）、保护回收站只读、超时或取消时按进程组（`os.killpg`）彻底回收并限制输出流上限

### ⑤ 压缩诚实度、自适应思考与真实 Token 遥测

长对话始终保持诚实、有据、透明：

- **严格上下文压缩诚实守卫**（`structured_compaction_summary`，`server/app/llm/harness.py`）：把成功执行的工具（`### Done`）与失败/被打断跳过的工具（`### Failed / Skipped`）严格分开，并保留 `### Cognitive State / Misconceptions`，绝不抹掉薄弱认知或把未完成步骤谎报为已完成
- **真实 4 协议 `ProviderUsage` 上下文环**：将 `OpenAI Chat`、`OpenAI Responses`、`Anthropic Messages` 与 `Gemini` 返回的真实 `prompt_tokens`、`completion_tokens`、`cached_tokens` 与 `total_tokens` 实时回流到输入框上下文环与会话快照，清晰呈现真实占用与缓存命中
- **6 档思考强度与协议自适应**（`server/app/llm/provider/thinking.py`）：在设置页与输入框模型菜单均可切换 `auto` / `off` / `low` / `medium` / `high` / `xhigh`（支持自定义思考预算），自动按模型能力协商 Anthropic `thinking.type="adaptive"` + `output_config.effort`、OpenAI Responses 推理强度与 Gemini 思考预算

---

## 浏览器侧边栏与自动更新扩展

Trainer 内置完整的 Chromium MV3 浏览器扩展（`browser-extension/`，随 VS Code VSIX 一并打包），覆盖 **Chrome、Edge、Arc、Brave、Opera、Vivaldi** 并支持全部 8 种语言：

- **装一次永久自动更新（`~/.trainer/browser-capture` 固定目录）**：在设置页点 **准备自动更新目录** 并用「加载已解压的扩展程序」选中 `~/.trainer/browser-capture` 一次；此后每次升级 VS Code Trainer，宿主启动时会自动静默增量同步新版文件（最后写入 `manifest.json` 与含 SHA-256 `contentHash` 的 `trainer-browser-capture.json` 保证落盘原子性），Sidecar 上报 `staged_extension_version` / `staged_extension_hash`，扩展在未打包模式（`chrome.management.getSelf()` 免额外 MV3 权限）下通过 `chrome.runtime.reload()` 安全自重载（带持久化防死循环守卫、侧边栏开启时不打断对话、弹窗提供一键 **「立即热重载更新」**）。亦保留一键桌面 `.zip` 拖入安装。
- **网页 / PDF / GitHub 采集 + 完整浏览器侧边栏**：一键把网页、arXiv/PDF、GitHub/Gitee/GitLab 仓库或划词内容收入 `<LibraryRoot>/Trainer Library/` 或预填到 VS Code 对话框；自带离线 FIFO 投递队列与完整对话侧边栏（含实时思考流、真实 Token 用量、内联记忆更新、会话管理与进程内直连 ASGI 对话转发）
- **免导出网站登录态同步（类 ChatGPT 体验）**：读取需登录的课程、论文或内部文档时，在 VS Code 点击 **「打开网站直接登录（推荐）」** 即可在持久化窗口中正常登录（支持密码/扫码/SSO，零文件导出），或在日常浏览器已登录页面点击工具栏 Trainer 图标，在弹窗主卡片直接点 **「导入本站登录 Cookie」** 1 秒同步——全部凭据严格以 `0o600` 权限存放在 `~/.trainer/runtime/`，绝不写入项目仓
- **脱离 VS Code 的独立个人侧栏模式（`npm run standalone`）**：关闭 VS Code 后仍可在浏览器侧边栏继续学习对话，重新打开 VS Code 时自动平滑切换焦点

<p align="center">
  <img src="assets/screenshots/zh-CN/browser-capture.png" alt="Trainer Capture 浏览器扩展弹窗" width="320" />
</p>

架构细节、离线队列与独立个人模式配置详见 [`browser-extension/README.md`](browser-extension/README.md)。

---

## 两入口一对话 + 唯一输入框

> 克制清晰的信息架构：顶部主导航固定为 **对话** 与 **资料**；右上角为 **学习抽屉 / 会话历史 / 设置** 三个工具入口；全界面共享底部 **唯一输入框**。

| 界面 | 定位 | 核心内容 |
|---|---|---|
| **对话**（`coach`） | 主工作区 | 流式 RethinkFun 教学回复、可折叠实时 **Thinking** 区块（支持 Markdown/KaTeX）、多步 **工具时间线**、截断/手动停止半截回复持久化与即时 **继续生成** 动作条、重试自动分叉与历史抽屉分支缩进归组（支持 **重命名 / 删除 / Markdown 与 PDF 导出**）、静默内联 **已更新记忆** 胶囊、真实 `ProviderUsage` **上下文环**、代码块软换行、图片缩略图灯箱、全站中文输入法 IME 防误触、可折叠内联 **FocusedPractice** 练习卡（零第二输入框）、`$` 技能面板 |
| **资料**（`resources`） | 资料库与研读器 | 统一 `<LibraryRoot>` 树状目录（`Trainer Library/`、自定义文件夹与项目链接）、内置 **PDF 研读器（`trainer.pdfViewer`）**、带图片/KaTeX/Mermaid 的 Markdown 渲染预览、规范 Markdown 布局与 PDF Markdown 回退预览、DOCX/URL 导入、可恢复回收站 |
| **学习抽屉**（`plan` / `training` / `progress` 路由别名） | 只读成长面板 | 浮于对话之上的模态抽屉（底部输入框始终在线），三张克制卡片：**当前目标**、**到期复习**、**掌握度**（唯一 **4 段能力条**，零百分比噪音） |
| **设置**（`settings`） | 配置中心 | 48 服务商模板 + 5 协议连接 + **忽略系统代理（直连）** + **端点测速** + **6 档思考** + 手动 `tools`/`vision` 能力覆盖、教练风格 + `SOUL.md` 身份 + 个人记忆 + `$` 技能、**自动更新浏览器扩展向导**（固定目录 + 桌面 `.zip`）+ **一键登录态 Cookie 同步**、**工作区 `<LibraryRoot>`** + Remote 伴侣扩展、语言与匿名遥测开关 |

*（所有 6 个内部兼容路由——`coach`、`plan`、`resources`、`training`、`progress`、`settings`——均保持兼容深链、命令与会话恢复。）*

<p align="center">
  <img src="assets/screenshots/zh-CN/chat-first-run.png" alt="首次进入对话零拦截空态" width="255" />
  <img src="assets/screenshots/zh-CN/coach-teach.png" alt="RethinkFun 原理讲授与折叠练习卡" width="255" />
  <img src="assets/screenshots/zh-CN/plan.png" alt="模态学习抽屉与四段能力条" width="255" />
</p>
<p align="center">
  <img src="assets/screenshots/zh-CN/training.png" alt="展开内联练习卡并复用底部唯一输入框" width="255" />
  <img src="assets/screenshots/zh-CN/resources.png" alt="统一 LibraryRoot 资料库界面" width="255" />
  <img src="assets/screenshots/zh-CN/coach-narrow.png" alt="340px 窄侧边栏自适应布局" width="215" />
</p>

### 自定义 `$` 技能 —— 创建、分享、安装

在底部唯一输入框键入 `$` 即可呼出内置与自定义技能，在 **设置 → 教练 → 技能** 管理——纯 JSON（`{ trigger, title, prompt, keywords }`）严格校验字段长度、零 `eval()`、保护内置触发词。

<p align="center">
  <img src="assets/screenshots/zh-CN/skill-deck.png" alt="输入框内 $ 技能面板" width="380" />
  <img src="assets/screenshots/zh-CN/skill-manager.png" alt="设置页自定义技能管理器" width="380" />
</p>

<p align="center"><img src="assets/feat-skills.png" alt="自定义技能" width="720" /></p>

---

## Remote-SSH 远端协同

Trainer 采用 **本机大脑 / 远端双手** 分离架构，将完整教学与实证验证闭环带到远端 Linux/SSH 工作区：

- **UI 扩展 + Python sidecar + API Key + `<LibraryRoot>`** 永远安全保留在你的**本机电脑**
- **`remote-extension/`**（`Trainer Workspace Companion`，`extensionKind: ["workspace"]`，已打包内置在 `extension/bundled/remote/trainer-workspace-companion.vsix`）在远端主机内运行轻量文件读取、符号检索、诊断读取与命令/测试执行
- **远端写操作 Fail-Closed 锁死**：远端代码目录对源码改写严格只读，通过 `trainer.remote.verify` 执行真实测试并将实证回传本机

<p align="center">
  <img src="assets/screenshots/zh-CN/settings-workspace.png" alt="工作区设置与统一 LibraryRoot" width="380" />
</p>

---

## 横向对比

| 维度 | Vibe Coding 工具 | 聊天式 IDE | 闪卡软件 | **Trainer** |
|---|---|---|---|---|
| 替你改写项目源码 | ✅ | ✅ | ❌ | ❌（`<ProjectRoot>` 绝对只读） |
| 结合真实代码核验掌握度 | ❌ | ❌ | ❌ | ✅ 7 语言沙盒 + VS Code Testing + Remote-SSH |
| 跨会话跨项目持久记忆 | ⚠️ 窗口上下文 | ⚠️ 摘要 | ✅ | ✅ SQLite FTS5 + Qdrant + `SOUL.md` 单根存储 |
| 保持 Git 仓库零污染 | ⚠️ 混写产物 | ⚠️ | n/a | ✅ 单一 `<LibraryRoot>`，零仓内写入 |
| FSRS 科学间隔复习 | ❌ | ❌ | ✅ | ✅ 支持编码心流防打断 |
| 浏览器侧边栏与一键采集 | ❌ | ❌ | ⚠️ 剪藏 | ✅ 固定目录自动更新 / `.zip` + 侧边栏 + Cookie 同步 |
| 权限边界与内核级沙盒 | ❌ | ⚠️ 基础信任 | ❌ | ✅ 6 级权限阶梯 + `sandbox-exec`/`bwrap` + 远端写锁 |
| 开源自动化测试规模 | 闭源 | 闭源 | 闭源 | ✅ **5,095 项**（`3,077` pytest + `1,883` 宿主 + `135` E2E） |
| 多语言本地化 | ⚠️ | ⚠️ | ⚠️ | ✅ **8 种语言**，CI 完整性门禁守卫 |

> 别的工具帮你更快产出代码；**Trainer 确保你真正掌握自己写下的每一行。**

---

## 五分钟实操演示

1. **T+0:00 — 打开 Trainer**：点击左侧活动栏 Trainer 图标，零前置弹窗直达 **对话**。
2. **T+0:30 — 接入大模型**：打开 **设置 → 连接**，选 48 个内置模板之一（或粘贴中转站 JSON），如需绕过本机代理开启 **忽略系统代理（直连）**，点击 **测试连接**（或 **端点测速**）。
3. **T+1:15 — 装一次自动更新浏览器扩展（可选）**：点 **准备自动更新目录**，Trainer 自动同步 `~/.trainer/browser-capture` 并打开 `chrome://extensions` / `edge://extensions`；用「加载已解压的扩展程序」选中一次（或拖入备选桌面 `.zip`）即可在浏览器侧边栏随读随问，以后每次升级 Trainer 自动热更新。
4. **T+2:00 — 深入原理并落盘讲稿**：提问 *“用状态流一步步推导 Scaled Dot-Product Attention 为什么要除以 sqrt(d_k)，并帮我存成 Markdown 讲稿。”* Trainer 会完整推演并直接把讲稿保存到 `<LibraryRoot>/Trainer Library/`。
5. **T+3:30 — 内联练习与实证核验**：围绕当前代码或概念展开内联 **FocusedPractice** 卡片，在真实文件中亲手修改后点击 **验证当前文件**（或通过 VS Code Testing / Remote-SSH 跑测试），真实通过即推进 **理解 / 实现 / 调试 / 迁移** 能力并安排下次 FSRS 复习。
6. **T+5:00 — 查看学习抽屉**：点击右上角书本图标，一屏总览 **当前目标**、**到期复习** 与 **4 段掌握度能力条**。

---

## 为什么它用起来不一样

### 诚实报错、代理容错与端点测速
- 绝不把未知 API 网关默认猜成 OpenAI 兼容格式
- **忽略系统代理（直连 `ignoreSystemProxy`）** 按连接档案独立绕过失效的 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量
- 并行竞速多个候选网关地址（自动剔除预热样本），一键切到最快健康节点
- 空流、鉴权失败与畸形工具调用直给可执行恢复指引，不转死循环

<p align="center"><img src="assets/feat-speed.png" alt="端点测速" width="720" /></p>

### 完整统一资料库与内置 PDF 研读器
- 拖入 PDF（`PyMuPDF` + 内置 VS Code `trainer.pdfViewer` + 规范 Markdown 回退预览）、网页（`Trafilatura`）、DOCX（`mammoth` / `MarkItDown`）或教练自动落盘的 Markdown 讲稿到 `<LibraryRoot>/Trainer Library/`
- 支持自定义资料文件夹、本地瞬时检索、带图片/KaTeX/Mermaid 的 Markdown 渲染预览、可恢复回收站、对话 Markdown 导出及一键 **「针对此资料提问」** 溯源

<p align="center"><img src="assets/feat-library.png" alt="统一资料库" width="720" /></p>

### MCP 协议集成（`docs/mcp.md`）
- 轻量可选的 stdio **Model Context Protocol** 客户端（`TRAINER_MCP_SERVERS`），在统一智能体循环中接入外部工具（如 GitHub / Gitee MCP 服务器，暴露为 `mcp_<server>_<tool>`），全程受同一套 Fail-Closed 6 级工作区权限阶梯约束——详见 [`docs/mcp.md`](docs/mcp.md)

---

## 系统架构

### 系统拓扑

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                             VS Code Window                              │
│  ┌──────────────────────────────┐    ┌────────────────────────────────┐ │
│  │  Trainer 侧边栏 / 编辑器视图  │    │  Remote-SSH 远端工作区         │ │
│  │  React 18 + Zustand (8 语言) │    │  remote-extension (伴侣扩展)   │ │
│  │  对话 / 资料 + 学习抽屉       │◄──►│  仅限只读 / 搜索 / 诊断 /      │ │
│  └──────────────┬───────────────┘    │  受控测试验证执行              │ │
│                 │                    └────────────────────────────────┘ │
│  ┌──────────────▼───────────────┐                                       │
│  │  Extension Host (TypeScript) │  • SecretStorage（系统钥匙串存密钥）  │
│  │  CommandRegistry · Workspace │  • Testing API → 验证实证回传        │
│  │  Gateway · Sidecar Manager   │  • 一键桌面 .zip MV3 扩展桥接        │
│  └──────────────┬───────────────┘                                       │
│                 │ http://127.0.0.1 + SSE 流                             │
│  ┌──────────────▼───────────────┐    ┌────────────────────────────────┐ │
│  │  FastAPI Sidecar (Python)    │───►│  单根统一 <LibraryRoot>        │ │
│  │  • Pi Harness + 8 工具循环   │    │  • Identity/ (SOUL.md + 0o444) │ │
│  │  • 统一身份 + 5 类个人记忆    │    │  • Trainer Library/ (讲稿/PDF) │ │
│  │  • 4 协议思考协商 + 真实用量  │    │  • .trainer/runtime/           │ │
│  │  • 7 语言验证器 + FSRS       │    │    trainer.db · FTS5 · Qdrant  │ │
│  │  • OS 内核沙盒 + 进程内 ASGI │    │    Checkpoints · EventLedger   │ │
│  └──────────────▲───────────────┘    └────────────────────────────────┘ │
└─────────────────┼───────────────────────────────────────────────────────┘
                  │ 回环免密自动配对 / 进程内直连 ASGI
┌─────────────────┴───────────────────────────────────────────────────────┐
│  Chromium MV3 浏览器伴侣 (`browser-extension/` · Chrome/Edge/Arc/Brave) │
│  一键采集 · 完整对话侧边栏 · 一键网站 Cookie 同步 · 离线队列与独立模式   │
└─────────────────────────────────────────────────────────────────────────┘
```

### 目录结构与实测代码规模

| 目录 | 职责内容 | 实测规模（`v1.6.7`） |
|---|---|---|
| `extension/src/` | VS Code 扩展宿主：命令注册、SecretStorage 服务商管理、WorkspaceGateway、Sidecar 进程管理、一键桌面 `.zip` 打包器 | `99` 个 TS 文件（`59,845` 行） |
| `extension/webview/src/` | React 工作台：两入口一对话、学习抽屉、唯一输入框、思考与工具时间线、Shiki/KaTeX/Mermaid、8 语言文案 | `247` 个 TS/TSX/CSS 文件（`128,728` 行） |
| `extension/tests/` | Node 测试套件（`node:test`）：宿主、Webview 治理、i18n、浏览器自动更新与 `.zip` 采集、安全边界 | `212` 个测试文件 · **`1,883` 项测试** |
| `server/app/` | FastAPI Sidecar：Pi Harness 与 8 工具循环、IdentityService（`SOUL.md`）、5 类个人记忆、FSRS、7 语言验证器、OS 内核沙盒 | `260` 个 Python 文件（`178,627` 行） |
| `server/tests/` | 后端 `pytest` 套件：API 路由、Pi Harness、身份记忆、教学法、4 协议探测、验证器、权限沙盒 | `148` 个测试文件（`156` `.py`）· **`3,077` 项测试** |
| `shared/src/` | 跨宿主/前端/测试复用的 TypeScript 协议契约与 48 服务商模板目录 | `52` 个 TS 文件（`23,248` 行） |
| `remote-extension/src/` | Remote-SSH 伴侣扩展（`extensionKind: ["workspace"]`） | `2` 个 TS 文件（`1,450` 行） |
| `browser-extension/` | Chromium MV3 采集弹窗、安全自重载更新器、离线队列、右键菜单、一键 Cookie 同步与侧边栏客户端 | `8` 个源码文件（`7,900+` 行） |
| `extension/bundled/` | 瘦身版冻结 PyInstaller sidecar 运行时与内置 `trainer-workspace-companion.vsix` | 打包 VSIX 约 `86 MB`（`darwin-arm64`） |

### 规范快照契约（`WorkbenchSnapshot`）

所有核心状态路由均返回统一的 **`WorkbenchSnapshot`**（`server/app/core/models.py` 共 `39` 个顶层字段，涵盖真实 `latest_token_usage`、身份成熟度与学习状态），通过 `snapshot_revision` 在 `extension/src/`、`shared/src/` 与 React Store 之间增量同步。

---

## 安全模型

- **API 密钥仅存系统钥匙串 / VS Code `SecretStorage`** —— 绝不落入代码仓、`<LibraryRoot>`、快照或日志（`npm run verify:credentials` 全仓扫描 `6,089` 个文件零明文凭证）
- **VS Code Workspace Trust Fail-Closed 守卫** —— 未受信任窗口默认阻断代码巡检与远端验证
- **非对称双空间权限与 Fail-Closed OS 内核沙盒**（`server/app/workspace/authority.py`、`server/app/llm/tool_primitives.py`）：`<ProjectRoot>` 默认绝对只读（Remote-SSH 工作区无条件锁死结构性写入）；`<LibraryRoot>` 中的 `library_exec` 仅在 OS 内核沙盒（macOS `sandbox-exec` / Linux `bwrap`）下运行，无沙盒时直接拒绝，阻断系统守护进程助手（`open`/`launchctl`/`security` 等）、保护回收站只读、按进程组（`os.killpg`）彻底终止并限制流式输出上限
- **仅本机用户可读的运行时凭据（`0o600`）**：导入的登录态 Cookie（`~/.trainer/runtime/browser-cookies.json`）与单次短期自动配对种子（`bootstrap-pair.json` / 桌面 `.zip`）均以 `0o600` 权限落盘，绝不污染项目代码仓
- **统一 `<LibraryRoot>` + 可恢复回收站**：删除资料先移入可恢复回收站（`trash/` / `.trash/`），绝不向用户代码仓写入任何 Trainer 隐藏文件或缓存
- **纯 JSON 技能分享**：`$` 技能执行严格 Schema/长度校验，零动态代码执行
- **遥测默认关闭且严格按需开启**：开启后仅上报粗粒度本地事件计数，绝不上报源码、文件路径或对话内容

---

## 质量门禁

> 以下每一项均为 `main` 分支（`v1.6.7`）当前实测通过的真实数据：

| 门禁项 | 覆盖范围与实测结果 | 执行命令 |
|---|---|---|
| **后端测试（`pytest`）** | **148 个测试文件（`156` `.py`）· 3,077 项测试**（`0` 失败） | `npm run test:server` |
| **扩展与共享测试（`node:test`）** | **212 个测试文件 · 1,883 项测试**（`1,883` 通过，`0` 失败） | `npm run test:extension` |
| **Playwright 与真实浏览器 E2E** | **14 个用例文件 · 135 项 E2E** + **29/29** 真实 Chromium 扩展校验 + **361/361** UI 几何断言 | `npm run test:e2e && npm run test:browser-capture-e2e` |
| **静态分析与严格类型** | `ruff check`（`0` 错误）· `pyright`（覆盖 `server/app` **与** `server/tests` 共 `0` 错误，零 `type: ignore`）· CSS / 过期产物 / 源码规模棘轮 / `tsc`（`0` 错误） | `npm run check && npm run verify:server-pyright` |
| **i18n 完整性门禁** | **181** 处 `appUiCopy`（235 词条）+ **196** 处 `settingsText`（229 词条）+ **306** 处 `hostCommandCopy`（350 词条 + 24 张本地化表）+ **675** 个多语言宿主块，覆盖 **8 种语言**（`0` 缺漏 / `0` 串语 / `0` 裸字面量） | `npm run verify:i18n` |
| **文案术语与明文凭证守卫** | **369** 个源码文件（`0` 禁用内部术语）· **6,089** 个仓库文件（`0` 明文凭证泄漏） | `npm run verify:copy-vocabulary && npm run verify:credentials` |
| **浏览器扩展产物一致性** | 源码与打包产物双向校验（`5` 脚本语法解析、`9` 清单资产、`8` 语言 `_locales`、staged 一致性与 `contentHash` 通过） | `npm run verify:browser-extension:artifacts` |
| **CI 发布目标平台** | **3 大原生桌面目标**：`darwin-arm64`、`linux-x64`、`win32-x64` | `.github/workflows/release.yml` |

*（注：人工教学体验签收项 `T-0028` 作为人工把关项记录于 [`docs/TRIAL-1.5.0-RC.md`](docs/TRIAL-1.5.0-RC.md) 与 `.trainer-convergence/acceptance-matrix.json`。）*

---

## i18n · 八种语言

全部界面文案、设置项、宿主命令、浏览器采集扩展（弹窗、右键菜单、通知、侧边栏、`_locales/`）以及 README 文档均同步提供 **8 种语言**：

`zh-CN`（简体中文）· `en-US`（English）· `es-ES`（Español）· `fr-FR`（Français）· `de-DE`（Deutsch）· `ja-JP`（日本語）· `ko-KR`（한국어）· `pt-BR`（Português）

由 `npm run verify:i18n` 自动守卫缺失语种、跨语言泄漏与宿主裸字符串。

---

## 致谢

- **运行时与 HTTP**：[FastAPI](https://github.com/fastapi/fastapi) · [Uvicorn](https://github.com/encode/uvicorn) · [Pydantic](https://github.com/pydantic/pydantic) · [httpx](https://github.com/encode/httpx) · [openai-python](https://github.com/openai/openai-python)
- **记忆、间隔复习与资料抽取**：[py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) · [qdrant-client](https://github.com/qdrant/qdrant-client) · [PyMuPDF](https://github.com/pymupdf/PyMuPDF) · [Trafilatura](https://github.com/adbar/trafilatura) · [MarkItDown](https://github.com/microsoft/markitdown)
- **前端与渲染**：[React](https://github.com/facebook/react) · [Vite](https://github.com/vitejs/vite) · [Zustand](https://github.com/pmndrs/zustand) · [Zod](https://github.com/colinhacks/zod) · [react-markdown](https://github.com/remarkjs/react-markdown) · [KaTeX](https://github.com/KaTeX/KaTeX) · [Shiki](https://github.com/shikijs/shiki) · [Mermaid](https://github.com/mermaid-js/mermaid) · [@tanstack/react-table](https://github.com/TanStack/table) · [PDF.js](https://mozilla.github.io/pdf.js/) · [mammoth](https://github.com/mwilliamson/mammoth.js) · [docx-preview](https://github.com/VolodymyrBaydalka/docx-preview)
- **测试与打包**：[pytest](https://github.com/pytest-dev/pytest) · [Hypothesis](https://github.com/HypothesisWorks/hypothesis) · [ruff](https://github.com/astral-sh/ruff) · [pyright](https://github.com/microsoft/pyright) · [TypeScript](https://github.com/microsoft/TypeScript) · [Playwright](https://github.com/microsoft/playwright) · [PyInstaller](https://github.com/pyinstaller/pyinstaller)
- **教学法灵感**：教学理念深受 AI 技术教育者 **[RethinkFun](https://rethink.fun)**（先直觉后公式、状态流推演）启发 · [py-fsrs](https://github.com/open-spaced-repetition/py-fsrs) / [fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)
- **视觉资产**：基于 **[GPT Image](https://github.com/AI-yyf/trainer/tree/main/assets)** 生成（`assets/MASCOT.md` · `assets/BANNER_PROMPT.md` · `assets/FEATURE_PROMPTS.md`）

---

## 开源协议

[MIT](LICENSE)

---

## 引用 Trainer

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

**// 训练你的 AI · 与 AI 共同成长**

`v1.6.7` · 以咖啡、FSRS、RethinkFun 状态流教学法、5,095 项自动化测试，以及一位绝不越权改写你代码的教练构建。

</div>
