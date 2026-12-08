# Trainer 规格说明书

版本：v1.4
最后更新：2026-12-02
项目路径：本仓库根目录（`trainer/`）
状态：与 v1.6.4 Wave 4 RC 及产品契约 v3（`.trainer-convergence/product-contract.md`）同步；教练工具面收敛为 8 个正交原语、单一 `_execute_turn_events` + Pi 风格 Harness、跨项目 `IdentityService`（`SOUL.md` SSOT）+ `PersonalMemoryService`、6 档思考强度与实时思考块、多步工具时间线、4 协议真实 `ProviderUsage`、会话重命名/删除、严格压缩诚实性、单调帮助度记录及多学科 fail-closed 确定性校验钩子；跨周真实学习总验收（契约 §10、`.trainer-convergence/acceptance-matrix.json`）仍待人工签核

> 产品真相以 `.trainer-convergence/product-contract.md`（v3）、`.trainer-convergence/acceptance-matrix.json` 与 [`docs/STRATEGY.md`](docs/STRATEGY.md) 为准；本文描述规格与实现细节，与契约冲突时以契约为准并在同一提交中修正本文。所有数据、资料与记忆统一保存在用户选定的资料库根目录 `<LibraryRoot>` 下。

## 1. 产品定位

Trainer = **通用技术教练（编程起点） / General Technology Coach, coding-first**

定位说明：编程是第一学科与默认入口，产品架构（SubjectProfile 数据化注册表 + Verifier Pack）保证其他技术学科乃至文学可零代码接入；但对外表述统一为"技术教练（编程起点）"，不再自称"编程教练"。

核心价值链：

```text
理解用户 → 理解当前水平 → 理解真实项目和环境
→ 判断用户真正卡在哪里 → 采用合适方式教学（含状态流拆解与完整示例）
→ 让用户尝试与追问 → 验证真实结果 → 形成诚实区分辅助度的 Evidence
→ 更新 Learner Model → 决定下一步教学 / 训练 / 复习
```

核心原则：**教学不设限、证据守诚实、`<ProjectRoot>` 严禁代改**——除闭卷自测（`closed_book`）外，教练可按需给出完整代码、推导与讲义，但绝不静默修改用户工程代码，并将参考讲解与独立通过诚实区分。

## 2. 信息架构

### 一级日常导航（永久固定）

```text
对话 (Chat)     资料 (Resources)
```

学习不是一级导航，而是**对话当前所处的状态**：

- **学习条**：对话顶部一行，只显示当前目标 · 当前步骤 · 待复习数，点击打开学习抽屉
- **学习抽屉**：Header 学习图标打开，单一滚动，三张同构卡片——当前目标 / 到期练习 / 掌握进度；抽屉是只读参考面，整张抽屉只保留目标卡一个 accent 动作

### 情境入口

- **练习卡**：练习以一张克制、可折叠的「当前动作/验证卡」出现在对话流中；不渲染第二作答输入框，作答、提示请求、验证、反思与下一张全部通过底部唯一 `CoachComposer` 提交
- **进度卡**：练习完成后在消息流中出现，只显示本次变化
- **History**（历史）：Header 抽屉，ChatGPT 式时间线，支持行内重命名（`PATCH /session/{id}`）与轻量二次确认删除（`DELETE /session/{id}`）
- **Settings**（设置）：Header 齿轮，Utility Surface

> Route ≠ Primary Navigation
> 内部 route（coach/plan/resources/training/progress/settings）继续存在
> 一级导航始终只有对话、资料两个目的地。plan/training/progress 是兼容 alias，统一重定向到"对话 + 学习抽屉对应段"；命令 ID、深链与恢复入口全部保留。
> `extension/webview/src/lib/viewLabels.ts` 与 `composerDock.ts` 负责六个内部 route 的标签与两目的地宿主落位。

## 3. 五层技术架构

