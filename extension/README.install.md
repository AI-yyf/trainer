# Trainer 安装说明（`v1.6.6`）

## 当前可直接安装形态

Trainer 扩展可打包为 `.vsix`，并在扩展内部自带三件套：
- 独立冻结的 Python `trainer-sidecar` 二进制（无需用户本机预装 Python 环境）；
- 完整的 Chromium MV3 浏览器扩展包（`browser-capture/`，可在设置中**一键生成到桌面 `trainer-browser-capture.zip` 并自动打开浏览器扩展页**）；
- Remote-SSH 远端伴侣扩展（`extension/bundled/remote/trainer-workspace-companion.vsix`）。

- 每个 `.vsix` 均绑定特定系统与架构；请安装与当前 VS Code Extension Host 匹配的版本，例如 `trainer-extension-1.6.6-darwin-arm64.vsix`、`trainer-extension-1.6.6-win32-x64.vsix` 或 `trainer-extension-1.6.6-linux-x64.vsix`。
- 安装版只会启动包内已验证的 sidecar 二进制；如果二进制缺失或架构不匹配，Trainer 会明确提示重新安装对应 VSIX，不会回退到未知的外部 Python。

## 打包

推荐直接在仓库根目录执行完整交付验证与打包：

```bash
npm run verify:delivery
```

如果只想单独重编本机冻结 sidecar 并打包 `.vsix`：

```bash
npm run bundle:sidecar:binary --prefix extension
npm run package:vsix --prefix extension
```

产物位于 `extension/` 目录，命名包含版本号与目标平台：

`extension/trainer-extension-1.6.6-<platform>-<arch>.vsix`

## 安装到 VS Code

1. 命令行一键安装（或更新）：
   ```bash
   code --install-extension extension/trainer-extension-1.6.6-<platform>-<arch>.vsix --force
   ```
   或在 VS Code 扩展视图点击 `···` → `Extensions: Install from VSIX...` 选择上述 `.vsix`。
2. 执行 `Developer: Reload Window` 重载窗口。
3. 如需在 **Remote-SSH** 远端编码工作区中使用：连接远端后执行命令面板 `Trainer: Install Remote Workspace Support` 安装内置 Remote Companion 扩展——**核心 AI 大脑、API Key 与 `<LibraryRoot>` 始终留在本机，远端只运行受权限门控的只读巡检与测试验证代理**。

## 一键安装浏览器扩展与网站登录态

在 VS Code 中打开 Trainer 后：

1. 打开 **设置 → 浏览器扩展与侧边栏**（或首次引导中的浏览器伴侣卡片），点击 **一键生成桌面 .zip 并打开扩展页**：
   - 自动将含加密单次自动配对种子的 `trainer-browser-capture.zip` 生成到桌面（`~/Desktop/trainer-browser-capture.zip`），并在访达/资源管理器中高亮选中；
   - 自动打开本机 Chromium 浏览器（Chrome / Edge / Arc / Brave / Opera / Vivaldi）的扩展管理页。
2. 确认浏览器右上角 **「开发者模式」** 已开启，直接把桌面高亮选中的 `trainer-browser-capture.zip` **拖入浏览器扩展页**即可完成安装并免配对码自动连接（设置卡片顶部状态灯自动变绿为「已自动连接」）。
3. **网站登录态同步（免导出 Cookie 文件）**：
   - **推荐方式一**：点击设置中的 **「打开网站直接登录（推荐）」**，输入网址（或留空回车）直接登录一次，Trainer 即自动复用该登录态；
   - **推荐方式二**：在你日常浏览器打开已登录的网站，点击工具栏 Trainer 图标，在弹窗主卡片直接点击 **「导入本站登录 Cookie」** 1 秒同步（所有凭据以 `0o600` 权限仅存 `~/.trainer/runtime/`，绝不写入项目仓）。

## 运行要求

- `.github/workflows/release.yml` 提供 **macOS Apple Silicon (`darwin-arm64`)**、**Windows x64 (`win32-x64`)** 与 **Linux x64 (`linux-x64`)** 的原生 CI 构建。
- 要使用 AI 对话，请在 `设置 → 连接` 中从 48 个内置服务商模板选择（或粘贴中转站连接 JSON）并保存 API Key（密钥仅写入操作系统钥匙串 / VS Code `SecretStorage`）。

## 发布前检查

- 运行 `npm run verify:delivery`（含 `verify`、`test:experience-matrix`、`package:vsix`）并确认 `extension/trainer-extension-1.6.6-<platform>-<arch>.vsix.build.json` 中 `sourceDirty: false`。
- 运行 `npm run test:server`、`npm run verify:server-pyright`、`npm run verify:i18n` 与 `npm run verify:credentials`，以当次实测结果为准。

## 安装后第一次使用

1. 打开侧边栏中的 `Trainer`（主导航固定为 **对话 / 资料** 两入口，右上角为 **学习抽屉 / 会话历史 / 设置**）。
2. 冷启动零拦截直达对话；进入 `设置 → 连接` 配置服务商、协议（`OpenAI Chat` / `OpenAI Responses` / `Anthropic Messages` / `Gemini` / `Azure OpenAI`）、模型与 API Key；若本机代理环境变量导致 `502` 或超时，切换 **忽略系统代理（直连）**，点击 **测试连接** / **端点测速** 即可。
3. 返回 **对话** 开始学习、原理深讲或真实代码验证。

## 出问题先看哪里

- 侧边栏能开但发送失败：检查 `设置 → 连接` 中的协议、模型与 API Key，必要时开启 **忽略系统代理（直连）**。
- Sidecar 启动异常：打开 VS Code `Output` 面板切到 `Trainer` 查看实时日志。
- 浏览器扩展提示未配对或连到旧版独立服务：在 VS Code 中点击一次 **「一键生成桌面 .zip 并打开扩展页」**，把新生成的桌面 `trainer-browser-capture.zip` 拖进浏览器覆盖安装即可（桌面包已隔离旧版独立服务配置并内置持久化单次握手）。

## 数据目录（统一 `<LibraryRoot>` 单根存储）

Trainer 贯彻 **单库单根 + 代码仓零写入**：

- **学习资料与 Markdown 讲稿**：存入用户选定的 `<LibraryRoot>/Trainer Library/`。
- **身份档案**：`<LibraryRoot>/Identity/SOUL.md` 单一真相源与 `0o444` 只读投影。
- **运行时状态、数据库与记忆索引**：统一存放在 `<LibraryRoot>/.trainer/runtime/`（含 `trainer.db`、Qdrant 索引与审计账本）。
- **API 密钥**：仅由操作系统钥匙串 / VS Code `SecretStorage` 管理，绝不写入项目仓或 `<LibraryRoot>`。
- **用户代码项目目录（`<ProjectRoot>`）**：始终绝对只读，零隐藏文件、零编译缓存污染。
