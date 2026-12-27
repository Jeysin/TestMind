import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { history, useLocation } from '@umijs/max';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Result,
  Select,
  Table,
  type TableProps,
  Tag,
} from 'antd';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  DEFECT_PRIORITY_META,
  DEFECT_SEVERITY_META,
  DEFECT_STATUS_META,
} from '@/constants/defects';
import { formatDateTime, t as translateText, useI18n } from '@/i18n';
import { enumColor, enumLabel } from '@/i18n/enums';
import { type GlobalListParams, globalApi, type Paginated } from '@/services/api';
import styles from './resources.module.css';

type ResourceKind =
  | 'flows'
  | 'endpoints'
  | 'test-plans'
  | 'test-cases'
  | 'suites'
  | 'data-sets'
  | 'perf'
  | 'ui'
  | 'runs'
  | 'defects'
  | 'audit';

type Row = Record<string, unknown> & { id: string; projectId: string; projectName: string };
type Columns = NonNullable<TableProps<Row>['columns']>;
type Column = Columns[number];

const PATH_TO_KIND: Record<string, ResourceKind> = {
  '/flows': 'flows',
  '/endpoints': 'endpoints',
  '/test-plans': 'test-plans',
  '/test-cases': 'test-cases',
  '/suites': 'suites',
  '/data-sets': 'data-sets',
  '/perf': 'perf',
  '/ui': 'ui',
  '/runs': 'runs',
  '/defects': 'defects',
  '/audit-logs': 'audit',
};

const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};

const RISK_META: Record<string, { label: string; color: string }> = {
  high: { label: '高', color: 'red' },
  medium: { label: '中', color: 'orange' },
  low: { label: '低', color: 'green' },
};

const CASE_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'default' },
  approved: { label: '已通过', color: 'green' },
  rejected: { label: '已拒绝', color: 'red' },
  archived: { label: '已归档', color: 'default' },
};

const PLAN_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'blue' },
  approved: { label: '已审批', color: 'green' },
  archived: { label: '已归档', color: 'default' },
};

const PERF_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'blue' },
  approved: { label: '已确认', color: 'green' },
  archived: { label: '已归档', color: 'default' },
};

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const LAST_RUN_META: Record<string, { label: string; color: string }> = {
  passed: { label: '通过', color: 'green' },
  failed: { label: '失败', color: 'red' },
  error: { label: '错误', color: 'orange' },
};

const CASE_TYPE_META: Record<string, { label: string; color: string }> = {
  api: { label: '接口', color: 'blue' },
  ui_web: { label: 'Web UI', color: 'cyan' },
  ui_desktop: { label: '桌面 UI', color: 'purple' },
};

const SUITE_TYPE_META: Record<string, { label: string; color: string }> = {
  smoke: { label: '冒烟', color: 'green' },
  regression: { label: '回归', color: 'blue' },
  custom: { label: '自定义', color: 'default' },
};

const PERF_TEMPLATE_META: Record<string, { label: string; color: string }> = {
  smoke: { label: '冒烟', color: 'cyan' },
  ramp: { label: '阶梯加压', color: 'blue' },
  peak: { label: '峰值', color: 'orange' },
  soak: { label: '稳定性', color: 'purple' },
};

const PLATFORM_LABELS: Record<string, string> = {
  web: 'Web',
  electron: 'Electron',
  windows: 'Windows',
  desktop: '桌面端',
};

interface FilterDef {
  key: 'status' | 'type' | 'method' | 'riskLevel' | 'platform' | 'severity';
  placeholder: string;
  options: Array<{ value: string; label: string }>;
}

interface ResourceConfig {
  kind: ResourceKind;
  title: string;
  subtitle: string;
  tab: string;
  searchPlaceholder: string;
  emptyText: string;
  filters?: FilterDef[];
  columns: Columns;
}

function optionsFromMeta(meta: Record<string, { label: string }>, keys?: string[]) {
  const list = keys ?? Object.keys(meta);
  return list.map((value) => ({ value, label: meta[value]?.label ?? value }));
}