```text
1. Webview Product Layer
   React 18 / Zustand / 8 语言 i18n / CSS design tokens
   components: coach/ (含实时折叠 Thinking 块、多步 Tool Timeline、行内记忆胶囊)
               composer/ (单输入框、真实 ProviderUsage Context Ring、6 档思考强度菜单)
               learning/ plan/ resources/ training/ settings/
               common/ firstlook/ icons/ preview/

2. VS Code Extension Host
   commands/ (含 trainer.session.rename / delete、trainer.provider.setThinking)
   core/ (workspace/sidecar/SSE reasoning_delta + latestTokenUsage + memoryUpdates 桥接)
   provider/ (SecretStorage) / testing/ (VS Code Testing API)
   workspace/ (gateway: local + remote)

3. Shared Governance Layer
   shared/src/ (protocol/models/commands/snapshotMapper/providerThinking (6 档思考强度)
   + settingsCapabilityGovernance + trainingExecutionGovernance + assistanceLevel
   + workspaceAuthority + remoteProtocol (v2 ProcessSpec) + skillCatalog 等)

4. Python Trainer Runtime (FastAPI)
   api/ (routers + routes/ 领域路由，含 PATCH/DELETE /session/{id} 与 browser_chat 对等路由)
   core/ (identity.py IdentityService [SOUL.md SSOT + 0o444 投影] + event_ledger.py EventLedgerService + models.py)
   llm/ (单一统一 _execute_turn_events 代理循环 agent_loop.py + Pi 风格 harness.py
         [ProviderUsage / 严格诚实 structured_compaction_summary / 65%-35% 截断 / steering]
         + 8 正交原语 tool_primitives.py + provider/ [6 档 thinking.py + 4 协议流式 reasoning_delta])
   memory/ (personal_memory.py PersonalMemoryService [SQLite FTS5 + EventLedger + 非阻塞提取]
            + review_scheduler.py + transfer_skills.py + turn_memory.py)
   pedagogy/ (service + turn_decision + coach_orientation + context_pressure + evidence_controls + quality)
   training/ (attempt_store [单调 assistance_level 合并] + assistance + card_generator + card_router
              + fsrs_scheduler + handoff + skill_projection + plan_revision + outcomes)
   evaluator/ (service + verifiers [fail-closed combine_verdict]
               + hooks [FormulaStructureHook / CitationReferenceHook / WordCount / BannedPhrases / Paragraph / QuoteBalance])
   planner/ resources/ sandbox/ skills/ workspace/ (authority)
   db/ (repository + sqlite)

5. Remote Companion (workspace-kind extension)
   read / search / hash / diagnostics / environment / verify (ProcessSpec v2)
```

## 4. 视图详细规格

### 4.1 对话视图 (Chat)

**定位**：超级入口，教练核心交互，日常默认视图

**核心**：
- Composer (Ask Trainer / context chips / + 附件 / 真实 4 协议 `ProviderUsage` Context Ring / 模型菜单 6 档思考强度快选 / Send)
- 消息流（用户 + AI，实时可折叠 Thinking 块 + 多步 Tool Timeline + cards + actions + artifacts + 静默行内记忆更新胶囊）
- 学习条（当前目标 · 当前步骤 · 待复习数）
- 练习卡与进度卡（学习内容以卡片形式出现在消息流中）
- Coach streaming（含增量 `reasoning_delta`、正文开始自动折叠思考块、streaming cancellation 与批中 steering）
- History drawer（Header 入口，支持行内重命名与安全删除）
- 学习抽屉入口（Header 学习图标）

**交互**：页面主角永远是消息流，禁止变成完整工作台

Skill Projection 的能力状态与可信证据继续存在，通过学习抽屉的掌握进度卡查看；Coach 首屏不展示独立能力条。

### 4.2 学习抽屉 (Learning Drawer)

**定位**：回答"我现在学什么？下一步做什么？学会了吗？"——但它不是一个"去哪里"

**核心**（单一滚动，三张同构卡片，只读；整张抽屉只有一个 accent 动作）：
- 当前目标：计划名、当前阶段/步骤；抽屉里只展示，调整从唯一输入框发起
- 到期练习：到期数、当前卡标题；开始/继续练习由卡片动作或对话指令触发
- 掌握进度：一条统一的 4 段正式能力条 + 理解/实现/调试/迁移 2 列正式行（档位名、验证次数、最近变化）

**形态**：抽屉是**模态浮层**（浮在对话与输入框之上，输入框保留在下面、草稿与焦点不丢；顶部识别行 / 导航行 / 工具按钮仍可点）。内部是三张同构卡片（标题 + 右侧指标 + 内容 + 至多一个动作），不是 tab；计划里的阶段与证据是**平铺行**，没有「更多」这类总折叠，也没有模板画廊。

**能力条 = 一条统一 4 段条**：四段与四个维度一一对应，段值由服务端投影状态映射（`not_verified`/`needs_review` → 0，`assisted` → 1，`independent` → 2，`repeat_verified` → 3），**不是百分比**，也不是每维度一条热力格。条下是正式状态行（`未验证 / 需辅助 / 独立完成 / 稳定掌握 / 待巩固` 与验证次数）。填充色走中性 accent 色阶（`color-mix` 叠 `--accent`），不引入品牌色。

