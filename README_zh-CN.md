<div align="center">

<img src="assets/banner.png" alt="Trainer — 住在 VS Code 与浏览器里的长期 AI 学习教练" width="100%" />

# Trainer

### 告别只会“盲目 Vibe Coding”。在 VS Code 与浏览器里，练出真正带得走的工程能力。

*一个住在编辑器与浏览器里的长期 AI 学习教练：读懂你的真实项目却绝不擅改一行代码，把抽象概念变成亲手敲下的可验证练习，并用科学复习曲线让知识真正留下来。*

<p>
  <a href="https://github.com/AI-yyf/trainer/releases"><img src="https://img.shields.io/badge/source-v1.6.7-1f6feb?style=flat-square" alt="版本 v1.6.7" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea043?style=flat-square" alt="MIT 开源协议" /></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555?style=flat-square" alt="macOS · Windows · Linux" />
  <img src="https://img.shields.io/badge/languages-8%20种原生语言-8957e5?style=flat-square" alt="支持 8 种原生语言" />
</p>

<p>
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README_es-ES.md">Español</a> ·
  <a href="README_fr-FR.md">Français</a> ·
  <a href="README_de-DE.md">Deutsch</a> ·
  <a href="README_ja-JP.md">日本語</a> ·
  <a href="README_ko-KR.md">한국어</a> ·
  <a href="README_pt-BR.md">Português</a>
</p>

<p>
  <a href="#60-秒快速上手"><strong>下载与快速上手</strong></a> ·
  <a href="#看看-trainer-如何陪你学">产品实景演示</a> ·
  <a href="#3-读论文看文档刷-github浏览器里随时学">浏览器扩展与侧边栏</a> ·
  <a href="#和其他工具有什么不同">为什么选 Trainer</a> ·
  <a href="#隐私与安全承诺">隐私与安全</a>
</p>

</div>

---

## 为什么“让 AI 直接写完”反而让你越来越虚？

今天的 AI 编程工具能帮你一秒写完代码，却也在悄悄掏空你的基本功。提完需求、点下 Accept、跑通功能——可两天后合上对话框，遇到报错你依然无从下手，更别说独立重写一遍。

**Trainer 想做的正好相反：不是替你干活，而是让你变强。**

它安静地住在你的 VS Code 侧栏与浏览器侧边栏里，像一位真正懂工程的长期导师：结合你的真实代码库把原理彻底讲透，把盲区拆成能在项目里亲手完成的练习，用真实测试与编译器检验你写的代码，并在你快要遗忘前把关键概念自然带回眼前。

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-youwrite.png" alt="每一行代码都由你亲手写下" width="100%" />
      <p><strong>代码你来写，教练绝不越界</strong><br />Trainer 读取你的真实项目来结合上下文教学，但<strong>绝不擅自修改你的代码仓库</strong>。真正的手感，只能从你自己的键盘里长出来。</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-verify.png" alt="用真实代码与测试核验掌握" width="100%" />
      <p><strong>用真实测试验收，不搞“点一下就算会了”</strong><br />没有虚假的“标记完成”按钮。支持 7 种主流编程语言的真实测试与编译核验，严格区分“看提示写出来”和“独立掌握”。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/feat-memory.png" alt="长期记忆与科学遗忘曲线复习" width="100%" />
      <p><strong>真正记得你学过什么、卡在哪里</strong><br />从「理解 · 实现 · 调试 · 迁移」四个维度追踪你的真实成长，基于 FSRS 遗忘曲线在合适时机安排复习，从不打断你的心流。</p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/feat-library.png" alt="一个完全属于你的干净本地资料库" width="100%" />
      <p><strong>一个干净的本地知识库，项目仓库零污染</strong><br />讲稿笔记、网页摘录、论文 PDF 统一收纳在 <code>~/TrainerLibrary</code> 中，不往你的 Git 仓库里塞任何隐藏文件或缓存。</p>
    </td>
  </tr>
