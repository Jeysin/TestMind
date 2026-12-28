import {
  ArrowLeftOutlined,
  BranchesOutlined,
  ClockCircleOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history, useLocation, useParams } from '@umijs/max';
import { Button, Result, Spin, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { formatDateTime, useI18n } from '@/i18n';
import { projectsApi } from '@/services/api';
import { AuditTab } from './AuditTab';
import { DataSetsTab } from './DataSetsTab';
import { DefectsTab } from './DefectsTab';
import styles from './detail.module.css';
import { EndpointsTab } from './EndpointsTab';
import { FlowsTab } from './FlowsTab';
import { IsolationTab } from './IsolationTab';
import { OverviewTab } from './OverviewTab';
import { PerfTab } from './PerfTab';
import { RunsTab } from './RunsTab';
import { SuitesTab } from './SuitesTab';
import { TestCasesTab } from './TestCasesTab';
import { TestPlansTab } from './TestPlansTab';
import { UiTab } from './UiTab';

const TAB_KEYS = [
  'overview',
  'endpoints',
  'flows',
  'test-plans',
  'test-cases',
  'suites',
  'data-sets',
  'perf',
  'ui',
  'isolation',
  'runs',
  'defects',
  'audit',
] as const;

type TabKey = (typeof TAB_KEYS)[number];

const ROLE_LABELS: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
  viewer: '查看者',
};

function resolveTab(value: string | null): TabKey {
  return value && (TAB_KEYS as readonly string[]).includes(value) ? (value as TabKey) : 'overview';
}

function shortRepoUrl(url: string): string {
  return url
    .replace(/^(?:https?|ssh):\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/\.git$/, '');
}

export default function ProjectDetailPage() {
  const { t } = useI18n();
  const { projectId } = useParams<{ projectId: string }>();
  const location = useLocation();
  const [activeKey, setActiveKey] = useState<TabKey>(() =>
    resolveTab(new URLSearchParams(location.search).get('tab')),
  );

  const overviewQuery = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => projectsApi.overview(projectId as string),
    enabled: Boolean(projectId),
  });

  if (!projectId) {
    return (
      <Result
        status="404"
        title={t('项目不存在')}
        extra={<Button onClick={() => history.push('/projects')}>{t('返回项目列表')}</Button>}
      />
    );
  }

  if (overviewQuery.isLoading) {
    return (
      <div className={styles.loading}>
        <Spin size="large" />
        <span>{t('正在加载项目资产…')}</span>
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <Result
        status="error"
        title={t('项目加载失败')}
        subTitle={(overviewQuery.error as Error)?.message}
        extra={<Button onClick={() => history.push('/projects')}>{t('返回项目列表')}</Button>}
      />
    );
  }

  const overview = overviewQuery.data;
  const project = overview.project;
  const role = overview.role ?? 'viewer';

  const navigateTab = (key: string) => {
    const next = resolveTab(key);
    setActiveKey(next);
    history.replace(`/projects/${projectId}${next === 'overview' ? '' : `?tab=${next}`}`);
  };

  return (
    <PageContainer title={false}>
      <div className={styles.page}>
        <header className={styles.head}>
          <div className={styles.headTop}>
            <button
              type="button"
              className={styles.backLink}
              onClick={() => history.push('/projects')}
            >
              <ArrowLeftOutlined />
              {t('项目列表')}
            </button>
            <span className={styles.headUpdated}>
              <ClockCircleOutlined />
              {t('更新于 {time}', { time: formatDateTime(project.updatedAt) })}
            </span>
          </div>

          <div className={styles.titleRow}>
            <h1 className={styles.title}>{project.name}</h1>
            <ProjectSyncTag status={overview.sync.status} sync={overview.sync} />
            <Tag>{t(ROLE_LABELS[role] ?? role)}</Tag>
          </div>

          {project.description && <p className={styles.desc}>{project.description}</p>}

          <div className={styles.meta}>
            {project.repoUrl && (
              <span className={styles.metaItem} title={project.repoUrl}>
                <BranchesOutlined />
                <span>{shortRepoUrl(project.repoUrl)}</span>
              </span>
            )}
            <span className={styles.metaItem}>
              <TeamOutlined />
              <span>{t('{count} 位成员', { count: overview.counts.members })}</span>
            </span>
            <span className={styles.metaItem}>
              {t('项目 ID · {id}', { id: projectId.slice(0, 8).toUpperCase() })}
            </span>
          </div>
        </header>

        <Tabs
          className="tm-project-tabs"
          activeKey={activeKey}
          onChange={navigateTab}
          items={[
            {
              key: 'overview',
              label: t('概览'),
              children: (
                <OverviewTab
                  projectId={projectId}
                  role={role}
                  overview={overview}
                  onNavigateTab={navigateTab}
                />
              ),
            },
            {
              key: 'endpoints',
              label: t('接口列表'),
              children: (
                <EndpointsTab projectId={projectId} role={role} onNavigateTab={navigateTab} />
              ),
            },
            {
              key: 'flows',
              label: t('业务流'),
              children: <FlowsTab projectId={projectId} role={role} onNavigateTab={navigateTab} />,
            },
            {
              key: 'test-plans',
              label: t('测试计划'),
              children: <TestPlansTab projectId={projectId} role={role} />,
            },
            {
              key: 'test-cases',
              label: t('测试用例'),
              children: (
                <TestCasesTab projectId={projectId} role={role} onNavigateTab={navigateTab} />
              ),
            },
            {
              key: 'suites',
              label: t('测试套件'),
              children: <SuitesTab projectId={projectId} role={role} />,
            },
            {
              key: 'data-sets',
              label: t('测试数据'),
              children: <DataSetsTab projectId={projectId} role={role} />,
            },
            {
              key: 'perf',
              label: t('性能测试'),
              children: <PerfTab projectId={projectId} role={role} />,
            },
            {
              key: 'ui',
              label: t('UI 自动化'),
              children: <UiTab projectId={projectId} role={role} />,
            },
            {
              key: 'isolation',
              label: t('依赖隔离'),
              children: <IsolationTab projectId={projectId} role={role} />,
            },
            {
              key: 'runs',
              label: t('测试报告'),
              children: <RunsTab projectId={projectId} role={role} />,
            },
            {
              key: 'defects',
              label: t('缺陷管理'),
              children: <DefectsTab projectId={projectId} role={role} />,
            },
            {
              key: 'audit',
              label: t('审计日志'),
              children: <AuditTab projectId={projectId} />,
            },
          ]}
        />
      </div>
    </PageContainer>
  );
}
