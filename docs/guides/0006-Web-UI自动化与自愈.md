# Web UI 自动化与自愈使用指南（M7）

> 版本：v0.1 ｜ 日期：2026-12-20 ｜ 适用里程碑：M7 Web UI/E2E 与自愈
>
> 前置阅读：[0001-产品架构设计](../architecture/0001-产品架构设计.md) ｜ [0001-实施路线图](../roadmap/0001-实施路线图.md) ｜ [0002-接口测试执行与资产库](./0002-接口测试执行与资产库.md) ｜ [ADR 0006 Web UI 自动化与自愈策略](../adr/0006-Web-UI自动化与自愈策略.md)

本文档说明如何生成/编写 Web UI 用例、使用 Playwright 执行、查看截图/录屏/Trace、理解分层自愈与护栏、处理自愈建议，以及查看自愈指标与排障。

---

## 1. 前置条件

1. 项目已导入 OpenAPI 或扫描代码生成系统画像（生成 UI 用例时需要）；
2. 已创建环境并配置 **baseUrl**（被测 Web 应用的访问地址）；
3. 服务端运行环境已安装 Playwright Chromium 浏览器：

   ```bash
   pnpm exec playwright install chromium
   ```

   > 如需录屏，Playwright 安装 Chromium 时会一并安装 ffmpeg；未安装时视频产物会缺失，但用例仍可执行。
4. （可选）项目配置并启用 API 模型后：
   - UI 用例生成会使用真实 AI（并可采集环境首页可访问性树作为上下文）；
   - 第三层 AI 语义自愈会调用模型生成候选定位器；
   - 未配置模型时：用例生成回退确定性 fixture，自愈只使用第一、二层（规则 + 可访问性树）。

---

## 2. UI 用例模型与语义定位器

### 2.1 用例结构

UI 用例保存在 `test_cases` 表中，`type='ui_web'`、`platform='web'`、`method='UI'`，步骤存放在 `steps` 字段：

```json
{
  "name": "登录核心流程",
  "description": "验证邮箱密码登录后进入待办主页",
  "path": "/login",
  "scenario": "login",
  "platform": "web",
  "variables": { "email": "demo@example.com", "password": "demo-password" },
  "steps": [
    { "action": "goto", "path": "/login", "description": "打开登录页" },
    {
      "action": "fill",
      "description": "填写邮箱",
      "target": { "strategy": "label", "value": "邮箱" },
      "value": "{{email}}"
    },
    {
      "action": "click",
      "description": "点击登录按钮",
      "target": { "strategy": "role", "role": "button", "name": "登录" }
    },
    { "action": "assertUrl", "expected": "/todos", "match": "contains" },
    {
      "action": "assertText",
      "target": { "strategy": "role", "role": "heading", "name": "待办事项" },
      "expected": "待办事项"
    }
  ]
}
```

支持的步骤动作：

| 动作 | 说明 | 必填字段 |
|---|---|---|
| `goto` | 打开页面（相对 baseUrl 或绝对 URL） | `path` |
| `click` / `hover` / `check` / `uncheck` / `waitFor` | 元素交互 | `target` |
| `fill` / `select` / `press` | 输入 / 下拉选择 / 按键 | `target`，`value`（`press` 默认 Enter） |
| `assertVisible` / `assertHidden` / `assertEnabled` | 可见性 / 存在性 / 可用性断言 | `target` |
| `assertText` / `assertValue` | 文本 / 输入值断言（`match: exact \| contains`，默认 `exact`） | `target`，`expected` |
| `assertUrl` | 当前地址断言（`match` 默认 `contains`） | `expected` |

`value` / `expected` 支持 `{{variable}}` 模板，变量来源优先级：环境变量 < 项目密钥（解密后） < 用例变量。

### 2.2 语义定位器（不默认存 CSS）

```json
{ "strategy": "role", "role": "button", "name": "登录", "exact": true }
{ "strategy": "label", "value": "邮箱" }
{ "strategy": "placeholder", "value": "添加待办" }
{ "strategy": "text", "value": "待办事项" }
{ "strategy": "testid", "value": "login-submit" }
{ "strategy": "altText", "value": "logo" }
{ "strategy": "title", "value": "关闭" }
```

