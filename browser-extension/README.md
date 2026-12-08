# Trainer Capture（浏览器拓展）

把**当前网页 / PDF / GitHub 仓库**一键加入 Trainer 资料库，把 **PDF / GitHub 仓库下载到资料库**，并把**划词**送进 Trainer 教练输入框的 Chromium MV3 拓展。

拓展只有一个归宿：**资料库**。它没有「待学队列」之类的概念——离线时进入的是「待投递队列」（等待网络恢复后原样投递给 sidecar），投递完成后即出队。下载是采集的**附加动作**（同一个来源既可以入资料库，也可以落到资料库里），不是替代路径。

## 设计边界

- **纯数据通道与显式 Cookie 同步**：默认不主动读取页面正文或后台偷窥 Cookie；页面采集只发送用户明确触发的内容（`url` / `kind` / `title` / 选中的文本）。仅当用户**主动点击**「更多选项」中的「导入本站登录 Cookie」时，拓展通过 `cookies` 权限读取当前标签页所在网站的 Cookie，并仅通过已配对的本机 `POST /browser/cookies/import` 写入受 `0o600` 权限保护的 `~/.trainer/runtime/browser-cookies.json`（永不写入项目工作区，接口永不回显明文 Cookie 值）。
- **服务端抓取**：正文、快照、权威去重全部由本地 Trainer sidecar 完成（网页 → 正文抽取；PDF → 下载后 PDF ingest；GitHub → repo URL + README/结构）。
- **面向本机的权限**：`host_permissions` 覆盖本机回环（`http://127.0.0.1/*`、`http://localhost/*`）与网页中继任务；`cookies` 权限仅在用户显式点击同步当前站登录 Cookie 时读取；content script 只在 http(s) 页面按 `document.contentType` 判断是否为 PDF，非 PDF 页面完全静默。

## 个人侧栏

个人侧栏使用独立的本机服务。聊天记录和资料保存在 `~/.trainer/browser/study/`，可以在关闭 VS Code 或切换项目后继续同一段对话。

从源码运行时，先执行 `npm run build`。macOS 上再执行 `npm run bundle:sidecar:binary --prefix extension` 和 `npm run browser:install-personal`，然后在 Chrome 或 Edge 中加载 `~/.trainer/browser-capture/`。服务会随当前用户登录启动。

其他平台可以将构建好的 `extension/browser-capture/` 复制到个人目录，运行 `npm run standalone -- --extension-dir <该目录>`，在浏览器里加载该目录。进程运行期间即可使用侧栏。

模型配置保存在 `~/.trainer/browser/provider.json`，字段为 `baseUrl`、`model`、`apiKey` 及可选的 `protocol`。需要直连网关时设置 `"ignoreSystemProxy": true`。在 macOS 或 Linux 上将此文件权限设为 `600`。服务重启后读取新配置。

在 macOS 上改动 `~/Library/LaunchAgents/local.trainer.browser.plist`（例如增删 `EnvironmentVariables`）之后，必须重新注册才会生效：`launchctl bootout gui/$(id -u)/local.trainer.browser`，再 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.trainer.browser.plist`。`launchctl kickstart -k` 只会重启 launchd 已经加载的那份定义，不会重新读取 plist。`npm run browser:install-personal` 已按此方式重新注册——但它会用代码里的定义整体重写这个 plist，手工改动会被覆盖，重装后需要重新加上。

安装失败时不会留下半成品：运行前的 plist 会被原样写回，旧定义在仍然可用时会重新注册回去。错误信息会说明服务当前是已注册、未注册，还是 launchd 仍在运行旧定义。这里的「半成品」只指 job 定义：`~/.trainer` 下的 sidecar 与侧栏文件在写 plist 之前就已被本次构建替换，失败时不会回滚，错误信息会如实说明这一点。安装器只在 launchd 接受新定义后才打印成功；它不会等待或检查 sidecar 进程是否真的启动。

## VS Code 项目模式（推荐：固定目录装一次永久自动更新）

在 VS Code 中打开 Trainer → 进入 **设置 → 浏览器扩展与侧边栏**，点击 **「准备自动更新目录（推荐：装一次永久自动更新）」**：

1. Trainer 会将最新浏览器扩展与单次免密握手（`bootstrap-pair.json`）以及含 SHA-256 `contentHash` 的版本标记同步到固定目录 `~/.trainer/browser-capture/`，自动打开该目录并打开你的 Chromium 浏览器扩展页（`chrome://extensions` / `edge://extensions` 等）。
2. 开启浏览器右上角 **「开发者模式」**，点击 **「加载已解压的扩展程序」** 选中 `~/.trainer/browser-capture/` 即可完成安装并免密连接。
3. **后续全自动更新**：此后每次升级 VS Code 中的 Trainer，VS Code 启动 1.5s 后会自动静默将新版增量写入 `~/.trainer/browser-capture/`（最后原子写入 `manifest.json` 与 `trainer-browser-capture.json`）；Sidecar 在 `/browser/status` 上报 `staged_extension_version` 与 `staged_extension_hash`，扩展在未打包模式（`chrome.management.getSelf()`，零新增 MV3 权限）下自动执行 `chrome.runtime.reload()` 完成静默热更新（带 `chrome.storage.local` 防死循环守卫；侧边栏打开时自动暂缓不打断对话，同时在弹窗提供一键 **「立即热重载更新」** 按钮）。
4. 弹窗主卡片现已直接提供 **「导入本站登录 Cookie」** 按钮（无需展开右上角 `⋯`），在任意已登录网站点击即可 1 秒同步当前站点登录态到 Trainer（`~/.trainer/runtime/browser-cookies.json`，`0o600` 权限）。