function text(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-';
  return String(value);
}

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function metaTag(meta: Record<string, { label: string; color: string }>, value: unknown) {
  const key = String(value ?? '');
  const item = meta[key] ?? { label: key || '-', color: 'default' };
  return <Tag color={item.color}>{translateText(item.label)}</Tag>;
}

function scenarioTagsCell(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) return '-';
  return (
    <span className={styles.tagList}>
      {value.map((scenario) => {
        const key = String(scenario);
        return (
          <Tag key={key} color={enumColor('scenario', key)}>
            {enumLabel('scenario', key, translateText)}
          </Tag>
        );
      })}
    </span>
  );
}

function scenarioCell(value: unknown) {
  const key = value === undefined || value === null ? '' : String(value);
  if (!key) return '-';
  return <Tag color={enumColor('scenario', key)}>{enumLabel('scenario', key, translateText)}</Tag>;
}

function tagsCell(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) return '-';
  return (
    <span className={styles.tagList}>
      {value.slice(0, 4).map((tag) => (
        <Tag key={String(tag)} color="blue">
          {String(tag)}
        </Tag>
      ))}
      {value.length > 4 ? <Tag>+{value.length - 4}</Tag> : null}
    </span>
  );
}

function goProject(projectId: string, tab?: string) {
  history.push(`/projects/${projectId}${tab ? `?tab=${tab}` : ''}`);
}

function projectColumn(tab: string): Column {
  return {
    title: '所属项目',
    dataIndex: 'projectName',
    width: 170,
    render: (_value: unknown, record: Row) => (
      <Button
        type="link"
        size="small"
        className={styles.projectLink}
        onClick={() => goProject(record.projectId, tab)}
      >
        {record.projectName || translateText('未知项目')}
      </Button>
    ),
  };
}

function actionColumn(tab: string): Column {
  return {
    title: '操作',
    key: 'action',
    width: 88,
    fixed: 'right',
    render: (_value: unknown, record: Row) => (
      <Button type="link" size="small" onClick={() => goProject(record.projectId, tab)}>
        {translateText('查看')}
      </Button>
    ),
  };
}

function passRateText(stats: unknown): string {
  if (!stats || typeof stats !== 'object') return '-';
  const data = stats as Record<string, unknown>;
  const passRate = typeof data.passRate === 'number' ? data.passRate : null;
  if (passRate !== null) return `${Math.round(passRate * 100)}%`;
  const passed = Number(data.passed ?? 0);
  const failed = Number(data.failed ?? 0);
  const total = passed + failed;
  return total > 0 ? `${Math.round((passed / total) * 100)}%` : '-';
}

function runResultText(stats: unknown): string {
  if (!stats || typeof stats !== 'object') return '-';
  const data = stats as Record<string, unknown>;
  if (data.total === undefined) return '-';
  return `${Number(data.passed ?? 0)} / ${Number(data.total ?? 0)}`;
}

