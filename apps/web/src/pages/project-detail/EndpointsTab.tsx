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
  message,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useMemo, useState } from 'react';
import { AiGenerationProgress } from '@/components/AiGenerationProgress';
import { EllipsisText } from '@/components/EllipsisText';
import { useI18n } from '@/i18n';
import { enumColor, enumLabel, enumOptions, enumTagMeta } from '@/i18n/enums';
import {
  type EndpointAnalysisMeta,
  type EndpointCoverageItem,
  type EndpointCoverageStatus,
  type EndpointGap,
  type EndpointScenarioCoverageStatus,
  endpointCoverageApi,
  type RequestBodyKind,
  type ResponseBodyKind,
  type SystemEndpoint,
  systemModelApi,
} from '@/services/api';
import { AiGenerateButton } from './AiGenerateButton';
import { EndpointPicker } from './EndpointPicker';
import { PlanCaseDrawer } from './PlanCaseDrawer';
import { SystemModelActions } from './SystemModelActions';
import { useCreateGenerationTask, useGenerationTasks } from './use-generation';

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

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function parseJsonText(value: string | undefined, label: string, t: Translate): unknown {
  const text = value?.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(t('{label}必须是合法 JSON', { label }));
  }
}

function validateJsonText(
  _: unknown,
  value: string | undefined,
  label: string,
  t: Translate,
  expectArray = false,
): Promise<void> {
  const text = value?.trim();
  if (!text) return Promise.resolve();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return Promise.reject(new Error(t('{label}必须是合法 JSON', { label })));
  }
  if (expectArray && !Array.isArray(parsed)) {
    return Promise.reject(new Error(t('{label}必须是 JSON 数组', { label })));
  }
  return Promise.resolve();
}

