# AGENTS.md

本文件指导 AI Agent 在本仓库中的开发工作。开始任务前请先阅读本文件，以及 [README.md](./README.md)、[CONTRIBUTING.md](./CONTRIBUTING.md) 和相关 `docs/` 文档。

## 项目概览

TestMind 是开源的 AI 原生测试资产平台（Apache-2.0），面向中小企业与独立开发者，覆盖接口、性能与 UI/E2E（Web + 桌面端，支持自愈）的用例生成、执行、报告与资产沉淀。

- `apps/server`：NestJS REST API + 领域服务 + 内嵌队列 Worker（Drizzle / PostgreSQL、BullMQ、S3 兼容存储、AI Gateway、SSRF 防护、沙箱执行器）
- `apps/web`：React 19 + Ant Design Pro V6 控制台
- `apps/cli`：Commander.js CLI
- `apps/worker`：独立 Worker 预留骨架
- `packages/core`：领域模型、校验、OpenAPI diff 与影响分类
- `packages/ai`：AI Gateway、上下文构建、提示词与校验
- `packages/runner-*`：接口 / 性能（k6）/ Web UI（Playwright）/ 桌面 UI（Electron + Windows Agent）执行器
- `packages/shared`：共享类型与常量
- `agents/windows-ui-agent`：.NET 8 + FlaUI 的 Windows 原生 UI 自动化 Agent
- `deploy/`：Docker Compose、Dockerfile、nginx 配置与 `.env.example`
- `e2e/`、`scripts/`：Playwright 回归、里程碑冒烟、AI 评测与基础设施验证脚本
- `docs/`：产品、架构、ADR、需求、路线图与使用指南

## 常用命令

环境要求：Node.js >= 22、pnpm 12+。

```bash
pnpm install
cp deploy/.env.example deploy/.env   # 本地开发配置，deploy/.env 已被 gitignore

pnpm build          # 全量构建
pnpm dev            # 并行启动开发服务
pnpm lint           # Biome 检查
pnpm lint:fix       # Biome 自动修复
pnpm typecheck      # TypeScript 类型检查
pnpm test           # Vitest 单元测试
pnpm test:e2e       # Playwright E2E（需先安装 Chromium）

pnpm verify:compose # 校验 Compose 配置
pnpm verify:infra   # 验证 PostgreSQL / RustFS / Redis / BullMQ
pnpm verify:pg      # PostgreSQL 16-19 兼容性验证
pnpm verify:ai      # AI 生成最小验证（无需 API Key）
pnpm verify:licenses# 依赖许可证检查
```

涉及后端、类型或核心逻辑的改动，提交前至少确认 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 通过；涉及 UI 流程时运行相关 E2E；涉及依赖、部署或数据库时补充运行对应的 `verify:*` 脚本。

## 开发约定

- 遵循现有代码风格：Biome 格式化与 lint，TypeScript strict，避免 `any`，公共 API 必须有类型。
- 核心逻辑（校验、评分、diff、状态机、自愈验证等）需要补充单元测试；新功能配套集成测试或冒烟脚本。
- 数据库迁移放在 `apps/server/drizzle/`，需版本化并兼容 PostgreSQL 16-19（不依赖 PG 18 独占特性）。
- 对象存储仅通过 S3 兼容接口访问，不调用 RustFS 专有接口。
- AI 调用统一通过 AI Gateway；仅接入 API 模型（BYOK），不得接入本地模型；生成结果必须带来源、模型与校验信息。
- 安全约束：不引入绕过 SSRF 防护、沙箱、鉴权或脱敏的代码；不在日志、结果快照或错误信息中输出密钥与凭证。
- 文档按 `docs/README.md` 的目录职责维护；跨类内容拆分并互相链接。关键决策新增 ADR。
- 只做任务需要的改动，避免无关重构、格式化噪音与额外依赖。

## 提交规范

- 提交信息使用 Conventional Commits：`feat(scope): ...`、`fix(scope): ...`、`docs(scope): ...`、`chore(scope): ...`。
- 提交前检查 `git status` 与 `git diff --cached`，只包含本次任务相关文件。
- 不要擅自 push、重写历史或 force-push。

## 提交前隐私与密钥检查（强制）

**每次执行代码提交之前（包括 AI Agent 自动提交），都必须先完成以下隐私与密钥排查；未完成或发现问题未处理时，禁止提交。**

### 禁止进入仓库的内容

- 密码、API Key、Token、Refresh Token、JWT Secret、Master Key、私钥/证书（`.pem`、`.key`、`.p12`、`id_rsa` 等）、云厂商凭证
- `.env`、`.env.local`、`deploy/.env` 等本地环境文件及任何真实配置值
- 企业内部信息：内网/私有 IP、内网域名与主机名、SSH 目标与用户名、内部部署路径、VPN/跳板机信息
- 个人隐私：真实邮箱、手机号、身份证号、住址、本机绝对路径（如 `C:\Users\<name>`、`/home/<name>`）、聊天记录、客户数据、数据库导出
- 含上述信息的截图、日志、录屏、测试报告、构建产物

允许提交的内容仅限：`deploy/.env.example` 中明确的占位/开发默认值，以及测试中一眼可辨的假数据（如 `example.com`、`mock-token`、`demo-password`、`sk-smoke-...`）。不要用真实值替换这些占位符。

### 必做检查步骤

1. 查看暂存区改动，确认没有敏感文件（尤其是 `.env*`、密钥文件、日志、截图、导出数据）：
   ```bash
   git status --short
   git diff --cached --stat
   git diff --cached
   ```
2. 对暂存内容与仓库文件执行关键词/模式扫描（排除 `pnpm-lock.yaml`、`node_modules`、`dist` 等生成文件）：
   ```bash
   git grep -nE -e '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}' -- ':(exclude)pnpm-lock.yaml'
   git grep -nEi -e "(password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token)[[:space:]]*[:=][[:space:]]*[\"'][^\"']{4,}[\"']" -- ':(exclude)pnpm-lock.yaml'
   git grep -nE -e '\b10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\b|\b172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}\b|\b192\.168\.[0-9]{1,3}\.[0-9]{1,3}\b' -- ':(exclude)pnpm-lock.yaml'
   ```
   逐条确认命中项是否均为示例/测试假数据；重点关注新增文件与新增行。
3. 确认没有未跟踪或仅本地忽略的敏感文件被 `git add -f` 加入（`deploy/.env`、`.workbuddy/`、`.screenshots/` 等）。
4. 若发现任何真实敏感信息：
   - 立即停止提交并告知用户；
   - 从代码中移除/脱敏，必要时提醒用户轮换已泄露的凭证；
   - 如果敏感信息已进入 Git 历史或已推送远端，提醒用户评估使用 `git filter-repo` 等工具清理历史并强制推送——**历史重写与强制推送必须获得用户明确同意后才能执行**。

### 检查结果记录

提交前在回复中简要说明已执行隐私检查及结论（例如“已扫描暂存改动与敏感模式，未发现真实密钥/内网信息”）；若存在低风险示例值，说明其仅为测试占位。
