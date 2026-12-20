# 桌面端 UI 自动化与 Windows Agent 部署指南（M8）

> 版本：v0.1 ｜ 日期：2026-12-20 ｜ 适用里程碑：M8 桌面端 UI 自动化与自愈
>
> 前置阅读：[0001-产品架构设计](../architecture/0001-产品架构设计.md) ｜ [0001-实施路线图](../roadmap/0001-实施路线图.md) ｜ [0006-Web UI 自动化与自愈](./0006-Web-UI自动化与自愈.md) ｜ [ADR 0004 桌面端 UI 自动化方案](../adr/0004-桌面端UI自动化方案.md)

本文档说明如何在 TestMind 中编写/生成并执行 Electron 与 Windows 原生桌面 UI 用例、桌面控件树快照与脱敏、分层自愈与护栏、Windows Agent 的安装/配置/权限/隔离与排障，以及示例应用与本地验证方式。

---

## 1. 总体架构

```
TestMind Server / Worker（Linux 或 Windows 均可）
   │
   ├─ platform=electron ──► packages/runner-ui-desktop
   │                           └─ Playwright _electron 启动示例/业务 Electron 应用
   │                              （复用 runner-ui-web 的语义定位器、aria 快照、自愈层与护栏）
   │
   └─ platform=windows ───► packages/runner-ui-desktop（HTTP 客户端 + 分层自愈）
                               └─ 本地/内网 HTTP 协议 ──► Windows Agent（.NET 8 + FlaUI 5 / UIA3）
                                                            └─ 启动/操作 Windows 原生应用（WinForms/WPF/Win32/WinUI）
```

- 队列：桌面 UI 运行使用独立 `ui-desktop` 队列与 Worker（`UI_DESKTOP_WORKER_CONCURRENCY`，默认 1；可用 `UI_DESKTOP_WORKER_DISABLED=true` 关闭）。
- Runner 可替换：Windows 原生只依赖 **HTTP Agent 协议**，后续如从 FlaUI 切换到 Appium + WinCore Driver，只需实现同协议的新 Agent。
- 协议兼容模拟器：`packages/runner-ui-desktop` 内置 `startDesktopAgentSimulator`（同协议、内存示例应用，支持 `normal / renamed / hierarchy_changed / ai / assert_changed` 变体），用于本地开发、CI 与无 Windows 主机时的端到端冒烟。
- 数据模型：桌面用例保存在 `test_cases`，`type='ui_desktop'`、`platform='electron' | 'windows'`、`method='UI'`，步骤在 `steps`；自愈事件/建议/指标与 Web 共用 `ui_heal_events`、`ui_heal_proposals`，无需新增数据库迁移。

---

## 2. 桌面用例模型

### 2.1 用例结构

```json
{
  "name": "Windows 原生 登录核心流程",
  "description": "验证示例桌面应用邮箱密码登录后显示待办主页",
  "path": "examples/sample-windows-app/bin/Release/net8.0-windows/SampleWindowsApp.exe",
  "scenario": "login",
  "platform": "windows",
  "variables": { "email": "demo@example.com", "password": "demo-password" },
  "steps": [
    {
      "action": "fill",
      "description": "填写邮箱",
      "target": { "strategy": "role", "role": "edit", "name": "邮箱" },
      "value": "{{email}}"
    },
    {
      "action": "fill",
      "description": "填写密码",
      "target": { "strategy": "role", "role": "edit", "name": "密码" },
      "value": "{{password}}"
    },
    {
      "action": "click",
      "description": "点击登录按钮",
      "target": { "strategy": "role", "role": "button", "name": "登录" }
    },
    {
      "action": "assertText",
      "description": "登录后显示待办页标题",
      "target": { "strategy": "role", "role": "text", "name": "待办事项" },
      "expected": "待办事项"
    }
  ]
}
```

### 2.2 支持的动作

