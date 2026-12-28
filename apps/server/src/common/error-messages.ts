import { matchAcceptLanguage, normalizeLocale, type SupportedLocale } from '@testmind/shared';

/**
 * Resolves the UI locale of an API request for error messages.
 * Priority: explicit X-TestMind-Locale header > Accept-Language > instance default.
 */
export function resolveRequestLocale(
  headers: Record<string, string | string[] | undefined>,
  defaultLocale: SupportedLocale,
): SupportedLocale {
  const rawLocale = headers['x-testmind-locale'];
  const localeHeader = Array.isArray(rawLocale) ? rawLocale[0] : rawLocale;
  const explicit = normalizeLocale(localeHeader);
  if (explicit) return explicit;
  const rawAccept = headers['accept-language'];
  const accept = Array.isArray(rawAccept) ? rawAccept.join(',') : rawAccept;
  return matchAcceptLanguage(accept) ?? defaultLocale;
}

/** Chinese source messages -> English translations (used when the UI language is English). */
const ZH_TO_EN: Record<string, string> = {
  '请先在项目概览中配置 Git 仓库地址与分支':
    'Configure the Git repository URL and branch in the project overview first',
  '请先扫描 Git 仓库、导入 OpenAPI 或手工创建接口':
    'Scan a Git repository, import an OpenAPI document or add endpoints manually first',
  '当前项目还没有接口，请先补充接口列表': 'This project has no endpoints yet; add endpoints first',
  '请先导入 OpenAPI 或扫描代码生成系统画像，再生成 UI 用例':
    'Import an OpenAPI document or scan code to build the system model before generating UI cases',
  '仅支持编辑 UI 用例': 'Only UI cases can be edited',
  该自愈建议已处理: 'This self-healing proposal has already been processed',
  '关联用例已删除，无法应用建议':
    'The linked test case has been deleted; the proposal cannot be applied',
  自愈建议缺少有效的语义定位器:
    'The self-healing proposal does not contain a valid semantic locator',
  '该断言建议缺少可应用的期望值，请在用例编辑器中人工修改':
    'This assertion proposal has no applicable expected value; edit it manually in the case editor',
  '测试目标格式应为 host:port，例如 gitlab.example.com:443':
    'Target format must be host:port, for example gitlab.example.com:443',
  '测试目标端口范围为 1 - 65535，例如 gitlab.example.com:443':
    'Target port must be between 1 and 65535, for example gitlab.example.com:443',
  启用网络代理时必须填写代理主机地址: 'Proxy host is required when the network proxy is enabled',
  '代理主机只填写主机名或 IP，不要包含协议前缀、路径、空格或 @ 符号':
    'Enter only the proxy hostname or IP, without protocol prefix, path, spaces or @',
  填写代理密码时必须同时填写代理用户名:
    'A proxy username is required when a proxy password is provided',
  请先填写代理主机地址: 'Enter the proxy host address first',
  '网络代理密码无法解密，请在「设置 → 网络代理」中重新填写并保存':
    'The proxy password cannot be decrypted; re-enter and save it in Settings → Network Proxy',
  仅实例管理员可在设置中管理网络代理配置:
    'Only instance administrators can manage network proxy settings',
  仅实例管理员可在设置中测试网络代理配置:
    'Only instance administrators can test network proxy settings',
  仅实例管理员可在设置中管理模型配置:
    'Only instance administrators can manage model configurations',
  所选模型配置不存在或已停用: 'The selected model configuration does not exist or is disabled',
  '无效的 SSH 私钥：请粘贴完整的 OpenSSH 或 PEM 私钥内容':
    'Invalid SSH private key: paste a complete OpenSSH or PEM private key',
  '请输入 SSH 私钥内容': 'Enter the SSH private key',
  '无法为该用户生成 SSH 密钥': 'Unable to generate an SSH key for this user',
  '请先导入 OpenAPI 或扫描代码生成系统画像，再生成性能场景':
    'Import an OpenAPI document or scan code to build the system model before generating performance scenarios',
  请输入场景名称: 'Enter a scenario name',
  '请选择至少一个目标接口（targetEndpoints）':
    'Select at least one target endpoint (targetEndpoints)',
  '场景缺少可用的目标接口，无法生成脚本':
    'The scenario has no usable target endpoint; the script cannot be generated',
  脚本内容不能为空: 'Script content cannot be empty',
  '性能场景需先确认（approve）后才能运行':
    'A performance scenario must be approved before it can run',
  '请先创建环境并配置 baseUrl 后再运行性能场景':
    'Create an environment and configure baseUrl before running the performance scenario',
  '场景已删除，无法重试': 'The scenario has been deleted and cannot be retried',
  '只有已完成的运行才能生成 AI 解读': 'AI interpretation is only available for completed runs',
  '运行结果为空，无法生成解读': 'Run results are empty; interpretation cannot be generated',
  只有已完成的运行才能设为基线: 'Only completed runs can be set as a baseline',
  只有阈值达标的成功运行才能设为基线:
    'Only successful runs that pass all thresholds can be set as a baseline',
  '运行缺少关联场景，无法设为基线':
    'The run has no linked scenario and cannot be set as a baseline',
  '运行没有有效指标，无法设为基线': 'The run has no valid metrics and cannot be set as a baseline',
  '当前接口信息均已采集完整，无需 AI 补全':
    'All endpoint information is already complete; no AI completion is needed',
  '当前项目未配置可用的 AI 模型，请先在项目设置中关联模型配置后再使用 AI 补全接口模型':
    'No available AI model is configured for this project; associate a model configuration in project settings first',
  'AI 未生成有效的业务流，请补充提示词后重试':
    'AI did not generate valid business flows; adjust the prompt and retry',
  'AI 未生成有效的接口模型，请补充提示词后重试':
    'AI did not generate a valid endpoint model; adjust the prompt and retry',
  '暂无可用于生成套件的测试用例，请先创建或生成测试用例':
    'There are no test cases available for suite generation; create or generate test cases first',
  'AI 未生成有效的测试套件，请补充提示词后重试':
    'AI did not generate valid test suites; adjust the prompt and retry',
  '暂无可用于生成测试数据的接口或用例，请先导入接口或创建测试用例':
    'There are no endpoints or cases available for test data generation; import endpoints or create test cases first',
  'AI 未生成有效的测试数据，请补充提示词后重试':
    'AI did not generate valid test data; adjust the prompt and retry',
  '由 AI 结合接口信息与源码补全': 'Completed by AI from endpoint info and source code',
  '当前项目还没有接口，请先扫描 Git 仓库、导入 OpenAPI 或手工新建接口':
    'This project has no endpoints yet; scan a Git repository, import an OpenAPI document or add endpoints manually first',
  '未在仓库中识别到接口路由。当前支持 Java Spring / JAX-RS、Python FastAPI/Flask/Django、Go Gin/Echo/Fiber/Chi、Rust Actix/Axum/Rocket、C/C++ 主流框架以及 JS/TS Express/Fastify/NestJS':
    'No API routes were detected in the repository. Supported frameworks: Java Spring / JAX-RS, Python FastAPI/Flask/Django, Go Gin/Echo/Fiber/Chi, Rust Actix/Axum/Rocket, mainstream C/C++ frameworks and JS/TS Express/Fastify/NestJS',
  项目不存在: 'Project not found',
  '未生成有效的被测系统镜像（sut.image），请补充提示词后重试':
    'No valid SUT image (sut.image) was generated; refine the prompt and retry',
  '未生成有效的服务端口（sut.port），请补充提示词后重试':
    'No valid service port (sut.port) was generated; refine the prompt and retry',
};