- 推荐优先级：`role+name` > `label` > `placeholder` > `testid` > `text` > `altText` > `title`；
- AI 生成与 AI 自愈**禁止返回 css/xpath**（服务端会丢弃）；
- 手工用例允许显式使用 `css`，但校验时会给出警告；
- 建议业务代码为关键元素补充可访问名称（`<label>` / `aria-label` / `role`）或 `data-testid`。

---

## 3. 用例生成与编辑

### 3.1 生成

**Web**：项目 →「UI 自动化」→「AI 生成 UI 用例」，可填写名称前缀、选择环境（用于采集首页可访问性树）、补充要求。

**API**：`POST /api/projects/:projectId/ui/cases/generate`

```json
{
  "name": "登录核心流程",
  "environmentId": "环境 UUID（可选）",
  "includePageContext": true,
  "prompt": "重点覆盖登录与待办核心 CRUD"
}
```

- 配置了 API 模型时：模型基于系统画像 + 可选页面可访问性树上下文生成 UI 用例（语义定位器 + 显式断言），服务端逐条校验并丢弃不合规用例；
- 未配置模型或 AI 调用/校验失败时：回退确定性 fixture，生成登录流程、核心 CRUD、未登录重定向关键路径三类用例（针对示例 Web 应用的常规可访问名称）；
- 返回 `items`（新建用例列表）、`source`（`ai` / `fixture`）、`provider`、`model`、`promptVersion`、`pageContextUsed`、`warnings`；
- 生成的用例初始状态为 `draft`，可在列表中确认（`approved`）、归档（`archived`）。

### 3.2 手工新建 / 编辑

- **Web**：用例列表「新建 UI 用例」/「编辑」，支持修改名称、描述、启动路径、场景、变量 JSON 与步骤 JSON；
- **API**：
  - `POST /api/projects/:projectId/ui/cases`
  - `PATCH /api/projects/:projectId/ui/cases/:caseId`
  - `POST .../approve`、`POST .../archive`、`DELETE ...`（owner/admin）
- 内容变更会生成新版本（`version+1`）并写入 `test_case_versions` 快照，可在资产版本中追溯。

---

## 4. 执行与运行报告

### 4.1 运行

**Web**：「UI 用例」点击「运行」（或「运行全部用例」）选择环境后创建运行，自动打开「UI 运行报告」抽屉。

**API**：复用运行接口 `POST /api/projects/:projectId/runs`：

```json
{ "caseIds": ["UI 用例 UUID"], "environmentId": "环境 UUID" }
```

- 全部为 UI 用例的运行 `type='ui'`，投递到独立的 `ui-web` 队列，由 UI Web Worker 消费（并发 `UI_WEB_WORKER_CONCURRENCY`，默认 1）；
- 含 UI 用例的套件运行会投递到 `ui-web` 队列，同一运行内按用例类型分别执行 API / UI；
- 每条用例在独立的 Playwright `BrowserContext` 中执行（storage 隔离），默认视口 1280×800；
- 支持取消运行（运行中取消会在步骤间中止，标记 `cancelled`）与重试。

### 4.2 产物与失败快照

每次 UI 用例执行会上传以下产物到 RustFS（`projects/<projectId>/ui/runs/<runId>/results/<resultId>/`）：

| 产物 | 说明 |
|---|---|
| `trace.zip` | Playwright Trace（可用 `pnpm exec playwright show-trace` 查看） |
| `video.webm` | 录屏（`UI_RECORD_VIDEO=true` 时） |
| `final.png` | 结束截图 |
| `failure-step-N.png` / `.aria.txt` / `.dom.html` | 失败步骤快照：截图、可访问性树（aria snapshot）、精简 DOM（去除 script/style，截断 30KB） |
| `heal-step-N.png` / `.aria.txt` / `.dom.html` | 第一层回退自愈时的现场快照 |

**API 读取产物**：

- `GET /api/projects/:projectId/ui/results/:resultId/artifacts/:artifact`（按产物文件名）
- `GET /api/projects/:projectId/ui/artifact?key=<RustFS 对象键>`（用于自愈记录/建议中的证据截图）

### 4.3 报告字段

`GET /api/projects/:projectId/runs/:runId/report` 中 UI 结果包含：