| 动作 | 说明 | 平台 |
|---|---|---|
| `click` / `hover` / `check` / `uncheck` / `waitFor` | 控件交互与等待 | Electron / Windows |
| `fill` / `select` / `press` | 输入 / 下拉选择 / 按键（`press` 默认 Enter） | Electron / Windows |
| `assertVisible` / `assertHidden` / `assertEnabled` | 可见性 / 存在性 / 可用性断言 | Electron / Windows |
| `assertText` / `assertValue` | 文本 / 输入值断言（`match: exact \| contains`，默认 `exact`） | Electron / Windows |
| `switchWindow` | 切换当前窗口，`value` 为窗口标题关键字（`*` 表示主窗口） | Electron / Windows |
| `assertWindow` | 断言当前窗口标题（`match` 默认 `contains`） | Electron / Windows |
| `goto` / `assertUrl` | 仅 Web 用例支持；桌面用例校验时会被拒绝 | Web |

`value` / `expected` 支持 `{{variable}}` 模板，变量来源优先级：环境变量 < 项目密钥（解密后） < 用例变量。

### 2.3 定位器

- **Electron（`platform=electron`）**：复用 Web 语义定位器 `role`（role + name）、`label`、`placeholder`、`testid`、`text`、`altText`、`title`；不默认存 CSS。
- **Windows 原生（`platform=windows`）**：UIA 控件树语义定位器：
  - `{"strategy":"role","role":"button","name":"登录"}`：`role` 为小写 UIA 控件类型（`button`、`edit`、`text`、`hyperlink`、`checkbox`、`combobox`、`listitem`、`tabitem`、`menuitem` 等）+ 可访问名称；
  - `{"strategy":"name","value":"登录"}`：按可访问名称；
  - `{"strategy":"automationId","value":"loginButton"}`：按 AutomationId（控件 `Name` 属性，最稳定）；
  - `{"strategy":"text","value":"待办事项"}`：名称包含匹配。
  - 禁止 CSS/XPath；AI 生成的桌面用例会经过同样的非语义定位器过滤与校验。

### 2.4 应用入口与运行变量

应用入口解析优先级：**环境变量/用例变量 `APP_PATH` > 用例 `path`**（便于 fixture 用例在不同机器复用）。

| 变量 | 说明 |
|---|---|
| `APP_PATH` | Electron 主进程入口（如 `examples/sample-electron-app/main.cjs`）或 Windows 应用可执行文件路径（在 Agent 主机上） |
| `APP_ARGS` | 追加启动参数（空格分隔） |
| `APP_DIR` | 工作目录 |
| `APP_VARIANT` | 映射为应用环境变量 `TESTMIND_VARIANT`（示例应用用于切换 `normal/renamed/hierarchy_changed/ai/assert_changed` 变体） |
| `APP_ENV_JSON` | 额外传给应用的 JSON 环境变量对象，如 `{"FOO":"bar"}` |
| `ELECTRON_PATH` | 可选，显式指定 Electron 可执行文件（不设置时从应用目录的 `node_modules/electron` 解析） |
| `AGENT_URL` | Windows 原生用例使用的 Agent 地址（默认取服务端 `WINDOWS_AGENT_URL`，默认 `http://127.0.0.1:8765`） |
| `AGENT_TOKEN` | Windows Agent 访问令牌（也支持项目密钥 `WINDOWS_AGENT_TOKEN` 或服务端 `WINDOWS_AGENT_TOKEN`） |

> 安全提示：`APP_PATH` / `APP_ARGS` 等变量由环境/用例配置；不要将密钥写入 `APP_ARGS`，敏感值请使用项目密钥，并仅通过 `APP_ENV_JSON` 按需传递。

---

## 3. Electron Runner（Playwright Electron）

- 实现：`packages/runner-ui-desktop/src/electron-runner.ts`，使用 Playwright `_electron` 启动应用。
- 版本锁定：`playwright@^1.66.1` + 示例应用 `electron@^45.4.1`；`runner-ui-desktop.test.ts` 与 `scripts/m8-smoke.mjs` 包含真实 Electron 回归测试（启动、多窗口、Trace/录屏/截图、改名/层级变化自愈、AI L3、护栏）。升级 Playwright/Electron 前请先跑这两套回归。
- 能力：
  - 多窗口：`switchWindow` 按窗口标题匹配并切换，`assertWindow` 断言窗口标题；
  - 产物：`trace.zip`（Playwright Trace）、`video.webm`（`UI_RECORD_VIDEO=true`）、`final.png`、失败快照（`failure.aria.txt` / `failure.dom.html` / `failure.png`）与每步自愈证据（`failure-step-N.*` / `heal-step-N.*`）；
  - 清理：无论成功/失败/取消，finally 中停止 Trace、关闭 Electron 应用并回收子进程；
  - 自愈：完全复用 `runner-ui-web` 的语义定位器、aria 快照解析、三层自愈与护栏；AI 自愈使用桌面专用 Prompt（`desktopUiHeal`），并传入脱敏后的快照。