### 备选：一键桌面 `.zip` 拖拽或开发者手动加载

1. 在设置页旁边点击 **「一键生成桌面 .zip 并打开扩展页」**，将桌面高亮选中的 `~/Desktop/trainer-browser-capture.zip` 直接拖入浏览器扩展页安装（注：拖 `.zip` 会被浏览器复制为静态快照，升级时需重新拖入）。
2. 开发者也可在 `chrome://extensions` 点「加载已解压的扩展程序」直接加载仓库的 `browser-extension/` 目录，或执行 `npm run package:browser-extension` 生成 `dist/trainer-capture-extension.zip`。

## 项目模式的连接

1. 打开拓展弹窗，或直接在网页上触发采集。拓展会在后台探测本机 sidecar：先试 `http://127.0.0.1:8765`，再扫描 VS Code 托管端口段 `34891-34911`（短超时）。
2. 探测成功后调用 `POST /browser/auto-pair`。服务端只接受回环请求与扩展 Origin，并把凭证绑定到**当前打开的 Trainer 工作区**（最近一次 host session）。
3. 凭证与端口写入 `chrome.storage.local`——之后打开弹窗或右键采集都无感直连。
4. 弹窗里没有配对码、端口或令牌输入。底部「撤销连接」会清空本地凭证、待投递队列与本地采集记录；撤销后后台不会立刻回连，但下一次主动采集或划词会重新自动连接。

Trainer 尚未启动时，采集入口**不会要求先配对**：内容直接进入本地待投递队列，Trainer 启动后自动送达。

## 采集

| 入口 | 行为 |
| --- | --- |
| 页面 / 链接右键「加入 Trainer 资料库」 | 采集页面或链接地址（自动识别 `.pdf` / GitHub 仓库地址） |
| PDF 页 / GitHub 仓库页右键「下载到资料库」 | 仅在 `documentUrlPatterns` 命中 PDF 或仓库页时出现 |
| PDF 链接 / 仓库链接右键「下载到资料库」 | 仅在 `targetUrlPatterns` 命中时出现，针对被右键的链接地址 |
| 选中文本右键「问 Trainer 教练」 | `POST /browser/coach-draft`，通知「已送入 Trainer 输入框」——**不自动发送**，预填由宿主侧完成 |
| PDF 页面角落浮出按钮「加入资料库」 | 仅当 `document.contentType === 'application/pdf'` 时出现 |
| 弹窗「将当前页面加入资料库」 | 采集当前标签页，并可先在下拉里**可选**绑定学习目标 |
| 弹窗「下载到资料库」 | 仅对 PDF / GitHub 仓库出现；目标由服务端给出（`/browser/status` → `download_target`，恒为资料库根 `Trainer Library/`），弹窗只读显示 |

右键菜单是**一层、四个平级条目**（`ensureMenus`）：`trainer-ask`（选中文本）、`trainer-save`（页面与链接）、`trainer-archive`（页面，限 PDF / 仓库页）、`trainer-archive-link`（链接，限 PDF / 仓库链接）。没有子菜单，也没有 `include_docs` 变体——一个仓库只有一个身份。

**绑定学习目标**：下拉选项来自 `GET /browser/status` 的 `focus_options`，可留空不绑；弹窗里的选择同时作为右键菜单采集的默认绑定（存 `chrome.storage.local`）。

**幂等**：每次捕获都带 `client_capture_id`，离线重投不会产生重复记录；服务端返回 `deduped=true` 时提示「已在资料库」并给出深链。

## 下载到资料库

下载是采集的附加选项，捕获进资料库仍是一切的基础动作：