- `type: 'ui_web'`、`healed`（本次是否发生自愈）、`healRecords`（自愈记录）、`steps`（步骤结果）、`reviewSuggestions`（需人工确认的建议）、`snapshot`（失败快照引用）；
- `artifacts.files`：产物文件名 → RustFS 对象键。

---

## 5. 分层自愈与护栏

当步骤的**主定位器**无法唯一找到可见可操作元素时，按三层依次尝试：

| 层级 | 名称 | 说明 | 是否需要 LLM |
|---|---|---|---|
| 第一层 | 候选回退 | 先试主定位器 → 用例显式 `fallbacks` → 自动推导的语义候选（如 button↔link、label↔placeholder、textbox↔label、heading↔text） | 否 |
| 第二层 | 可访问性树结构化重提取 | 捕获页面 aria snapshot，按步骤意图（动作类型 + 可访问名称/文本）做字符 bigram 相似度匹配（阈值 0.45），生成 `role+name` 候选 | 否 |
| 第三层 | AI 语义自愈 | 将失败快照（aria 树 + 精简 DOM）、步骤意图、已尝试候选发给 AI 模型，要求返回语义定位候选与置信度；服务端丢弃 css/xpath，候选必须**在真实页面上验证**（唯一 / 可见 / 可操作 / 动作成功） | 是（未配置模型时跳过） |

### 5.1 留痕

每次自愈尝试都会写入 `ui_heal_events` 与结果 `healRecords`：旧定位器 → 新定位器、层级、置信度、原因、快照引用、验证结果、耗时、来源模型与 prompt 版本；页面「自愈记录」可查看全部历史与证据截图。

### 5.2 护栏

- **只修定位器**：自动自愈只允许修改定位器；**断言期望值与业务步骤的变更绝不静默修改**；
- 断言不一致（`assertText` / `assertValue` / `assertUrl`）时：记录 `blocked` 护栏事件，生成 `assertion` 类型的待确认建议（含实际值与期望值），用例定义保持不变，运行结果失败；
- AI 返回 `requiresAssertionChange` / `requiresStepChange` 时：拦截自动修改，记录 `blocked` 事件并生成 `assertion` / `step` 建议，等待人工确认；
- 人工可在「自愈建议」中**接受**或**拒绝**：
  - 定位器建议接受后：更新用例对应步骤 `target`，用例版本 +1 并写入版本快照；
  - 断言建议接受后：按建议更新 `expected`（人工确认后的显式变更）；
  - 步骤建议不能自动应用，需要在用例编辑器中人工修改步骤；
- 自愈策略（环境变量 `UI_HEAL_AUTO_APPLY`）：
  - `manual`（默认）：所有建议等待人工确认；
  - `high_confidence`：仅当运行最终通过、定位器建议已验证且置信度 ≥ `UI_HEAL_CONFIDENCE_THRESHOLD`（默认 0.8）时自动应用定位器建议（`autoApplied=true`）；断言/步骤建议仍永不自动应用。

### 5.3 连续自愈与健康度

每次 UI 运行后更新用例健康状态：

- 发生自愈且运行通过：`healCount+1`、`consecutiveHealCount+1`、记录 `lastHealedAt`；
- 正常通过（未自愈）：`consecutiveHealCount` 重置为 0；
- `consecutiveHealCount >= UI_FLAKY_HEAL_THRESHOLD`（默认 2）→ `uiHealthStatus='flaky'`（flaky / 连续自愈）；
- `consecutiveHealCount >= UI_MAINTENANCE_HEAL_THRESHOLD`（默认 3）→ `uiHealthStatus='needs_maintenance'`（需维护）；
- 接受定位器建议修复用例后再次正常通过，健康度恢复为 `healthy`。

---

## 6. 自愈指标

**API**：`GET /api/projects/:projectId/ui/metrics`