- 安装 Electron（仅执行 Electron 用例的 Worker 主机需要）：

```bash
cd examples/sample-electron-app
npm install        # 安装 electron 二进制（本目录不是 pnpm workspace，需单独安装）
# 或设置 ELECTRON_PATH 指向已有 Electron 可执行文件
```

- 无显示环境的 Linux Worker 运行 Electron 需要 Xvfb 与 GTK/NSS 等桌面依赖（`xvfb-run -a node apps/server/dist/main.js`）；生产建议将 Electron 用例放在带桌面会话的 Windows/专用主机执行。

---

## 4. Windows 原生 Runner 与 Windows Agent

### 4.1 Windows Agent（.NET 8 + FlaUI 5 / UIA3）

源码位置：`agents/windows-ui-agent/`（`TestMind.WindowsAgent.csproj`、`Program.cs`、`DesktopSession.cs`、`AgentModels.cs`）。

**构建与发布**（需要 .NET 8 SDK）：

```powershell
# 框架依赖发布（目标主机需安装 .NET 8 Desktop Runtime）
cd agents/windows-ui-agent
dotnet publish -c Release -r win-x64 --self-contained false -o publish

# 或自包含单文件发布（目标主机无需安装 .NET）
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o publish
```

**启动**（必须在**交互式桌面会话**中运行，UIA 无法在 Session 0 / 无桌面会话中操作窗口）：

```powershell
# 默认监听 http://127.0.0.1:8765
$env:WINDOWS_AGENT_TOKEN = "请替换为高强度随机令牌"
$env:WINDOWS_AGENT_ALLOWED_DIRS = "C:\TestApps;C:\Program Files\MyApp"
.\publish\TestMind.WindowsAgent.exe

# 可选参数 / 环境变量
# --urls http://127.0.0.1:8765   （或 WINDOWS_AGENT_URLS）
# --token <token>                （或 WINDOWS_AGENT_TOKEN）
# --allowed-dirs "C:\TestApps"   （或 WINDOWS_AGENT_ALLOWED_DIRS，; 或 , 分隔）
```

**作为 Windows 服务/开机自启动**：由于 UIA 需要交互式桌面，不能直接用默认 Session 0 的 Windows Service；推荐：
- 使用专用 Windows 账号登录并配置「任务计划程序」在用户登录时启动 Agent；或
- 使用 NSSM 等工具以该专用账号运行并允许与桌面交互（需实测目标系统策略）；
- 专用测试主机可配置自动登录 + 启动脚本，并在测试期间禁用锁屏/休眠。

### 4.2 Agent 本地 HTTP 协议

所有接口默认仅监听 `127.0.0.1:8765`；配置 `WINDOWS_AGENT_TOKEN` 后除 `/health` 外的所有请求必须携带请求头 `x-agent-token`（常量时间比较）。请求/响应为 JSON（camelCase）。

| 方法与路径 | 说明 |
|---|---|
| `GET /health` | 健康检查：`{ status, engine: "flaui-uia3", version, authRequired }` |
| `POST /sessions` | 启动应用并建立会话：`{ appPath, args?, workingDirectory?, env?, timeoutMs? }` → `{ sessionId, processId, windowTitle, windows }` |
| `GET /sessions/:id/snapshot` | 读取当前窗口控件树（控件类型/名称/AutomationId/值/启用/可见/焦点/勾选/边界/层级）+ 窗口列表 |
| `POST /sessions/:id/resolve` | 解析定位器：`{ locator, action }` → `{ count, unique, visible, enabled, actionable, error?, element? }` |
| `POST /sessions/:id/action` | 执行动作：`{ locator, action, value?, timeoutMs? }` → `{ ok, error?, actual?, verification }` |
| `POST /sessions/:id/assert` | 执行断言：`{ locator, action, expected?, match?, timeoutMs? }` → `{ ok, resolved, stage, actual?, error?, verification }` |
| `GET /sessions/:id/screenshot` | 当前窗口截图（PNG） |
| `GET /sessions/:id/window` | 当前窗口标题与窗口列表 |
| `POST /sessions/:id/window` | 切换窗口：`{ title, timeoutMs? }`（标题包含匹配，`*` 主窗口） |
| `DELETE /sessions/:id` | 结束会话并终止应用进程树（`Process.Kill(entireProcessTree: true)`） |

