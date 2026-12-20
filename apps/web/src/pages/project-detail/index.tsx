import { PageContainer } from '@ant-design/pro-components';
import { useQuery } from '@tanstack/react-query';
import { history, useParams } from '@umijs/max';
import { Button, Result, Spin, Tabs, Tag } from 'antd';
import { projectsApi } from '@/services/api';
import { AuditTab } from './AuditTab';
import { ChangesTab } from './ChangesTab';
import { DataSetsTab } from './DataSetsTab';
import { DefectsTab } from './DefectsTab';
import { EnvironmentSecretsTab } from './EnvironmentSecretsTab';
import { MembersTab } from './MembersTab';
import { ModelConfigsTab } from './ModelConfigsTab';
import { OverviewTab } from './OverviewTab';
import { PerfTab } from './PerfTab';
import { PlanningTab } from './PlanningTab';
import { RunsTab } from './RunsTab';
import { SuitesTab } from './SuitesTab';
import { SystemModelTab } from './SystemModelTab';
import { TestCasesTab } from './TestCasesTab';
import { TestPlansTab } from './TestPlansTab';
import { UiTab } from './UiTab';

export default function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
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

  return (
    <PageContainer
      title={project.name}
      subTitle={project.description}
      onBack={() => history.push('/projects')}
      tags={
        <Tag color={project.status === 'active' ? 'green' : 'default'}>
          {project.status === 'active' ? '进行中' : '已归档'}
        </Tag>
      }
    >
      <Tabs
        defaultActiveKey="overview"
        items={[
          {
            key: 'overview',
            label: '概览',
            children: <OverviewTab projectId={projectId} role={role} overview={overview} />,
          },
          {
            key: 'members',
            label: '成员',
            children: <MembersTab projectId={projectId} role={role} />,
          },
          {
            key: 'environment',
            label: '环境与密钥',
            children: <EnvironmentSecretsTab projectId={projectId} role={role} />,
          },
          {
            key: 'planning',
            label: '需求与迭代',
            children: <PlanningTab projectId={projectId} role={role} />,
          },
          {
            key: 'system-model',
            label: '系统画像',
            children: <SystemModelTab projectId={projectId} role={role} />,
          },
          {
            key: 'test-plans',
            label: '测试计划',
            children: <TestPlansTab projectId={projectId} role={role} />,
          },
          {
            key: 'test-cases',
            label: '接口用例',
            children: <TestCasesTab projectId={projectId} role={role} />,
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
            key: 'runs',
            label: '运行报告',
            children: <RunsTab projectId={projectId} role={role} />,
          },
          {
            key: 'defects',
            label: '缺陷管理',
            children: <DefectsTab projectId={projectId} role={role} />,
          },
          {
            key: 'changes',
            label: '变更同步',
            children: <ChangesTab projectId={projectId} role={role} />,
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
            key: 'models',
            label: '模型配置',
            children: <ModelConfigsTab projectId={projectId} role={role} />,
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
