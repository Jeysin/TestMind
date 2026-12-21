import { ArrowLeftOutlined, BranchesOutlined, ClockCircleOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history, useLocation, useParams } from '@umijs/max';
import { Button, Result, Spin, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { projectsApi } from '@/services/api';
import { AuditTab } from './AuditTab';
import { DataSetsTab } from './DataSetsTab';
import { DefectsTab } from './DefectsTab';
import styles from './detail.module.css';
import { EndpointsTab } from './EndpointsTab';
import { FlowsTab } from './FlowsTab';
import { OverviewTab } from './OverviewTab';
import { PerfTab } from './PerfTab';
import { RunsTab } from './RunsTab';
import { SuitesTab } from './SuitesTab';
import { TestCasesTab } from './TestCasesTab';
import { TestPlansTab } from './TestPlansTab';
import { UiTab } from './UiTab';

const TAB_KEYS = [
  'overview',
  'flows',
  'endpoints',
  'test-plans',
  'test-cases',
  'suites',
  'data-sets',
  'perf',
  'ui',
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

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

function shortRepoUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\.git$/, '');
}

export default function ProjectDetailPage() {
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
        title="项目不存在"
        extra={<Button onClick={() => history.push('/projects')}>返回项目列表</Button>}
      />
    );
  }

  if (overviewQuery.isLoading) {
    return (
      <div className={styles.loading}>
        <Spin size="large" />
        <span>正在加载项目资产…</span>
      </div>
    );
  }

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <Result
        status="error"
        title="项目加载失败"
        subTitle={(overviewQuery.error as Error)?.message}
        extra={<Button onClick={() => history.push('/projects')}>返回项目列表</Button>}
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
      <header className={styles.hero}>
        <div className={styles.heroGrid} aria-hidden="true" />
        <div className={styles.heroGlow} aria-hidden="true" />
        <div className={styles.heroRing} aria-hidden="true" />

        <div className={styles.heroTop}>
          <button
            type="button"
            className={styles.backBtn}
            onClick={() => history.push('/projects')}
          >
            <ArrowLeftOutlined />
            返回项目列表
          </button>
          <span className={styles.heroUpdated}>
            <ClockCircleOutlined />
            更新于 {formatTime(project.updatedAt)}
          </span>
        </div>

        <div className={styles.heroMain}>
          <span className={styles.heroEyebrow}>
            <span className={styles.heroDot} />
            PROJECT · {projectId.slice(0, 8).toUpperCase()}
          </span>
          <h1 className={styles.heroTitle}>{project.name}</h1>
          <p className={styles.heroDesc}>
            {project.description || '暂无项目描述，可在「编辑项目」中补充项目简介与 Git 仓库信息。'}
          </p>
          <div className={styles.heroTags}>
            <ProjectSyncTag status={overview.sync.status} sync={overview.sync} />
            <Tag>{ROLE_LABELS[role] ?? role}</Tag>
            {project.repoUrl && (
              <span className={styles.heroRepo} title={project.repoUrl}>
                <BranchesOutlined />
                <span>{shortRepoUrl(project.repoUrl)}</span>
              </span>
            )}
          </div>
        </div>
      </header>

      <div className={styles.tabsShell}>
        <Tabs
          className="tm-project-tabs"
          activeKey={activeKey}
          onChange={navigateTab}
          items={[
            {
              key: 'overview',
              label: '概览',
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
              key: 'flows',
              label: '业务流',
              children: <FlowsTab projectId={projectId} role={role} onNavigateTab={navigateTab} />,
            },
            {
              key: 'endpoints',
              label: '接口列表',
              children: (
                <EndpointsTab projectId={projectId} role={role} onNavigateTab={navigateTab} />
              ),
            },
            {
              key: 'test-plans',
              label: '测试计划',
              children: <TestPlansTab projectId={projectId} role={role} />,
            },
            {
              key: 'test-cases',
              label: '测试用例',
              children: (
                <TestCasesTab projectId={projectId} role={role} onNavigateTab={navigateTab} />
              ),
            },
            {
              key: 'suites',
              label: '测试套件',
              children: <SuitesTab projectId={projectId} role={role} />,
            },
            {
              key: 'data-sets',
              label: '测试数据',
              children: <DataSetsTab projectId={projectId} role={role} />,
            },
            {
              key: 'perf',
              label: '性能测试',
              children: <PerfTab projectId={projectId} role={role} />,
            },
            {
              key: 'ui',
              label: 'UI 自动化',
              children: <UiTab projectId={projectId} role={role} />,
            },
            {
              key: 'runs',
              label: '测试报告',
              children: <RunsTab projectId={projectId} role={role} />,
            },
            {
              key: 'defects',
              label: '缺陷管理',
              children: <DefectsTab projectId={projectId} role={role} />,
            },
            {
              key: 'audit',
              label: '审计日志',
              children: <AuditTab projectId={projectId} />,
            },
          ]}
        />
      </div>
    </PageContainer>
  );
}