Agent 能力：UIA3 控件树遍历、按 role/name/automationId/text 定位、Invoke/Toggle/SelectionItem/Value 模式与鼠标/键盘回退、输入、按键、勾选、等待、文本/值/可见/可用断言、截图、多窗口切换、进程清理。密码控件不会返回值（`isPassword` 标记，值在快照序列化阶段脱敏）。

### 4.3 Server / Worker 配置

在 `deploy/.env`（或服务端环境变量）中配置：

```bash
# --- 桌面 UI Runner（Electron + Windows Agent） ---
UI_DESKTOP_WORKER_CONCURRENCY=1
# UI_DESKTOP_WORKER_DISABLED=false
# Windows 原生 Agent 默认地址与访问令牌（与 Agent 端 WINDOWS_AGENT_TOKEN 一致）
WINDOWS_AGENT_URL=http://127.0.0.1:8765
WINDOWS_AGENT_TOKEN=
# 可选：显式指定 Electron 可执行文件（否则从示例应用 node_modules/electron 解析）
# ELECTRON_PATH=
```

若 Worker 与 Windows Agent 不在同一台主机：
- 推荐通过 SSH 隧道 / VPN / 内网反向代理（HTTPS + 认证）访问 Agent；
- Agent 默认只绑定 `127.0.0.1`，如需绑定内网地址请同时配置强令牌、Windows 防火墙仅放行 Worker 主机 IP，并优先使用 TLS 终止代理；
- 在项目环境变量/密钥中配置 `AGENT_URL` / `WINDOWS_AGENT_TOKEN`（或在服务端统一配置 `WINDOWS_AGENT_URL` / `WINDOWS_AGENT_TOKEN`）。

### 4.4 权限、隔离与安全建议

- **隔离环境**：Windows 原生桌面用例在专用 Windows 主机或虚拟机执行；建议使用专用本地账号、干净系统镜像与快照，不存放个人/生产敏感数据；按需禁用网络或仅放行被测系统。
- **最小权限**：Agent 以普通专用用户运行即可；若被测应用需要管理员权限，请仅在隔离主机上为该账号提权，并注意 UIA 权限级别需匹配（低权限 Agent 无法操作高权限窗口）。
- **路径限制**：配置 `WINDOWS_AGENT_ALLOWED_DIRS`，仅允许启动指定目录下的应用，防止 Agent 被滥用启动任意程序。
- **令牌**：必须设置 `WINDOWS_AGENT_TOKEN`（高强度随机值），不要提交到仓库或日志；项目密钥中保存的令牌会加密存储。
- **快照脱敏**：桌面控件树序列化前会：
  - 丢弃密码控件（`isPassword`）的值，仅保留 `[password]` 标记；
  - 屏蔽 `password/passwd/pwd/secret/token/apiKey/authorization/cookie` 等键值模式与 `Bearer` 令牌；
  - 默认屏蔽邮箱地址（`***@***`）；
  - 截断超长快照（默认 30,000 字符 / 1500 节点）。
  AI 自愈只接收脱敏后的快照；证据文件（`.tree.txt` / `.tree.json` / `.png`）同样基于脱敏后的控件树。
- **清理**：每个会话结束（成功、失败或取消）都会终止应用进程树；Agent 停止时会清理全部会话。

---

## 5. 桌面控件树快照格式

`packages/runner-ui-desktop/src/snapshot.ts` 将 Agent 返回的控件树序列化为缩进文本（aria 风格），用于 Layer-2 重提取、AI 提示词与证据留痕：

