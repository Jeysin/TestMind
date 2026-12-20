import type { ProColumns } from '@ant-design/pro-components';
import { PageContainer, ProCard, ProTable } from '@ant-design/pro-components';
import { Tag } from 'antd';

interface MilestoneRow {
  key: string;
  milestone: string;
  goal: string;
  status: string;
}

const columns: ProColumns<MilestoneRow>[] = [
  { title: '里程碑', dataIndex: 'milestone', width: 180 },
  { title: '目标', dataIndex: 'goal' },
  {
    title: '状态',
    dataIndex: 'status',
    width: 120,
    render: (_, record) => (
      <Tag color={record.status === '已完成' ? 'green' : 'blue'}>{record.status}</Tag>
    ),
  },
];

const dataSource: MilestoneRow[] = [
  {
    key: 'M0',
    milestone: 'M0 准备与底座',
    goal: '仓库骨架、开源治理、基础设施验证、AI 生成最小验证',
    status: '已完成',
  },
  {
    key: 'M1',
    milestone: 'M1 平台底座与项目管理',
    goal: '认证、项目、成员、环境、RustFS 适配、队列、Web 外壳、CLI',
    status: '待开始',
  },
  {
    key: 'M2',
    milestone: 'M2 系统接入与 AI 生成',
    goal: 'OpenAPI / Git 接入、SystemModel、测试计划与接口用例生成',
    status: '待开始',
  },
];

export default function DashboardPage() {
  return (
    <PageContainer title="TestMind 工作台" subTitle="开源的 AI 原生测试资产平台">
      <ProCard gutter={16} wrap>
        <ProCard colSpan={{ xs: 24, md: 8 }} title="首期范围">
          AI 生成 · 接口 · 性能 · Web/桌面 UI 自愈 · 资产库 · 变更感知 · 项目/缺陷管理 · CLI
        </ProCard>
        <ProCard colSpan={{ xs: 24, md: 8 }} title="技术基线">
          React 19 + Ant Design Pro V6 · NestJS + Drizzle · PostgreSQL 16–19 · RustFS · BullMQ 6 ·
          k6 · Playwright
        </ProCard>
        <ProCard colSpan={{ xs: 24, md: 8 }} title="当前阶段">
          M0 已完成，准备进入 M1 平台底座与项目管理
        </ProCard>
      </ProCard>
      <ProCard title="里程碑" style={{ marginTop: 16 }}>
        <ProTable<MilestoneRow>
          columns={columns}
          dataSource={dataSource}
          search={false}
          pagination={false}
          options={false}
          toolBarRender={false}
        />
      </ProCard>
    </PageContainer>
  );
}
