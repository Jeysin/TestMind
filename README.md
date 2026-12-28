<p align="center">
  <img src="./brand/final/logo-mark.svg" alt="TestMind Logo" width="112" height="112">
</p>

# TestMind

> 开源的 AI 原生测试资产平台 —— 让每一次发布都有底气。

TestMind 面向中小企业与独立开发者：连接代码仓库与接口定义，AI 读懂系统后自动生成测试计划与用例，覆盖**接口、性能与 UI/E2E（Web + 桌面端，自愈）**，并把用例沉淀为随系统迭代自动更新的测试资产，在每次发布前给出可信的测试结论。项目完全开源（Apache-2.0），支持自托管。

## 当前状态

**M8（桌面端 UI 自动化与自愈）已完成**：在 M7 Web UI 能力基础上，`packages/runner-ui-desktop` 支持 `platform=electron`（Playwright `_electron`，复用 Web 定位器/aria 快照/三层自愈与护栏，支持多窗口切换、截图、录屏、Trace、应用清理）与 `platform=windows`（通过本地 HTTP 协议对接独立 Windows Agent：.NET 8 + FlaUI 5 / UIA3，支持控件树读取、点击/输入/断言/截图/多窗口/进程树清理与令牌鉴权）；桌面控件树快照序列化与脱敏（密码值丢弃、密钥/Bearer/邮箱屏蔽）；桌面用例生成（AI 桌面 Prompt + 确定性 fixture）、`ui-desktop` 队列与 Worker、自愈建议/指标复用；前端「UI 自动化」支持 Web / Electron / Windows 平台切换；新增 Electron 与 WinForms 示例应用（多变体 + 多窗口）、Windows Agent 模拟器与部署指南（安装/配置/权限/隔离/排障）。下一步进入 **M9 稳定化与 v1.0 开源发布**，详见 [实施路线图](./docs/roadmap/0001-实施路线图.md)。

**控制台体验重构（M8 之后）**：移除人工维护的「需求与迭代」与项目「进行中 / 已归档」状态（项目改为展示**代码同步状态**：未接入仓库 / 同步中 / 已同步最新代码 / 有变更待同步 / 同步失败）；新增深色 / 浅色主题切换、侧边栏「项目管理 / 成员管理 / 设置」与账号菜单；模型配置迁移到实例级「设置 → 模型配置」，项目在概览中关联已配置的模型；项目详情页重组为「概览、业务流、接口列表、测试计划、测试用例、测试套件、测试数据、性能测试、UI 自动化、测试报告、缺陷管理、审计日志」，概览承载项目信息（含 Git 地址）、项目成员、环境与密钥、模型关联、接口/报告/缺陷概览、生成任务与变更同步，并支持指标卡片点击跳转；接口数据模型在接口列表详情抽屉中随接口查看。**测试用例资产统一**：原「接口用例」标签升级为「测试用例」，支持按类型（接口 / Web UI / 桌面 UI）筛选，接口与 UI 用例共享版本历史、评审状态、标签、关联计划、加入套件、运行结果与导出等通用操作，同时保留接口的请求/断言编辑器、UI 的步骤/定位器编辑器与「UI 自动化」中的自愈视图。详见 [控制台导航与项目概览使用指南](./docs/guides/0008-控制台导航与项目概览.md)。

**依赖隔离与测试替身（P0–P2）已完成**：新增「依赖隔离」能力——项目级依赖替身资产（通用 HTTP / 短信 / 邮件 / 微信登录模板、场景与故障注入、草稿→批准→归档、录制与提升、契约漂移）；公共替身网关 `/api/stub/:projectId/:slug` 与独立 `packages/stub-gateway`（HTTP 代理 + CONNECT/TLS 终止 + 默认拒绝 + 外呼事件）；环境支持接入式端点覆盖与托管式一次性环境（Docker 编排被测系统 + 一次性 Postgres/Redis/MinIO + 替身网关，封闭模式禁用外网，运行后自动销毁）；变量绑定新增 `double` 来源（从替身侧信道提取验证码/链接/openid）；运行报告展示外部依赖与未声明外呼告警。详见 [依赖隔离与测试替身策略（ADR 0008）](./docs/adr/0008-依赖隔离与测试替身策略.md) 与 [使用指南](./docs/guides/0012-依赖隔离与测试替身.md)。