```
- window "TestMind 示例桌面应用" [focused]
  - pane [focused]
    - text "登录" automationId="loginTitle"
    - text "电子邮箱" automationId="emailLabel"
    - edit "电子邮箱" automationId="emailInput" value="***@***"
    - text "登录密码" automationId="passwordLabel"
    - edit "登录密码" automationId="passwordInput" [password]
    - button "登录系统" automationId="loginButton"
```

- 每行：`- <控件类型> "<名称>" automationId="..." value="..." [disabled|offscreen|focused|checked|selected|password]`；
- 缩进 2 空格表示层级；解析后保留 `depth`，Layer-2 匹配不受层级变化影响；
- 失败证据同时保存 `.tree.txt`（序列化文本）与 `.tree.json`（脱敏后的结构化节点）。

---

## 6. 分层自愈与护栏（桌面端与 Web 一致）

| 层级 | 策略 | 说明 |
|---|---|---|
| Layer 1 | 规则 / 候选回退 | 主定位器失败 → 用例显式 `fallbacks`。桌面端**不会**从 `role+name` 自动派生裸 `name`（避免命中同名标题等非交互控件） |
| Layer 2 | 控件树结构化重提取 | Electron 用 aria 快照；Windows 用序列化 UIA 控件树。按步骤意图与控件名称/AutomationId 做字符 bigram 相似度匹配（阈值 0.45），并结合动作兼容控件类型与偏好类型加权；层级扁平化，改名 + 层级调整可同时自愈 |
| Layer 3 | AI 语义候选 + 真实验证 | 仅当配置真实模型时启用；桌面专用 Prompt（`desktopUiHeal`）；候选必须通过 Agent 真实解析/动作验证（唯一、可见、可操作、动作成功），置信度默认 ≥ 0.5，拒绝 CSS/XPath |
| 护栏 | 只修定位器 | 断言不一致、AI 返回 `requiresAssertionChange` / `requiresStepChange` 时一律拦截为 `blocked` 并生成待确认建议，绝不静默修改断言或业务步骤 |

自愈建议、自动应用策略（`UI_HEAL_AUTO_APPLY`）、连续自愈 flaky/需维护标记、自愈成功率/误修复率指标与 Web 共用同一套后端与「UI 自动化」控制台。

---

## 7. 示例应用与演示用例

### 7.1 Electron 示例应用（`examples/sample-electron-app/`）

- 技术：Electron 45.4.1（`main.cjs` + `renderer.html` + `detail.html`），零额外依赖。
- 功能：登录（邮箱/密码）→ 待办新增/完成/删除 →「打开详情」打开第二窗口（标题 `待办详情`）。
- 变体（环境变量 `TESTMIND_VARIANT` 或 `APP_VARIANT`）：
  - `normal`：正常页面；
  - `renamed`：标签与按钮改名（`电子邮箱` / `登录密码` / `登录系统`）→ Layer-2 自愈；
  - `hierarchy_changed`：表单与按钮包裹到多层容器并改名 → Layer-2 扁平化控件树自愈；
  - `ai`：登录按钮替换为链接 `进入系统` → Layer-3 AI 语义自愈；
  - `assert_changed`：待办页标题变为 `待办事项列表` → 断言护栏拦截，需人工确认。
- 安装与运行：

```bash
cd examples/sample-electron-app
npm install
npm start
```

### 7.2 Windows 原生示例应用（`examples/sample-windows-app/`）

- 技术：.NET 8 WinForms（`Program.cs`，无设计器文件），构建产物 `bin/Release/net8.0-windows/SampleWindowsApp.exe`。
- 功能与变体同上（`TESTMIND_VARIANT` 环境变量或 `--variant=` 参数）；控件 `Name` 映射为 AutomationId（`emailInput`、`passwordInput`、`loginButton` 等），`AccessibleName` 提供 UIA 名称。
- 构建与运行：

```powershell
cd examples/sample-windows-app
dotnet build -c Release
.\bin\Release\net8.0-windows\SampleWindowsApp.exe
```

### 7.3 演示用例（fixture）

