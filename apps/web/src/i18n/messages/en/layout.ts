export const enLayout: Record<string, string> = {
  // Umi 路由菜单名
  工作台: 'Workbench',
  项目管理: 'Projects',
  业务流: 'Business flows',
  接口列表: 'Endpoints',
  测试计划: 'Test plans',
  测试用例: 'Test cases',
  测试套件: 'Test suites',
  测试数据: 'Test data',
  性能测试: 'Performance tests',
  UI自动化: 'UI automation',
  测试报告: 'Test reports',
  缺陷管理: 'Defects',
  任务列表: 'Tasks',
  审计日志: 'Audit logs',
  成员管理: 'Members',
  设置: 'Settings',

  // LayoutRight
  未登录: 'Not signed in',
  实例管理员: 'Instance admin',
  团队成员: 'Team member',
  退出登录: 'Sign out',
  切换到浅色模式: 'Switch to light mode',
  切换到深色模式: 'Switch to dark mode',
  切换主题: 'Toggle theme',
  展开侧边栏: 'Expand sidebar',
  收起侧边栏: 'Collapse sidebar',

  // ProjectSyncTag
  未接入仓库: 'Repo not linked',
  '尚未关联 Git 仓库，当前仅基于接口文档或手工资产进行分析与测试。':
    'No Git repository is linked yet; analysis and testing currently rely only on API docs or manual assets.',
  待扫描仓库: 'Repo not scanned',
  '已配置 Git 仓库但尚未成功扫描，请进入项目「接口列表」点击「扫描 Git 仓库」。':
    'A Git repository is configured but has not been scanned successfully. Go to the project\'s "Endpoints" tab and click "Scan Git repository".',
  同步中: 'Syncing',
  '正在分析最新代码或接口变更，请稍候。': 'Analyzing the latest code or API changes, please wait.',
  已同步最新代码: 'Latest code synced',
  '最近一次扫描 Git 仓库或变更分析已成功，接口模型基于当前代码。':
    'The latest Git repository scan or change analysis succeeded; the API model is based on the current code.',
  有变更待同步: 'Changes pending sync',
  '检测到代码/接口变更或待处理的更新建议，请在概览的「变更同步」中处理。':
    'Code/API changes or pending update suggestions were detected. Handle them in "Change sync" on the overview.',
  同步失败: 'Sync failed',
  '最近一次扫描 Git 仓库或变更分析失败，请检查仓库地址、分支、网络连通性与 SSH 公钥配置后重试。':
    'The latest Git repository scan or change analysis failed. Check the repository URL, branch, network connectivity and SSH public key configuration, then retry.',
  '最近变更事件：{title}（{time}）': 'Latest change event: {title} ({time})',
  '待处理更新建议：{count} 条': 'Pending update suggestions: {count}',
  '最近扫描 Git 仓库：{time}': 'Last Git repository scan: {time}',
  '失败原因：{reason}': 'Failure reason: {reason}',

  // CreateProjectModal
  项目已创建: 'Project created',
  创建项目: 'Create project',
  请输入项目名称: 'Please enter a project name',
  '例如：订单系统': 'e.g. Order system',
  '可选：项目简介': 'Optional: project summary',
  'Git 分支（可选）': 'Git branch (optional)',
  '留空时使用仓库默认分支；后续扫描仓库时将直接使用这里的配置':
    'Leave empty to use the repository default branch; repository scans will use this setting',
  '例如：main': 'e.g. main',

  // GitRepoFields
  'Git 仓库地址不能包含账号或密码，请改用 SSH 地址并配置 SSH 公钥':
    'Git repository URL must not include a username or password. Use an SSH URL and configure an SSH public key instead',
  '请输入 HTTPS 地址（如 https://github.com/org/repo.git），不支持本地路径':
    'Please enter an HTTPS URL (e.g. https://github.com/org/repo.git); local paths are not supported',
  '请输入 SSH 地址（如 ssh://git@host:22/org/repo.git 或 git@host:org/repo.git），不支持本地路径':
    'Please enter an SSH URL (e.g. ssh://git@host:22/org/repo.git or git@host:org/repo.git); local paths are not supported',
  'SSH 公钥已复制': 'SSH public key copied',
  '复制失败，请手动选择公钥文本复制':
    'Copy failed. Please select the public key text and copy it manually',
  仓库协议: 'Repository protocol',
  'Git 仓库地址（{protocol}，可选）': 'Git repository URL ({protocol}, optional)',
  '例如 https://github.com/org/repo.git；不支持本地路径，也不要在地址中包含账号密码':
    'e.g. https://github.com/org/repo.git; local paths are not supported, and do not include a username or password in the URL',
  '例如 ssh://git@gitlab.example.com:8022/team/app.git 或 git@github.com:org/repo.git':
    'e.g. ssh://git@gitlab.example.com:8022/team/app.git or git@github.com:org/repo.git',
  '当前账号 SSH 公钥（请添加到 Git 仓库）':
    'Current account SSH public key (add it to the Git repository)',
  '每个成员使用自己的密钥；可在「设置 → SSH 密钥」中查看或修改。':
    'Each member uses their own key; view or change it in "Settings → SSH keys".',
  '请先将下方公钥添加到 Git 仓库的 Deploy Keys（或账号 SSH Keys），否则无法拉取代码':
    "Add the public key below to the Git repository's Deploy Keys (or the account's SSH Keys) first, otherwise code cannot be pulled",
  复制公钥: 'Copy public key',
  '未能获取当前账号 SSH 公钥，请前往「设置 → SSH 密钥」查看':
    'Failed to load the current account SSH public key. Go to "Settings → SSH keys" to view it',

  // AuthShell
  'AI 生成测试资产': 'AI-generated test assets',
  '从接口模型自动产出测试计划、接口用例与性能场景':
    'Automatically produce test plans, API cases and performance scenarios from the API model',
  全链路统一执行: 'Unified end-to-end execution',
  'API · 性能 · Web UI · 桌面 UI 一站式编排与运行':
    'One-stop orchestration and execution for API · performance · Web UI · desktop UI',
  变更感知与自愈: 'Change awareness and self-healing',
  '代码与接口变更驱动用例同步，失败证据完整可回溯':
    'Code and API changes drive case synchronization with full traceability of failure evidence',
  让测试资产: 'Test assets',
  随代码一起进化: 'evolve with your code',
  '接入 OpenAPI 与 Git 仓库，沉淀可演进的接口模型；AI 生成测试计划、用例与性能场景，一次编排、全链路执行、结果回流自愈。':
    'Connect OpenAPI and Git repositories to build an evolvable API model; AI generates test plans, cases and performance scenarios, orchestrated in one place, executed end to end, with results flowing back for self-healing.',
  'TestMind · 开源 AI 原生测试资产平台': 'TestMind · Open-source AI-native test asset platform',

  // OnboardingGuide
  快速开始: 'Quick start',
  '完成 {done}/{total}': '{done}/{total} completed',
  接入接口模型: 'Connect API model',
  '导入 OpenAPI 或接入 Git 仓库': 'Import OpenAPI or connect a Git repository',
  '关联 AI 模型（可选）': 'Link AI model (optional)',
  '已关联模型，可启用 AI 生成': 'Model linked, AI generation is available',
  '未关联时回退确定性 fixture / 规则层':
    'Falls back to the deterministic fixture / rule layer when not linked',
  '下一步：导入 OpenAPI 文档或接入 Git 仓库，沉淀可测试的接口模型。':
    'Next: import an OpenAPI document or connect a Git repository to build a testable API model.',
  '可选：关联 AI 模型以启用 AI 生成，未关联时使用确定性 fixture / 规则层。':
    'Optional: link an AI model to enable AI generation; otherwise the deterministic fixture / rule layer is used.',
  生成测试计划: 'Generate test plans',
  '确定测试范围、策略与通过标准': 'Define the test scope, strategy and pass criteria',
  '接口模型已就绪，下一步：生成测试计划，明确本次测试的范围、策略与通过标准。':
    'The API model is ready. Next: generate a test plan with clear scope, strategy and pass criteria.',
  生成测试计划与用例: 'Generate test plans and cases',
  'AI 生成测试计划、接口用例与 UI 用例': 'AI generates test plans, API cases and UI cases',
  生成测试用例: 'Generate test cases',
  'AI 生成或手工创建接口 / UI 用例': 'Generate API / UI cases with AI or create them manually',
  '测试计划已就绪，下一步：生成接口测试用例，支持 AI 生成或手工创建。':
    'The test plan is ready. Next: generate API test cases with AI or create them manually.',
  '测试用例已就绪，下一步：将用例组织为测试套件并执行，即可获得执行结果。':
    'Test cases are ready. Next: organize them into a suite and run it to get results.',
  '测试正在执行或已排队，前往「测试报告」查看运行进度与结果。':
    'Tests are queued or running. Go to Test reports to check progress and results.',
  创建套件并运行: 'Create a suite and run it',
  '接口 / 性能 / Web / 桌面 UI 统一执行':
    'Unified execution for API / performance / Web / desktop UI',
  查看测试报告: 'View test report',
  '报告、覆盖率、缺陷与证据': 'Reports, coverage, defects and evidence',
  去接口列表接入: 'Go to endpoints',
  去生成测试计划: 'Generate test plans',
  去生成接口用例: 'Generate API cases',
  去创建套件并运行: 'Create a suite and run',
  去关联模型: 'Link a model',

  // AppErrorBoundary / 404
  页面渲染出错: 'Page render failed',
  '发生了意外错误，请刷新页面重试；若问题持续存在，请查看服务端日志。':
    'An unexpected error occurred. Refresh the page and try again; if the problem persists, check the server logs.',
  刷新页面: 'Refresh page',
  页面不存在: 'Page not found',
  '你访问的页面可能已被移动或删除。': 'The page you visited may have been moved or deleted.',
  返回项目管理: 'Back to projects',
};
