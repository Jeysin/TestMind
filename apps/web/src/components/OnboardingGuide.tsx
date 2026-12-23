import { CheckCircleOutlined } from '@ant-design/icons';
import { Button, Card, Space, Steps } from 'antd';
import { useI18n } from '@/i18n';
import type { ProjectOverview } from '@/services/api';
import styles from '../pages/project-detail/detail.module.css';

export function ProjectOnboardingGuide({
  overview,
  onNavigateTab,
}: {
  overview: ProjectOverview;
  onNavigateTab: (key: string) => void;
}) {
  const { t } = useI18n();
  const counts = overview.counts;
  if (counts.runs > 0) return null;

  const steps = [
    {
      key: 'endpoints',
      title: t('接入接口模型'),
      description: t('导入 OpenAPI 或接入 Git 仓库'),
      done: counts.endpoints > 0,
    },
    {
      key: 'model',
      title: t('关联 AI 模型（可选）'),
      description: t('未关联时回退确定性 fixture / 规则层'),
      done: Boolean(overview.modelConfig),
    },
    {
      key: 'generate',
      title: t('生成测试计划与用例'),
      description: t('AI 生成测试计划、接口用例与 UI 用例'),
      done: counts.testPlans > 0 && counts.testCases > 0,
    },
    {
      key: 'run',
      title: t('创建套件并运行'),
      description: t('接口 / 性能 / Web / 桌面 UI 统一执行'),
      done: counts.suites > 0 && counts.runs > 0,
    },
    {
      key: 'report',
      title: t('查看测试报告'),
      description: t('报告、覆盖率、缺陷与证据'),
      done: counts.runsSucceeded + counts.runsFailed > 0,
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const firstPending = steps.findIndex((step) => !step.done);

  let actionLabel = t('去接口列表接入');
  let action = () => onNavigateTab('endpoints');
  if (counts.endpoints === 0) {
    actionLabel = t('去接口列表接入');
    action = () => onNavigateTab('endpoints');
  } else if (counts.testPlans === 0) {
    actionLabel = t('去生成测试计划');
    action = () => onNavigateTab('test-plans');
  } else if (counts.testCases === 0) {
    actionLabel = t('去生成接口用例');
    action = () => onNavigateTab('endpoints');
  } else if (counts.runs === 0) {
    actionLabel = t('去创建套件并运行');
    action = () => onNavigateTab('suites');
  } else {
    actionLabel = t('查看测试报告');
    action = () => onNavigateTab('runs');
  }

  return (
    <Card
      size="small"
      className={styles.onboarding}
      title={t('快速开始')}
      extra={
        <span className={styles.onboardingPill}>
          <CheckCircleOutlined />
          {t('完成 {done}/{total}', { done: doneCount, total: steps.length })}
        </span>
      }
    >
      <Steps
        size="small"
        current={firstPending >= 0 ? firstPending : steps.length - 1}
        items={steps.map((step, index) => ({
          title: step.title,
          description: step.description,
          status: step.done ? 'finish' : index === firstPending ? 'process' : 'wait',
        }))}
      />
      <Space style={{ marginTop: 12 }} wrap>
        <Button type="primary" size="small" onClick={action}>
          {actionLabel}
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