**交互**：抽屉是阅读面，不放调整入口——所有调整从输入框发起（关掉抽屉，在唯一的输入框里说你要做什么）。受治理的动作（下一步、解除阻塞、开始复习、采纳证据）仍是卡片上的按钮。

**去重**：每张卡只说一件事、只说一次。目标卡说出计划与下一步；练习卡若与下一步是同一张卡，就不再复述标题（`isSameLearningFact`）；掌握进度卡不再重复总数。整张抽屉只保留一个 accent 动作（目标卡的），其余为次级动作。

**交互**：由 Header 学习图标打开；不再有 tab，不再复制 Progress 页的 plan

### 4.3 资料视图 (Resources)

**定位**：统一知识库 + 受控沙箱

**核心**：搜索与检索、文件上传、网页浏览与下载、知识原子抽取

**交互**：首屏优先搜索和知识条目，禁止越权写用户工程代码

### 4.4 训练卡片 (Training Card) — 消息流内联

**定位**：单卡片沉浸流，FSRS 调度，出现在对话消息流中

**子模式**：闪记卡 / 实战卡 / 复盘卡 / 场景卡

**核心**：单卡片状态机 + 训练结果回流 + 项目 handoff + 远程验证

**交互**：默认一次只显示一张当前卡片，禁止变成多模块平铺大网站

### 4.5 掌握进度 (Progress) — 学习抽屉的证据下钻

**定位**：能力状态 + 可解释的证据明细，位于学习抽屉第三张卡

**核心**：一条统一的 4 段正式能力条（无百分比，段值与服务端投影状态 1:1）+ 理解/实现/调试/迁移 2 列正式行（`未验证 / 需辅助 / 独立完成 / 稳定掌握 / 待巩固` 与验证次数）+ 迁移 nudge + 空态引导

### 4.6 设置视图 (Settings) — Utility Surface

**定位**：系统控制面，Header 齿轮进入

**四个索引入口**（原生 VSIX 窗口验收，2026-10-08）：

- 连接：模型服务、密钥、连接测试与 6 档模型思考强度（`auto / off / low / medium / high / xhigh` + 可选自定义 Token 预算）
- 教练：教学偏好、`SOUL.md` 身份与个人记忆管理、Skills
- 工作区：项目、数据与远程支持
- 偏好：语言、主题与高级配置

原有 connection / workspace / teaching / skills / preferences / advanced 配置能力仍保留，由这四个入口进入详情和 disclosure；它们不再是六个并列展示入口。

**Remote Support**（§四十一）：安装状态机（8 态）+ 八语言 +
Remote-SSH E2E nightly + 远程验证面板（流式 + 停止 + 诚实中断态）

## 5. 核心能力矩阵

| 能力 | 状态 | 说明 |
|------|------|------|
| Provider | ✅ | 5 协议入口（4 线协议）+ 6 档思考强度 + 4 协议真实 `ProviderUsage` + Capability Truth + SecretStorage |
| Agent Loop & Harness | ✅ | 单一 `_execute_turn_events` + Pi Harness + 8 正交原语 + byte-0 KV-Cache 前缀 + 严格压缩诚实性（`### Done` / `### Failed / Skipped` / `### Cognitive State / Misconceptions`） |
| Identity & Personal Memory | ✅ | 跨项目 `IdentityService`（`<LibraryRoot>/Identity/SOUL.md` SSOT + `0o444` 只读投影）+ `PersonalMemoryService`（SQLite FTS5 + `EventLedger` + 非阻塞提取 + 行内记忆胶囊） |
| Workspace Authority & Sandbox | ✅ | `<ProjectRoot>` 严格只读 + 六级权限梯度 + `library_exec` OS 内核沙箱（`sandbox-exec` / `bwrap`, fail-closed）+ checkpoint + `EventLedger` |
| Library | ✅ | 规范化 Markdown 唯一检索产物（PDF 额外保留 `originals/` 阅读副本），导出为 md |
| Search | ✅ | SQLite FTS5 + metadata filters |
| Training | ✅ | FSRS + 单卡片状态机 + 尝试持久化 + 单调 `assistance_level` 合并 |
| Session History | ✅ | 持久化时间线 + 行内重命名（`PATCH /session/{id}`）+ 删除（`DELETE /session/{id}`）+ 浏览器 Side Panel 对等 |
| Remote v2 | ✅ | ProcessSpec + streaming + cancel + timeout |
| Rendering | ✅ | Markdown/Code/Diff/Table/Citation + 实时可折叠 Thinking 块 + 多步 Tool Timeline |
| Evidence & Verifiers | ✅ | `AttemptStore`（单调帮助度）+ hash 绑定 + fail-closed `combine_verdict` + 多学科确定性钩子（含 `FormulaStructureHook` / `CitationReferenceHook`） |
| Skill Projection | ✅ | 4 维度确定性投影 + AST parity |
| Teaching Engine | ✅ | L0-L5 + RethinkFun 状态流 + 过度教学抑制 |
| i18n | ✅ | 8 语言（Progress/Remote/Settings/SpeedTest/Integrity 全覆盖） |