/** Common English API messages -> Chinese translations (used when the UI language is Chinese). */
const EN_TO_ZH: Record<string, string> = {
  'Authentication required': '请先登录',
  'Invalid email or password': '邮箱或密码错误',
  'Validation failed': '参数校验失败',
  'Resource not found': '资源不存在',
  'Insufficient permissions': '权限不足',
  'Project not found': '项目不存在',
  'User not found': '用户不存在',
  'Email already registered': '该邮箱已被注册',
  'Not a member of this project': '你不是该项目成员',
  'Requires admin role or higher': '需要管理员及以上角色',
  'Initial admin has already been set up': '已完成初始化管理员设置',
  'Refresh token is invalid or revoked': '刷新令牌无效或已失效',
  'Invalid API token': '无效的 API Token',
  'API token expired': 'API Token 已过期',
  'API token not found': 'API Token 不存在',
  'Generation task not found': '生成任务不存在',
  'Unsupported task type': '不支持的任务类型',
  'Task has already finished': '任务已结束',
  'Only failed or cancelled tasks can be retried': '只有失败或已取消的任务可以重试',
};

const PATTERNS: Array<{
  pattern: RegExp;
  locale: SupportedLocale;
  replace: (...match: string[]) => string;
}> = [
  {
    pattern: /^步骤 (\d+) 不存在$/,
    locale: 'en-US',
    replace: (_all, step) => `Step ${step} does not exist`,
  },
  {
    pattern: /^步骤 (\d+) 没有可更新的定位器$/,
    locale: 'en-US',
    replace: (_all, step) => `Step ${step} has no locator that can be updated`,
  },
  {
    pattern: /^环境 "(.+)" 未配置 baseUrl$/,
    locale: 'en-US',
    replace: (_all, name) => `Environment "${name}" has no baseUrl configured`,
  },
  {
    pattern: /^克隆 Git 仓库失败：(.+)$/,
    locale: 'en-US',
    replace: (_all, detail) => `Failed to clone Git repository: ${detail}`,
  },
  {
    pattern: /^未知 Git 错误$/,
    locale: 'en-US',
    replace: () => 'Unknown Git error',
  },
];

export function localizeErrorMessage(message: string, locale: SupportedLocale): string {
  if (!message) return message;
  if (locale === 'en-US') {
    const direct = ZH_TO_EN[message];
    if (direct) return direct;
    for (const rule of PATTERNS) {
      if (rule.locale !== 'en-US') continue;
      const match = rule.pattern.exec(message);
      if (match) return rule.replace(...match);
    }
    return message;
  }
  return EN_TO_ZH[message] ?? message;
}
