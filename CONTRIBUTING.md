# 贡献指南

感谢你愿意参与 TestMind！本文档说明本地开发、提交规范与评审流程。开始之前建议先阅读：

- [README.md](./README.md)
- [docs/README.md](./docs/README.md)（文档导航与编写约定）
- [docs/architecture/0001-产品架构设计.md](./docs/architecture/0001-产品架构设计.md)
- [docs/roadmap/0001-实施路线图.md](./docs/roadmap/0001-实施路线图.md)

## 本地开发

环境要求：Node.js ≥ 22、pnpm 12+、Git；桌面端与基础设施验证可选 Docker。

```bash
pnpm install
pnpm lint        # Biome 检查
pnpm typecheck   # TypeScript 类型检查
pnpm test        # Vitest 单元测试
pnpm build       # 全量构建
pnpm verify:ai   # AI 生成最小验证（无需 API Key）
```

## 开发流程

1. 从 `main` 创建分支，命名建议：`feat/<scope>-<short-desc>`、`fix/<scope>-<short-desc>`、`docs/<short-desc>`；
2. 对照 [0001-实施路线图](./docs/roadmap/0001-实施路线图.md) 的里程碑工作包开发，完成后更新对应 checkbox；
3. 提交前确保 `pnpm lint && pnpm typecheck && pnpm test && pnpm build` 通过；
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

## 许可证

提交贡献即表示你同意以 [Apache License 2.0](./LICENSE) 授权你的贡献。