## 6. Evidence 与 Skill Projection

### Evidence 核心原则
- 说会了 ≠ 验证过
- 一次通过 ≠ 长期掌握
- AI 帮用户做出来 ≠ 用户独立会做（`AttemptStore.start_attempt` 复用进行中的尝试时严格单调合并 `assistance_level`，`hint`/`guided`/`demonstrated` 绝不静默回退为 `independent`）
- 文件改变 → hash 变化 → 旧 Evidence 失效
- **多学科 fail-closed 校验门禁**：`combine_verdict()` 只要检测到任一确定性钩子处于 `SKIPPED` 或 `PENDING`（且未显式 `human_adopted=True`），即保持 `PENDING` 绝不放行；除代码验证外，`hooks.py` 内置数学公式结构检查（`FormulaStructureHook`）、论文/精读引用检查（`CitationReferenceHook`）及字数窗口、禁用词、段落结构与引号平衡检查

### Skill Projection（确定性，非 LLM）
```
Evidence → Deterministic Projection → Skill State
```
- 4 维度：comprehension / implementation / debugging / transfer
- 5 状态：not_verified / assisted / independent / repeat_verified / needs_review
- transfer 需两个不同上下文（scenario/environment/constraints）
- evidence 删除或失效 → 重新计算
- drilldown：每维度可展开证据明细（时间 · 协助 · 场景）

## 7. Teaching Engine

### L0-L5 深度阶梯
L0 Direct Answer / L1 Explain+Example / L2 Explain+Check
L3 Guided Practice / L4 Independent Practice / L5 Transfer

### 过度教学抑制
"直接告诉我/别问我/我赶时间" → 强制 L0，不绑架进 Training
之后可轻量："如果你愿意，我可以把这一点变成一个短练习"

## 8. Remote 架构

### Local Brain + Remote Hands
```
Local: identity / memory / provider / learning state / trainer data
Remote: read / search / hash / diagnostics / environment / verification
```
API Key 永远留在本地 SecretStorage。

### Remote Protocol v2
```json
{ "executable": "...", "args": ["..."], "cwd": "...",
  "env": {...}, "timeout_ms": 60000 }
```
shell=false 恒定。禁止回退 shell 字符串。

### 诚实性
Interrupted / timeout / connection_lost → outcome unknown → 不写 Evidence
只有 completed + exit_code → 可写 passed/failed

### Nightly Remote-SSH E2E
localhost sshd：exec / byte-exact read / search / sha256 hash
/ verification pass/fail / interrupted outcome-unknown / reconnect

## 9. i18n

8 语言：zh-CN / en-US / es-ES / fr-FR / de-DE / ja-JP / ko-KR / pt-BR

关键 surface 全覆盖：
- Progress（4 维度 + 5 状态 + 证据 + nudge + 空态）
- Remote Support（8 安装状态）
- SpeedTest（8 标签）
- Language Integrity（22 事实标签）
- Settings 单行三元（115 处）+ capability/protocol/cadence/action

退化：zh-CN → en-US → 技术术语英文

## 10. Workspace Authority

六级权限：inspect < annotate < reorganize < generate < apply < destructive

Coach 默认工作在 inspect / annotate。destructive 需用户明确授权 + trash + checkpoint + ledger。

## 11. 资料库规范 Markdown 与 PDF 副本

资料库以 **canonical Markdown** 为唯一索引、解析与笔记产物，不再有"预览 Tier"——非 PDF 格式导入即转为规范 Markdown，仅 PDF 在 `originals/` 下额外保留受控 `.pdf` 阅读副本。