function endpointSourceLabel(source: string | undefined, t: Translate): string {
  switch (source) {
    case 'openapi':
      return t('OpenAPI 规范');
    case 'annotation':
      return t('代码注解');
    case 'ast':
      return t('AST / DTO 分析');
    case 'ai':
      return t('AI 补全');
    case 'manual':
      return t('手工维护');
    case 'none':
      return t('仅路由扫描');
    default:
      return t('未知');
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

function endpointConfidenceLabel(confidence: string | undefined, t: Translate): string {
  switch (confidence) {
    case 'declared':
      return t('已声明');
    case 'inferred':
      return t('推断');
    case 'unknown':
      return t('未知');
    default:
      return t('未知');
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

function requestKindDescription(
  endpoint: SystemEndpoint,
  kind: RequestBodyKind,
  t: Translate,
): string {
  if (kind === 'none') {
    if (['GET', 'HEAD', 'OPTIONS'].includes(endpoint.method)) {
      return t('该接口为查询类请求，未声明请求体，请求数据通过 Path / Query / Header 参数传递。');
    }
    return t('该接口未声明请求体（例如仅通过 Path / Query / Header 参数传递数据）。');
  }
  if (kind === 'multipart') return t('该接口接收 multipart/form-data 文件或表单字段。');
  if (kind === 'form') return t('该接口接收 x-www-form-urlencoded 表单字段。');
  return '';
}

function responseKindDescription(
  endpoint: SystemEndpoint,
  kind: ResponseBodyKind,
  t: Translate,
): string {
  if (kind === 'none') {
    return endpoint.successCode === 204
      ? t('该接口声明返回 204 No Content，无响应体。')
      : t('该接口未声明响应体（例如返回 void / ResponseEntity<Void>）。');
  }
  return '';
}

function targetGaps(
  analysis: EndpointAnalysisMeta | undefined,
  target: EndpointGap['target'],
): EndpointGap[] {
  return (analysis?.gaps ?? []).filter((gap) => gap.target === target);
}

interface EndpointCompleteness {
  complete: boolean;
  missing: string[];
  reasons: string[];
  requestIncomplete: boolean;
  responseIncomplete: boolean;
  parametersIncomplete: boolean;
}

function evaluateCompleteness(endpoint: SystemEndpoint): EndpointCompleteness {
  const requestKind = resolveRequestKind(endpoint);
  const responseKind = resolveResponseKind(endpoint);
  const requestGaps = targetGaps(endpoint.analysis, 'request');
  const responseGaps = targetGaps(endpoint.analysis, 'response');
  const parameterGaps = targetGaps(endpoint.analysis, 'parameters');
  const requestIncomplete = requestKind === 'unknown' || requestGaps.length > 0;
  const responseIncomplete = responseKind === 'unknown' || responseGaps.length > 0;
  const parametersIncomplete = parameterGaps.length > 0;
  const missing: string[] = [];
  const reasons: string[] = [];
  if (requestIncomplete) {
    missing.push('请求数据模型');
    reasons.push(...requestGaps.map((gap) => gap.message));
  }
  if (responseIncomplete) {
    missing.push('响应数据模型');
    reasons.push(...responseGaps.map((gap) => gap.message));
  }
  if (parametersIncomplete) {
    missing.push('请求参数');
    reasons.push(...parameterGaps.map((gap) => gap.message));
  }
  return {
    complete: !requestIncomplete && !responseIncomplete && !parametersIncomplete,
    missing,
    reasons: Array.from(new Set(reasons)),
    requestIncomplete,
    responseIncomplete,
    parametersIncomplete,
  };
}

function shortMissingLabel(label: string, t: Translate): string {
  if (label === '请求数据模型') return t('请求模型');
  if (label === '响应数据模型') return t('响应模型');
  return t(label);
}

function endpointCoverageTagMeta(
  status: EndpointCoverageStatus,
  t: Translate,
): { label: string; color: string } {
  switch (status) {
    case 'approved':
      return { label: t('已覆盖'), color: 'green' };
    case 'draft_only':
      return { label: t('仅草稿'), color: 'blue' };
    default:
      return { label: t('未覆盖'), color: 'red' };
  }
}

function scenarioCoverageTagMeta(
  status: EndpointScenarioCoverageStatus,
  t: Translate,
): { label: string; color: string } {
  switch (status) {
    case 'approved':
      return { label: t('已确认'), color: 'green' };
    case 'draft':
      return { label: t('待确认'), color: 'blue' };
    case 'review':
      return { label: t('需复核'), color: 'orange' };
    case 'not_applicable':
      return { label: t('不适用'), color: 'default' };
    default:
      return { label: t('待补齐'), color: 'red' };
  }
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
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const canEdit = role === 'owner' || role === 'admin' || role === 'member';
  const [keyword, setKeyword] = useState('');
  const [methodFilter, setMethodFilter] = useState<string | undefined>();
  const [coverageFilter, setCoverageFilter] = useState<
    'uncovered' | 'draft_only' | 'approved' | 'high_risk_uncovered' | undefined
  >();
  const [onlyIncomplete, setOnlyIncomplete] = useState(false);
  const [detail, setDetail] = useState<SystemEndpoint | null>(null);
  const [editing, setEditing] = useState<SystemEndpoint | null>(null);
  const [caseDrawerId, setCaseDrawerId] = useState<string | null>(null);
  const [apiGenEndpointRefs, setApiGenEndpointRefs] = useState<string[]>([]);
  const [apiGenEndpointSearch, setApiGenEndpointSearch] = useState('');
  const [aiGenOpen, setAiGenOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm<EndpointFormValues>();

  const modelQuery = useQuery({
    queryKey: ['project', projectId, 'system-model'],
    queryFn: () => systemModelApi.getLatest(projectId),
  });
  const coverageQuery = useQuery({
    queryKey: ['project', projectId, 'endpoint-coverage'],
    queryFn: () => endpointCoverageApi.get(projectId),
  });
  const coverageSummary = coverageQuery.data?.summary;
  const coverageByRef = useMemo(() => {
    const map = new Map<string, EndpointCoverageItem>();
    for (const item of coverageQuery.data?.items ?? []) {
      map.set(`${item.method.toUpperCase()} ${item.path}`, item);
    }
    return map;
  }, [coverageQuery.data]);
  const { tasks, hasActiveTask } = useGenerationTasks(projectId, () => {
    refresh();
  });
  const createTask = useCreateGenerationTask(projectId);
  const model = modelQuery.data?.model ?? null;
  const completenessList = useMemo(
    () =>
      (model?.endpoints ?? []).map((endpoint) => ({
        endpoint,
        completeness: evaluateCompleteness(endpoint),
      })),
    [model],
  );
  const completenessMap = useMemo(() => {
    const map = new Map<string, EndpointCompleteness>();
    for (const item of completenessList) {
      map.set(item.endpoint.id, item.completeness);
    }
    return map;
  }, [completenessList]);
  const incompleteCount = completenessList.filter((item) => !item.completeness.complete).length;
  const onlyIncompleteActive = onlyIncomplete && incompleteCount > 0;
  const incompleteBreakdown = useMemo(() => {
    let request = 0;
    let response = 0;
    let parameters = 0;
    for (const item of completenessList) {
      if (item.completeness.requestIncomplete) request += 1;
      if (item.completeness.responseIncomplete) response += 1;
      if (item.completeness.parametersIncomplete) parameters += 1;
    }
    return [
      request > 0 ? t('请求模型 {count}', { count: request }) : '',
      response > 0 ? t('响应模型 {count}', { count: response }) : '',
      parameters > 0 ? t('请求参数 {count}', { count: parameters }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }, [completenessList, t]);

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'system-model'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'endpoint-coverage'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'test-cases'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  }

  const saveMutation = useMutation({
    mutationFn: (values: EndpointFormValues) => {
      const parsedParameters = parseJsonText(values.parametersText, t('请求参数'), t);
      if (parsedParameters !== undefined && !Array.isArray(parsedParameters)) {
        throw new Error(t('请求参数必须是 JSON 数组'));
      }
      const requestSchema = parseJsonText(values.requestSchemaText, t('请求数据模型'), t);
      const responseSchema = parseJsonText(values.responseSchemaText, t('响应数据模型'), t);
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
      message.success(editing ? t('接口已更新') : t('接口已创建'));
      setModalOpen(false);
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (endpointId: string) => systemModelApi.deleteEndpoint(projectId, endpointId),
    onSuccess: () => {
      message.success(t('接口已删除'));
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
      if (onlyIncompleteActive) {
        const completeness = completenessMap.get(item.id);
        if (!completeness || completeness.complete) return false;
      }
      const coverage = coverageByRef.get(`${item.method.toUpperCase()} ${item.path}`);
      if (coverageFilter === 'uncovered' && coverage?.coverageStatus !== 'uncovered') {
        return false;
      }
      if (coverageFilter === 'draft_only' && coverage?.coverageStatus !== 'draft_only') {
        return false;
      }
      if (coverageFilter === 'approved' && coverage?.coverageStatus !== 'approved') {
        return false;
      }
      if (
        coverageFilter === 'high_risk_uncovered' &&
        !(coverage?.coverageStatus === 'uncovered' && item.riskLevel === 'high')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.path.toLowerCase().includes(q) ||
        (item.summary ?? '').toLowerCase().includes(q) ||
        (item.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [
    model,
    keyword,
    methodFilter,
    onlyIncompleteActive,
    completenessMap,
    coverageByRef,
    coverageFilter,
  ]);

  const suggestedGenerateRefs = useMemo(
    () =>
      endpoints
        .filter((item) => {
          const coverage = coverageByRef.get(`${item.method.toUpperCase()} ${item.path}`);
          return !coverage || coverage.coverageStatus !== 'approved';
        })
        .map((item) => `${item.method.toUpperCase()} ${item.path}`),
    [endpoints, coverageByRef],
  );
  const uncoveredRefs = useMemo(
    () =>
      (model?.endpoints ?? [])
        .filter((item) => {
          const coverage = coverageByRef.get(`${item.method.toUpperCase()} ${item.path}`);
          return coverage?.coverageStatus === 'uncovered';
        })
        .map((item) => `${item.method.toUpperCase()} ${item.path}`),
    [model, coverageByRef],
  );
  const openAiGenerate = (refs?: string[]) => {
    setApiGenEndpointRefs(refs && refs.length > 0 ? refs : suggestedGenerateRefs);
    setApiGenEndpointSearch('');
    setAiGenOpen(true);
  };
  const detailCoverage = detail
    ? (coverageByRef.get(`${detail.method.toUpperCase()} ${detail.path}`) ?? null)
    : null;

  const detailRequestKind = detail ? resolveRequestKind(detail) : 'none';
  const detailResponseKind = detail ? resolveResponseKind(detail) : 'none';
  const detailCompleteness = detail ? evaluateCompleteness(detail) : null;
  const detailRequestGaps = targetGaps(detail?.analysis, 'request');
  const detailResponseGaps = targetGaps(detail?.analysis, 'response');
  const detailRequestIncomplete = detailRequestKind === 'unknown' || detailRequestGaps.length > 0;
  const detailResponseIncomplete =
    detailResponseKind === 'unknown' || detailResponseGaps.length > 0;

  function completeEndpointSchemas(target: 'request' | 'response') {
    if (!detail) return;
    createTask.mutate({
      type: 'endpoint_schemas',
      prompt: t(
        '请重点补全接口 {method} {path} 的{target}数据模型；结合仓库源码上下文推断字段，无法确定时给出最小合理结构。',
        {
          method: detail.method,
          path: detail.path,
          target: target === 'request' ? t('请求体') : t('响应'),
        },
      ),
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

  function renderIncompleteAlert(
    target: 'request' | 'response',
    gaps: EndpointGap[],
    message: string,
  ) {
    return (
      <Alert
        type="warning"
        showIcon
        message={message}
        description={
          <div>
            {gaps.length > 0 ? (
              renderGaps(gaps)
            ) : (
              <div>
                {target === 'request'
                  ? t('有请求体但未能静态解析其字段结构。')
                  : t('未能静态解析响应体字段结构。')}
              </div>
            )}
            <div style={{ marginTop: 8 }}>
              <Button
                size="small"
                type="primary"
                ghost
                disabled={!canEdit || !model || hasActiveTask}
                loading={createTask.isPending}
                onClick={() => completeEndpointSchemas(target)}
              >
                {target === 'request' ? t('用 AI 补全请求模型') : t('用 AI 补全响应模型')}
              </Button>
              <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
                {t('也可点击顶部「AI 补全接口模型」批量处理')}
              </Typography.Text>
            </div>
          </div>
        }
      />
    );
  }

  return (
    <div>
      <Card
        title={
          model
            ? t('{title} · 接口列表（{count}）', {
                title: model.title,
                count: model.endpoints.length,
              })
            : t('接口列表')
        }
        style={{ marginBottom: 16 }}
        extra={
          <Space wrap>
            {canEdit && (
              <Button size="small" onClick={openCreate}>
                {t('新建接口')}
              </Button>
            )}
            <SystemModelActions projectId={projectId} role={role} size="small" />
            <AiGenerateButton
              projectId={projectId}
              label={
                incompleteCount > 0
                  ? t('AI 补全接口模型（{count}）', { count: incompleteCount })
                  : t('AI 补全接口模型')
              }
              title={t('AI 补全未采集完整的接口模型')}
              description={t(
                '系统会自动定位信息未采集完整的接口（请求模型、响应模型或请求参数缺失），AI 结合接口列表与源码上下文补全 JSON Schema；补全结果会标记来源并保存为新的模型版本。',
              )}
              placeholder={t(
                '例如：优先补全订单相关接口的请求与响应字段，金额字段使用 number 类型',
              )}
              size="small"
              buttonType={incompleteCount > 0 ? 'primary' : 'default'}
              disabled={
                !canEdit ||
                !model ||
                (model.endpoints?.length ?? 0) === 0 ||
                incompleteCount === 0 ||
                hasActiveTask
              }
              loading={createTask.isPending}
              onGenerate={(prompt, locale) =>
                createTask.mutate({
                  type: 'endpoint_schemas',
                  ...(prompt ? { prompt } : {}),
                  ...(locale ? { locale } : {}),
                })
              }
            />
            <AiGenerateButton
              projectId={projectId}
              label={
                (coverageSummary?.endpointUncovered ?? 0) > 0
                  ? t('AI 补齐未覆盖接口用例')
                  : t('AI 生成接口用例')
              }
              title={t('AI 生成接口用例')}
              description={t(
                'AI 将基于所选接口与当前系统模型生成可执行接口用例；打开时默认勾选当前筛选下未覆盖或仅草稿的接口，可再调整范围并补充关注重点。',
              )}
              size="small"
              buttonType={(coverageSummary?.endpointUncovered ?? 0) > 0 ? 'primary' : 'default'}
              disabled={!canEdit || !model || hasActiveTask}
              loading={createTask.isPending}
              open={aiGenOpen}
              okDisabled={apiGenEndpointRefs.length === 0}
              onOpenChange={(open) => {
                setAiGenOpen(open);
                if (open) {
                  setApiGenEndpointRefs(suggestedGenerateRefs);
                  setApiGenEndpointSearch('');
                }
              }}
              extra={
                <EndpointPicker
                  endpoints={model?.endpoints ?? []}
                  selectedRefs={apiGenEndpointRefs}
                  onChange={setApiGenEndpointRefs}
                  search={apiGenEndpointSearch}
                  onSearchChange={setApiGenEndpointSearch}
                />
              }
              onGenerate={(prompt, locale) =>
                createTask.mutate({
                  type: 'api_cases',
                  endpointRefs: apiGenEndpointRefs,
                  ...(prompt ? { prompt } : {}),
                  ...(locale ? { locale } : {}),
                })
              }
            />
            {onNavigateTab && (
              <Button size="small" onClick={() => onNavigateTab('test-cases')}>
                {t('查看测试用例')}
              </Button>
            )}
          </Space>
        }
      >
        <AiGenerationProgress projectId={projectId} tasks={tasks} type="endpoint_schemas" />
        <AiGenerationProgress projectId={projectId} tasks={tasks} type="api_cases" />
        {model ? (
          <div style={{ marginBottom: 12 }}>
            <Tag>{t('来源：{source}', { source: model.sourceType })}</Tag>
            <Tag>{model.sourceRef}</Tag>
            <Typography.Text type="secondary">{model.summary}</Typography.Text>
          </div>
        ) : (
          <div style={{ marginBottom: 12 }}>
            <Typography.Text type="secondary">
              {t(
                '尚未接入系统：可扫描项目 Git 仓库、导入 OpenAPI，或直接「新建接口」手工维护接口列表。',
              )}
            </Typography.Text>
          </div>
        )}
        {model && incompleteCount > 0 && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message={
              <Space wrap size={8}>
                <span>{t('{count} 个接口信息未采集完整', { count: incompleteCount })}</span>
                {incompleteBreakdown && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {incompleteBreakdown}
                  </Typography.Text>
                )}
                {!onlyIncompleteActive && (
                  <Button
                    size="small"
                    type="link"
                    style={{ paddingInline: 0 }}
                    onClick={() => setOnlyIncomplete(true)}
                  >
                    {t('只看待补全')}
                  </Button>
                )}
              </Space>
            }
            action={
              <Button
                size="small"
                type="primary"
                disabled={!canEdit || hasActiveTask}
                loading={createTask.isPending}
                onClick={() => createTask.mutate({ type: 'endpoint_schemas' })}
              >
                {t('AI 一键补全')}
              </Button>
            }
          />
        )}
        {model && coverageSummary && coverageSummary.endpointTotal > 0 && (
          <Alert
            type={coverageSummary.highRiskUncovered > 0 ? 'warning' : 'info'}
            showIcon
            style={{ marginBottom: 12 }}
            message={
              <Space wrap size={8}>
                <span>
                  {t('接口用例覆盖：已覆盖 {approved} · 仅草稿 {draftOnly} · 未覆盖 {uncovered}', {
                    approved: coverageSummary.endpointApproved,
                    draftOnly: coverageSummary.endpointDraftOnly,
                    uncovered: coverageSummary.endpointUncovered,
                  })}
                </span>
                {coverageSummary.highRiskUncovered > 0 && (
                  <Tag color="red">
                    {t('高风险未覆盖 {count}', { count: coverageSummary.highRiskUncovered })}
                  </Tag>
                )}
                {coverageSummary.highRiskDraftOnly > 0 && (
                  <Tag color="orange">
                    {t('高风险仅草稿 {count}', { count: coverageSummary.highRiskDraftOnly })}
                  </Tag>
                )}
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('仅已确认接口用例计入「已覆盖」')}
                </Typography.Text>
              </Space>
            }
            action={
              <Space wrap size={4}>
                <Button
                  size="small"
                  type={coverageFilter === 'uncovered' ? 'primary' : 'default'}
                  disabled={coverageSummary.endpointUncovered === 0}
                  onClick={() =>
                    setCoverageFilter((value) => (value === 'uncovered' ? undefined : 'uncovered'))
                  }
                >
                  {t('只看未覆盖（{count}）', { count: coverageSummary.endpointUncovered })}
                </Button>
                {coverageSummary.highRiskUncovered > 0 && (
                  <Button
                    size="small"
                    type={coverageFilter === 'high_risk_uncovered' ? 'primary' : 'default'}
                    onClick={() =>
                      setCoverageFilter((value) =>
                        value === 'high_risk_uncovered' ? undefined : 'high_risk_uncovered',
                      )
                    }
                  >
                    {t('高风险未覆盖（{count}）', { count: coverageSummary.highRiskUncovered })}
                  </Button>
                )}
                <Button
                  size="small"
                  type="primary"
                  ghost
                  disabled={!canEdit || hasActiveTask || uncoveredRefs.length === 0}
                  loading={createTask.isPending}
                  onClick={() => openAiGenerate(uncoveredRefs)}
                >
                  {t('AI 为未覆盖接口生成用例（{count}）', { count: uncoveredRefs.length })}
                </Button>
              </Space>
            }
          />
        )}
        <Space wrap style={{ marginBottom: 12 }}>
          <Input.Search
            allowClear
            placeholder={t('搜索路径 / 说明 / 标签')}
            style={{ width: 260 }}
            onSearch={(value) => setKeyword(value)}
            onChange={(event) => {
              if (!event.target.value) setKeyword('');
            }}
          />
          <Select
            allowClear
            placeholder={t('请求方法')}
            style={{ width: 130 }}
            value={methodFilter}
            onChange={setMethodFilter}
            options={METHOD_OPTIONS}
          />
          {model && (
            <Select
              allowClear
              placeholder={t('用例覆盖状态')}
              style={{ width: 170 }}
              value={coverageFilter}
              onChange={setCoverageFilter}
              options={[
                {
                  value: 'uncovered',
                  label: t('未覆盖（{count}）', { count: coverageSummary?.endpointUncovered ?? 0 }),
                },
                {
                  value: 'draft_only',
                  label: t('仅草稿（{count}）', { count: coverageSummary?.endpointDraftOnly ?? 0 }),
                },
                {
                  value: 'approved',
                  label: t('已覆盖（{count}）', { count: coverageSummary?.endpointApproved ?? 0 }),
                },
                {
                  value: 'high_risk_uncovered',
                  label: t('高风险未覆盖（{count}）', {
                    count: coverageSummary?.highRiskUncovered ?? 0,
                  }),
                },
              ]}
            />
          )}
          {model && (
            <Button
              type={onlyIncompleteActive ? 'primary' : 'default'}
              disabled={incompleteCount === 0}
              onClick={() => setOnlyIncomplete((value) => !value)}
            >
              {t('仅看待补全（{count}）', { count: incompleteCount })}
            </Button>
          )}
          <Typography.Text type="secondary">
            {onlyIncompleteActive || coverageFilter
              ? t('显示 {shown} / {total} 个接口', {
                  shown: endpoints.length,
                  total: model?.endpoints.length ?? 0,
                })
              : t('共 {count} 个接口', { count: endpoints.length })}
          </Typography.Text>
          {!model && <Tag>{t('可手工新建接口，或扫描 Git 仓库 / 导入 OpenAPI')}</Tag>}
        </Space>
        <Table<SystemEndpoint>
          rowKey="id"
          size="small"
          loading={modelQuery.isLoading}
          dataSource={endpoints}
          pagination={{ pageSize: 20 }}
          scroll={{ x: 1620 }}
          locale={{
            emptyText: model
              ? onlyIncompleteActive
                ? t('没有待补全的接口')
                : t('暂无接口')
              : t('尚未接入系统，暂无接口'),
          }}
          columns={[
            {
              title: t('方法'),
              dataIndex: 'method',
              width: 90,
              render: (value: string) => <Tag color={METHOD_COLORS[value] ?? 'blue'}>{value}</Tag>,
            },
            {
              title: t('路径'),
              dataIndex: 'path',
              width: 300,
              render: (value: string, record) => (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <EllipsisText title={value} style={{ flex: 1, minWidth: 0 }}>
                    {value}
                  </EllipsisText>
                  {record.source === 'manual' && (
                    <Tag style={{ marginInlineEnd: 0, flexShrink: 0 }}>{t('手工')}</Tag>
                  )}
                </div>
              ),
            },
            {
              title: t('信息完整度'),
              key: 'completeness',
              width: 190,
              render: (_, record) => {
                const completeness = completenessMap.get(record.id) ?? evaluateCompleteness(record);
                if (completeness.complete) return <Tag color="green">{t('完整')}</Tag>;
                const missingText = completeness.missing
                  .map((label) => shortMissingLabel(label, t))
                  .join(t('、'));
                return (
                  <Space size={6} wrap>
                    <Tooltip
                      title={
                        completeness.reasons.join(t('；')) ||
                        t('缺少{missing}', { missing: missingText })
                      }
                    >
                      <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                        {t('待补全')}
                      </Tag>
                    </Tooltip>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {missingText}
                    </Typography.Text>
                  </Space>
                );
              },
            },
            {
              title: t('用例覆盖'),
              key: 'coverage',
              width: 190,
              render: (_, record) => {
                if (coverageQuery.isLoading) {
                  return <Typography.Text type="secondary">-</Typography.Text>;
                }
                const coverage = coverageByRef.get(`${record.method.toUpperCase()} ${record.path}`);
                if (!coverage) {
                  return (
                    <Tag color="red" style={{ marginInlineEnd: 0 }}>
                      {t('未覆盖')}
                    </Tag>
                  );
                }
                const meta = endpointCoverageTagMeta(coverage.coverageStatus, t);
                const scenarioHint = coverage.scenarios
                  .filter((view) => view.status !== 'not_applicable')
                  .map(
                    (view) =>
                      `${enumLabel('scenario', view.scenario, t)}：${scenarioCoverageTagMeta(view.status, t).label}`,
                  )
                  .join(' · ');
                return (
                  <Tooltip title={scenarioHint || t('暂无用例')}>
                    <Space
                      direction="vertical"
                      size={2}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setDetail(record)}
                    >
                      <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                        {meta.label}
                      </Tag>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {t('已确认 {approved} · 草稿 {draft}', {
                          approved: coverage.approvedCaseCount,
                          draft: coverage.draftCaseCount,
                        })}
                        {coverage.gapScenarioCells > 0
                          ? ` · ${t('缺口 {count} 场景', { count: coverage.gapScenarioCells })}`
                          : ''}
                      </Typography.Text>
                    </Space>
                  </Tooltip>
                );
              },
            },
            {
              title: t('说明'),
              dataIndex: 'summary',
              width: 240,
              render: (value: string) => (
                <EllipsisText title={value || '-'}>{value || '-'}</EllipsisText>
              ),
            },
            {
              title: t('标签'),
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
              title: t('鉴权'),
              dataIndex: 'requiresAuth',
              width: 80,
              render: (value: boolean) => (value ? t('是') : t('否')),
            },
            {
              title: t('风险'),
              dataIndex: 'riskLevel',
              width: 90,
              render: (value: string) => {
                const meta = enumTagMeta('riskLevel', value, t);
                return <Tag color={meta.color}>{meta.label}</Tag>;
              },
            },
            {
              title: t('操作'),
              width: 240,
              fixed: 'right',
              render: (_, record) => (
                <Space wrap size={0}>
                  <Button type="link" size="small" onClick={() => setDetail(record)}>
                    {t('查看详情')}
                  </Button>
                  <Button
                    type="link"
                    size="small"
                    disabled={!canEdit}
                    onClick={() => openEdit(record)}
                  >
                    {t('编辑')}
                  </Button>
                  <Popconfirm
                    title={t('确定删除该接口？')}
                    disabled={!canEdit}
                    onConfirm={() => {
                      if (detail?.id === record.id) setDetail(null);
                      deleteMutation.mutate(record.id);
                    }}
                  >
                    <Button type="link" danger size="small" disabled={!canEdit}>
                      {t('删除')}
                    </Button>
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={
          detail ? (
            <EllipsisText title={`${detail.method} ${detail.path}`}>
              {`${detail.method} ${detail.path}`}
            </EllipsisText>
          ) : (
            t('接口详情')
          )
        }
        open={Boolean(detail)}
        width={760}
        onClose={() => setDetail(null)}
        destroyOnHidden
      >
        {detail && (
          <div>
            <AiGenerationProgress projectId={projectId} tasks={tasks} type="endpoint_schemas" />
            <Descriptions size="small" bordered column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label={t('方法')}>
                <Tag color={METHOD_COLORS[detail.method] ?? 'blue'}>{detail.method}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('风险')}>
                {(() => {
                  const meta = enumTagMeta('riskLevel', detail.riskLevel, t);
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                })()}
              </Descriptions.Item>
              <Descriptions.Item label={t('路径')} span={2}>
                {detail.path}
              </Descriptions.Item>
              <Descriptions.Item label={t('信息完整度')} span={2}>
                {detailCompleteness?.complete ? (
                  <Tag color="green">{t('完整')}</Tag>
                ) : (
                  <Space wrap size={6}>
                    <Tag color="orange">{t('待补全')}</Tag>
                    <Typography.Text>
                      {detailCompleteness?.missing
                        .map((label) => shortMissingLabel(label, t))
                        .join(t('、')) || '-'}
                    </Typography.Text>
                    {detailCompleteness && detailCompleteness.reasons.length > 0 && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {detailCompleteness.reasons.join(t('；'))}
                      </Typography.Text>
                    )}
                  </Space>
                )}
              </Descriptions.Item>
              <Descriptions.Item label={t('说明')} span={2}>
                {detail.summary || '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('鉴权')}>
                {detail.requiresAuth ? t('是') : t('否')}
              </Descriptions.Item>
              <Descriptions.Item label={t('成功状态码')}>{detail.successCode}</Descriptions.Item>
              <Descriptions.Item label={t('标签')} span={2}>
                {detail.tags && detail.tags.length > 0 ? detail.tags.join(t('、')) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label={t('模型来源')} span={2}>
                <Space wrap size={6}>
                  <Tag color={endpointSourceColor(detail.analysis?.source)}>
                    {endpointSourceLabel(detail.analysis?.source, t)}
                  </Tag>
                  <Tag color={detail.analysis?.confidence === 'declared' ? 'green' : 'orange'}>
                    {endpointConfidenceLabel(detail.analysis?.confidence, t)}
                  </Tag>
                  {detail.analysis?.aiAssisted && <Tag color="purple">{t('AI 辅助补全')}</Tag>}
                  {detail.analysis?.sourceFile && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {detail.analysis.sourceFile}
                    </Typography.Text>
                  )}
                </Space>
                {detail.analysis?.notes && detail.analysis.notes.length > 0 && (
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--tm-text-tertiary)' }}>
                    {detail.analysis.notes.join(t('；'))}
                  </div>
                )}
              </Descriptions.Item>
            </Descriptions>

            <Card
              size="small"
              style={{ marginBottom: 12 }}
              title={
                <Space wrap size={6}>
                  <span>{t('关联测试用例')}</span>
                  {detailCoverage && (
                    <>
                      {(() => {
                        const meta = endpointCoverageTagMeta(detailCoverage.coverageStatus, t);
                        return <Tag color={meta.color}>{meta.label}</Tag>;
                      })()}
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {t('已确认 {approved} · 草稿 {draft}', {
                          approved: detailCoverage.approvedCaseCount,
                          draft: detailCoverage.draftCaseCount,
                        })}
                      </Typography.Text>
                    </>
                  )}
                </Space>
              }
              extra={
                canEdit ? (
                  <Button
                    size="small"
                    disabled={!model || hasActiveTask}
                    loading={createTask.isPending}
                    onClick={() =>
                      createTask.mutate({
                        type: 'api_cases',
                        endpointRefs: [`${detail.method.toUpperCase()} ${detail.path}`],
                      })
                    }
                  >
                    {detailCoverage && detailCoverage.gapScenarioCells > 0
                      ? t('AI 补齐该接口缺口场景')
                      : t('AI 为该接口生成用例')}
                  </Button>
                ) : null
              }
            >
              {detailCoverage ? (
                <>
                  <Space wrap size={4} style={{ marginBottom: 8 }}>
                    {detailCoverage.scenarios
                      .filter((view) => view.status !== 'not_applicable')
                      .map((view) => {
                        const meta = scenarioCoverageTagMeta(view.status, t);
                        return (
                          <Tag key={view.scenario} color={meta.color}>
                            {enumLabel('scenario', view.scenario, t)} {meta.label}
                          </Tag>
                        );
                      })}
                  </Space>
                  {detailCoverage.cases.length === 0 ? (
                    <Typography.Text type="secondary">
                      {t(
                        '暂无关联的接口用例，可点击右上角让 AI 生成，或前往「测试用例」手工新增。',
                      )}
                    </Typography.Text>
                  ) : (
                    <Table<EndpointCoverageItem['cases'][number]>
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={detailCoverage.cases}
                      columns={[
                        {
                          title: t('场景'),
                          dataIndex: 'scenario',
                          width: 110,
                          render: (value: string) => (
                            <Tag color={enumColor('scenario', value)}>
                              {enumLabel('scenario', value, t)}
                            </Tag>
                          ),
                        },
                        {
                          title: t('用例'),
                          dataIndex: 'name',
                          render: (value: string, record) => (
                            <Button
                              type="link"
                              size="small"
                              style={{ paddingInline: 0, height: 'auto', textAlign: 'left' }}
                              onClick={() => setCaseDrawerId(record.id)}
                            >
                              {value} <Tag>v{record.version}</Tag>
                            </Button>
                          ),
                        },
                        {
                          title: t('状态'),
                          dataIndex: 'status',
                          width: 90,
                          render: (value: string) => {
                            const meta = enumTagMeta('caseStatus', value, t);
                            return <Tag color={meta.color}>{meta.label}</Tag>;
                          },
                        },
                        {
                          title: t('操作'),
                          width: 100,
                          render: (_, record) => (
                            <Button
                              type="link"
                              size="small"
                              onClick={() => setCaseDrawerId(record.id)}
                            >
                              {t('查看/编辑')}
                            </Button>
                          ),
                        },
                      ]}
                    />
                  )}
                </>
              ) : (
                <Typography.Text type="secondary">{t('暂无关联的接口用例')}</Typography.Text>
              )}
            </Card>

            <Card size="small" title={t('请求参数（Parameters）')} style={{ marginBottom: 12 }}>
              {detail.parameters && detail.parameters.length > 0 ? (
                <pre style={{ margin: 0, maxHeight: 280, overflow: 'auto' }}>
                  {pretty(detail.parameters)}
                </pre>
              ) : (
                <Typography.Text type="secondary">{t('无请求参数')}</Typography.Text>
              )}
            </Card>

            <Card
              size="small"
              title={
                <span>
                  {t('请求数据模型（Request Schema）')}
                  <Tag
                    style={{ marginLeft: 8 }}
                    color={
                      detailRequestIncomplete
                        ? 'orange'
                        : detailRequestKind === 'none'
                          ? 'default'
                          : 'green'
                    }
                  >
                    {detailRequestIncomplete
                      ? t('待补全')
                      : detailRequestKind === 'none'
                        ? t('无需请求体')
                        : t('已采集')}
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
                    <div style={{ marginTop: 8 }}>
                      {renderIncompleteAlert(
                        'request',
                        detailRequestGaps,
                        t('请求模型仍有解析提示，建议用 AI 校准'),
                      )}
                    </div>
                  )}
                </>
              ) : detailRequestKind === 'unknown' ? (
                renderIncompleteAlert('request', detailRequestGaps, t('未能识别请求数据结构'))
              ) : (
                <Typography.Text type="secondary">
                  {requestKindDescription(detail, detailRequestKind, t)}
                </Typography.Text>
              )}
            </Card>

            <Card
              size="small"
              title={
                <span>
                  {t('响应数据模型（Response Schema）')}
                  <Tag
                    style={{ marginLeft: 8 }}
                    color={
                      detailResponseIncomplete
                        ? 'orange'
                        : detailResponseKind === 'none'
                          ? 'default'
                          : 'green'
                    }
                  >
                    {detailResponseIncomplete
                      ? t('待补全')
                      : detailResponseKind === 'none'
                        ? t('无需响应体')
                        : t('已采集')}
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
                    <div style={{ marginTop: 8 }}>
                      {renderIncompleteAlert(
                        'response',
                        detailResponseGaps,
                        t('响应模型仍有解析提示，建议用 AI 校准'),
                      )}
                    </div>
                  )}
                </>
              ) : detailResponseKind === 'unknown' ? (
                renderIncompleteAlert('response', detailResponseGaps, t('未能识别响应数据结构'))
              ) : (
                <Typography.Text type="secondary">
                  {responseKindDescription(detail, detailResponseKind, t)}
                </Typography.Text>
              )}
            </Card>
          </div>
        )}
      </Drawer>

      <Drawer
        title={editing ? t('编辑接口') : t('新建接口')}
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        width={900}
        destroyOnHidden
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              onClick={() => {
                setModalOpen(false);
                setEditing(null);
              }}
            >
              {t('取消')}
            </Button>
            <Button
              type="primary"
              loading={saveMutation.isPending}
              disabled={!canEdit}
              onClick={() => form.submit()}
            >
              {t('保存')}
            </Button>
          </div>
        }
      >
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => saveMutation.mutate(values)}
        >
          <Tabs
            items={[
              {
                key: 'basic',
                label: t('基本信息'),
                forceRender: true,
                children: (
                  <div>
                    <Space size={16} wrap>
                      <Form.Item label={t('方法')} name="method" rules={[{ required: true }]}>
                        <Select style={{ width: 130 }} options={METHOD_OPTIONS} />
                      </Form.Item>
                      <Form.Item
                        label={t('路径')}
                        name="path"
                        rules={[{ required: true, message: t('请输入路径') }]}
                      >
                        <Input
                          style={{ width: 380 }}
                          placeholder="/api/orders/{id}"
                          maxLength={500}
                        />
                      </Form.Item>
                      <Form.Item label="operationId" name="operationId">
                        <Input
                          style={{ width: 220 }}
                          placeholder={t('可选，如 createOrder')}
                          maxLength={200}
                        />
                      </Form.Item>
                    </Space>
                    <Form.Item label={t('说明')} name="summary">
                      <Input.TextArea
                        rows={3}
                        placeholder={t('可选：接口用途说明')}
                        maxLength={2000}
                      />
                    </Form.Item>
                    <Form.Item label={t('标签')} name="tags">
                      <Select mode="tags" placeholder={t('输入标签后回车，如 order / core')} />
                    </Form.Item>
                    <Space size={16} wrap align="start">
                      <Form.Item label={t('请求 Content-Type')} name="requestContentType">
                        <Input
                          style={{ width: 260 }}
                          placeholder={t('例如 application/json')}
                          maxLength={100}
                        />
                      </Form.Item>
                      <Form.Item label={t('成功状态码')} name="successCode">
                        <InputNumber min={100} max={599} style={{ width: 130 }} />
                      </Form.Item>
                      <Form.Item label={t('需要鉴权')} name="requiresAuth" valuePropName="checked">
                        <Switch />
                      </Form.Item>
                      <Form.Item
                        label={t('风险等级')}
                        name="riskLevel"
                        rules={[{ required: true }]}
                      >
                        <Select style={{ width: 130 }} options={enumOptions('riskLevel', t)} />
                      </Form.Item>
                    </Space>
                  </div>
                ),
              },
              {
                key: 'parameters',
                label: t('请求参数'),
                forceRender: true,
                children: (
                  <Form.Item
                    label={t('请求参数（JSON 数组，如 path / query / header 参数）')}
                    name="parametersText"
                    rules={[
                      {
                        validator: (_, value) => validateJsonText(_, value, t('请求参数'), t, true),
                      },
                    ]}
                  >
                    <Input.TextArea
                      rows={16}
                      style={JSON_TEXT_STYLE}
                      placeholder='[{"name":"id","in":"path","required":true,"schema":{"type":"string"}}]'
                    />
                  </Form.Item>
                ),
              },
              {
                key: 'requestSchema',
                label: t('请求模型'),
                forceRender: true,
                children: (
                  <Form.Item
                    label={t('请求数据模型（Request Schema，JSON Schema）')}
                    name="requestSchemaText"
                    rules={[
                      {
                        validator: (_, value) => validateJsonText(_, value, t('请求数据模型'), t),
                      },
                    ]}
                  >
                    <Input.TextArea
                      rows={18}
                      style={JSON_TEXT_STYLE}
                      placeholder='{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}'
                    />
                  </Form.Item>
                ),
              },
              {
                key: 'responseSchema',
                label: t('响应模型'),
                forceRender: true,
                children: (
                  <Form.Item
                    label={t('响应数据模型（Response Schema，JSON Schema）')}
                    name="responseSchemaText"
                    rules={[
                      {
                        validator: (_, value) => validateJsonText(_, value, t('响应数据模型'), t),
                      },
                    ]}
                  >
                    <Input.TextArea
                      rows={18}
                      style={JSON_TEXT_STYLE}
                      placeholder='{"type":"object","properties":{"id":{"type":"string"}}}'
                    />
                  </Form.Item>
                ),
              },
            ]}
          />
        </Form>
      </Drawer>

      <PlanCaseDrawer
        projectId={projectId}
        caseId={caseDrawerId}
        canEdit={canEdit}
        onClose={() => setCaseDrawerId(null)}
        onChanged={refresh}
      />
    </div>
  );
}
