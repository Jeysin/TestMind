# 贡献指南

感谢你愿意参与 TestMind！本文档说明本地开发、提交规范与评审流程。开始之前建议先阅读：

- [README.md](./README.md)
- [docs/README.md](./docs/README.md)（文档导航与编写约定）
- [docs/contributing/0001-本地开发与测试.md](./docs/contributing/0001-本地开发与测试.md)（架构速览、本地开发、测试矩阵与 Good First Issues）
- [docs/architecture/0001-产品架构设计.md](./docs/architecture/0001-产品架构设计.md)
- [docs/roadmap/0001-实施路线图.md](./docs/roadmap/0001-实施路线图.md)

## 架构速览

- `apps/server`：NestJS REST API + 领域服务 + 内嵌队列 Worker（Drizzle / PostgreSQL 16–19、BullMQ、S3 兼容存储、AI Gateway、SSRF 防护、受限脚本沙箱、Prometheus 指标）；
- `apps/web`：React 19 + Ant Design Pro V6 控制台（深色/浅色主题、项目概览仪表盘、统一测试用例资产、UI 自愈视图）；
- `apps/cli`：Commander.js CLI（配置/登录、项目、接入、生成、运行、同步、导出）；
- `packages/*`：共享类型、领域校验/diff、AI 提示词与 Gateway、接口/性能/Web/桌面执行器；
- `deploy/`：一体化与外部基础设施两套 Docker Compose、Dockerfile 与 nginx 配置；
- `e2e/`、`scripts/`：Playwright 全量回归、里程碑 API 冒烟、AI 评测与验证脚本。

更详细的数据流与模块说明见 [贡献者本地开发与测试指南](./docs/contributing/0001-本地开发与测试.md)。

## 本地开发

环境要求：Node.js ≥ 22、pnpm 12+、Git；桌面端与基础设施验证可选 Docker。

```bash
pnpm install
cp deploy/.env.example deploy/.env
docker compose -f deploy/docker-compose.yml up -d postgres rustfs valkey   # 可选：内置基础设施
pnpm build
node --env-file=deploy/.env apps/server/dist/db/migrate-cli.js

pnpm --filter @testmind/server dev   # http://localhost:3000
pnpm --filter @testmind/web dev      # http://localhost:8000

pnpm lint          # Biome 检查
pnpm typecheck     # TypeScript 类型检查
pnpm test          # Vitest 单元测试
pnpm build         # 全量构建
pnpm verify:ai     # AI 生成最小验证（无需 API Key）
pnpm verify:licenses  # 依赖许可证合规检查
pnpm verify:compose   # 校验两套 Compose 配置
pnpm test:e2e      # Playwright 全量 E2E（需先安装 Chromium）
```

完整测试矩阵（单元 / 冒烟 / E2E / 评测 / 兼容性验证）见 [贡献者本地开发与测试指南](./docs/contributing/0001-本地开发与测试.md)。

## 开发流程

1. 从 `main` 创建分支，命名建议：`feat/<scope>-<short-desc>`、`fix/<scope>-<short-desc>`、`docs/<short-desc>`；
2. 对照 [0001-实施路线图](./docs/roadmap/0001-实施路线图.md) 的里程碑工作包开发，完成后更新对应 checkbox；
3. 提交前确保 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 通过；涉及依赖/部署/数据库时同时运行 `pnpm verify:licenses`、`pnpm verify:compose`、`pnpm verify:pg`；涉及 UI/端到端流程时运行 `pnpm test:e2e`；
4. 提交 PR，填写 PR 模板，关联对应里程碑/Issue，说明变更内容与验证方式；
5. 至少一名维护者评审通过后合并。

## 提交信息

使用 Conventional Commits 风格：

```
feat(server): add project CRUD endpoints
fix(web): handle empty project list
docs(adr): record database compatibility decision
chore(ci): cache pnpm store
```

常见类型：`feat`、`fix`、`docs`、`refactor`、`test`、`chore`、`ci`。

## 代码规范

- **格式化与 Lint**：Biome（配置见 `biome.json`），提交前运行 `pnpm lint:fix`；
- **TypeScript**：strict 模式；避免 `any`，公共 API 必须有类型；
- **测试**：核心逻辑（校验、评分、diff、状态机、自愈验证）需要单元测试；新功能配套集成测试；
- **数据库**：迁移脚本版本化、可回滚；不依赖 PostgreSQL 18 独占特性（需兼容 16–19）；
- **对象存储**：只通过 S3 兼容接口访问，不调用 RustFS 专有接口；
- **AI 调用**：通过统一 AI Gateway；仅接入 API 模型（不接入本地模型）；生成结果必须带来源、模型、校验信息；
- **安全**：不提交密钥/凭证；执行器注意 SSRF、沙箱、脱敏。

## 文档贡献

- 目录职责与命名约定见 [docs/README.md](./docs/README.md)；
- 产品文档放 `docs/product/`，需求放 `docs/requirements/`，架构/技术方案放 `docs/architecture/`，路线图放 `docs/roadmap/`；
- 关键决策新增 ADR（模板见 [docs/adr/README.md](./docs/adr/README.md)）；
- 保持文档纯粹：一份文档只回答一类问题，跨类内容拆分并互相链接。

## Good First Issues

适合首次贡献者的任务清单（含文件定位与验收思路）见 [贡献者本地开发与测试指南 · Good First Issues](./docs/contributing/0001-本地开发与测试.md#5-good-first-issues)。欢迎在 Issue 中认领或提出新的入门任务。

## 许可证

提交贡献即表示你同意以 [Apache License 2.0](./LICENSE) 授权你的贡献。