**M9 稳定化与体验打磨已完成（发布准备与社区发布暂缓）**：补齐可观测性（Prometheus `/api/metrics`、结构化日志 + `x-request-id`、健康检查）、安全基线（OpenAPI URL 拉取 SSRF + 重定向校验、API Token scope 强制校验、VM 脚本沙箱加固、AI 提示词注入防护、依赖许可证扫描 `pnpm verify:licenses`）、稳定性与性能（生成任务取消竞态与重试幂等、大结果快照对象存储化 + DB 截断、9 个复合索引迁移 `0008`、Compose 健康检查/资源限制/一体化与外部基础设施两套编排）、首次使用引导（项目空态与概览「快速开始」、404/错误边界、中文文案统一与 i18n 预留）、PostgreSQL 16–19 迁移矩阵验证（CI `pg-compat`）以及快速开始/自托管部署、CLI 命令参考、贡献者本地开发与测试、Good First Issues 等文档。发布准备（版本号/CHANGELOG/镜像与 CLI 发布）与社区发布暂不执行，详见 [实施路线图](./docs/roadmap/0001-实施路线图.md)。

## 文档导航

完整文档索引见 [docs/README.md](./docs/README.md)。

| 文档 | 位置 |
|---|---|
| 产品调研报告 | [docs/product/0001-产品调研报告.md](./docs/product/0001-产品调研报告.md) |
| 产品理念与定位 | [docs/product/0002-产品理念与定位.md](./docs/product/0002-产品理念与定位.md) |
| 产品架构设计 | [docs/architecture/0001-产品架构设计.md](./docs/architecture/0001-产品架构设计.md) |
| 技术选型报告 | [docs/architecture/0002-技术选型报告.md](./docs/architecture/0002-技术选型报告.md) |
| 实施路线图 | [docs/roadmap/0001-实施路线图.md](./docs/roadmap/0001-实施路线图.md) |
| 系统接入与 AI 生成指南 | [docs/guides/0001-系统接入与AI生成.md](./docs/guides/0001-系统接入与AI生成.md) |
| 接口测试执行与资产库指南 | [docs/guides/0002-接口测试执行与资产库.md](./docs/guides/0002-接口测试执行与资产库.md) |
| 缺陷管理与回归闭环指南 | [docs/guides/0003-缺陷管理与回归闭环.md](./docs/guides/0003-缺陷管理与回归闭环.md) |
| 变更感知与用例同步指南 | [docs/guides/0004-变更感知与用例同步.md](./docs/guides/0004-变更感知与用例同步.md) |
| 性能测试与基线管理指南 | [docs/guides/0005-性能测试与基线管理.md](./docs/guides/0005-性能测试与基线管理.md) |
| Web UI 自动化与自愈指南 | [docs/guides/0006-Web-UI自动化与自愈.md](./docs/guides/0006-Web-UI自动化与自愈.md) |
| 桌面端 UI 自动化与 Windows Agent 部署指南 | [docs/guides/0007-桌面端UI自动化与Windows-Agent.md](./docs/guides/0007-桌面端UI自动化与Windows-Agent.md) |
| 控制台导航与项目概览使用指南 | [docs/guides/0008-控制台导航与项目概览.md](./docs/guides/0008-控制台导航与项目概览.md) |
| 快速开始与自托管部署指南 | [docs/guides/0009-快速开始与自托管部署.md](./docs/guides/0009-快速开始与自托管部署.md) |
| CLI 命令参考 | [docs/guides/0010-CLI命令参考.md](./docs/guides/0010-CLI命令参考.md) |
| 贡献者本地开发与测试指南 | [docs/contributing/0001-本地开发与测试.md](./docs/contributing/0001-本地开发与测试.md) |
| 架构决策记录（ADR） | [docs/adr/README.md](./docs/adr/README.md) |

## 仓库结构

```
testmind/
├─ apps/
│  ├─ web/                  # React 19 + Ant Design Pro V6 控制台
│  ├─ server/               # NestJS REST API + 领域服务（模块化单体）
│  ├─ worker/               # 独立 Worker 预留骨架（当前队列 Worker 内嵌于 server，可用环境变量拆分/关闭）
│  └─ cli/                  # Commander.js CLI（首期）
├─ packages/
│  ├─ shared/               # 共享常量、类型
│  ├─ core/                 # 领域模型与校验/评分逻辑
│  ├─ ai/                   # AI 编排（AI Gateway / Context Builder / 校验）
│  ├─ runner-api/           # 接口执行器
│  ├─ runner-perf/          # 性能执行器（k6）
│  ├─ runner-ui-web/        # Web UI 执行与自愈（Playwright）
│  └─ runner-ui-desktop/    # 桌面端执行与自愈（Playwright Electron + FlaUI）
├─ deploy/                  # docker-compose 与部署配置
├─ docs/                    # 产品、架构、路线图、ADR、需求文档
├─ examples/                # 示例项目与 golden 评测集
├─ scripts/                 # 基础设施与 AI 生成验证脚本
└─ .github/                 # CI、Issue/PR 模板
```

## 技术基线