</table>

---

## 看看 Trainer 如何陪你学

### 1. 先把原理彻底讲透，再直接进入动手实战

问一个算法推导、一篇论文公式，或是项目里一段看不懂的核心代码。Trainer 会从直觉出发，把公式渲染、可运行代码与查阅思路清清楚楚摆在你面前——正常学习时绝不故作神秘地藏着答案，只有你主动开启闭卷自测时才会收起提示。

听懂之后想马上练手？直接在对话里展开**内联练习卡**，回到编辑器亲手补全代码，再点一下**「验证当前文件」**。无论是 **Python、TypeScript、JavaScript、Go、Rust、C、C++** 代码实现，还是数学推导与论文精读，Trainer 都会给出有理有据的反馈。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/coach-teach.png" alt="深度讲解：公式渲染、代码高亮与自动沉淀笔记" width="370" />
      <br /><sub><strong>把概念讲透</strong> — 从直觉到公式（KaTeX）与高亮代码，思考与查阅步骤透明可见，讲稿自动存入资料库。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/training.png" alt="对话内联练习卡与一键验证当前文件" width="370" />
      <br /><sub><strong>内联动手练习</strong> — 明确完成标准、分级提示，写完代码一键跑真实测试核验。</sub>
    </td>
  </tr>
</table>
</div>

---

### 2. 看得见的成长路线图，加上随时可查的个人资料库

点开**学习抽屉**，当前阶段目标、到期复习提醒，以及**四维能力掌握进度**（理解 · 实现 · 调试 · 迁移）一目了然，你永远知道自己已经真正拿下了什么、下一步该攻克什么。

Trainer 为你整理好的 Markdown 学习讲稿、你拖进来的论文 PDF、浏览器里一键收藏的技术文章，以及关联的项目文件，全部统一收录在**资料库**中——支持毫秒级检索、围绕资料继续追问，误删也能随时从回收站找回。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/plan.png" alt="学习抽屉：分阶段目标、到期练习与四维掌握进度" width="370" />
      <br /><sub><strong>学习抽屉</strong> — 阶段路线图、FSRS 到期复习与「理解 / 实现 / 调试 / 迁移」四维成长追踪。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/resources.png" alt="统一资料库与围绕资料追问" width="370" />
      <br /><sub><strong>个人资料库</strong> — 笔记、论文与项目文件统一归档，支持搜索、回收站恢复与上下文追问。</sub>
    </td>
  </tr>
</table>
</div>

---

### 3. 读论文、看文档、刷 GitHub：浏览器里随时学

学习不只发生在编辑器里。装上 Trainer 的**浏览器扩展与侧边栏**，支持 **Chrome、Edge、Arc、Brave、Opera、Vivaldi**：

- **浏览器原生侧边栏对话**：逛 arXiv、读官方文档或看开源仓库时，直接唤出侧边栏围绕当前页面向 Trainer 提问，与你的 VS Code 项目无缝同步。
- **一键收藏网页与 PDF（零 Cookie 访问）**：看到好文章、核心段落或论文 PDF，点一下直接收进个人资料库；仅在你主动点击收录或侧边栏提问时读取当前可见正文，不读取也不同步任何网站 Cookie。
- **装一次，永久自动更新**：在设置里一键准备固定目录 `~/.trainer/browser-capture` 并加载一次，之后每次升级 VS Code 里的 Trainer，浏览器扩展都会自动同步并热更新，告别反复重装。

<div align="center">
<table>
  <tr>
    <td align="center" width="54%">
      <img src="assets/screenshots/zh-CN/settings-browser.png" alt="设置页浏览器扩展向导：一键准备自动更新目录" width="370" />
      <br /><sub><strong>装一次永久自动更新</strong> — 设置页一键准备固定目录，后续升级自动同步生效。</sub>
    </td>
    <td align="center" width="46%" valign="middle">
      <img src="assets/screenshots/zh-CN/browser-capture.png" alt="浏览器扩展弹窗：打开侧边栏与一键加入资料库" width="280" />
      <br /><sub><strong>浏览器快捷弹窗</strong> — 一键唤出侧边栏、收录网页或 PDF 到个人资料库。</sub>
    </td>
  </tr>