在「UI 自动化」控制台选择运行平台（Web / Electron 桌面 / Windows 原生）后点击「AI 生成 UI 用例」：
- 未配置模型或 AI 不合规时回退确定性 fixture，生成 3 条用例：登录核心流程、新增并完成待办（核心 CRUD）、多窗口切换（待办详情）；
- fixture 使用语义定位器，且包含 `switchWindow` / `assertWindow` 步骤；
- 配置真实模型时，使用桌面专用 Prompt（`desktopUiCases`）生成，仍会过滤 CSS/XPath 与 `goto`/`assertUrl` 等非桌面动作，并要求至少一个断言步骤。

---

## 8. 本地验证与排障

### 8.1 测试与冒烟

```bash
# 单元/集成测试：控件树序列化与脱敏、模拟器协议执行、改名/层级自愈、AI L3、护栏
pnpm --filter @testmind/runner-ui-desktop test

# 服务端 fixture / 归一化测试
pnpm --filter @testmind/server test

# 端到端冒烟（需要本地服务端运行在 3100 或指定 TESTMIND_SERVER_URL）
# 自动启动 Windows Agent 模拟器；Electron 可用时同时验证 Electron 全流程
TESTMIND_SERVER_URL=http://localhost:3100 node scripts/m8-smoke.mjs
# 无 Electron 环境（如远程 Linux 冒烟）跳过 Electron 部分：
M8_SKIP_ELECTRON=1 TESTMIND_SERVER_URL=http://localhost:3100 node scripts/m8-smoke.mjs

# Playwright E2E（Windows 模拟器 + Electron）
pnpm exec playwright test e2e/m8-smoke.spec.ts
```

真实 Windows Agent 验证（Windows 主机）：构建并启动 `agents/windows-ui-agent` 与 `examples/sample-windows-app`，在环境变量中设置 `APP_PATH` 为示例 exe 路径、`AGENT_URL` 与 `AGENT_TOKEN`，即可在控制台或 API 中执行 Windows 原生用例；本仓库测试中已覆盖真实 WinForms 应用的登录/CRUD/多窗口/改名/层级/AI 自愈/护栏。

### 8.2 常见问题

| 现象 | 排查 |
|---|---|
| `Windows Agent 不可达` | 确认 Agent 已启动、`AGENT_URL` 正确、防火墙/SSH 隧道放行；`curl http://<host>:8765/health` |
| `401 Unauthorized` | Agent 与 Server/项目密钥的 `WINDOWS_AGENT_TOKEN` 不一致 |
| `等待应用窗口超时` | Agent 必须运行在交互式桌面会话（非 Session 0），且未被锁屏；检查 `APP_PATH` 是否存在 |
| `未找到窗口` | 用 `GET /sessions/:id/window` 或失败快照 `.tree.txt` 确认实际窗口标题；必要时调整 `switchWindow` 关键字 |
| `未找到元素` | 查看失败快照 `failure-step-N.tree.txt` 中控件类型/名称/AutomationId；确认应用语言、DPI/权限级别一致；优先用稳定的 `automationId` 或 `role+name` |
| 低权限 Agent 无法操作高权限应用 | UIA 权限级别必须匹配：不要以管理员运行被测应用，或仅在隔离主机上提权 Agent |
| Electron 报 `未找到 Electron 可执行文件` | 在示例应用目录执行 `npm install`，或设置 `ELECTRON_PATH`；无显示 Linux 需 `xvfb-run` 与 GTK/NSS 依赖 |
| 缺少 `video.webm` | 确认 `UI_RECORD_VIDEO=true` 且 Playwright 已安装 ffmpeg；Electron 录制依赖 `_electron` 的 `recordVideo` 能力 |
| 应用进程残留 | 会话结束会执行进程树清理；若 Agent 异常退出，重启 Agent 或手动结束被测进程；检查 Agent 日志 |
| 自愈未触发但用例失败 | 断言不一致或业务步骤变化会触发护栏（`blocked`），需在「自愈建议」中人工确认；定位器自愈需通过真实验证且置信度 ≥ 阈值 |

---

## 9. 相关文档

- [0006-Web UI 自动化与自愈](./0006-Web-UI自动化与自愈.md)
- [ADR 0004 桌面端 UI 自动化方案](../adr/0004-桌面端UI自动化方案.md)
- [0001-实施路线图](../roadmap/0001-实施路线图.md)（M8）
- [examples/README.md](../../examples/README.md)
