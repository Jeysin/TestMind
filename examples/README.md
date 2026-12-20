# Examples

本目录存放示例项目与评测夹具，用于：

- AI 生成最小验证（`pnpm verify:ai`）；
- 后续 M2 的 AI 生成评测（golden 集）；
- 仓库解析、变更影响分析、执行器与 E2E 的固定测试夹具。

## 内容

| 路径 | 说明 |
|---|---|
| `sample-openapi/todo-api.yaml` | 示例 OpenAPI 3.1 规范（Todo 资源） |
| `sample-openapi/bookstore-api.yaml` | 示例 OpenAPI 3.1 规范（Book / Order 资源） |
| `sample-repo/` | 最小示例代码仓库（路由与数据模型） |
| `sample-web-app/` | 零依赖示例 Web 应用（登录 + 待办 CRUD，支持 `normal` / `renamed` / `assert_changed` / `ai` 页面变体用于自愈演示） |
| `sample-electron-app/` | 示例 Electron 桌面应用（登录 + 待办 CRUD + 多窗口详情，支持 `normal` / `renamed` / `hierarchy_changed` / `ai` / `assert_changed` 变体；在目录内执行 `npm install` 安装 Electron） |
| `sample-windows-app/` | 示例 Windows 原生 WinForms 应用（.NET 8，登录 + 待办 CRUD + 多窗口详情，支持同样变体；`dotnet build -c Release` 构建，配合 Windows Agent 或模拟器使用） |
| `golden/eval-set.json` | golden 评测集：最低用例数、覆盖率与场景要求 |

## 演示走查（本地 / 自托管）

1. 按 [快速开始与自托管部署指南](../docs/guides/0009-快速开始与自托管部署.md) 启动服务并初始化管理员；
2. 创建项目后，在「接口列表」导入 `sample-openapi/todo-api.yaml`，或接入 `sample-repo/` 生成接口模型；
3. 在「测试计划」「接口列表」点击 AI 生成（未关联模型时使用确定性 fixture，结果可复现）；
4. 在「测试套件」创建套件并运行，在「测试报告」查看通过率、接口覆盖率、失败断言与证据；
5. 在「概览 → 变更同步」粘贴 `sample-openapi/todo-api-v2.yaml` 体验变更分析、更新建议与重跑受影响套件；
6. 在「UI 自动化」中：
   - Web：启动 `sample-web-app`（`node sample-web-app/server.mjs`），生成/运行 UI 用例并切换 `normal` / `renamed` / `assert_changed` 变体体验三层自愈；
   - Electron：进入 `sample-electron-app` 执行 `npm install` 安装 Electron，生成/运行桌面用例；
   - Windows 原生：`dotnet build -c Release sample-windows-app`，启动 Windows Agent 或模拟器执行桌面用例。

## 验证脚本

```bash
# 无 API Key：使用确定性 fixture 生成器验证"生成 → 校验 → 沙箱执行 → 去重/覆盖评分"管线
pnpm verify:ai

# 真实模型验证：在控制台「设置 → 模型配置」配置并关联模型后，运行 m2-smoke 或生成任务
# （模型配置加密存储在数据库中，不再通过环境变量读取）

# 全量 UI E2E（覆盖示例 OpenAPI、Web/Electron/Windows 示例应用、变更同步与缺陷闭环）
pnpm test:e2e

# 里程碑 API 冒烟（需启动本地服务端；可用 TESTMIND_SERVER_URL 指向其他地址）
node scripts/m1-smoke.mjs
node scripts/m2-smoke.mjs
node scripts/m3-smoke.mjs
node scripts/m4-smoke.mjs
node scripts/m5-smoke.mjs
node scripts/m6-smoke.mjs
node scripts/m7-smoke.mjs
node scripts/m8-smoke.mjs
```

脚本会把评测报告写入 `examples/golden/eval-report.json` 或 `.artifacts/`（已加入 `.gitignore`）。
