import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import {
  type EndpointAnalysisMeta,
  type EndpointGap,
  type RequestBodyKind,
  type ResponseBodyKind,
  type SystemEndpoint,
  systemModelApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { SystemModelActions } from './SystemModelActions';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

const RISK_COLORS: Record<string, string> = { high: 'red', medium: 'orange', low: 'green' };
const METHOD_COLORS: Record<string, string> = {
  GET: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'gold',
  DELETE: 'red',
};
const METHOD_OPTIONS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map(
  (value) => ({ value, label: value }),
);

interface EndpointFormValues {
  method: string;
  path: string;
  operationId?: string;
  summary?: string;
  tags?: string[];
  parametersText: string;
  requestContentType?: string;
  requestSchemaText: string;
  responseSchemaText: string;
  successCode: number;
  requiresAuth: boolean;
  riskLevel: 'high' | 'medium' | 'low';
}

const JSON_TEXT_STYLE = { fontFamily: 'monospace', fontSize: 12 };

function parseJsonText(value: string | undefined, label: string): unknown {
  const text = value?.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}必须是合法 JSON`);
  }
}

function validateJsonText(
  _: unknown,
  value: string | undefined,
  label: string,
  expectArray = false,
): Promise<void> {
  const text = value?.trim();
  if (!text) return Promise.resolve();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return Promise.reject(new Error(`${label}必须是合法 JSON`));
  }
  if (expectArray && !Array.isArray(parsed)) {
    return Promise.reject(new Error(`${label}必须是 JSON 数组`));
  }
  return Promise.resolve();
}

function endpointSourceLabel(source?: string): string {
  switch (source) {
    case 'openapi':
      return 'OpenAPI 规范';
    case 'annotation':
      return '代码注解';
    case 'ast':
      return 'AST / DTO 分析';
    case 'ai':
      return 'AI 补全';
    case 'manual':
      return '手工维护';
    case 'none':
      return '仅路由扫描';
    default:
      return '未知';
  }
}

function endpointSourceColor(source?: string): string {
  switch (source) {
    case 'openapi':
      return 'blue';
    case 'annotation':
      return 'cyan';
    case 'ast':
      return 'geekblue';
    case 'ai':
      return 'purple';
    case 'manual':
      return 'green';
    default:
      return 'default';
  }
}

function endpointConfidenceLabel(confidence?: string): string {
  switch (confidence) {
    case 'declared':
      return '已声明';
    case 'inferred':
      return '推断';
    case 'unknown':
      return '未知';
    default:
      return '未知';
  }
}

function resolveRequestKind(endpoint: SystemEndpoint): RequestBodyKind {
  const kind = endpoint.analysis?.requestBodyKind;
  if (kind) return kind;
  if (endpoint.requestSchema) {
    const contentType = (endpoint.requestContentType ?? '').toLowerCase();
    if (contentType.includes('multipart/form-data')) return 'multipart';
    if (contentType.includes('application/x-www-form-urlencoded')) return 'form';
    return 'json';
  }
  if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(endpoint.method)) return 'none';
  return 'unknown';
}

function resolveResponseKind(endpoint: SystemEndpoint): ResponseBodyKind {
  const kind = endpoint.analysis?.responseBodyKind;
  if (kind) return kind;
  if (endpoint.responseSchema) return 'json';
  if (endpoint.successCode === 204) return 'none';
  return 'unknown';
}

function requestKindLabel(kind: RequestBodyKind): string {
  switch (kind) {
    case 'none':
      return '无请求体';
    case 'json':
      return 'JSON 请求体';
    case 'form':
      return '表单请求体';
    case 'multipart':
      return '文件上传';
    case 'unknown':
      return '请求体未识别';
  }
}

function requestKindColor(kind: RequestBodyKind): string {
  switch (kind) {
    case 'none':
      return 'default';
    case 'json':
      return 'blue';
    case 'form':
      return 'cyan';
    case 'multipart':
      return 'purple';
    case 'unknown':
      return 'orange';
  }
}

function responseKindLabel(kind: ResponseBodyKind): string {
  switch (kind) {
    case 'none':
      return '无响应体';
    case 'json':
      return '响应体模型';
    case 'unknown':
      return '响应体未识别';
  }
}

function responseKindColor(kind: ResponseBodyKind): string {
  switch (kind) {
    case 'none':
      return 'default';
    case 'json':
      return 'green';
    case 'unknown':
      return 'orange';
  }
}

function requestKindDescription(endpoint: SystemEndpoint, kind: RequestBodyKind): string {
  if (kind === 'none') {
    if (['GET', 'HEAD', 'OPTIONS'].includes(endpoint.method)) {
      return '该接口为查询类请求，未声明请求体，请求数据通过 Path / Query / Header 参数传递。';
    }
    return '该接口未声明请求体（例如仅通过 Path / Query / Header 参数传递数据）。';
  }
  if (kind === 'multipart') return '该接口接收 multipart/form-data 文件或表单字段。';
  if (kind === 'form') return '该接口接收 x-www-form-urlencoded 表单字段。';
  return '';
}

function responseKindDescription(endpoint: SystemEndpoint, kind: ResponseBodyKind): string {
  if (kind === 'none') {
    return endpoint.successCode === 204
      ? '该接口声明返回 204 No Content，无响应体。'
      : '该接口未声明响应体（例如返回 void / ResponseEntity<Void>）。';
  }
  return '';
}

function targetGaps(
  analysis: EndpointAnalysisMeta | undefined,
  target: EndpointGap['target'],
): EndpointGap[] {
  return (analysis?.gaps ?? []).filter((gap) => gap.target === target);
}

function pretty(value: unknown): string {
  if (value === undefined || value === null) return '-';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function EndpointsTab({
  projectId,
  role,
  onNavigateTab,
}: {
  projectId: string;
  role: string;
  onNavigateTab?: (key: string) => void;
}) {
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [keyword, setKeyword] = useState('');
  const [methodFilter, setMethodFilter] = useState<string | undefined>();
  const [detail, setDetail] = useState<SystemEndpoint | null>(null);
  const [editing, setEditing] = useState<SystemEndpoint | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<EndpointFormValues>();

  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const { hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);
  const model = modelQuery.data?.model ?? null;

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  }

  const saveMutation = useMutation({
    mutationFn: (values: EndpointFormValues) => {
      const parsedParameters = parseJsonText(values.parametersText, '请求参数');
      if (parsedParameters !== undefined && !Array.isArray(parsedParameters)) {
        throw new Error('请求参数必须是 JSON 数组');
      }
      const requestSchema = parseJsonText(values.requestSchemaText, '请求数据模型');
      const responseSchema = parseJsonText(values.responseSchemaText, '响应数据模型');
      const payload = {
        method: values.method,
        path: values.path,
        operationId: values.operationId?.trim() ?? '',
        summary: values.summary ?? '',
        tags: values.tags ?? [],
        parameters: (parsedParameters ?? []) as unknown[],
        requestContentType: values.requestContentType?.trim() ?? '',
        requestSchema: requestSchema ?? null,
        responseSchema: responseSchema ?? null,
        successCode: values.successCode,
        requiresAuth: values.requiresAuth,
        riskLevel: values.riskLevel,
      };
      return editing
        ? systemModelApi.updateEndpoint(projectId, editing.id, payload)
        : systemModelApi.createEndpoint(projectId, payload);
    },
    onSuccess: () => {
      message.success(editing ? '接口已更新' : '接口已创建');
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (endpointId: string) => systemModelApi.deleteEndpoint(projectId, endpointId),
    onSuccess: () => {
      message.success('接口已删除');
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      method: 'GET',
      path: '/',
      operationId: '',
      summary: '',
      tags: [],
      parametersText: '[]',
      requestContentType: '',
      requestSchemaText: '',
      responseSchemaText: '',
      successCode: 200,
      requiresAuth: false,
      riskLevel: 'low',
    });
    setModalOpen(true);
  };

  const openEdit = (endpoint: SystemEndpoint) => {
    setEditing(endpoint);
    form.setFieldsValue({
      method: endpoint.method,
      path: endpoint.path,
      operationId: endpoint.operationId ?? '',
      summary: endpoint.summary ?? '',
      tags: endpoint.tags ?? [],
      parametersText: JSON.stringify(endpoint.parameters ?? [], null, 2),
      requestContentType: endpoint.requestContentType ?? '',
      requestSchemaText:
        endpoint.requestSchema === null || endpoint.requestSchema === undefined
          ? ''
          : JSON.stringify(endpoint.requestSchema, null, 2),
      responseSchemaText:
        endpoint.responseSchema === null || endpoint.responseSchema === undefined
          ? ''
          : JSON.stringify(endpoint.responseSchema, null, 2),
      successCode: endpoint.successCode,
      requiresAuth: endpoint.requiresAuth,
      riskLevel: endpoint.riskLevel,
    });
    setModalOpen(true);
  };

  const endpoints = useMemo(() => {
    const list = model?.endpoints ?? [];
    const q = keyword.trim().toLowerCase();
    return list.filter((item) => {
      if (methodFilter && item.method !== methodFilter) return false;
      if (!q) return true;
      return (
        item.path.toLowerCase().includes(q) ||
        (item.summary ?? '').toLowerCase().includes(q) ||
        (item.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [model, keyword, methodFilter]);

  const detailRequestKind = detail ? resolveRequestKind(detail) : 'none';
  const detailResponseKind = detail ? resolveResponseKind(detail) : 'none';
  const detailRequestGaps = targetGaps(detail?.analysis, 'request');
  const detailResponseGaps = targetGaps(detail?.analysis, 'response');

  function completeEndpointSchemas(target: 'request' | 'response') {
    if (!detail) return;
    createTask.mutate({
      type: 'endpoint_schemas',
      prompt: `请重点补全接口 ${detail.method} ${detail.path} 的${target === 'request' ? '请求体' : '响应'}数据模型；结合仓库源码上下文推断字段，无法确定时给出最小合理结构。`,
    });
  }

  function renderGaps(gaps: EndpointGap[]) {
    if (gaps.length === 0) return null;
    return (
      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
        {gaps.map((gap) => (
          <li key={`${gap.target}-${gap.code}-${gap.message}`}>
            {gap.message}
            <Typography.Text type="secondary" style={{ marginLeft: 6, fontSize: 12 }}>
              {gap.code}
            </Typography.Text>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div>
      <Card
        title={model ? `${model.title} · 接口列表（${model.endpoints.length}）` : '接口列表'}
        style={{ marginBottom: 16 }}
        extra={
          <Space wrap>
            {canEdit && (
              <Button size="small" onClick={openCreate}>
                新建接口
              </Button>
            )}
            <SystemModelActions projectId={projectId} role={role} size="small" />
            <AiGenerateButton
              label="AI 补全接口模型"
              title="AI 补全请求参数与数据模型"
              description="AI 将结合接口列表与 Git 扫描保存的源码上下文，为缺少参数、请求体或响应模型的接口推断 JSON Schema；推断结果会标记来源并保存为新的模型版本。"
              placeholder="例如：优先补全订单相关接口的请求与响应字段，金额字段使用 number 类型"
              size="small"
              buttonType="default"
              disabled={!canEdit || !model || (model.endpoints?.length ?? 0) === 0 || hasActiveTask}
              loading={createTask.isPending}
              onGenerate={(prompt) =>
                createTask.mutate({ type: 'endpoint_schemas', ...(prompt ? { prompt } : {}) })
              }
            />
            <AiGenerateButton
              label="AI 生成接口用例"
              title="AI 生成接口用例"
              description="AI 将基于当前接口模型生成可执行接口用例；你可以补充需要重点覆盖的接口、场景或风格。"
              size="small"
              buttonType="default"
              disabled={!canEdit || !model || hasActiveTask}
              loading={createTask.isPending}
              onGenerate={(prompt) =>
                createTask.mutate({ type: 'api_cases', ...(prompt ? { prompt } : {}) })
              }
            />
            {onNavigateTab && (
              <Button size="small" onClick={() => onNavigateTab('test-cases')}>
                查看测试用例
              </Button>
            )}
          </Space>
        }
      >
        {model ? (
          <div style={{ marginBottom: 12 }}>
            <Tag>来源：{model.sourceType}</Tag>
            <Tag>{model.sourceRef}</Tag>
            <Typography.Text type="secondary">{model.summary}</Typography.Text>
          </div>
        ) : (
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">
              尚未接入系统：可扫描项目 Git 仓库、导入 OpenAPI，或直接「新建接口」手工维护接口列表。
            </Typography.Text>
          </div>
        )}
        <Space wrap style={{ marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder="搜索路径 / 说明 / 标签"
            style={{ width: 260 }}
            onSearch={(value) => setKeyword(value)}
            onChange={(event) => {
              if (!event.target.value) setKeyword('');
            }}
          />
          <Select
            allowClear
            placeholder="请求方法"
            style={{ width: 130 }}
            value={methodFilter}
            onChange={setMethodFilter}
            options={METHOD_OPTIONS}
          />
          <Typography.Text type="secondary">共 {endpoints.length} 个接口</Typography.Text>
          {!model && <Tag>可手工新建接口，或扫描 Git 仓库 / 导入 OpenAPI</Tag>}
        </Space>
        <Table<SystemEndpoint>
          rowKey="id"
          size="small"
          loading={modelQuery.isLoading}
          dataSource={endpoints}
          pagination={{ pageSize: 20 }}
          locale={{ emptyText: model ? '暂无接口' : '尚未接入系统，暂无接口' }}
          columns={[
            {
              title: '方法',
              dataIndex: 'method',
              width: 90,
              render: (value: string) => <Tag color={METHOD_COLORS[value] ?? 'blue'}>{value}</Tag>,
            },
            {
              title: '路径',
              dataIndex: 'path',
              render: (value: string, record) => (
                <Space size={6} wrap>
                  <span>{value}</span>
                  {record.source === 'manual' && <Tag>手工</Tag>}
                </Space>
              ),
            },
            {
              title: '数据模型',
              key: 'dataModelStatus',
              width: 210,
              render: (_, record) => {
                const requestKind = resolveRequestKind(record);
                const responseKind = resolveResponseKind(record);
                return (
                  <Space size={4} wrap>
                    <Tag color={requestKindColor(requestKind)}>{requestKindLabel(requestKind)}</Tag>
                    <Tag color={responseKindColor(responseKind)}>
                      {responseKindLabel(responseKind)}
                    </Tag>
                  </Space>
                );
              },
            },
            { title: '说明', dataIndex: 'summary', render: (value: string) => value || '-' },
            {
              title: '标签',
              dataIndex: 'tags',
              width: 160,
              render: (value: string[]) =>
                value && value.length > 0 ? (
                  <Space size={4} wrap>
                    {value.map((tag) => (
                      <Tag key={tag}>{tag}</Tag>
                    ))}
                  </Space>
                ) : (
                  '-'
                ),
            },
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
            {
              title: '操作',
              width: 240,
              fixed: 'right',
              render: (_, record) => (
                <Space wrap size={0}>
                  <Button type="link" size="small" onClick={() => setDetail(record)}>
                    查看数据模型
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => openEdit(record)}
                  >
                    编辑
                  </Button>
                  <Popconfirm
                    title="确定删除该接口？"
                    disabled={!canEdit}
                    onConfirm={() => {
                      if (detail?.id === record.id) setDetail(null);
                      deleteMutation.mutate(record.id);
                    }}
                  >
                    <Button type="link" danger size="small" disabled={!canEdit}>
                      删除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={detail ? `${detail.method} ${detail.path}` : '接口详情'}
        open={Boolean(detail)}
        width={760}
        onClose={() => setDetail(null)}
        destroyOnHidden
      >
        {detail && (
          <div>
            <Descriptions size="small" bordered column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label="方法">
                <Tag color={METHOD_COLORS[detail.method] ?? 'blue'}>{detail.method}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="风险">
                <Tag color={RISK_COLORS[detail.riskLevel]}>{detail.riskLevel}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="路径" span={2}>
                {detail.path}
              </Descriptions.Item>
              <Descriptions.Item label="说明" span={2}>
                {detail.summary || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="鉴权">
                {detail.requiresAuth ? '是' : '否'}
              </Descriptions.Item>
              <Descriptions.Item label="成功状态码">{detail.successCode}</Descriptions.Item>
              <Descriptions.Item label="标签" span={2}>
                {detail.tags && detail.tags.length > 0 ? detail.tags.join('、') : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="模型来源" span={2}>
                <Space wrap size={6}>
                  <Tag color={endpointSourceColor(detail.analysis?.source)}>
                    {endpointSourceLabel(detail.analysis?.source)}
                  </Tag>
                  <Tag color={detail.analysis?.confidence === 'declared' ? 'green' : 'orange'}>
                    {endpointConfidenceLabel(detail.analysis?.confidence)}
                  </Tag>
                  {detail.analysis?.aiAssisted && <Tag color="purple">AI 辅助补全</Tag>}
                  {detail.analysis?.sourceFile && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {detail.analysis.sourceFile}
                    </Typography.Text>
                  )}
                </Space>
                {detail.analysis?.notes && detail.analysis.notes.length > 0 && (
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                    {detail.analysis.notes.join('；')}
                  </div>
                )}
              </Descriptions.Item>
            </Descriptions>

            <Card size="small" title="请求参数（Parameters）" style={{ marginBottom: 12 }}>
              {detail.parameters && detail.parameters.length > 0 ? (
                <pre style={{ margin: 0, maxHeight: 280, overflow: 'auto' }}>
                  {pretty(detail.parameters)}
                </pre>
              ) : (
                <Typography.Text type="secondary">无请求参数</Typography.Text>
              )}
            </Card>

            <Card
              size="small"
              title={
                <span>
                  请求数据模型（Request Schema）
                  <Tag style={{ marginLeft: 8 }} color={requestKindColor(detailRequestKind)}>
                    {requestKindLabel(detailRequestKind)}
                  </Tag>
                  {detail.requestContentType ? (
                    <Tag style={{ marginLeft: 4 }}>{detail.requestContentType}</Tag>
                  ) : null}
                </span>
              }
              style={{ marginBottom: 12 }}
            >
              {detail.requestSchema ? (
                <>
                  <pre style={{ margin: 0, maxHeight: 320, overflow: 'auto' }}>
                    {pretty(detail.requestSchema)}
                  </pre>
                  {detailRequestGaps.length > 0 && (
                    <Alert
                      style={{ marginTop: 8 }}
                      type="info"
                      showIcon
                      message="模型解析提示"
                      description={renderGaps(detailRequestGaps)}
                    />
                  )}
                </>
              ) : detailRequestKind === 'unknown' ? (
                <Alert
                  type="warning"
                  showIcon
                  message="未能识别请求数据结构"
                  description={
                    <div>
                      {detailRequestGaps.length > 0 ? (
                        renderGaps(detailRequestGaps)
                      ) : (
                        <div style={{ marginTop: 4 }}>有请求体但未能静态解析其字段结构。</div>
                      )}
                      <div style={{ marginTop: 8 }}>
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          disabled={!canEdit || !model || hasActiveTask}
                          loading={createTask.isPending}
                          onClick={() => completeEndpointSchemas('request')}
                        >
                          用 AI 补全请求模型
                        </Button>
                        <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                          也可点击顶部「AI 补全接口模型」批量处理
                        </Typography.Text>
                      </div>
                    </div>
                  }
                />
              ) : (
                <Typography.Text type="secondary">
                  {requestKindDescription(detail, detailRequestKind)}
                </Typography.Text>
              )}
            </Card>

            <Card
              size="small"
              title={
                <span>
                  响应数据模型（Response Schema）
                  <Tag style={{ marginLeft: 8 }} color={responseKindColor(detailResponseKind)}>
                    {responseKindLabel(detailResponseKind)}
                  </Tag>
                </span>
              }
            >
              {detail.responseSchema ? (
                <>
                  <pre style={{ margin: 0, maxHeight: 320, overflow: 'auto' }}>
                    {pretty(detail.responseSchema)}
                  </pre>
                  {detailResponseGaps.length > 0 && (
                    <Alert
                      style={{ marginTop: 8 }}
                      type="info"
                      showIcon
                      message="模型解析提示"
                      description={renderGaps(detailResponseGaps)}
                    />
                  )}
                </>
              ) : detailResponseKind === 'unknown' ? (
                <Alert
                  type="warning"
                  showIcon
                  message="未能识别响应数据结构"
                  description={
                    <div>
                      {detailResponseGaps.length > 0 ? (
                        renderGaps(detailResponseGaps)
                      ) : (
                        <div style={{ marginTop: 4 }}>未能静态解析响应体字段结构。</div>
                      )}
                      <div style={{ marginTop: 8 }}>
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          disabled={!canEdit || !model || hasActiveTask}
                          loading={createTask.isPending}
                          onClick={() => completeEndpointSchemas('response')}
                        >
                          用 AI 补全响应模型
                        </Button>
                        <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                          也可点击顶部「AI 补全接口模型」批量处理
                        </Typography.Text>
                      </div>
                    </div>
                  }
                />
              ) : (
                <Typography.Text type="secondary">
                  {responseKindDescription(detail, detailResponseKind)}
                </Typography.Text>
              )}
            </Card>
          </div>
        )}
      </Drawer>

      <Modal
        title={editing ? '编辑接口' : '新建接口'}
        open={modalOpen}
        onCancel={() => {
          setModalOpen(false);
          setEditing(null);
        }}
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
          <Space size={16} wrap>
            <Form.Item label="方法" name="method" rules={[{ required: true }]}>
              <Select style={{ width: 130 }} options={METHOD_OPTIONS} />
            </Form.Item>
            <Form.Item label="路径" name="path" rules={[{ required: true, message: '请输入路径' }]}>
              <Input style={{ width: 320 }} placeholder="/api/orders/{id}" maxLength={500} />
            </Form.Item>
            <Form.Item label="operationId" name="operationId">
              <Input style={{ width: 200 }} placeholder="可选，如 createOrder" maxLength={200} />
            </Form.Item>
          </Space>
          <Form.Item label="说明" name="summary">
            <Input.TextArea rows={2} placeholder="可选：接口用途说明" maxLength={2000} />
          </Form.Item>
          <Form.Item label="标签" name="tags">
            <Select mode="tags" placeholder="输入标签后回车，如 order / core" />
          </Form.Item>
          <Form.Item
            label="请求参数（JSON 数组，如 path / query / header 参数）"
            name="parametersText"
            rules={[
              {
                validator: (_, value) => validateJsonText(_, value, '请求参数', true),
              },
            ]}
          >
            <Input.TextArea
              rows={4}
              style={JSON_TEXT_STYLE}
              placeholder='[{"name":"id","in":"path","required":true,"schema":{"type":"string"}}]'
            />
          </Form.Item>
          <Form.Item label="请求 Content-Type" name="requestContentType">
            <Input style={{ width: 260 }} placeholder="例如 application/json" maxLength={100} />
          </Form.Item>
          <Form.Item
            label="请求数据模型（Request Schema，JSON Schema）"
            name="requestSchemaText"
            rules={[
              {
                validator: (_, value) => validateJsonText(_, value, '请求数据模型'),
              },
            ]}
          >
            <Input.TextArea
              rows={5}
              style={JSON_TEXT_STYLE}
              placeholder='{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}'
            />
          </Form.Item>
          <Form.Item
            label="响应数据模型（Response Schema，JSON Schema）"
            name="responseSchemaText"
            rules={[
              {
                validator: (_, value) => validateJsonText(_, value, '响应数据模型'),
              },
            ]}
          >
            <Input.TextArea
              rows={5}
              style={JSON_TEXT_STYLE}
              placeholder='{"type":"object","properties":{"id":{"type":"string"}}}'
            />
          </Form.Item>
          <Space size={16} wrap align="start">
            <Form.Item label="成功状态码" name="successCode">
              <InputNumber min={100} max={599} style={{ width: 130 }} />
            </Form.Item>
            <Form.Item label="需要鉴权" name="requiresAuth" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item label="风险等级" name="riskLevel" rules={[{ required: true }]}>
              <Select
                style={{ width: 130 }}
                options={[
                  { value: 'high', label: 'high' },
                  { value: 'medium', label: 'medium' },
                  { value: 'low', label: 'low' },
                ]}
              />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  );
}
