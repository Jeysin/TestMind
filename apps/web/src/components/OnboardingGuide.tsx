import { CheckCircleOutlined } from '@ant-design/icons';
import { Button, Card, Space, Steps } from 'antd';
import { t } from '@/i18n';
import type { ProjectOverview } from '@/services/api';
import styles from '../pages/project-detail/detail.module.css';

export function ProjectOnboardingGuide({
  overview,
  onNavigateTab,
}: {
  overview: ProjectOverview;
  onNavigateTab: (key: string) => void;
}) {
  const counts = overview.counts;
  if (counts.runs > 0) return null;

  const steps = [
    {
      key: 'endpoints',
      title: t('onboarding.step.model.title'),
      description: t('onboarding.step.model.desc'),
      done: counts.endpoints > 0,
    },
    {
      key: 'model',
      title: t('onboarding.step.associate.title'),
      description: t('onboarding.step.associate.desc'),
      done: Boolean(overview.modelConfig),
    },
    {
      key: 'generate',
      title: t('onboarding.step.generate.title'),
      description: t('onboarding.step.generate.desc'),
      done: counts.testPlans > 0 && counts.testCases > 0,
    },
    {
      key: 'run',
      title: t('onboarding.step.run.title'),
      description: t('onboarding.step.run.desc'),
      done: counts.suites > 0 && counts.runs > 0,
    },
    {
      key: 'report',
      title: t('onboarding.step.report.title'),
      description: t('onboarding.step.report.desc'),
      done: counts.runsSucceeded + counts.runsFailed > 0,
    },
  ];
  const doneCount = steps.filter((step) => step.done).length;
  const firstPending = steps.findIndex((step) => !step.done);

  let actionLabel = t('onboarding.action.endpoints');
  let action = () => onNavigateTab('endpoints');
  if (counts.endpoints === 0) {
    actionLabel = t('onboarding.action.endpoints');
    action = () => onNavigateTab('endpoints');
  } else if (counts.testPlans === 0) {
    actionLabel = t('onboarding.action.plans');
    action = () => onNavigateTab('test-plans');
  } else if (counts.testCases === 0) {
    actionLabel = t('onboarding.action.cases');
    action = () => onNavigateTab('endpoints');
  } else if (counts.runs === 0) {
    actionLabel = t('onboarding.action.suites');
    action = () => onNavigateTab('suites');
  } else {
    actionLabel = t('onboarding.action.runs');
    action = () => onNavigateTab('runs');
  }

  return (
    <Card
      size="small"
      className={styles.onboarding}
      title={t('onboarding.title')}
      extra={
        <span className={styles.onboardingPill}>
          <CheckCircleOutlined />
          {t('onboarding.done', { done: doneCount, total: steps.length })}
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
            {t('onboarding.action.associate')}
          </Button>
        )}
      </Space>
    </Card>
  );
}
