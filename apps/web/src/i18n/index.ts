export type Locale = 'zh-CN';

const catalogs: Record<Locale, Record<string, string>> = {
  'zh-CN': {
    'onboarding.title': '快速开始',
    'onboarding.done': '完成 {done}/{total}',
    'onboarding.step.model.title': '接入接口模型',
    'onboarding.step.model.desc': '扫描 Git 仓库、导入 OpenAPI 或手工新建接口',
    'onboarding.step.associate.title': '关联 AI 模型（可选）',
    'onboarding.step.associate.desc': '未关联时回退确定性 fixture / 规则层',
    'onboarding.step.generate.title': '生成测试计划与用例',
    'onboarding.step.generate.desc': 'AI 生成测试计划、接口用例与 UI 用例',
    'onboarding.step.run.title': '创建套件并运行',
    'onboarding.step.run.desc': '接口 / 性能 / Web / 桌面 UI 统一执行',
    'onboarding.step.report.title': '查看测试报告',
    'onboarding.step.report.desc': '报告、覆盖率、缺陷与证据',
    'onboarding.action.endpoints': '去接口列表接入',
    'onboarding.action.plans': '去生成测试计划',
    'onboarding.action.cases': '去生成接口用例',
    'onboarding.action.suites': '去创建套件并运行',
    'onboarding.action.runs': '查看测试报告',
    'onboarding.action.associate': '去关联模型',
    'projects.empty.title': '还没有项目',
    'projects.empty.desc':
      '按以下步骤开始你的第一次测试：创建项目 → 接入 OpenAPI / Git → 生成用例 → 运行并查看报告',
    'projects.empty.create': '创建第一个项目',
    'notFound.title': '页面不存在',
    'notFound.desc': '你访问的页面可能已被移动或删除。',
    'notFound.back': '返回项目管理',
    'error.title': '页面渲染出错',
    'error.desc': '发生了意外错误，请刷新页面重试；若问题持续存在，请查看服务端日志。',
    'error.reload': '刷新页面',
  },
};

let currentLocale: Locale = 'zh-CN';

export function setLocale(locale: Locale): void {
  currentLocale = locale;
}

export function getLocale(): Locale {
  return currentLocale;
}

export function t(key: string, vars?: Record<string, string | number>): string {
  const template = catalogs[currentLocale][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}
