import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history, useLocation, useParams } from '@umijs/max';
import { Button, Result, Space, Spin, Tabs, Tag } from 'antd';
import { useState } from 'react';
import { ProjectSyncTag } from '@/components/ProjectSyncTag';
import { projectsApi } from '@/services/api';
import { AuditTab } from './AuditTab';
import { DataSetsTab } from './DataSetsTab';
import { DefectsTab } from './DefectsTab';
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

function resolveTab(value: string | null): TabKey {
  return value && (TAB_KEYS as readonly string[]).includes(value) ? (value as TabKey) : 'overview';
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
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spin />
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
    <PageContainer
      title={project.name}
      subTitle={project.description}
      onBack={() => history.push('/projects')}
      tags={
        <Space size={6} wrap>
          <ProjectSyncTag status={overview.sync.status} sync={overview.sync} />
          <Tag>
            {(
              { owner: '所有者', admin: '管理员', member: '成员', viewer: '查看者' } as Record<
                string,
                string
              >
            )[role] ?? role}
          </Tag>
        </Space>
      }
    >
      <Tabs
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
    </PageContainer>
  );
}
