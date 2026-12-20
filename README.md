# TestMind

> 开源的 AI 原生测试资产平台 —— 让每一次发布都有底气。

TestMind 面向中小企业与独立开发者：连接代码仓库与接口定义，AI 读懂系统后自动生成测试计划与用例，覆盖**接口、性能与 UI/E2E（Web + 桌面端，自愈）**，并把用例沉淀为随系统迭代自动更新的测试资产，在每次发布前给出可信的测试结论。项目完全开源（Apache-2.0），支持自托管。

## 当前状态

**M5（变更感知与用例同步）已完成**：新增变更事件模型与采集（OpenAPI 手动同步/URL、Git 提交对比、GitHub/GitLab/Gitee Webhook 签名校验与投递去重）、OpenAPI diff（oasdiff 适配 + 内置 diff 引擎）与代码路由 diff、无法解析时的文件级降级与 AI 语义分析（带置信度）、影响分析（受影响用例分类：会失败/断言需更新/需人工确认/可新增覆盖，附业务流与需求追溯）、AI / 确定性 UpdateProposal（字段级 diff 预览、接受后生成新用例版本或新增用例、旧版本可回溯）、应用为新系统画像版本、一键重跑受影响套件，以及 CLI `testmind sync`。下一步进入 **M6 性能测试**，详见 [实施路线图](./docs/roadmap/0001-实施路线图.md)。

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
| 架构决策记录（ADR） | [docs/adr/README.md](./docs/adr/README.md) |

## 仓库结构

```
testmind/
├─ apps/
│  ├─ web/                  # React 19 + Ant Design Pro V6 控制台
│  ├─ server/               # NestJS REST API + 领域服务（模块化单体）
│  ├─ worker/               # 异步任务 Worker（ai / api / perf / ui-web / ui-desktop / system）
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
| 后端 | TypeScript + NestJS + Drizzle ORM；REST + OpenAPI 3.1；JWT + API Token + RBAC |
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

```bash
# 安装依赖
pnpm install

# 代码检查 / 类型检查 / 单元测试 / 构建
pnpm lint
pnpm typecheck
pnpm test
pnpm build

# 验证 Compose 配置（不需要 Docker daemon）
pnpm verify:compose

# 验证 AI 生成最小管线（无 API Key 时使用确定性 fixture）
pnpm verify:ai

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

默认服务端地址：`http://localhost:3000`（健康检查 `GET /api/healthz`）；前端开发地址以 `max dev` 输出为准。

### CLI

```bash
pnpm --filter @testmind/cli build
node apps/cli/dist/index.js --help
# 或 pnpm --filter @testmind/cli dev -- --help
```

## 贡献

欢迎参与贡献！请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。架构与关键决策见 [docs/adr](./docs/adr/README.md)。

## 许可证

[Apache License 2.0](./LICENSE)。第三方依赖保留各自许可证，详见 [NOTICE](./NOTICE) 与 [0002-技术选型报告](./docs/architecture/0002-技术选型报告.md) 第 7.5 节。
