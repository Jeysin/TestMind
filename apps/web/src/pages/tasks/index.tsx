import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { history, useLocation } from '@umijs/max';
import type { TableProps } from 'antd';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  message,
  Progress,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useDeferredValue, useMemo, useState } from 'react';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel } from '@/i18n/enums';
import {
  type GenerationTask,
  type GlobalGenerationTask,
  generationApi,
  globalApi,
} from '@/services/api';

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const TASK_TYPE_LABEL: Record<GenerationTask['type'], string> = {
  test_plan: '生成测试计划',
  api_cases: '生成接口用例',
  test_suites: '生成测试套件',
  test_data_sets: '生成测试数据',
  business_flows: '生成业务流',
  endpoint_schemas: 'AI 补全接口模型',
};

const TASK_TYPE_OPTIONS = Object.entries(TASK_TYPE_LABEL).map(([value, label]) => ({
  value,
  label,
}));

const TASK_STATUS_META: Record<GenerationTask['status'], { label: string; color: string }> = {
  pending: { label: '等待中', color: 'default' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const TASK_STATUS_OPTIONS = Object.entries(TASK_STATUS_META).map(([value, meta]) => ({
  value,
  label: meta.label,
}));

function displayError(error: string | null | undefined, t: Translate): string {
  if (!error) return t('任务执行失败，未返回具体失败原因');
  const cleaned = error
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || error;
}

function taskResultSummary(record: GenerationTask, t: Translate): string {
  if (record.status === 'pending') return t('等待执行');
  if (record.status === 'running') return record.stage || t('执行中');
  if (record.status === 'cancelled') return t('任务已取消');
  if (record.status === 'failed') return displayError(record.error, t);
  const result = record.result ?? {};
  if (record.type === 'test_plan' && result.planId) {
    const riskLevel = result.riskLevel ? String(result.riskLevel) : '';
    return t('计划已生成（{riskLevel}）', {
      riskLevel: riskLevel ? enumLabel('riskLevel', riskLevel, t) : '-',
    });
  }
  if (record.type === 'api_cases') {
    return t('生成 {generated} / 采纳候选 {saved} / 拒绝 {rejected}', {
      generated: result.generatedCount ?? 0,
      saved: result.savedCount ?? 0,
      rejected: result.rejectedCount ?? 0,
    });
  }
  if (record.type === 'test_suites') {
    return t('生成并保存 {count} 个套件', { count: result.savedCount ?? 0 });
  }
  if (record.type === 'test_data_sets') {
    return t('生成并保存 {count} 个数据集', { count: result.savedCount ?? 0 });
  }
  if (record.type === 'business_flows') {
    return t('分析并生成 {count} 条业务流（模型 v{version}）', {
      count: result.savedCount ?? 0,
      version: result.modelVersion ?? '-',
    });
  }
  if (record.type === 'endpoint_schemas') {
    const updated = Number(result.updatedCount ?? 0);
    const remaining = Number(result.remainingCount ?? 0);
    if (updated > 0) {
      return remaining > 0
        ? t(
            '补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），仍有 {remaining} 个待补全',
            {
              updated,
              version: result.modelVersion ?? '-',
              remaining,
            },
          )
        : t('补全 {updated} 个接口的请求参数 / 数据模型（模型 v{version}），已全部补全', {
            updated,
            version: result.modelVersion ?? '-',
          });
    }
    return String(result.message ?? t('接口模型已完整'));
  }
  return '-';
}

export default function TasksPage() {
  const { t } = useI18n();
  const location = useLocation();
  const queryClient = useQueryClient();
  const initialParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const [projectId, setProjectId] = useState<string | undefined>(
    initialParams.get('projectId') ?? undefined,
  );
  const [statusFilter, setStatusFilter] = useState<string | undefined>(
    initialParams.get('status') ?? undefined,
  );
  const [typeFilter, setTypeFilter] = useState<string | undefined>(
    initialParams.get('type') ?? undefined,
  );
  const [keyword, setKeyword] = useState('');
  const deferredKeyword = useDeferredValue(keyword);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ['global-projects'],
    queryFn: () => globalApi.projects(),
    staleTime: 30_000,
  });

  const listQuery = useQuery({
    queryKey: [
      'global-tasks',
      projectId,
      statusFilter,
      typeFilter,
      deferredKeyword,
      page,
      pageSize,
    ],
    queryFn: () =>
      globalApi.tasks({
        projectId,
        status: statusFilter,
        type: typeFilter,
        q: deferredKeyword.trim() || undefined,
        page,
        pageSize,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((item) => item.status === 'pending' || item.status === 'running')
        ? 2000
        : false;
    },
  });

  const rows = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  const detailQuery = useQuery({
    queryKey: ['global-task', selectedTaskId],
    queryFn: () => globalApi.task(selectedTaskId as string),
    enabled: Boolean(selectedTaskId),
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && (data.status === 'pending' || data.status === 'running') ? 2000 : false;
    },
  });

  const selectedTask: GlobalGenerationTask | undefined = selectedTaskId
    ? (detailQuery.data ?? rows.find((item) => item.id === selectedTaskId))
    : undefined;

  const cancelMutation = useMutation({
    mutationFn: (task: GlobalGenerationTask) => generationApi.cancelTask(task.projectId, task.id),
    onSuccess: () => {
      message.success(t('已取消任务'));
      queryClient.invalidateQueries({ queryKey: ['global-tasks'] });
      queryClient.invalidateQueries({ queryKey: ['global-task'] });
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('取消任务失败'));
    },
  });

  const retryMutation = useMutation({
    mutationFn: (task: GlobalGenerationTask) => generationApi.retryTask(task.projectId, task.id),
    onSuccess: () => {
      message.success(t('已重新提交任务'));
      queryClient.invalidateQueries({ queryKey: ['global-tasks'] });
      queryClient.invalidateQueries({ queryKey: ['global-task'] });
    },
    onError: (error: unknown) => {
      message.error(error instanceof Error ? error.message : t('重试任务失败'));
    },
  });

  const projectOptions = (projectsQuery.data?.items ?? []).map((project) => ({
    label: project.name,
    value: project.id,
  }));

  const columns: TableProps<GlobalGenerationTask>['columns'] = [
    {
      title: t('任务类型'),
      dataIndex: 'type',
      width: 150,
      render: (value: GenerationTask['type']) => t(TASK_TYPE_LABEL[value] ?? value),
    },
    {
      title: t('所属项目'),
      dataIndex: 'projectName',
      width: 170,
      render: (_: string, record) => (
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          onClick={(event) => {
            event.stopPropagation();
            history.push(`/projects/${record.projectId}`);
          }}
        >
          {record.projectName || t('未知项目')}
        </Button>
      ),
    },
    {
      title: t('状态'),
      dataIndex: 'status',
      width: 100,
      render: (value: GenerationTask['status']) => {
        const meta = TASK_STATUS_META[value];
        return <Tag color={meta.color}>{t(meta.label)}</Tag>;
      },
    },
    {
      title: t('进度 / 阶段'),
      key: 'progress',
      width: 190,
      render: (_, record) => (
        <div>
          <Progress
            percent={record.progress}
            size="small"
            status={
              record.status === 'failed'
                ? 'exception'
                : record.status === 'succeeded'
                  ? 'success'
                  : record.status === 'running'
                    ? 'active'
                    : 'normal'
            }
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {record.stage || '-'}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: t('执行结果 / 失败原因'),
      key: 'summary',
      width: 340,
      render: (_, record) => {
        const summary = taskResultSummary(record, t);
        return (
          <Typography.Text
            type={record.status === 'failed' ? 'danger' : 'secondary'}
            ellipsis={{ tooltip: summary }}
            style={{ maxWidth: 320 }}
          >
            {summary}
          </Typography.Text>
        );
      },
    },
    {
      title: t('模型'),
      key: 'model',
      width: 170,
      render: (_, record) =>
        record.provider && record.model ? `${record.provider} / ${record.model}` : '-',
    },
    {
      title: t('创建时间'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('操作'),
      key: 'action',
      width: 100,
      fixed: 'right',
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          onClick={(event) => {
            event.stopPropagation();
            setSelectedTaskId(record.id);
          }}
        >
          {t('查看详情')}
        </Button>
      ),
    },
  ];

  const input = selectedTask?.input ?? {};
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  const extraInput = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'prompt'));
  const result = selectedTask?.result ?? {};
  const hasResult = Object.keys(result).length > 0;

  return (
    <PageContainer
      title={t('任务列表')}
      subTitle={t('汇总所有可访问项目的 AI 生成与补全任务，可查看执行进度、结果与失败原因')}
    >
      <Card>
        <Space wrap style={{ marginBottom: 12 }}>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('全部项目')}
            style={{ width: 200 }}
            value={projectId}
            onChange={(value) => {
              setProjectId(value);
              setPage(1);
            }}
            options={projectOptions}
          />
          <Select
            allowClear
            placeholder={t('任务状态')}
            style={{ width: 140 }}
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value);
              setPage(1);
            }}
            options={TASK_STATUS_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.label),
            }))}
          />
          <Select
            allowClear
            placeholder={t('任务类型')}
            style={{ width: 180 }}
            value={typeFilter}
            onChange={(value) => {
              setTypeFilter(value);
              setPage(1);
            }}
            options={TASK_TYPE_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.label),
            }))}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder={t('搜索项目 / 阶段 / 失败原因')}
            style={{ width: 260 }}
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
          />
          <Button
            icon={<ReloadOutlined />}
            loading={listQuery.isFetching}
            onClick={() => {
              listQuery.refetch();
              if (selectedTaskId) detailQuery.refetch();
            }}
          >
            {t('刷新')}
          </Button>
          <Typography.Text type="secondary">{t('共 {total} 个任务', { total })}</Typography.Text>
        </Space>

        <Table<GlobalGenerationTask>
          rowKey="id"
          size="small"
          loading={listQuery.isLoading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1380 }}
          locale={{ emptyText: t('暂无任务') }}
          onRow={(record) => ({
            onClick: () => setSelectedTaskId(record.id),
            style: { cursor: 'pointer' },
          })}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (count) => t('共 {count} 个任务', { count }),
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      </Card>

      <Drawer
        open={Boolean(selectedTaskId)}
        width={760}
        title={t('任务详情')}
        onClose={() => setSelectedTaskId(null)}
        extra={
          selectedTask ? (
            <Space>
              <Button
                size="small"
                onClick={() => history.push(`/projects/${selectedTask.projectId}`)}
              >
                {t('前往项目')}
              </Button>
              {(selectedTask.status === 'pending' || selectedTask.status === 'running') && (
                <Button
                  size="small"
                  danger
                  loading={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(selectedTask)}
                >
                  {t('取消任务')}
                </Button>
              )}
              {(selectedTask.status === 'failed' || selectedTask.status === 'cancelled') && (
                <Button
                  size="small"
                  type="primary"
                  loading={retryMutation.isPending}
                  onClick={() => retryMutation.mutate(selectedTask)}
                >
                  {t('重试任务')}
                </Button>
              )}
            </Space>
          ) : null
        }
      >
        {detailQuery.isLoading && !selectedTask ? (
          <Skeleton active />
        ) : selectedTask ? (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            {selectedTask.status === 'failed' && (
              <Alert
                type="error"
                showIcon
                message={t('任务执行失败')}
                description={
                  <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {displayError(selectedTask.error, t)}
                  </div>
                }
              />
            )}
            {selectedTask.status === 'cancelled' && (
              <Alert
                type="info"
                showIcon
                message={t('任务已取消')}
                description={t('该任务在完成前被取消，可点击右上角「重试任务」重新执行。')}
              />
            )}
            {detailQuery.error && (
              <Alert
                type="warning"
                showIcon
                message={t('任务详情刷新失败')}
                description={
                  detailQuery.error instanceof Error ? detailQuery.error.message : t('请稍后重试')
                }
              />
            )}

            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label={t('任务类型')}>
                {t(TASK_TYPE_LABEL[selectedTask.type] ?? selectedTask.type)}
              </Descriptions.Item>
              <Descriptions.Item label={t('状态')}>
                <Tag color={TASK_STATUS_META[selectedTask.status].color}>
                  {t(TASK_STATUS_META[selectedTask.status].label)}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('所属项目')} span={2}>
                <Button
                  type="link"
                  size="small"
                  style={{ paddingInline: 0 }}
                  onClick={() => history.push(`/projects/${selectedTask.projectId}`)}
                >
                  {selectedTask.projectName || t('未知项目')}
                </Button>
              </Descriptions.Item>
              <Descriptions.Item label={t('进度')}>
                <Progress
                  percent={selectedTask.progress}
                  size="small"
                  status={
                    selectedTask.status === 'failed'
                      ? 'exception'
                      : selectedTask.status === 'succeeded'
                        ? 'success'
                        : selectedTask.status === 'running'
                          ? 'active'
                          : 'normal'
                  }
                />
              </Descriptions.Item>
              <Descriptions.Item label={t('阶段')}>{selectedTask.stage || '-'}</Descriptions.Item>
              <Descriptions.Item label={t('创建时间')}>
                {formatDateTime(selectedTask.createdAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('完成时间')}>
                {formatDateTime(selectedTask.finishedAt)}
              </Descriptions.Item>
              <Descriptions.Item label={t('模型服务')}>
                {[selectedTask.provider, selectedTask.model].filter(Boolean).join(' / ') || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('提示词版本')}>
                {selectedTask.promptVersion || '-'}
              </Descriptions.Item>
              {prompt && (
                <Descriptions.Item label={t('自定义提示词')} span={2}>
                  <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{prompt}</Typography.Text>
                </Descriptions.Item>
              )}
              {Object.keys(extraInput).length > 0 && (
                <Descriptions.Item label={t('输入参数')} span={2}>
                  <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto' }}>
                    {JSON.stringify(extraInput, null, 2)}
                  </pre>
                </Descriptions.Item>
              )}
            </Descriptions>

            <Card
              size="small"
              title={t(selectedTask.status === 'failed' ? '失败详情' : '执行结果')}
            >
              <Typography.Paragraph style={{ marginBottom: hasResult ? 12 : 0 }}>
                {taskResultSummary(selectedTask, t)}
              </Typography.Paragraph>
              {hasResult && (
                <pre style={{ margin: 0, maxHeight: 320, overflow: 'auto' }}>
                  {JSON.stringify(result, null, 2)}
                </pre>
              )}
            </Card>
          </Space>
        ) : (
          <Empty description={t('未找到任务详情')} />
        )}
      </Drawer>
    </PageContainer>
  );
}