const RESOURCE_CONFIGS: Record<ResourceKind, ResourceConfig> = {
  flows: {
    kind: 'flows',
    title: '业务流',
    subtitle: '汇总所有可访问项目的业务流，可按项目筛选并进入项目查看详情',
    tab: 'flows',
    searchPlaceholder: '搜索业务流名称或描述',
    emptyText: '暂无业务流数据',
    filters: [{ key: 'riskLevel', placeholder: '风险等级', options: optionsFromMeta(RISK_META) }],
    columns: [
      {
        title: '业务流',
        dataIndex: 'name',
        width: 240,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('flows'),
      {
        title: '描述',
        dataIndex: 'description',
        width: 280,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '关联接口',
        key: 'endpointCount',
        width: 100,
        render: (_value: unknown, record: Row) => countOf(record.endpointRefs),
      },
      {
        title: '风险等级',
        dataIndex: 'riskLevel',
        width: 100,
        render: (value: unknown) => metaTag(RISK_META, value),
      },
      {
        title: '系统模型',
        key: 'model',
        width: 190,
        ellipsis: true,
        render: (_value: unknown, record: Row) =>
          record.modelTitle
            ? `${String(record.modelTitle)} · v${String(record.modelVersion ?? '-')}`
            : '-',
      },
      actionColumn('flows'),
    ],
  },
  endpoints: {
    kind: 'endpoints',
    title: '接口列表',
    subtitle: '汇总所有可访问项目最新系统模型中的接口，支持按项目、方法与风险筛选',
    tab: 'endpoints',
    searchPlaceholder: '搜索接口路径、摘要或操作 ID',
    emptyText: '暂无接口数据',
    filters: [
      {
        key: 'method',
        placeholder: '请求方法',
        options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => ({
          value,
          label: value,
        })),
      },
      { key: 'riskLevel', placeholder: '风险等级', options: optionsFromMeta(RISK_META) },
    ],
    columns: [
      {
        title: '方法',
        dataIndex: 'method',
        width: 90,
        render: (value: unknown) => (
          <Tag color={METHOD_COLORS[String(value)] ?? 'default'}>{text(value)}</Tag>
        ),
      },
      {
        title: '接口路径',
        dataIndex: 'path',
        width: 300,
        ellipsis: true,
        render: (value: unknown) => <code className={styles.code}>{text(value)}</code>,
      },
      projectColumn('endpoints'),
      {
        title: '摘要',
        dataIndex: 'summary',
        width: 240,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '标签',
        dataIndex: 'tags',
        width: 180,
        render: (value: unknown) => tagsCell(value),
      },
      {
        title: '风险等级',
        dataIndex: 'riskLevel',
        width: 100,
        render: (value: unknown) => metaTag(RISK_META, value),
      },
      {
        title: '来源',
        dataIndex: 'source',
        width: 90,
        render: (value: unknown) => text(value),
      },
      actionColumn('endpoints'),
    ],
  },
  'test-plans': {
    kind: 'test-plans',
    title: '测试计划',
    subtitle: '汇总所有可访问项目的测试计划，可按项目与状态筛选',
    tab: 'test-plans',
    searchPlaceholder: '搜索计划名称或摘要',
    emptyText: '暂无测试计划',
    filters: [
      { key: 'status', placeholder: '计划状态', options: optionsFromMeta(PLAN_STATUS_META) },
    ],
    columns: [
      {
        title: '计划名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('test-plans'),
      {
        title: '状态',
        dataIndex: 'status',
        width: 100,
        render: (value: unknown) => metaTag(PLAN_STATUS_META, value),
      },
      {
        title: '风险等级',
        dataIndex: 'riskLevel',
        width: 100,
        render: (value: unknown) => metaTag(RISK_META, value),
      },
      {
        title: '覆盖场景类型',
        key: 'scenarios',
        width: 200,
        render: (_value: unknown, record: Row) =>
          scenarioTagsCell((record.strategy as { scenarios?: unknown } | undefined)?.scenarios),
      },
      {
        title: '摘要',
        dataIndex: 'summary',
        width: 340,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('test-plans'),
    ],
  },
  'test-cases': {
    kind: 'test-cases',
    title: '测试用例',
    subtitle: '汇总所有可访问项目的接口与 UI 测试用例，可按项目、类型与状态筛选',
    tab: 'test-cases',
    searchPlaceholder: '搜索用例名称、描述或接口路径',
    emptyText: '暂无测试用例',
    filters: [
      { key: 'type', placeholder: '用例类型', options: optionsFromMeta(CASE_TYPE_META) },
      { key: 'status', placeholder: '用例状态', options: optionsFromMeta(CASE_STATUS_META) },
    ],
    columns: [
      {
        title: '用例名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('test-cases'),
      {
        title: '类型',
        dataIndex: 'type',
        width: 100,
        render: (value: unknown) => metaTag(CASE_TYPE_META, value),
      },
      {
        title: '场景类型',
        dataIndex: 'scenario',
        width: 120,
        render: (value: unknown) => scenarioCell(value),
      },
      {
        title: '接口',
        key: 'endpoint',
        width: 240,
        ellipsis: true,
        render: (_value: unknown, record: Row) =>
          record.method ? (
            <span>
              <Tag color={METHOD_COLORS[String(record.method)] ?? 'default'}>
                {String(record.method)}
              </Tag>
              <span className={styles.mono}>{text(record.path)}</span>
            </span>
          ) : (
            '-'
          ),
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (value: unknown) => metaTag(CASE_STATUS_META, value),
      },
      {
        title: '来源',
        dataIndex: 'source',
        width: 80,
        render: (value: unknown) => text(value),
      },
      {
        title: '版本',
        dataIndex: 'version',
        width: 72,
        render: (value: unknown) => (value ? `v${String(value)}` : '-'),
      },
      {
        title: '通过 / 运行',
        key: 'stats',
        width: 110,
        render: (_value: unknown, record: Row) =>
          `${Number(record.passCount ?? 0)} / ${Number(record.runCount ?? 0)}`,
      },
      {
        title: '最近运行',
        dataIndex: 'lastRunStatus',
        width: 100,
        render: (value: unknown) => (value ? metaTag(LAST_RUN_META, value) : '-'),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('test-cases'),
    ],
  },
  suites: {
    kind: 'suites',
    title: '测试套件',
    subtitle: '汇总所有可访问项目的测试套件，可按项目筛选',
    tab: 'suites',
    searchPlaceholder: '搜索套件名称或描述',
    emptyText: '暂无测试套件',
    columns: [
      {
        title: '套件名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('suites'),
      {
        title: '类型',
        dataIndex: 'type',
        width: 100,
        render: (value: unknown) => metaTag(SUITE_TYPE_META, value),
      },
      {
        title: '用例数',
        key: 'caseCount',
        width: 90,
        render: (_value: unknown, record: Row) => countOf(record.caseIds),
      },
      {
        title: '描述',
        dataIndex: 'description',
        width: 320,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('suites'),
    ],
  },
  'data-sets': {
    kind: 'data-sets',
    title: '测试数据',
    subtitle: '汇总所有可访问项目的测试数据集，可按项目筛选',
    tab: 'data-sets',
    searchPlaceholder: '搜索数据集名称或描述',
    emptyText: '暂无测试数据',
    columns: [
      {
        title: '数据集名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('data-sets'),
      {
        title: '数据行数',
        dataIndex: 'rowCount',
        width: 100,
        render: (value: unknown) => Number(value ?? 0),
      },
      {
        title: '描述',
        dataIndex: 'description',
        width: 340,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('data-sets'),
    ],
  },
  perf: {
    kind: 'perf',
    title: '性能测试',
    subtitle: '汇总所有可访问项目的性能测试场景，可按项目与状态筛选',
    tab: 'perf',
    searchPlaceholder: '搜索场景名称或描述',
    emptyText: '暂无性能测试场景',
    filters: [
      { key: 'status', placeholder: '场景状态', options: optionsFromMeta(PERF_STATUS_META) },
    ],
    columns: [
      {
        title: '场景名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('perf'),
      {
        title: '压测模板',
        dataIndex: 'template',
        width: 110,
        render: (value: unknown) => metaTag(PERF_TEMPLATE_META, value),
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 100,
        render: (value: unknown) => metaTag(PERF_STATUS_META, value),
      },
      {
        title: '目标接口数',
        key: 'targets',
        width: 110,
        render: (_value: unknown, record: Row) => countOf(record.targetEndpoints),
      },
      {
        title: '版本',
        dataIndex: 'version',
        width: 72,
        render: (value: unknown) => (value ? `v${String(value)}` : '-'),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('perf'),
    ],
  },
  ui: {
    kind: 'ui',
    title: 'UI 自动化',
    subtitle: '汇总所有可访问项目的 UI 自动化用例，可按项目、平台与状态筛选',
    tab: 'ui',
    searchPlaceholder: '搜索用例名称、描述或路径',
    emptyText: '暂无 UI 自动化用例',
    filters: [
      {
        key: 'platform',
        placeholder: '运行平台',
        options: Object.keys(PLATFORM_LABELS).map((value) => ({
          value,
          label: PLATFORM_LABELS[value],
        })),
      },
      { key: 'status', placeholder: '用例状态', options: optionsFromMeta(CASE_STATUS_META) },
    ],
    columns: [
      {
        title: '用例名称',
        dataIndex: 'name',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('ui'),
      {
        title: '平台',
        key: 'platform',
        width: 100,
        render: (_value: unknown, record: Row) => {
          const platform = record.platform
            ? String(record.platform)
            : record.type === 'ui_desktop'
              ? 'desktop'
              : 'web';
          return translateText(PLATFORM_LABELS[platform] ?? platform);
        },
      },
      {
        title: '启动路径',
        dataIndex: 'path',
        width: 260,
        ellipsis: true,
        render: (value: unknown) => <code className={styles.code}>{text(value)}</code>,
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (value: unknown) => metaTag(CASE_STATUS_META, value),
      },
      {
        title: '通过 / 运行',
        key: 'stats',
        width: 110,
        render: (_value: unknown, record: Row) =>
          `${Number(record.passCount ?? 0)} / ${Number(record.runCount ?? 0)}`,
      },
      {
        title: '自愈次数',
        dataIndex: 'healCount',
        width: 90,
        render: (value: unknown) => Number(value ?? 0),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('ui'),
    ],
  },
  runs: {
    kind: 'runs',
    title: '测试报告',
    subtitle: '汇总所有可访问项目的测试运行报告，可按项目与运行状态筛选',
    tab: 'runs',
    searchPlaceholder: '搜索运行名称',
    emptyText: '暂无测试报告',
    filters: [
      { key: 'status', placeholder: '运行状态', options: optionsFromMeta(RUN_STATUS_META) },
    ],
    columns: [
      {
        title: '报告名称',
        dataIndex: 'name',
        width: 280,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('runs'),
      {
        title: '状态',
        dataIndex: 'status',
        width: 100,
        render: (value: unknown) => metaTag(RUN_STATUS_META, value),
      },
      {
        title: '通过率',
        key: 'passRate',
        width: 90,
        render: (_value: unknown, record: Row) => passRateText(record.stats),
      },
      {
        title: '通过 / 总数',
        key: 'result',
        width: 110,
        render: (_value: unknown, record: Row) => runResultText(record.stats),
      },
      {
        title: '套件',
        dataIndex: 'suiteName',
        width: 160,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '触发方式',
        dataIndex: 'trigger',
        width: 100,
        render: (value: unknown) => text(value),
      },
      {
        title: '创建时间',
        dataIndex: 'createdAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('runs'),
    ],
  },
  defects: {
    kind: 'defects',
    title: '缺陷管理',
    subtitle: '汇总所有可访问项目的缺陷，可按项目、状态与严重程度筛选',
    tab: 'defects',
    searchPlaceholder: '搜索缺陷标题、描述或编号',
    emptyText: '暂无缺陷',
    filters: [
      { key: 'status', placeholder: '缺陷状态', options: optionsFromMeta(DEFECT_STATUS_META) },
      { key: 'severity', placeholder: '严重程度', options: optionsFromMeta(DEFECT_SEVERITY_META) },
    ],
    columns: [
      {
        title: '编号',
        dataIndex: 'code',
        width: 150,
        render: (value: unknown) => <span className={styles.mono}>{text(value)}</span>,
      },
      {
        title: '缺陷标题',
        dataIndex: 'title',
        width: 280,
        ellipsis: true,
        render: (value: unknown) => <span className={styles.nameCell}>{text(value)}</span>,
      },
      projectColumn('defects'),
      {
        title: '状态',
        dataIndex: 'status',
        width: 110,
        render: (value: unknown) => {
          const meta = DEFECT_STATUS_META[value as keyof typeof DEFECT_STATUS_META];
          return meta ? (
            <Tag color={meta.color}>{translateText(meta.label)}</Tag>
          ) : (
            <Tag>{text(value)}</Tag>
          );
        },
      },
      {
        title: '严重程度',
        dataIndex: 'severity',
        width: 100,
        render: (value: unknown) => {
          const meta = DEFECT_SEVERITY_META[value as keyof typeof DEFECT_SEVERITY_META];
          return meta ? (
            <Tag color={meta.color}>{translateText(meta.label)}</Tag>
          ) : (
            <Tag>{text(value)}</Tag>
          );
        },
      },
      {
        title: '优先级',
        dataIndex: 'priority',
        width: 90,
        render: (value: unknown) => {
          const meta = DEFECT_PRIORITY_META[value as keyof typeof DEFECT_PRIORITY_META];
          return meta ? (
            <Tag color={meta.color}>{translateText(meta.label)}</Tag>
          ) : (
            <Tag>{text(value)}</Tag>
          );
        },
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        width: 170,
        render: (value: unknown) => formatDateTime(value),
      },
      actionColumn('defects'),
    ],
  },
  audit: {
    kind: 'audit',
    title: '审计日志',
    subtitle: '汇总可访问项目的操作审计日志，可按项目筛选',
    tab: 'audit',
    searchPlaceholder: '搜索动作、资源类型或操作人',
    emptyText: '暂无审计日志',
    columns: [
      {
        title: '时间',
        dataIndex: 'createdAt',
        width: 175,
        render: (value: unknown) => formatDateTime(value),
      },
      {
        title: '所属项目',
        dataIndex: 'projectName',
        width: 170,
        render: (_value: unknown, record: Row) =>
          record.projectId ? (
            <Button
              type="link"
              size="small"
              className={styles.projectLink}
              onClick={() => goProject(String(record.projectId), 'audit')}
            >
              {record.projectName || translateText('未知项目')}
            </Button>
          ) : (
            <Tag>{translateText('实例级')}</Tag>
          ),
      },
      {
        title: '操作人',
        dataIndex: 'actorEmail',
        width: 200,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: '动作',
        dataIndex: 'action',
        width: 240,
        ellipsis: true,
        render: (value: unknown) => <Tag>{text(value)}</Tag>,
      },
      {
        title: '资源类型',
        dataIndex: 'resourceType',
        width: 130,
        render: (value: unknown) => text(value),
      },
      {
        title: '资源 ID',
        dataIndex: 'resourceId',
        width: 200,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
      {
        title: 'IP',
        dataIndex: 'ip',
        width: 130,
        render: (value: unknown) => text(value),
      },
      {
        title: 'Request ID',
        dataIndex: 'requestId',
        width: 220,
        ellipsis: true,
        render: (value: unknown) => text(value),
      },
    ],
  },
};

async function fetchList(kind: ResourceKind, params: GlobalListParams): Promise<Paginated<Row>> {
  switch (kind) {
    case 'flows':
      return (await globalApi.flows(params)) as unknown as Paginated<Row>;
    case 'endpoints':
      return (await globalApi.endpoints(params)) as unknown as Paginated<Row>;
    case 'test-plans':
      return (await globalApi.testPlans(params)) as unknown as Paginated<Row>;
    case 'test-cases':
      return (await globalApi.testCases(params)) as unknown as Paginated<Row>;
    case 'suites':
      return (await globalApi.suites(params)) as unknown as Paginated<Row>;
    case 'data-sets':
      return (await globalApi.dataSets(params)) as unknown as Paginated<Row>;
    case 'perf':
      return (await globalApi.perf(params)) as unknown as Paginated<Row>;
    case 'ui':
      return (await globalApi.uiCases(params)) as unknown as Paginated<Row>;
    case 'runs':
      return (await globalApi.runs(params)) as unknown as Paginated<Row>;
    case 'defects':
      return (await globalApi.defects(params)) as unknown as Paginated<Row>;
    case 'audit':
      return (await globalApi.auditLogs(params)) as unknown as Paginated<Row>;
  }
}

function ResourceList({ kind }: { kind: ResourceKind }) {
  const { t } = useI18n();
  const config = RESOURCE_CONFIGS[kind];
  const location = useLocation();
  const [projectId, setProjectId] = useState<string | undefined>(
    () => new URLSearchParams(location.search).get('projectId') ?? undefined,
  );
  const [keyword, setKeyword] = useState('');
  const deferredKeyword = useDeferredValue(keyword);
  const [filterValues, setFilterValues] = useState<Record<string, string | undefined>>({});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    const next = new URLSearchParams(location.search).get('projectId') ?? undefined;
    setProjectId((prev) => (prev === next ? prev : next));
  }, [location.search]);

  const projectsQuery = useQuery({
    queryKey: ['global-projects'],
    queryFn: globalApi.projects,
    staleTime: 30_000,
  });

  const params = useMemo<GlobalListParams>(
    () => ({
      projectId,
      q: deferredKeyword.trim() || undefined,
      ...filterValues,
      page,
      pageSize,
    }),
    [projectId, deferredKeyword, filterValues, page, pageSize],
  );

  const listQuery = useQuery({
    queryKey: ['global-list', kind, params],
    queryFn: () => fetchList(kind, params),
    placeholderData: keepPreviousData,
  });

  const updateProject = (value?: string) => {
    setProjectId(value);
    setPage(1);
    const nextSearch = new URLSearchParams(location.search);
    if (value) nextSearch.set('projectId', value);
    else nextSearch.delete('projectId');
    const qs = nextSearch.toString();
    history.replace(`${location.pathname}${qs ? `?${qs}` : ''}`);
  };

  const updateFilter = (key: string, value?: string) => {
    setFilterValues((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  };

  const projectOptions = (projectsQuery.data?.items ?? []).map((project) => ({
    value: project.id,
    label: project.name,
  }));

  const rows = (listQuery.data?.items ?? []) as Row[];
  const total = listQuery.data?.total ?? 0;
  const columns: Columns = config.columns.map((column) => ({
    ...column,
    title: typeof column.title === 'string' ? t(column.title) : column.title,
  }));
  const title = t(config.title);

  return (
    <PageContainer title={title} subTitle={t(config.subtitle)}>
      <div className={styles.page}>
        <div className={styles.toolbar}>
          <Select
            className={styles.projectSelect}
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('全部项目')}
            loading={projectsQuery.isLoading}
            options={projectOptions}
            value={projectId}
            onChange={(value) => updateProject(value)}
          />
          {(config.filters ?? []).map((filter) => (
            <Select
              key={filter.key}
              className={styles.filterSelect}
              allowClear
              placeholder={t(filter.placeholder)}
              options={filter.options.map((option) => ({
                ...option,
                label: t(option.label),
              }))}
              value={filterValues[filter.key]}
              onChange={(value) => updateFilter(filter.key, value)}
            />
          ))}
          <Input
            className={styles.search}
            allowClear
            prefix={<SearchOutlined />}
            placeholder={t(config.searchPlaceholder)}
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void listQuery.refetch()}>
            {t('刷新')}
          </Button>
          <span className={styles.spacer} />
          <span className={styles.count}>{t('共 {total} 条', { total })}</span>
        </div>

        {listQuery.isError ? (
          <Alert
            type="error"
            showIcon
            message={t('{title}加载失败', { title })}
            description={(listQuery.error as Error)?.message}
            action={
              <Button size="small" onClick={() => void listQuery.refetch()}>
                {t('重试')}
              </Button>
            }
          />
        ) : (
          <Card className={styles.tableCard}>
            <Table<Row>
              rowKey="id"
              size="middle"
              loading={listQuery.isLoading || listQuery.isFetching}
              dataSource={rows}
              columns={columns}
              scroll={{ x: 'max-content' }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={t(config.emptyText)}
                    style={{ padding: '16px 0' }}
                  />
                ),
              }}
              pagination={{
                current: page,
                pageSize,
                total,
                showSizeChanger: true,
                pageSizeOptions: [10, 20, 50, 100],
                showTotal: (count) => t('共 {total} 条', { total: count }),
                onChange: (nextPage, nextPageSize) => {
                  if (nextPageSize !== pageSize) {
                    setPageSize(nextPageSize);
                    setPage(1);
                  } else {
                    setPage(nextPage);
                  }
                },
              }}
            />
          </Card>
        )}
      </div>
    </PageContainer>
  );
}

export default function ResourcesPage() {
  const { t } = useI18n();
  const location = useLocation();
  const normalized = location.pathname.replace(/\/+$/, '') || '/';
  const kind = PATH_TO_KIND[normalized];

  if (!kind) {
    return (
      <Result
        status="404"
        title={t('页面不存在')}
        extra={<Button onClick={() => history.push('/workbench')}>{t('返回工作台')}</Button>}
      />
    );
  }

  return <ResourceList key={kind} kind={kind} />;
}