| 指标 | 计算方式 |
|---|---|
| `healAttempts` | 自愈事件中 `healed + failed` 的数量（`blocked` 护栏事件不计入尝试） |
| `healedEvents` / `failedHealEvents` / `guardrailBlocked` | 按事件状态统计 |
| `healSuccessRate` | `healedEvents / healAttempts` |
| `byLayer` | 各层成功自愈次数（layer1 / layer2 / layer3） |
| `avgHealDurationMs` | 成功自愈事件平均耗时 |
| `healedResults` | `test_results.healed=true` 的结果数 |
| `failedAfterHeal` | 发生过自愈但最终结果非 passed 的数量（如定位器自愈后断言不一致） |
| `rejectedLocatorProposals` | 被人工拒绝的定位器建议数 |
| `misRepairRate` | `min(1, (failedAfterHeal + rejectedLocatorProposals) / healedResults)` |
| `flakyCases` / `needsMaintenanceCases` | 当前健康度为 flaky / needs_maintenance 的 UI 用例数 |
| `pendingProposals` / `autoAppliedProposals` | 待确认建议数 / 策略自动应用数 |

---

## 7. 示例 Web 应用

仓库内置零依赖示例应用 [examples/sample-web-app/server.mjs](../../examples/sample-web-app/server.mjs)（登录 + 待办 CRUD，localStorage/sessionStorage 存储，天然支持 BrowserContext 隔离）：

```bash
node examples/sample-web-app/server.mjs --port 4173
# 打开 http://127.0.0.1:4173
```

页面变体控制（用于演示/验证自愈）：

```bash
# GET 查询当前变体；POST 切换
curl -X POST http://127.0.0.1:4173/__variant \
  -H 'content-type: application/json' \
  -d '{"variant":"renamed"}'
```

| 变体 | 页面变化 | 预期行为 |
|---|---|---|
| `normal` | 标准页面（按钮「登录」、标签「邮箱/密码」） | 正常通过 |
| `renamed` | 按钮改名为「登录系统」、标签改为「电子邮箱」「登录密码」 | 第二层可访问性树自愈，结果 `healed=true` |
| `assert_changed` | 待办页标题改为「待办事项列表」 | 定位器可自愈，但断言期望不一致被护栏拦截，生成待人工确认的断言建议 |
| `ai` | 登录按钮变为 `<a role="link">进入系统</a>` | 第一、二层无法匹配，配置模型后由第三层 AI 语义自愈 |

> 快速验证：`TESTMIND_SERVER_URL=http://localhost:3100 node scripts/m7-smoke.mjs`（需先启动服务端并安装 Chromium）。

---

## 8. 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `UI_HEAL_AUTO_APPLY` | `manual` | 自愈建议应用策略：`manual` 人工确认 / `high_confidence` 高置信度定位器建议自动应用 |
| `UI_HEAL_CONFIDENCE_THRESHOLD` | `0.8` | 自动应用策略的置信度阈值 |
| `UI_FLAKY_HEAL_THRESHOLD` | `2` | 连续自愈达到该次数标记 flaky |
| `UI_MAINTENANCE_HEAL_THRESHOLD` | `3` | 连续自愈达到该次数标记需维护 |
| `UI_CASE_TIMEOUT_MS` | `45000` | 单条 UI 用例执行超时 |
| `UI_STEP_TIMEOUT_MS` | `10000` | 单步默认超时 |
| `UI_RECORD_VIDEO` | `true` | 是否录屏上传 `video.webm` |
| `UI_TRACE` | `true` | 是否记录并上传 `trace.zip` |
| `UI_WEB_WORKER_CONCURRENCY` | `1` | ui-web 队列并发 |
| `UI_WEB_WORKER_DISABLED` | `false` | 禁用内置 ui-web Worker（独立部署 Worker 时使用） |

---

## 9. 常见问题

- **运行报浏览器启动失败**：服务端所在机器未安装 Playwright 浏览器，执行 `pnpm exec playwright install chromium`（或配置 `PLAYWRIGHT_BROWSERS_PATH` 指向已安装目录）；远程 Linux 无外网时可从有网机器下载浏览器目录后拷贝到目标机器。
- **定位器找不到元素**：优先使用 `role+name` 或 `label`，检查元素可访问名称（可在运行失败快照的 `failure-step-N.aria.txt` 中查看真实可访问性树）；避免使用纯样式或随文案频繁变化的 CSS。
- **断言失败没有被自愈**：这是护栏预期行为；请在「自愈建议」中确认是页面变更还是用例断言需要更新，人工接受建议或编辑用例后重跑。
- **AI 自愈未触发**：确认项目已配置并启用 API 模型；查看运行结果中的 `healRecords` 是否包含 `provider` / `model` 与 `L3` 记录。