</table>
</div>

---

### 4. 自由接入你喜欢的模型，用 `$` 技能定制专属教法

不绑死单一订阅，几秒钟就能接入你手头已有的模型或本地大模型：

- **内置 47 家主流模型服务商**：OpenAI、Anthropic、Gemini、DeepSeek、Kimi、MiniMax、通义千问 Qwen、OpenRouter、Ollama、LM Studio、Azure AI Foundry、AWS Bedrock，以及任意自定义 OpenAI 兼容接口。
- **网络与体验一步到位**：支持一键直连绕过系统代理、多端点测速、思考强度按档位调节，以及实时上下文用量环形指示器。
- **`$` 快捷技能面板**：在输入框敲一个 `$`，即可一键触发「解释原理」「讲透主题」「审阅当前文件」「生成教学配图」「刷新计划」等内置技能，也可以自己编写和分享专属教学技能。
- **窄侧栏、浏览器侧栏与 Remote-SSH 全适配**：采用无“框中框”的轻量单层界面与贴边全高学习抽屉，哪怕在 340px 极窄侧栏与浏览器侧边栏下依然清爽通透，并完整支持 **VS Code Remote-SSH** 远程开发工作区。

<div align="center">
<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/settings-connected.png" alt="连接设置页：模型已就绪状态与一键切换模型" width="370" />
      <br /><sub><strong>自由接入任意模型</strong> — 直观的连通性状态、随时切换模型，密钥安全锁在系统钥匙串中。</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshots/zh-CN/skill-deck.png" alt="输入框 $ 技能面板" width="370" />
      <br /><sub><strong><code>$</code> 技能面板</strong> — 敲入 <code>$</code> 快速调用内置或自定义教学技能，让教练按你的节奏讲。</sub>
    </td>
  </tr>
</table>
</div>

---

## 60 秒快速上手

### 第一步：在 VS Code 中安装 Trainer

