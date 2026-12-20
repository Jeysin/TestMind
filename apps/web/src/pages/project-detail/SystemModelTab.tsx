import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Form,
  Input,
  Modal,
  message,
  Progress,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Upload,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import {
  type GenerationTask,
  generationApi,
  type SystemEndpoint,
  type SystemFlow,
  systemModelApi,
  testPlansApi,
} from '@/services/api';

const RISK_COLORS: Record<string, string> = { high: 'red', medium: 'orange', low: 'green' };

export function SystemModelTab({ projectId, role }: { projectId: string; role: string }) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [importOpen, setImportOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string | undefined>();
  const [importForm] = Form.useForm<{
    sourceType: 'paste' | 'url' | 'file';
    url?: string;
    content?: string;
    filename?: string;
  }>();
  const [gitForm] = Form.useForm<{ repoUrl: string; branch?: string }>();

  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const tasksQuery = useQuery({
    queryKey: ['project', projectId, 'generation-tasks'],
    queryFn: () => generationApi.listTasks(projectId),
    refetchInterval: (query) => {
      const items = (query.state.data as { items?: GenerationTask[] } | undefined)?.items ?? [];
      return items.some((item) => ['pending', 'running'].includes(item.status)) ? 1000 : false;
    },
  });
  const plansQuery = useQuery({
    queryKey: ['project', projectId, 'test-plans'],
    queryFn: () => testPlansApi.list(projectId),
  });

  const tasks = tasksQuery.data?.items ?? [];
  const hasActiveTask = tasks.some((item) => ['pending', 'running'].includes(item.status));
  const previousActive = useRef(false);
  useEffect(() => {
    if (previousActive.current && !hasActiveTask) {
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-plans'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    }
    previousActive.current = hasActiveTask;
  }, [hasActiveTask, projectId, queryClient]);

  const importMutation = useMutation({
    mutationFn: (values: {
      sourceType: 'paste' | 'url' | 'file';
      url?: string;
      content?: string;
      filename?: string;
    }) => systemModelApi.importOpenApi(projectId, values),
    onSuccess: (model) => {
      message.success(`已导入 ${model.title}（v${model.version}）`);
      setImportOpen(false);
      importForm.resetFields();
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const gitMutation = useMutation({
    mutationFn: (values: { repoUrl: string; branch?: string }) =>
      systemModelApi.connectGit(projectId, values),
    onSuccess: (model) => {
      message.success(`已接入仓库 ${model.title}（v${model.version}）`);
      setGitOpen(false);
      gitForm.resetFields();
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const taskMutation = useMutation({
    mutationFn: (body: { type: 'test_plan' | 'api_cases'; planId?: string }) =>
      generationApi.createTask(projectId, body),
    onSuccess: () => {
      message.success('生成任务已创建');
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const cancelMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.cancelTask(projectId, taskId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.retryTask(projectId, taskId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    },
    onError: (error: Error) => message.error(error.message),
  });

  const model = modelQuery.data?.model ?? null;
  const plans = plansQuery.data?.items ?? [];

  return (
    <div>
      <Space wrap style={{ marginBottom: 16 }}>
        <Button
          type="primary"
          disabled={!canEdit}
          onClick={() => {
            importForm.setFieldsValue({ sourceType: 'paste' });
            setImportOpen(true);
          }}
        >
          导入 OpenAPI
        </Button>
        <Button disabled={!canEdit} onClick={() => setGitOpen(true)}>
          接入 Git 仓库
        </Button>
        <Button
          disabled={!canEdit || !model || hasActiveTask}
          loading={taskMutation.isPending}
          onClick={() => taskMutation.mutate({ type: 'test_plan' })}
        >
          生成测试计划
        </Button>
        <Select
          allowClear
          placeholder="关联测试计划（可选）"
          style={{ width: 220 }}
          value={selectedPlanId}
          onChange={setSelectedPlanId}
          options={plans.map((plan) => ({ value: plan.id, label: plan.name }))}
        />
        <Button
          disabled={!canEdit || !model || hasActiveTask}
          loading={taskMutation.isPending}
          onClick={() =>
            taskMutation.mutate({
              type: 'api_cases',
              ...(selectedPlanId ? { planId: selectedPlanId } : {}),
            })
          }
        >
          生成接口用例
        </Button>
      </Space>

      {!model && !modelQuery.isLoading && (
        <Alert
          type="info"
          showIcon
          message="尚未接入系统"
          description="请导入 OpenAPI 文档（粘贴 / URL / 文件）或接入 Git 仓库，TestMind 将生成系统画像、测试计划与接口用例。"
        />
      )}

      {model && (
        <>
          <Card title={`${model.title}（v${model.version}）`} style={{ marginBottom: 16 }}>
            <Space size={32} wrap>
              <Statistic title="接口数" value={model.endpoints.length} />
              <Statistic title="业务流" value={model.flows.length} />
              <Statistic
                title="高风险接口"
                value={model.riskProfile.high}
                valueStyle={{ color: '#cf1322' }}
              />
              <Statistic
                title="中风险接口"
                value={model.riskProfile.medium}
                valueStyle={{ color: '#d46b08' }}
              />
              <Statistic
                title="低风险接口"
                value={model.riskProfile.low}
                valueStyle={{ color: '#389e0d' }}
              />
            </Space>
            <div style={{ marginTop: 12 }}>
              <Tag>来源：{model.sourceType}</Tag>
              <Tag>{model.sourceRef}</Tag>
              <span style={{ color: 'rgba(0,0,0,0.65)' }}>{model.summary}</span>
            </div>
          </Card>

          <Card title="接口列表" style={{ marginBottom: 16 }}>
            <Table<SystemEndpoint>
              rowKey="id"
              size="small"
              dataSource={model.endpoints}
              pagination={{ pageSize: 20 }}
              columns={[
                {
                  title: '方法',
                  dataIndex: 'method',
                  width: 90,
                  render: (value: string) => <Tag color="blue">{value}</Tag>,
                },
                { title: '路径', dataIndex: 'path' },
                { title: '说明', dataIndex: 'summary', render: (value: string) => value || '-' },
                {
                  title: '鉴权',
                  dataIndex: 'requiresAuth',
                  width: 80,
                  render: (value: boolean) => (value ? '是' : '否'),
                },
                {
                  title: '风险',
                  dataIndex: 'riskLevel',
                  width: 90,
                  render: (value: string) => <Tag color={RISK_COLORS[value]}>{value}</Tag>,
                },
              ]}
            />
          </Card>

          <Card title="业务流" style={{ marginBottom: 16 }}>
            <Table<SystemFlow>
              rowKey="id"
              size="small"
              dataSource={model.flows}
              pagination={false}
              columns={[
                { title: '业务流', dataIndex: 'name', width: 160 },
                { title: '描述', dataIndex: 'description' },
                {
                  title: '风险',
                  dataIndex: 'riskLevel',
                  width: 90,
                  render: (value: string) => <Tag color={RISK_COLORS[value]}>{value}</Tag>,
                },
              ]}
            />
          </Card>

          {Object.keys(model.schemas ?? {}).length > 0 && (
            <Card title="数据模型（Schemas）">
              <Collapse
                items={Object.entries(model.schemas).map(([name, schema]) => ({
                  key: name,
                  label: name,
                  children: <pre style={{ margin: 0 }}>{JSON.stringify(schema, null, 2)}</pre>,
                }))}
              />
            </Card>
          )}
        </>
      )}

      <Card title="生成任务" style={{ marginTop: 16 }}>
        <Table<GenerationTask>
          rowKey="id"
          size="small"
          dataSource={tasks}
          pagination={false}
          columns={[
            {
              title: '类型',
              dataIndex: 'type',
              width: 110,
              render: (value: string) => (value === 'test_plan' ? '测试计划' : '接口用例'),
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (value: string) => {
                const color =
                  value === 'succeeded'
                    ? 'green'
                    : value === 'failed'
                      ? 'red'
                      : value === 'running'
                        ? 'blue'
                        : 'default';
                return <Tag color={color}>{value}</Tag>;
              },
            },
            {
              title: '进度',
              dataIndex: 'progress',
              width: 180,
              render: (value: number, record) => (
                <Progress
                  percent={value}
                  size="small"
                  status={record.status === 'failed' ? 'exception' : undefined}
                />
              ),
            },
            { title: '阶段', dataIndex: 'stage', width: 200 },
            {
              title: '结果 / 错误',
              render: (_, record) => {
                if (record.error) return <span style={{ color: '#cf1322' }}>{record.error}</span>;
                const result = record.result ?? {};
                if (record.type === 'test_plan' && result.planId) {
                  return `计划已生成（${result.riskLevel}）`;
                }
                if (record.type === 'api_cases' && record.status === 'succeeded') {
                  return `生成 ${result.generatedCount ?? 0} / 采纳候选 ${result.savedCount ?? 0} / 拒绝 ${result.rejectedCount ?? 0}`;
                }
                return '-';
              },
            },
            {
              title: '操作',
              width: 140,
              render: (_, record) => (
                <Space>
                  {['pending', 'running'].includes(record.status) && (
                    <Button
                      type="link"
                      size="small"
                      danger
                      onClick={() => cancelMutation.mutate(record.id)}
                    >
                      取消
                    </Button>
                  )}
                  {['failed', 'cancelled'].includes(record.status) && (
                    <Button
                      type="link"
                      size="small"
                      onClick={() => retryMutation.mutate(record.id)}
                    >
                      重试
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title="导入 OpenAPI"
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onOk={() => importForm.submit()}
        confirmLoading={importMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={importForm}
          layout="vertical"
          requiredMark={false}
          initialValues={{ sourceType: 'paste' }}
          onFinish={(values) => importMutation.mutate(values)}
        >
          <Form.Item label="来源类型" name="sourceType" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'paste', label: '粘贴文本' },
                { value: 'url', label: 'URL 地址' },
                { value: 'file', label: '上传文件' },
              ]}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, next) => prev.sourceType !== next.sourceType}>
            {({ getFieldValue }) => {
              const sourceType = getFieldValue('sourceType');
              if (sourceType === 'url') {
                return (
                  <Form.Item
                    label="OpenAPI 地址"
                    name="url"
                    rules={[
                      { required: true, message: '请输入 URL' },
                      { type: 'url', message: 'URL 格式不正确' },
                    ]}
                  >
                    <Input placeholder="https://example.com/openapi.json" />
                  </Form.Item>
                );
              }
              return (
                <>
                  <Form.Item
                    label="OpenAPI 内容（YAML / JSON）"
                    name="content"
                    rules={[{ required: true, message: '请粘贴或上传 OpenAPI 内容' }]}
                  >
                    <Input.TextArea rows={10} placeholder="openapi: 3.1.0 ..." />
                  </Form.Item>
                  <Form.Item label="上传文件（可选）">
                    <Upload
                      accept=".yaml,.yml,.json"
                      maxCount={1}
                      beforeUpload={(file) => {
                        const reader = new FileReader();
                        reader.onload = () => {
                          importForm.setFieldsValue({
                            content: String(reader.result ?? ''),
                            filename: file.name,
                          });
                        };
                        reader.readAsText(file);
                        return false;
                      }}
                    >
                      <Button>选择 YAML / JSON 文件</Button>
                    </Upload>
                  </Form.Item>
                  <Form.Item name="filename" hidden>
                    <Input />
                  </Form.Item>
                </>
              );
            }}
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="接入 Git 仓库"
        open={gitOpen}
        onCancel={() => setGitOpen(false)}
        onOk={() => gitForm.submit()}
        confirmLoading={gitMutation.isPending}
        destroyOnHidden
      >
        <Form
          form={gitForm}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => gitMutation.mutate(values)}
        >
          <Form.Item
            label="仓库地址"
            name="repoUrl"
            rules={[{ required: true, message: '请输入仓库地址' }]}
          >
            <Input placeholder="https://github.com/org/repo.git 或本地路径" />
          </Form.Item>
          <Form.Item label="分支（可选）" name="branch">
            <Input placeholder="默认分支" />
          </Form.Item>
          <Alert
            type="info"
            showIcon
            message="浅克隆仓库并解析常见框架路由（Express / Fastify / NestJS / FastAPI）"
          />
        </Form>
      </Modal>
    </div>
  );
}