- 请求体在捕获字段之上追加 `download: true` 与 `target_dir`（项目内相对路径，默认 `Trainer Library/`，服务端实时创建目录）。
- PDF（页面或链接）与 GitHub 仓库各有一个「下载…到资料库」入口；网页没有单一可下载文件，因此不提供该入口。
- 目标文件夹恒为**资料库根**：服务端在 `/browser/status` 的 `download_target` 里给出，弹窗与右键菜单都用它，弹窗只读显示、不接受输入（校验仍在 `shared.js` 的 `normalizeTargetDir`，不会把可逃逸路径发给 sidecar）。
- 完成通知显示服务端返回的 `saved_path`，并附「在 VS Code 打开」深链（点击通知即打开）。
- 离线时下载请求与普通采集一样入队（队列项保存 `download` / `targetDir`），恢复后按原字段自动投递，仍然幂等。

## 去重（客户端提示层 + 服务端权威层）

- 客户端先做 URL 规范化：去 `utm_*` / `fbclid` / `gclid` 等跟踪参数、去 `#hash`、去尾斜杠、排序查询参数（仅用于去重键），再比对本地历史与待投递队列。
- 同一个仓库只有一个身份：去重键不区分任何变体，重复采集会被折叠成一条。
- 服务端仍是权威去重方（快照内容、跨设备）；本地这层只避免重复提交与重复排队。
- 命中本地历史（状态为成功 / 已在资料库）时直接给出「已在资料库（本地记录）」与深链，不再发起请求；命中待投递队列时提示「已在待投递队列」。删掉资料库里的资源后如需重新采集，先执行「撤销连接」（会同时清空本地采集记录）再采集即可。

## 离线队列 + 自动投递

- sidecar 不可达（连接失败 / 超时 / 5xx）→ 捕获连同全部字段与 `client_capture_id` 进入 `chrome.storage.local` 队列。
- 划词草稿有独立队列：未连接、传输失败或宿主返回 429（草稿队列满）时保留选中文本，恢复后自动送入 Trainer 输入框。
- 队列项携带捕获时的工作区 `workspaceId`；投递时若与当前凭证工作区不一致，则保留该项并提示，不会跨项目投递。
- `chrome.alarms` 每 1 分钟探活；成功即按序 FIFO 投递：捕获优先，随后是划词草稿。成功出队，`deduped=true` 同样视为成功并标记为重复。
- 永久性失败（如 4xx：工作区只读、网络抓取被关闭、凭证失效）不会无限排队，直接记为失败并提示。
- 工具栏角标显示两类队列的总数；未连接且队列为空时显示 `!`。
- 弹窗不展示队列列表：采集与下载照常可用，待投递内容由后台自动送达；需要立即处理时打开 Trainer 资料库。

## Trainer 未运行时的行为

弹窗保持同一张卡片，不出现「未配对」或「连接中」状态页：

| 状态 | 判定 | 行为 |
| --- | --- | --- |
| 已连接 | 有凭证且 sidecar 有响应 | 采集 / 下载 / 划词正常提交 |
| Trainer 未运行 | 有凭证，但最近一次探活失败 | 采集 / 下载 / 划词照常可用，全部入队；恢复后自动投递 |
| 尚未连接 | 没有本地凭证 | 后台尝试自动连接；同时采集 / 下载 / 划词直接入队，下一次主动采集会强制重连 |

连通性快照（`ok` / `offline` / `unknown`）由后台在每次探活、采集与投递后写入 `chrome.storage.local`；它只影响 badge 与自动重连节奏，不阻塞弹窗的主操作。

## 没有 VS Code 时（独立伴学）

Sidecar 也可以脱离 VS Code 单独运行（`server/README.md` 的 “Running Without VS Code”），默认监听 `127.0.0.1:8765` ——正是拓展首先探测的端口。终端会打印一个 6 位配对码：在拓展弹窗里输入一次，之后无需配对码。此时侧边栏照常可用；练习类操作会提示「在 VS Code 中继续」，待你在 VS Code 中把同一文件夹作为工作区打开，两边用的是同一份数据（`<文件夹>/.trainer/runtime`），会话与资料库自然归并。

## 深链

捕获成功 / 已存在 / 队列投递完成的系统通知都提供「在 Trainer 中打开」：

```
vscode://local.trainer-extension/library/<resource_id>
```

点击通知即可打开；弹窗本身不再维护「最近采集」列表，保持单卡片极简。

## 弹窗结构

弹窗宽 268px，随系统切换浅色和深色。常用操作各占一行：

| 入口 | 用法 |
| --- | --- |
| 打开 Trainer | 打开浏览器侧边栏 |
| 加入资料库 | 收录当前页面。悬停可查看页面标题，已绑定的目标项目显示在下方 |
| 下载图标 | 在 PDF 和支持的仓库页面出现，悬停或使用读屏可查看目标文件夹 |
| 导入本站登录 Cookie | 位于弹窗主卡片，在已登录网站点击即可 1 秒同步当前站点登录态（`0o600` 存本机） |
| 右上角「⋯」 | 展开工具栏点击偏好、撤销配对和关闭按钮 |
| 配对与待投递队列 | 需要配对或有待投递记录时，相关操作直接出现在弹窗中 |