| 层面 | 选型 |
|---|---|
| 前端 | React 19 + Ant Design Pro V6（Umi Max 4 + antd 6；内置 TanStack Query、Biome、Tailwind v4 + antd-style + CSS Modules） |
| 后端 | TypeScript + NestJS + Drizzle ORM；REST + OpenAPI 3.1；JWT + API Token（scope 校验）+ RBAC；Prometheus 指标与结构化日志 |
| 数据库 | PostgreSQL 16 / 17 / 18 / 19（推荐 18；不做启动强制版本校验；支持外部实例） |
| 对象存储 | RustFS（S3 兼容；支持外部实例） |
| 队列/缓存 | BullMQ 6（默认 Valkey/Redis 协议；可选 PostgreSQL 后端） |
| 执行引擎 | 接口：自研 HTTP Runner；性能：k6；Web UI：Playwright；桌面端：Playwright Electron + FlaUI（暂定） |
| CLI | Commander.js |
| AI | 仅 API 模型（OpenAI-compatible / Anthropic 等）+ BYOK；不接入本地模型 |
| 工程化 | pnpm workspace + Turborepo；Vitest + Playwright；Biome；GitHub Actions |
| 开源协议 | Apache-2.0 |

## 快速开始

环境要求：Node.js ≥ 22、pnpm 12+、Git；可选 Docker（用于基础设施验证与自托管）。

> 推荐直接按 [快速开始与自托管部署指南](./docs/guides/0009-快速开始与自托管部署.md) 用 Docker Compose 启动（`docker compose -f deploy/docker-compose.yml up -d --build`，访问 `http://localhost:8080`）。

```bash
# 安装依赖
pnpm install

# 代码检查 / 类型检查 / 单元测试 / 构建
pnpm lint
pnpm typecheck
pnpm test
pnpm build

# 验证 Compose 配置（一体化 + 外部基础设施两套配置，不需要 Docker daemon）
pnpm verify:compose

# 验证依赖许可证合规（阻断 AGPL/GPL/SSPL/BUSL，校验 k6 NOTICE）
pnpm verify:licenses

# 验证 AI 生成最小管线（无 API Key 时使用确定性 fixture）
pnpm verify:ai

# 验证 PostgreSQL 16-19 连接、迁移与必需表（需先 build）
pnpm verify:pg

# 验证基础设施连接（需要可用的 PostgreSQL / RustFS / Valkey；见 deploy/.env.example）
cp deploy/.env.example deploy/.env
pnpm verify:infra
```

### 启动开发环境

```bash
# 启动基础设施（Docker）
docker compose -f deploy/docker-compose.yml up -d postgres rustfs valkey

# 应用数据库迁移（可指向外部 PostgreSQL 16-19）
node --env-file=deploy/.env apps/server/dist/db/migrate-cli.js

# 启动服务端与前端
pnpm --filter @testmind/server dev
pnpm --filter @testmind/web dev
```

默认服务端地址：`http://localhost:3000`（健康检查 `GET /api/healthz`、就绪检查 `GET /api/readyz`、Prometheus 指标 `GET /api/metrics`、Swagger `GET /api/docs`）；前端开发地址以 `max dev` 输出为准。

### CLI

```bash
pnpm --filter @testmind/cli build
node apps/cli/dist/index.js --help
# 或 pnpm --filter @testmind/cli dev -- --help
```

## 贡献

欢迎参与贡献！请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。架构与关键决策见 [docs/adr](./docs/adr/README.md)。

## 品牌标识

官方 Logo 位于 [`brand/final/`](./brand/final/)：蓝色渐变护盾 + 白色粗体 T（横杠右臂折成对勾，寓意测试通过）。

| 文件 | 用途 |
|---|---|
| `logo-mark.svg` | 主标（盾牌渐变 `#0A30EE → #1B4CF5 → #2F72F8` + 白色 T） |
| `logo-mark-flat.svg` | 纯色版（`#1B4DFF`），印刷 / 周边 |
| `logo-mark-mono.svg` | 单色镂空版（`currentColor`，T 为镂空） |
| `favicon.svg` | 浏览器标签页图标（白底圆角方块 + 盾牌） |
| `apple-touch-icon.png` / `icon-192.png` / `icon-512.png` | iOS 主屏 / PWA 图标 |
| `icon-tile.svg` | 白底圆角应用图标母版 |

前端统一通过 `apps/web/src/components/BrandLogo.tsx`（`BrandMark` / `BrandLockup`）引用，运行时的静态文件位于 `apps/web/public/`。

## 许可证

[Apache License 2.0](./LICENSE)。第三方依赖保留各自许可证，详见 [NOTICE](./NOTICE) 与 [0002-技术选型报告](./docs/architecture/0002-技术选型报告.md) 第 7.5 节。
