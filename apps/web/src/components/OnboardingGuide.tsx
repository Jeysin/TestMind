import { CheckCircleOutlined } from '@ant-design/icons';
import { Button, Card, Space, Steps } from 'antd';
import { useI18n } from '@/i18n';
import type { ProjectOverview } from '@/services/api';
import styles from '../pages/project-detail/detail.module.css';

interface GuideStep {
  key: string;
  title: string;
  description: string;
  done: boolean;
  optional?: boolean;
  hint: string;
}

export function ProjectOnboardingGuide({
  overview,
  onNavigateTab,
}: {
  overview: ProjectOverview;
  onNavigateTab: (key: string) => void;
}) {
  const { t } = useI18n();
  const counts = overview.counts;
  const hasCompletedRun = counts.runsSucceeded + counts.runsFailed > 0;
  if (hasCompletedRun) return null;

  const steps: GuideStep[] = [
    {
      key: 'endpoints',
      title: t('接入接口模型'),
      description: t('导入 OpenAPI 或接入 Git 仓库'),
      done: counts.endpoints > 0,
      hint: t('下一步：导入 OpenAPI 文档或接入 Git 仓库，沉淀可测试的接口模型。'),
    },
    {
      key: 'model',
      title: t('关联 AI 模型（可选）'),
      description: overview.modelConfig
        ? t('已关联模型，可启用 AI 生成')
        : t('未关联时回退确定性 fixture / 规则层'),
      done: Boolean(overview.modelConfig),
      optional: true,
      hint: t('可选：关联 AI 模型以启用 AI 生成，未关联时使用确定性 fixture / 规则层。'),
    },
    {
      key: 'plan',
      title: t('生成测试计划'),
      description: t('确定测试范围、策略与通过标准'),
      done: counts.testPlans > 0,
      hint: t('接口模型已就绪，下一步：生成测试计划，明确本次测试的范围、策略与通过标准。'),
    },
    {
      key: 'cases',
      title: t('生成测试用例'),
      description: t('AI 生成或手工创建接口 / UI 用例'),
      done: counts.testCases > 0,
      hint: t('测试计划已就绪，下一步：生成接口测试用例，支持 AI 生成或手工创建。'),
    },
    {
      key: 'run',
      title: t('创建套件并运行'),
      description: t('接口 / 性能 / Web / 桌面 UI 统一执行'),
      done: counts.suites > 0 && counts.runs > 0,
      hint: t('测试用例已就绪，下一步：将用例组织为测试套件并执行，即可获得执行结果。'),
    },
    {
      key: 'report',
      title: t('查看测试报告'),
      description: t('报告、覆盖率、缺陷与证据'),
      done: hasCompletedRun,
      hint: t('测试正在执行或已排队，前往「测试报告」查看运行进度与结果。'),
    },
  ];

  const requiredSteps = steps.filter((step) => !step.optional);
  const doneCount = requiredSteps.filter((step) => step.done).length;
  const pendingStep = steps.find((step) => !step.optional && !step.done);
  const firstPending = pendingStep ? steps.indexOf(pendingStep) : steps.length - 1;

  const actionByKey: Record<string, { label: string; tab: string }> = {
    endpoints: { label: t('去接口列表接入'), tab: 'endpoints' },
    plan: { label: t('去生成测试计划'), tab: 'test-plans' },
    cases: { label: t('去生成接口用例'), tab: 'test-cases' },
    run: { label: t('去创建套件并运行'), tab: 'suites' },
    report: { label: t('查看测试报告'), tab: 'runs' },
  };
  const actionKey = pendingStep?.key ?? 'report';
  const action = actionByKey[actionKey] ?? actionByKey.report;

  return (
    <Card
      size="small"
      className={styles.onboarding}
      title={t('快速开始')}
      extra={
        <span className={styles.onboardingPill}>
          <CheckCircleOutlined />
          {t('完成 {done}/{total}', { done: doneCount, total: requiredSteps.length })}
        </span>
      }
    >
      <Steps
        size="small"
        current={firstPending}
        items={steps.map((step, index) => ({
          title: step.title,
          description: step.description,
          status: step.done ? 'finish' : index === firstPending ? 'process' : 'wait',
        }))}
      />
      <div className={styles.onboardingHint}>{pendingStep?.hint ?? actionByKey.report.label}</div>
      <Space style={{ marginTop: 12 }} wrap>
        <Button type="primary" size="small" onClick={() => onNavigateTab(action.tab)}>
          {action.label}
        </Button>
        {!overview.modelConfig && (
          <Button
            size="small"
            onClick={() =>
              document.getElementById('overview-model-config')?.scrollIntoView({
                behavior: 'smooth',
                block: 'center',
              })
            }
          >
            {t('去关联模型')}
          </Button>
        )}
      </Space>
    </Card>
  );
}