### 图标

`icons/icon16|32|48|128.png` 由手绘 SVG 源文件 `icons/trainer-capture.svg` 渲染（indigo 圆角方 + 金色几何 T 与教练标记点），`manifest.json` 的 `icons` / `action.default_icon` 指向这四个 PNG：

```bash
cd server && .venv/bin/python - <<'PY'
import pymupdf
src = "../browser-extension/icons/trainer-capture.svg"
for size in (16, 32, 48, 128):
    page = pymupdf.open(src)[0]
    zoom = size / max(page.rect.width, page.rect.height)
    page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=True).save(
        f"../browser-extension/icons/icon{size}.png"
    )
PY
```

UI 文案跟随浏览器 locale，提供 **8 套**：zh-CN、en-US、es-ES、fr-FR、de-DE、ja-JP、ko-KR、pt-BR。

语言解析链：`chrome.i18n.getUILanguage()` → `navigator.language` → `en` 回落；按语言前缀匹配（zh-TW → zh、en-GB → en、es-419 → es、pt-PT → pt 等），未识别一律回落英文。弹窗、右键菜单、系统通知与 PDF 浮出按钮的文案全部来自 `shared.js` 的同一张 copy map（`COPY`），无硬编码；缺失键由英文兜底。宿主侧（VS Code 信息条的安装引导与撤销提示）也按 VS Code UI locale 提供同样 8 种语言，并明确说明「打开扩展会自动连接，无需配对码」。

拓展自身的名称与描述（浏览器工具栏提示、扩展列表、商店条目）走 `_locales/<lang>/messages.json`（`manifest.json` 的 `__MSG_appName__` / `__MSG_appDescription__`，`default_locale: en`），目录同样覆盖 8 种语言前缀，且 `appName` 与 copy map 的 `appTitle` 逐语言一致（有测试守卫）。

## 代码结构

```
browser-extension/
├── manifest.json          # MV3：tabs/contextMenus/storage/alarms/notifications + 127.0.0.1 host_permissions
│                          #      name/description 经 __MSG_*__ 本地化，default_locale: en
├── _locales/<lang>/messages.json  # 8 语言的拓展名称与描述（en/zh/es/fr/de/ja/ko/pt）
├── shared.js              # 第 1 节：无 chrome 依赖的纯逻辑（URL 规范化、去重键、下载目标路径、捕获/草稿队列、自动配对 API、i18n 文案）
│                          # 第 2 节：薄 chrome 封装（storage / fetch / locale / 连通性快照）
├── content-selection.js    # 划词监听（不注入任何元素或样式），把选中文本送进草稿队列
├── pdf-float.js            # PDF 页面角落浮出按钮（manifest 里声明的 content script，非 PDF 页面立即返回）
├── background.js          # 四个平级右键菜单、自动配对、采集管线、双队列投递、告警、角标、通知
├── popup/                 # 268px 工具栏弹窗：无多余内嵌边框的极简操作面（侧边栏、采集与扩展选项）
├── sidepanel/             # 完整 Trainer 对话客户端：会话/流式/历史/学习条/练习卡/进度
└── icons/                 # 手绘 SVG 源 + 由 PyMuPDF 渲染的 16/32/48/128 PNG
```

**Side panel（完整对话）**：点击扩展的「Open Trainer」打开。它复用浏览器凭证连接本地 `/browser/chat/*`，提供会话历史、流式回复、学习条、当前练习卡与进度；不显示 provider key，也不接触 sidecar 的 per-instance token。Trainer 未运行时显示明确的连接态与重连入口。原先的短「问 Trainer」表单已移除；右键选中文本仍可通过 `POST /browser/coach-draft` 预填宿主 composer。

**侧栏完成练习**：练习卡里的作答不是一句闲聊，而是走完整训练链路——`/browser/chat/training/attempt/start` 起一次 attempt，`attempt/update` 记下学习者写的内容，`attempt/evidence` 把证据绑定到这段作答（浏览器端没有 runner 与 verifier，证据的信任级别由服务端判定为 `self_reported`，不会推进可执行能力），最后 `training/practice-return` 关闭这次练习。任一步失败时面板如实提示「这次练习没有被记录」，不出现进度收据、也不会把它说成已完成。记录成功后，对话流里出现一张进度收据，列出已有证据的能力维度，成长明细仍在学习浮层里。

纯逻辑可用 `node --test extension/tests/restoredBrowserCaptureShared.test.js` 直接测试（`shared.js` 不依赖 chrome，可在 Node 里 `require`）。同一套测试还静态守卫：8 语言 copy 键齐全性与前缀匹配、下载字段与目标路径校验、弹窗无配对 UI、`data-copy` 键完整性、图标 PNG 与 manifest 引用一致、打包白名单覆盖 manifest 引用的每个文件。
