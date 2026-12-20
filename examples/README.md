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

## 验证脚本

```bash
# 无 API Key：使用确定性 fixture 生成器验证"生成 → 校验 → 沙箱执行 → 去重/覆盖评分"管线
pnpm verify:ai

# 有 API Key：可选调用 OpenAI-compatible 模型验证真实生成
TESTMIND_LLM_API_KEY=sk-... TESTMIND_LLM_BASE_URL=https://api.openai.com/v1 TESTMIND_LLM_MODEL=gpt-4.1 pnpm verify:ai
```

脚本会把评测报告写入 `examples/golden/eval-report.json`（已加入 `.gitignore`）。