| 环节 | 规则 |
|------|------|
| 对齐 | 资料行 icon/标题同中心线（≤1px）；菜单标签共用一条左边线；行内代码是 inline 且不撑高行框；CJK 行高 ≥1.4；消息元信息（角色 + 时间戳）共一条基线；RTL 用逻辑属性镜像，不另写覆盖 |
| 捕获入口 | 资料库只有一个「添加到资料库」入口：先选来源（网页链接 / PDF 文件 / 扫码 PDF / GitHub / Gitee / GitLab），再选目标知识库（资料库文件夹），最后加入；仓库支持三个平台（`parse_source_repo`），扫码用平台自带 `BarcodeDetector`，不引入额外依赖 |
| 导入 | DOCX / PPTX / HTML / PDF / 纯文本 → `build_canonical_document` → 统一标题、摘要、标签 |
| 规范化 | `normalize_canonical_body`：唯一 H1、无重复标题行、无三连空行、无行尾空白、行尾统一 |
| 落盘 | 非 PDF 仅落盘 canonical Markdown（旧 `originals/` 在校验规范 Markdown 可读后删除）；PDF 同步保留 `originals/<resource_id>/<name>.pdf` 阅读副本 |
| 打开 | 只开 canonical Markdown；没有"打开原件"动作；导出也是 md（`text/markdown`） |
| 旧库迁移 | 先 dry-run 预览（数量 + 备份清单），再一次确认才执行；服务端先写备份清单再删原件；转换失败的资源被标记，原件保留 |

实现：`server/app/resources/canonical.py`（解析与规范化）、`server/app/resources/canonical_store.py`（落盘）、`shared/src/resourceOpen.ts`（只开 md）、`trainer.resource.markdownOnlyMigration`（迁移桥）。

## 12. 设计原则

### Composer 是核心交互
Composer 常驻于 Chat / Resources 两个目的地；对话所有权唯一，归属教练线程——所有目的地发出的消息进入同一线程，surface 只决定草稿与上下文锚的隔离。练习作答、提示请求与反思同样从底部唯一 composer 提交；练习卡不渲染第二输入框（与 §4.2 及契约 §4 一致）。
context chips / Ask Trainer... / + / Send
支持 current file / selection / resource / image，统一从 + 展开。

### Icon 规范
- 不全 16px 同权重；靠 optical weight 区分层级
- 默认 neutral / active accent / semantic state color
- 不做永久彩色导航

### 信息复杂度原则
底层复杂（AttemptStore / SkillProjection / RemoteProtocol v2），前台简单（"你已经连续两次独立完成这一类问题"）。

### Card 密度控制
依靠 spacing / typography / divider / hierarchy。只有真正独立内容才 card。

## 13. 安全底线

1. API Key 只存 VS Code SecretStorage
2. write_file / apply_patch / edit_file 不向 Coach Agent 注册；`<ProjectRoot>` 绝对只读
3. `library_exec` 强制运行于 OS 内核沙箱（macOS `sandbox-exec` / Linux `bwrap`，无内核沙箱时 fail-closed），超时与取消终止整个进程组并限制流输出上限
4. `<LibraryRoot>/Identity/SOUL.md` 为唯一身份真相，`USER.md` / `MEMORY.md` / `TEACHING.md` 以只读 `0o444` 投影写出
5. destructive 需用户明确授权 + trash + checkpoint + `EventLedger`
6. Provider Capability Truth：不信任声明，真实 probe
7. Sidecar 生命周期：sidebar reopen ≠ restart / switch view ≠ model reload
8. 遥测默认关闭、可选加入：导出仅含白名单事件的粗粒度本地计数聚合 —— 无内容、无路径、无身份；opt-out 导出为空（fail-closed），consent 变更入本地 `EventLedger` 审计，载荷由 CI schema 门禁守卫（`scripts/verify-telemetry-payload.mjs`）

## 14. CI / Release

| Workflow | 平台 | 覆盖 |
|----------|------|------|
| Cross-Platform Verify | ubuntu/macOS/windows ×3 Job | Server(pytest+SSH E2E+ruff+pyright) / UI(check+tests+200 矩阵×2+recovery) / Package(sidecar+companion+VSIX+smoke) |
| ci | ubuntu | ruff + tsc + build + extension + server tests |
| Nightly Remote-SSH E2E | ubuntu | SSH 传输 8 步 + integrity + extension + 200 矩阵 + server regression |

## 15. 禁止事项

1. 不做形而上的设计口号
2. 不做只有概念没有实现的壳
3. 不做假完成态
4. 不做碎片化设计
5. 不做 VS Code 侧栏伪装网页后台
6. 不做"看起来高级但实际上更难懂"的交互
7. 不做 Multi-agent / Autonomous Coding / Deployment Agent
8. 不做复杂分支树管理工作台或 Plugin Marketplace（保留单主线程 + 轻量支线分叉追问）
9. 不做假百分比 / 假分数

## 16. 参考

- `AGENTS.md` — 项目结构知识库
- `README.md` — 构建与验证命令
- `docs/pr6-extraction-plan.md` — routers.py 拆分测量
- `docs/remote-ssh-acceptance.md` — 141s 真实验收指南