1. 前往 **[GitHub Releases](https://github.com/AI-yyf/trainer/releases)** 下载对应系统的完整安装包 `.vsix`（支持 `macOS Apple Silicon`、`Windows x64`、`Linux x64`）。
   *全部运行环境已开箱内置，无需自己配置 Python 或 Node。*
2. 打开 VS Code（或 Cursor / Windsurf），进入 **扩展**（`Cmd/Ctrl + Shift + X`）→ 点击右上角 **`⋯`** → **从 VSIX 安装…**，选中刚刚下载的文件即可。

### 第二步：接入你的 AI 模型

1. 点击左侧活动栏的 **Trainer** 图标，打开 **设置 → 连接**。
2. 从 **47 家内置服务商**中选择一个（或直接填入兼容接口地址与 API Key）。
3. 点击**测试连接**，变绿后即可回到对话页，结合当前项目开始学习。

### 第三步：（可选）安装浏览器扩展与侧边栏

1. 打开 **Trainer 设置 → 浏览器扩展与侧边栏**，点击**「准备自动更新目录（推荐：装一次永久自动更新）」**。
2. 打开浏览器扩展页 `chrome://extensions`（或 `edge://extensions`），开启右上角**「开发者模式」**，点击**「加载已解压的扩展程序」**，选择 `~/.trainer/browser-capture`。
3. 完成！扩展会自动免密配对；以后每次升级 Trainer，浏览器扩展都会自动更新，再也不用手动重新拖包。*（如果你想快速体验，旁边也保留了一键生成桌面 `.zip` 拖入安装的选项。）*

---

## 和其他工具有什么不同

| 你真正需要的能力 | AI 编程代理 | 通用 AI 对话 | 传统闪卡软件 | **Trainer** |
|---|:---:|:---:|:---:|:---:|
| 让你亲手写代码，真正长本事 | — | 全靠自律 | — | **支持 · 对你的仓库始终只读** |
| 结合真实代码库与文档上下文 | 支持 | 手动复制粘贴 | — | **支持 · 自动读取实时上下文** |
| 用真实测试与编译器核验掌握 | 替你跑完 | — | 自己点“记住了” | **支持 · 7 语言真实核验 + 评分标准** |
| 记住薄弱点并科学安排复习 | — | — | 手动制卡 | **支持 · 自动 FSRS 遗忘曲线 + 四维图谱** |
| 编辑器与浏览器两边无缝联动 | 仅编辑器 | 仅网页 | 独立应用 | **支持 · 浏览器侧边栏 + 一键采集** |
| 保持你的 Git 项目仓库 100% 干净 | 会改仓库 | 无 | 无 | **支持 · 项目里零隐藏文件** |

---

## 隐私与安全承诺

- **绝不擅动你的项目代码**：Trainer 读取你的代码和诊断信息用于教学，并在隔离临时目录中完成核验——在 macOS（`sandbox-exec`）、Linux（`bwrap`）以及随 Windows VSIX 打包的 `trainer-win-sandbox.exe`（`ephemeral-sid-v2` AppContainer + Job Object）上启用操作系统内核只读限制；当 Windows 缺少该组件或版本过旧时，诚实退化为临时副本隔离并标注 `sandbox_backend: "none"`，绝不伪造内核隔离。
- **密钥系统钥匙串保护、零 Cookie 读取**：所有 API Key 均通过 VS Code 原生 `SecretStorage` 保存在系统钥匙串/DPAPI 中，绝不明文落盘或写入项目/日志；Trainer 不读取、不保存也不同步任何浏览器网站 Cookie。
- **学习沙箱与扩展边界受系统级隔离保护**：在 macOS（`sandbox-exec`）、Linux（`bwrap`）与已打包 `ephemeral-sid-v2` AppContainer 辅助程序的 Windows 上，学习资料库中的命令全程处于操作系统内核沙箱保护之下（每次运行独立临时 SID、退出时撤销 NTFS ACL、预建 `--deny` 受保护目录）；在缺少内核沙箱的环境中仅允许裸 `echo`，其余命令直接 fail-closed 拒绝执行；网页抓取强制 SSRF / DNS-Rebinding / Fake-IP 防护，Chromium MV3 扩展严格校验同源 `sender.id` 与深链协议白名单。

| 平台 | `library_exec` 内核沙箱 | `project_verify` 内核只读隔离 | 缺失时 Fail-Closed 行为 |
|---|:---:|:---:|---|
| macOS | `sandbox-exec`（Seatbelt） | `sandbox-exec`（Seatbelt 只读） | 不可用时 fail-closed |
| Linux | `bwrap`（空 rootfs 最小挂载） | `bwrap`（空 rootfs 只读挂载） | `bwrap`/userns 受限时 fail-closed |
| Windows | `trainer-win-sandbox.exe`（`ephemeral-sid-v2` AppContainer） | `trainer-win-sandbox.exe`（`ephemeral-sid-v2` 只读 + Job Object） | 缺失或非 v2 时仅裸 `echo` / `sandbox_backend: "none"` |
- **默认零遥测**：遥测默认彻底关闭，仅在你主动开启时记录极简计数，绝不上传任何源码、路径或对话内容。
- **数据完全归你所有**：所有笔记、记忆和资料都以标准本地文件存放在 `~/TrainerLibrary` 中，随时可备份、可查看、零平台锁定。

---

## 覆盖你常用的全部环境

- **8 种原生界面语言**：简体中文 · English · Español · Français · Deutsch · 日本語 · 한국어 · Português
- **支持编辑器**：VS Code、Cursor、Windsurf，以及 **Remote-SSH** 远程开发
- **支持浏览器**：Chrome、Edge、Arc、Brave、Opera、Vivaldi
- **支持系统**：macOS、Windows、Linux

---

<details>
<summary><strong>开发者专区 — 架构概览、源码构建与质量门禁</strong></summary>

<br />

### 系统架构概览

Trainer 以完全本地化、开箱即用的架构交付：
- **VS Code 扩展宿主（`extension/src/`）** — 生命周期管理、系统钥匙串凭据、工作区信任门禁、Remote-SSH 桥接与浏览器扩展自动同步。
- **React 统一界面（`extension/webview/src/`）** — 同一套前端同时驱动 VS Code 侧栏与浏览器侧边栏，内置 KaTeX、Shiki、Mermaid、PDF/DOCX 预览与 8 种完整本地化。
- **本地 FastAPI 后端（`server/app/`）** — 极简 Pi 风格教练运行时、8 个边界清晰的工具、FSRS 间隔复习引擎、SQLite FTS5 全文检索、系统级内核沙箱与 7 语言只读代码核验器。
- **Chromium MV3 浏览器扩展（`browser-extension/`）** — 侧边栏托管、一键网页/PDF 采集、离线队列与带防抖保护的升级自动重载（零 Cookie 访问）。
- **Remote-SSH 远端伴侣（`remote-extension/`）** — 轻量远端工作区插件，负责 SSH 环境下的只读查阅与代码核验。

更多工程架构与设计约束详见 [`AGENTS.md`](AGENTS.md)。

### 从源码构建与验证

```bash
git clone https://github.com/AI-yyf/trainer.git
cd trainer

# 安装 Node 依赖（根目录 + 扩展 + Webview）
npm install
npm --prefix extension install
npm --prefix extension/webview install

# 配置 Python 后端虚拟环境（Python 3.12+，使用 uv 安装锁定依赖与测试工具）
uv sync --project server --frozen --extra dev --python 3.12

# 构建并运行完整验证套件
npm run build
npm run verify
```

### 质量门禁实测摘要（`v1.6.7`）

- **后端测试（`pytest`）**：3,087 条自动化测试通过（仅 1 条 Linux 专属 `bwrap` 沙箱用例在 macOS 上跳过） · `ruff` 与 `pyright` 零报错
- **扩展与共享层（`node:test`）**：1,889 条自动化测试全部通过 · TypeScript、源码行数棘轮与用词规范门禁零报错
- **端到端与视觉无障碍（`Playwright`）**：135 条 Webview 端到端用例 + 29 项真实 Chromium 扩展验证 + 361 项 UI 几何断言 + 96/96 页面无障碍检查全部通过
- **多语言与安全扫描**：8 语言完整性门禁零缺漏/零串语 + 全仓库凭据扫描零泄露

</details>

---

## 致谢

- **教学法灵感**：状态流直觉先行教学法深受 **[RethinkFun](https://rethink.fun)** 启发，科学复习引擎基于 **[py-fsrs](https://github.com/open-spaced-repetition/py-fsrs)** / **[fsrs4anki](https://github.com/open-spaced-repetition/fsrs4anki)**。
- **开源生态基石**：FastAPI、React、Vite、Zustand、Zod、KaTeX、Shiki、Mermaid、SQLite FTS5、PDF.js、PyMuPDF、Trafilatura、MarkItDown、Playwright、PyInstaller。
- **视觉插画**：项目专属视觉素材见 [`assets/`](assets)。

## 开源协议与引用

本项目基于 **[MIT 协议](LICENSE)** 开源。

```bibtex
@software{trainer2026,
  title  = {Trainer: An AI Learning Coach in VS Code and Your Browser},
  author = {AI-yyf and contributors},
  year   = {2026},
  url    = {https://github.com/AI-yyf/trainer},
  note   = {v1.6.7}
}
```

<div align="center">

**Train Your AI · Grow With Your AI**

</div>
