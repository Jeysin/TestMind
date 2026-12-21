import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, message, Popconfirm, Select, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import {
  dataSetsApi,
  environmentsApi,
  listAllTestCases,
  suitesApi,
  type TestSuite,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const SUITE_TYPE_LABELS: Record<string, string> = {
  smoke: '冒烟',
  regression: '回归',
  custom: '自定义',
};

interface SuiteFormValues {
  name: string;
  description?: string;
  type: string;
  caseIds?: string[];
}

interface RunFormValues {
  environmentId?: string;
  dataSetId?: string;
  name?: string;
}

export function SuitesTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [editing, setEditing] = useState<TestSuite | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [runningSuite, setRunningSuite] = useState<TestSuite | null>(null);
  const [form] = Form.useForm<SuiteFormValues>();
  const [runForm] = Form.useForm<RunFormValues>();

  const suitesQuery = useQuery({
    queryKey: ['project', projectId, 'suites'],
    queryFn: () => suitesApi.list(projectId),
  });
  const casesQuery = useQuery({
    queryKey: ['project', projectId, 'test-cases', 'all'],
    queryFn: () => listAllTestCases(projectId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['project', projectId, 'environments'],
    queryFn: () => environmentsApi.list(projectId),
  });
  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'suites'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const { hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);

  const saveMutation = useMutation({
    mutationFn: (values: SuiteFormValues) => {
      const body = {
        name: values.name,
        description: values.description ?? '',
        type: values.type,
        caseIds: values.caseIds ?? [],
      };
      return editing
        ? suitesApi.update(projectId, editing.id, body)
        : suitesApi.create(projectId, body);
    },
    onSuccess: () => {
      message.success(editing ? '套件已更新' : '套件已创建');
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (suiteId: string) => suitesApi.remove(projectId, suiteId),
    onSuccess: () => {
      message.success('套件已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const runMutation = useMutation({
    mutationFn: ({ suiteId, values }: { suiteId: string; values: RunFormValues }) =>
      suitesApi.run(projectId, suiteId, {
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
        ...(values.dataSetId ? { dataSetId: values.dataSetId } : {}),
        ...(values.name ? { name: values.name } : {}),
      }),
    onSuccess: (run) => {
      message.success(`已创建运行「${run.name}」，可在「运行报告」查看进度与结果`);
      setRunningSuite(null);
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'runs'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const cases = casesQuery.data ?? [];
  const caseMap = new Map(cases.map((item) => [item.id, item]));
  const environments = environmentsQuery.data?.items ?? [];
  const dataSets = dataSetsQuery.data?.items ?? [];

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ name: '', description: '', type: 'custom', caseIds: [] });
    setModalOpen(true);
  };

  const openEdit = (suite: TestSuite) => {
    setEditing(suite);
    form.setFieldsValue({
      name: suite.name,
      description: suite.description,
      type: suite.type,
      caseIds: suite.caseIds,
    });
    setModalOpen(true);
  };

  const openRun = (suite: TestSuite) => {
    setRunningSuite(suite);
    runForm.setFieldsValue({
      environmentId: environments[0]?.id,
      dataSetId: undefined,
      name: '',
    });
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" disabled={!canEdit} onClick={openCreate}>
          新建套件
        </Button>
        <AiGenerateButton
          label="AI 生成测试套件"
          title="AI 生成测试套件"
          description="AI 将根据现有测试用例自动编排冒烟、回归或业务场景套件；你可以补充套件划分偏好。"
          disabled={!canEdit || hasActiveTask || cases.length === 0}
          loading={createTask.isPending}
          onGenerate={(prompt) =>
            createTask.mutate({ type: 'test_suites', ...(prompt ? { prompt } : {}) })
          }
        />
        <span style={{ color: 'var(--tm-text-tertiary)' }}>
          套件用于组织冒烟 / 回归 / 自定义用例集合并一键运行
        </span>
        {cases.length === 0 && <Tag>请先在「测试用例」中创建或生成用例</Tag>}
        {hasActiveTask && <Tag color="processing">生成中...</Tag>}
      </Space>

      <Table<TestSuite>
        rowKey="id"
        loading={suitesQuery.isLoading}
        dataSource={suitesQuery.data?.items ?? []}
        pagination={false}
        columns={[
          { title: '套件名称', dataIndex: 'name' },
          {
            title: '类型',
            dataIndex: 'type',
            width: 100,
            render: (value: string) => (
              <Tag
                color={value === 'smoke' ? 'green' : value === 'regression' ? 'blue' : 'default'}
              >
                {SUITE_TYPE_LABELS[value] ?? value}
              </Tag>
            ),
          },
          { title: '描述', dataIndex: 'description', ellipsis: true },
          {
            title: '用例数',
            width: 90,
            render: (_, record) => record.caseIds?.length ?? 0,
          },
          {
            title: '用例预览',
            render: (_, record) => {
              const names = (record.caseIds ?? [])
                .map((id) => caseMap.get(id))
                .filter(Boolean)
                .slice(0, 3)
                .map((item) => {
                  const typeLabel =
                    item?.type === 'ui_web'
                      ? 'Web UI'
                      : item?.type === 'ui_desktop'
                        ? '桌面 UI'
                        : '接口';
                  return `[${typeLabel}] ${item?.name ?? `${item?.method} ${item?.path}`}`;
                });
              if (names.length === 0)
                return <span style={{ color: 'var(--tm-text-tertiary)' }}>暂无用例</span>;
              return (
                <span style={{ fontSize: 12 }}>
                  {names.join('；')}
                  {(record.caseIds?.length ?? 0) > 3 ? ` 等 ${record.caseIds.length} 条` : ''}
                </span>
              );
            },
          },
          {
            title: '操作',
            width: 200,
            render: (_, record) => (
              <Space size={0}>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit || (record.caseIds?.length ?? 0) === 0}
                  onClick={() => openRun(record)}
                >
                  运行
                </Button>
                <Button
                  type="link"
                  size="small"
                  disabled={!canEdit}
                  onClick={() => openEdit(record)}
                >
                  编辑
                </Button>
                {canEdit && (
                  <Popconfirm
                    title="确定删除该套件？"
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button type="link" danger size="small">
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />

      <Modal
        title={editing ? '编辑套件' : '新建套件'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={saveMutation.isPending}
        width={760}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Form.Item
            label="套件名称"
            name="name"
            rules={[{ required: true, message: '请输入套件名称' }]}
          >
            <Input maxLength={200} placeholder="例如：核心链路冒烟" />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Form.Item label="类型" name="type" rules={[{ required: true }]}>
            <Select
              style={{ width: 180 }}
              options={[
                { value: 'smoke', label: '冒烟' },
                { value: 'regression', label: '回归' },
                { value: 'custom', label: '自定义' },
              ]}
            />
          </Form.Item>
          <Form.Item label="包含用例" name="caseIds">
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="选择要加入套件的测试用例（接口 / UI）"
              loading={casesQuery.isLoading}
              options={cases.map((item) => ({
                value: item.id,
                label: `${
                  item.type === 'ui_web'
                    ? 'Web UI'
                    : item.type === 'ui_desktop'
                      ? '桌面 UI'
                      : item.method
                } · ${item.name} [${item.scenario}] v${item.version}`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`运行套件 — ${runningSuite?.name ?? ''}`}
        open={Boolean(runningSuite)}
        onCancel={() => setRunningSuite(null)}
        onOk={() => runForm.submit()}
        confirmLoading={runMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={runForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) =>
            runningSuite && runMutation.mutate({ suiteId: runningSuite.id, values })
          }
        >
          <Form.Item label="运行名称" name="name">
            <Input maxLength={200} placeholder="可选，默认使用套件名称" />
          </Form.Item>
          <Form.Item
            label="环境"
            name="environmentId"
            rules={[{ required: true, message: '请选择运行环境' }]}
          >
            <Select
              loading={environmentsQuery.isLoading}
              placeholder="选择环境（需配置 baseUrl）"
              options={environments.map((item) => ({
                value: item.id,
                label: `${item.name} · ${item.baseUrl || '未配置 baseUrl'}`,
              }))}
            />
          </Form.Item>
          <Form.Item label="数据集（可选）" name="dataSetId">
            <Select
              allowClear
              placeholder="选择数据集后每条用例按数据行迭代执行"
              options={dataSets.map((item) => ({
                value: item.id,
                label: `${item.name}（${item.rows.length} 行）`,
              }))}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
