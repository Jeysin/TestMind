import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Modal,
  message,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Statistic,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import { useEffect, useMemo, useState } from 'react';
import {
  environmentsApi,
  type RunReport,
  type RunResult,
  runsApi,
  type TestRun,
  type UiCaseItem,
  type UiHealEventItem,
  type UiHealProposal,
  type UiHealRecordView,
  type UiHealVerificationView,
  type UiLocatorView,
  type UiMetrics,
  type UiStepResultView,
  type UiStepView,
  uiApi,
} from '@/services/api';

const CASE_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'blue' },
  approved: { label: '已确认', color: 'green' },
  archived: { label: '已归档', color: 'default' },
};

const HEALTH_META: Record<string, { label: string; color: string }> = {
  healthy: { label: '健康', color: 'green' },
  flaky: { label: 'flaky（连续自愈）', color: 'gold' },
  needs_maintenance: { label: '需维护', color: 'red' },
};

const RUN_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: '排队中', color: 'blue' },
  running: { label: '运行中', color: 'processing' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  cancelled: { label: '已取消', color: 'default' },
};

const PROPOSAL_STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待确认', color: 'gold' },
  applied: { label: '已应用', color: 'green' },
  rejected: { label: '已拒绝', color: 'default' },
};

const PROPOSAL_KIND_META: Record<string, { label: string; color: string }> = {
  locator: { label: '定位器修复', color: 'blue' },
  assertion: { label: '断言变更（需人工确认）', color: 'orange' },
  step: { label: '步骤变更（需人工确认）', color: 'purple' },
};

const HEAL_STATUS_META: Record<string, { label: string; color: string }> = {
  healed: { label: '已自愈', color: 'green' },
  failed: { label: '自愈失败', color: 'red' },
  blocked: { label: '护栏拦截', color: 'orange' },
};

const STEP_ACTION_LABELS: Record<string, string> = {
  goto: '打开页面',
  click: '点击',
  fill: '输入',
  select: '选择',
  press: '按键',
  check: '勾选',
  uncheck: '取消勾选',
  hover: '悬停',
  waitFor: '等待元素',
  switchWindow: '切换窗口',
  assertWindow: '断言窗口标题',
  assertVisible: '断言可见',
  assertHidden: '断言隐藏',
  assertText: '断言文本',
  assertValue: '断言输入值',
  assertUrl: '断言地址',
  assertEnabled: '断言可用',
};

type UiPlatformView = 'web' | 'electron' | 'windows';

const PLATFORM_OPTIONS: Array<{ label: string; value: UiPlatformView }> = [
  { label: 'Web', value: 'web' },
  { label: 'Electron 桌面', value: 'electron' },
  { label: 'Windows 原生', value: 'windows' },
];

const PLATFORM_META: Record<string, { label: string; color: string }> = {
  web: { label: 'Web', color: 'blue' },
  electron: { label: 'Electron', color: 'geekblue' },
  windows: { label: 'Windows', color: 'purple' },
};

const SCENARIO_LABELS: Record<string, string> = {
  login: '登录流程',
  crud: '核心 CRUD',
  critical_path: '关键路径',
  smoke: '冒烟',
};

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

function formatPercent(value?: number): string {
  return `${((Number(value) || 0) * 100).toFixed(2)}%`;
}

function formatDuration(ms?: number): string {
  const value = Number(ms) || 0;
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`;
  return `${Math.round(value)}ms`;
}

function locatorLabel(locator?: UiLocatorView | null): string {
  if (!locator) return '(无)';
  if (locator.strategy === 'role') {
    return `role=${locator.role ?? '?'}[name="${locator.name ?? ''}"]`;
  }
  const value = locator.value ?? locator.name ?? '';
  if (locator.strategy === 'testid') return `testid="${value}"`;
  if (locator.strategy === 'automationId') return `automationId="${value}"`;
  return `${locator.strategy}="${value}"`;
}

function layerLabel(layer: number): string {
  if (layer === 1) return 'L1 候选回退';
  if (layer === 2) return 'L2 可访问性树';
  if (layer === 3) return 'L3 AI 语义';
  return '护栏 / 非自愈';
}

function layerColor(layer: number): string {
  if (layer === 1) return 'blue';
  if (layer === 2) return 'cyan';
  if (layer === 3) return 'purple';
  return 'orange';
}

function stepActionLabel(action: string): string {
  return STEP_ACTION_LABELS[action] ?? action;
}

function scenarioLabel(scenario: string): string {
  return SCENARIO_LABELS[scenario] ?? scenario;
}

async function openResultArtifact(projectId: string, resultId: string, name: string) {
  try {
    const blob = await uiApi.resultArtifactBlob(projectId, resultId, name);
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    message.error((error as Error).message);
  }
}

function ArtifactImage({
  projectId,
  resultId,
  name,
  height = 180,
}: {
  projectId: string;
  resultId: string;
  name: string;
  height?: number;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    uiApi
      .resultArtifactBlob(projectId, resultId, name)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, resultId, name]);
  if (!src) {
    return (
      <div
        style={{
          height,
          width: 260,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--tm-bg-subtle)',
          borderRadius: 6,
          color: 'var(--tm-text-tertiary)',
          fontSize: 12,
        }}
      >
        加载截图...
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noreferrer">
      <img
        src={src}
        alt={name}
        style={{
          maxWidth: '100%',
          maxHeight: height,
          borderRadius: 6,
          border: '1px solid var(--tm-border-subtle)',
        }}
      />
    </a>
  );
}

function KeyImage({
  projectId,
  objectKey,
  height = 180,
}: {
  projectId: string;
  objectKey: string;
  height?: number;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    uiApi
      .artifactBlobByKey(projectId, objectKey)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, objectKey]);
  if (!src) {
    return (
      <div
        style={{
          height: Math.min(height, 120),
          width: 200,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--tm-bg-subtle)',
          borderRadius: 6,
          color: 'var(--tm-text-tertiary)',
          fontSize: 12,
        }}
      >
        加载证据截图...
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noreferrer">
      <img
        src={src}
        alt="自愈证据截图"
        style={{
          maxWidth: '100%',
          maxHeight: height,
          borderRadius: 6,
          border: '1px solid var(--tm-border-subtle)',
        }}
      />
    </a>
  );
}

function VerificationTags({ record }: { record: { verification?: UiHealVerificationView } }) {
  const verification = record.verification;
  if (!verification) return <span style={{ color: 'var(--tm-text-tertiary)' }}>-</span>;
  const items: Array<{ label: string; ok?: boolean }> = [
    { label: '唯一', ok: verification.unique },
    { label: '可见', ok: verification.visible },
    { label: '可操作', ok: verification.actionable },
    { label: '动作成功', ok: verification.actionSucceeded },
  ];
  return (
    <Space size={4} wrap>
      {items.map((item) => (
        <Tag key={item.label} color={item.ok ? 'green' : 'default'}>
          {item.label}
        </Tag>
      ))}
    </Space>
  );
}

function HealRecordList({
  projectId,
  resultId,
  records,
}: {
  projectId: string;
  resultId: string;
  records: UiHealRecordView[];
}) {
  if (!records || records.length === 0) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>自愈记录</div>
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        {records.map((record) => {
          const key = `${record.stepIndex}-${record.layer}-${record.status}-${record.reason ?? ''}-${record.newLocator ? locatorLabel(record.newLocator) : ''}`;
          const screenshotKey = record.screenshotKey || record.snapshotKey;
          return (
            <Card key={key} size="small" style={{ background: 'var(--tm-bg-subtle)' }}>
              <Space wrap size={6} style={{ marginBottom: 6 }}>
                <Tag>
                  步骤 {record.stepIndex + 1} · {stepActionLabel(record.stepAction)}
                </Tag>
                <Tag color={layerColor(record.layer)}>{layerLabel(record.layer)}</Tag>
                <Tag color={HEAL_STATUS_META[record.status]?.color}>
                  {HEAL_STATUS_META[record.status]?.label ?? record.status}
                </Tag>
                {record.kind && <Tag color="geekblue">{record.kind}</Tag>}
                {record.confidence > 0 && <Tag>置信度 {record.confidence.toFixed(2)}</Tag>}
                <Tag>耗时 {formatDuration(record.durationMs)}</Tag>
              </Space>
              <div style={{ marginBottom: 6 }}>
                {record.newLocator ? (
                  <span>
                    <code>{locatorLabel(record.oldLocator)}</code> →{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator)}</code>
                  </span>
                ) : (
                  <span>
                    {record.oldLocator ? <code>{locatorLabel(record.oldLocator)}</code> : null}
                  </span>
                )}
              </div>
              {record.reason && (
                <div style={{ marginBottom: 6, color: 'var(--tm-text-secondary)' }}>
                  {record.reason}
                </div>
              )}
              {record.guardrail && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 6 }}
                  message={`护栏：${record.guardrail}（断言/步骤变更必须人工确认）`}
                />
              )}
              <Space wrap size={12}>
                <VerificationTags record={record} />
                {(record.provider || record.model) && (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    来源：{record.provider ?? '-'} / {record.model ?? '-'}
                  </span>
                )}
                {record.attempts && record.attempts.length > 0 && (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    尝试层级：
                    {record.attempts.map((item) => `L${item.layer}:${item.status}`).join(' → ')}
                  </span>
                )}
              </Space>
              {screenshotKey && resultId && (
                <div style={{ marginTop: 8 }}>
                  <KeyImage projectId={projectId} objectKey={screenshotKey} height={160} />
                </div>
              )}
            </Card>
          );
        })}
      </Space>
    </div>
  );
}

function UiResultCard({ projectId, result }: { projectId: string; result: RunResult }) {
  const response = (result.response ?? {}) as Record<string, unknown>;
  const files = ((result.artifacts as { files?: Record<string, string> })?.files ?? {}) as Record<
    string,
    string
  >;
  const fileNames = Object.keys(files);
  const steps = result.steps ?? [];
  const healRecords = result.healRecords ?? [];
  const suggestions = result.reviewSuggestions ?? [];
  const finalUrl = typeof response.finalUrl === 'string' ? response.finalUrl : '';
  const pageTitle = typeof response.pageTitle === 'string' ? response.pageTitle : '';
  const platform = typeof response.platform === 'string' ? response.platform : 'web';
  const windowTitle = typeof response.windowTitle === 'string' ? response.windowTitle : pageTitle;
  const appTitle = typeof response.appTitle === 'string' ? response.appTitle : '';
  return (
    <Card
      size="small"
      style={{ marginBottom: 12 }}
      title={
        <Space wrap size={6}>
          <span>{result.caseName}</span>
          <Tag
            color={
              result.status === 'passed' ? 'green' : result.status === 'failed' ? 'red' : 'orange'
            }
          >
            {result.status === 'passed' ? '通过' : result.status === 'failed' ? '失败' : '错误'}
          </Tag>
          {result.healed && <Tag color="cyan">已自愈</Tag>}
          {platform !== 'web' && (
            <Tag color={PLATFORM_META[platform]?.color}>
              {PLATFORM_META[platform]?.label ?? platform}
            </Tag>
          )}
          <Tag>v{result.caseVersion}</Tag>
          <Tag>{formatDuration(result.durationMs)}</Tag>
        </Space>
      }
    >
      {result.error && (
        <Alert type="error" showIcon message={result.error} style={{ marginBottom: 10 }} />
      )}
      {platform !== 'web' ? (
        <div
          style={{
            marginBottom: 8,
            fontSize: 12,
            color: 'var(--tm-text-secondary)',
            wordBreak: 'break-all',
          }}
        >
          桌面应用：{platform === 'electron' ? 'Electron' : 'Windows 原生'}
          {appTitle ? ` · 应用 ${appTitle}` : ''}
          {windowTitle ? ` · 窗口 ${windowTitle}` : ''}
        </div>
      ) : (
        (finalUrl || pageTitle) && (
          <div
            style={{
              marginBottom: 8,
              fontSize: 12,
              color: 'var(--tm-text-secondary)',
              wordBreak: 'break-all',
            }}
          >
            最终页面：{pageTitle ? `${pageTitle} · ` : ''}
            {finalUrl}
          </div>
        )
      )}
      {steps.length > 0 && (
        <Table<UiStepResultView>
          rowKey={(record) => `${record.index}-${record.action}`}
          size="small"
          pagination={false}
          dataSource={steps}
          scroll={{ x: 860 }}
          columns={[
            {
              title: '步骤',
              width: 220,
              render: (_value, record) => (
                <Space size={4} wrap>
                  <Tag>{record.index + 1}</Tag>
                  <span>{stepActionLabel(record.action)}</span>
                  {record.description && (
                    <span style={{ color: 'var(--tm-text-secondary)', fontSize: 12 }}>
                      {record.description}
                    </span>
                  )}
                </Space>
              ),
            },
            {
              title: '结果',
              width: 140,
              render: (_value, record) => (
                <Space size={4} wrap>
                  <Tag color={record.status === 'passed' ? 'green' : 'red'}>
                    {record.status === 'passed' ? '通过' : '失败'}
                  </Tag>
                  {record.healed && record.healLayer && (
                    <Tag color={layerColor(record.healLayer)}>L{record.healLayer} 自愈</Tag>
                  )}
                </Space>
              ),
            },
            {
              title: '耗时',
              width: 80,
              render: (_value, record) => formatDuration(record.durationMs),
            },
            {
              title: '定位器',
              width: 240,
              render: (_value, record) => {
                const target = record.target ? locatorLabel(record.target) : '';
                const effective = record.effectiveLocator
                  ? locatorLabel(record.effectiveLocator)
                  : '';
                if (!target && !effective) return '-';
                if (effective && target && effective !== target) {
                  return (
                    <span style={{ fontSize: 12 }}>
                      <code
                        style={{ color: 'var(--tm-text-tertiary)', textDecoration: 'line-through' }}
                      >
                        {target}
                      </code>
                      <br />
                      <code style={{ color: '#1677ff' }}>{effective}</code>
                    </span>
                  );
                }
                return <code style={{ fontSize: 12 }}>{effective || target}</code>;
              },
            },
            {
              title: '预期 / 实际',
              width: 180,
              render: (_value, record) => {
                if (record.expected == null && record.actual == null) return '-';
                return (
                  <span style={{ fontSize: 12 }}>
                    {record.expected != null && <div>预期：{String(record.expected)}</div>}
                    {record.actual != null && <div>实际：{String(record.actual)}</div>}
                  </span>
                );
              },
            },
            {
              title: '错误',
              render: (_value, record) => record.error ?? '-',
            },
          ]}
        />
      )}
      {suggestions.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 10 }}
          message="以下变更建议被护栏拦截，需人工确认（不会自动修改断言或步骤）"
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {suggestions.map((item) => (
                <li key={`${item.stepIndex}-${item.kind}-${item.reason}`}>
                  步骤 {item.stepIndex + 1}（{item.kind === 'assertion' ? '断言' : '步骤'}）：
                  {item.reason}
                  {item.suggestedValue !== undefined && `（建议值：${item.suggestedValue}）`}
                </li>
              ))}
            </ul>
          }
        />
      )}
      <HealRecordList projectId={projectId} resultId={result.id} records={healRecords} />
      {fileNames.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>运行产物</div>
          <Space wrap size={8}>
            {fileNames.map((name) => (
              <Button
                key={name}
                size="small"
                onClick={() => void openResultArtifact(projectId, result.id, name)}
              >
                {name}
              </Button>
            ))}
          </Space>
          <div style={{ marginTop: 8 }}>
            <Space wrap size={12}>
              {fileNames
                .filter((name) => name.endsWith('.png'))
                .slice(0, 4)
                .map((name) => (
                  <ArtifactImage
                    key={name}
                    projectId={projectId}
                    resultId={result.id}
                    name={name}
                    height={150}
                  />
                ))}
            </Space>
          </div>
        </div>
      )}
    </Card>
  );
}

function RunDetailDrawer({
  projectId,
  runId,
  open,
  onClose,
}: {
  projectId: string;
  runId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const reportQuery = useQuery({
    queryKey: ['ui-run-report', projectId, runId],
    queryFn: () => runsApi.report(projectId, runId as string),
    enabled: open && Boolean(runId),
    refetchInterval: (query) => {
      const data = query.state.data as RunReport | undefined;
      return data && ['queued', 'running'].includes(data.run.status) ? 1500 : false;
    },
  });
  const report = reportQuery.data;
  return (
    <Drawer title="UI 运行报告" width={980} open={open} onClose={onClose} destroyOnHidden>
      {reportQuery.isLoading && (
        <div style={{ padding: 32, textAlign: 'center' }}>
          <Spin />
        </div>
      )}
      {reportQuery.isError && (
        <Alert type="error" showIcon message={(reportQuery.error as Error)?.message} />
      )}
      {report && (
        <>
          <Descriptions size="small" column={3} style={{ marginBottom: 12 }}>
            <Descriptions.Item label="运行名称">{report.run.name}</Descriptions.Item>
            <Descriptions.Item label="状态">
              <Tag color={RUN_STATUS_META[report.run.status]?.color}>
                {RUN_STATUS_META[report.run.status]?.label ?? report.run.status}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="通过率">
              {formatPercent(report.summary.passRate)}（{report.summary.passed}/
              {report.summary.total}）
            </Descriptions.Item>
            <Descriptions.Item label="环境">{report.run.environmentName ?? '-'}</Descriptions.Item>
            <Descriptions.Item label="耗时">
              {formatDuration(report.summary.durationMs)}
            </Descriptions.Item>
            <Descriptions.Item label="开始时间">
              {formatTime(report.run.startedAt)}
            </Descriptions.Item>
          </Descriptions>
          {report.run.error && (
            <Alert type="error" showIcon message={report.run.error} style={{ marginBottom: 12 }} />
          )}
          {report.results.length === 0 && (
            <Empty
              description={report.run.status === 'running' ? '正在执行 UI 用例...' : '暂无结果'}
            />
          )}
          {report.results.map((result) => (
            <UiResultCard key={result.id} projectId={projectId} result={result} />
          ))}
        </>
      )}
    </Drawer>
  );
}

function MetricsCards({ metrics }: { metrics?: UiMetrics }) {
  if (!metrics) return null;
  return (
    <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title="UI 用例"
            value={metrics.uiCaseCount}
            suffix={
              metrics.desktopCaseCount !== undefined ? (
                <span style={{ fontSize: 12 }}>桌面 {metrics.desktopCaseCount}</span>
              ) : undefined
            }
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title="自愈尝试"
            value={metrics.healAttempts}
            suffix={<span style={{ fontSize: 12 }}>成功 {metrics.healedEvents}</span>}
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title="自愈成功率" value={formatPercent(metrics.healSuccessRate)} />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title="误修复率"
            value={formatPercent(metrics.misRepairRate)}
            valueStyle={{ color: metrics.misRepairRate > 0 ? '#cf1322' : undefined }}
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title="平均自愈耗时" value={metrics.avgHealDurationMs} suffix="ms" />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title="flaky / 需维护"
            value={`${metrics.flakyCases} / ${metrics.needsMaintenanceCases}`}
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title="待确认建议" value={metrics.pendingProposals} />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title="护栏拦截" value={metrics.guardrailBlocked} />
        </Card>
      </Col>
    </Row>
  );
}

function GenerateCasesModal({
  projectId,
  open,
  onClose,
  environments,
  platform,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  environments: Array<{ id: string; name: string; baseUrl: string }>;
  platform: UiPlatformView;
}) {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (values: {
      name?: string;
      prompt?: string;
      environmentId?: string;
      includePageContext?: boolean;
    }) => uiApi.generateCases(projectId, { ...values, platform }),
    onSuccess: (data) => {
      message.success(
        `已生成 ${data.items.length} 条 UI 用例（来源：${data.source === 'ai' ? 'AI' : '确定性 fixture'}${data.pageContextUsed ? '，已使用页面上下文' : ''}）`,
      );
      if (data.warnings && data.warnings.length > 0) {
        message.warning(data.warnings[0]);
      }
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId, platform] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
      form.resetFields();
      onClose();
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Modal
      title="AI 生成 UI 用例"
      open={open}
      onCancel={onClose}
      destroyOnHidden
      okText="开始生成"
      cancelText="取消"
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ includePageContext: true }}
        onFinish={(values) => mutation.mutate(values)}
      >
        {platform === 'web' ? (
          <>
            <Form.Item name="name" label="用例名称前缀（可选）">
              <Input placeholder="例如：登录核心流程" maxLength={200} />
            </Form.Item>
            <Form.Item name="environmentId" label="环境（可选，用于采集页面上下文）">
              <Select
                allowClear
                placeholder="默认使用第一个环境"
                options={environments.map((item) => ({
                  label: `${item.name}（${item.baseUrl || '未配置 baseUrl'}）`,
                  value: item.id,
                }))}
              />
            </Form.Item>
            <Form.Item name="includePageContext" valuePropName="checked">
              <Checkbox>采集环境首页的可访问性树作为 AI 生成上下文</Checkbox>
            </Form.Item>
          </>
        ) : (
          <>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={`当前生成平台：${platform === 'electron' ? 'Electron 桌面应用' : 'Windows 原生桌面应用'}`}
              description="桌面用例基于接口模型与桌面控件树约定生成（role / name / automationId / switchWindow / assertWindow）；未配置模型或 AI 不合规时回退确定性 fixture。应用入口可通过环境变量 APP_PATH 覆盖。"
            />
            <Form.Item name="name" label="用例名称前缀（可选）">
              <Input placeholder="例如：桌面登录核心流程" maxLength={200} />
            </Form.Item>
          </>
        )}
        <Form.Item name="prompt" label="补充要求（可选）">
          <Input.TextArea
            rows={3}
            maxLength={2000}
            placeholder={
              platform === 'web'
                ? '例如：重点覆盖登录与待办核心 CRUD 流程，使用中文语义定位器'
                : '例如：重点覆盖登录、待办 CRUD 与多窗口切换流程'
            }
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

const DEFAULT_STEPS: UiStepView[] = [
  { action: 'goto', path: '/login', description: '打开登录页' },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  { action: 'assertUrl', expected: '/todos', match: 'contains' },
];

const DEFAULT_ELECTRON_STEPS: UiStepView[] = [
  {
    action: 'fill',
    description: '填写邮箱',
    target: { strategy: 'label', value: '邮箱' },
    value: '{{email}}',
  },
  {
    action: 'fill',
    description: '填写密码',
    target: { strategy: 'label', value: '密码' },
    value: '{{password}}',
  },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  {
    action: 'assertText',
    description: '显示待办页标题',
    target: { strategy: 'role', role: 'heading', name: '待办事项' },
    expected: '待办事项',
  },
];

const DEFAULT_WINDOWS_STEPS: UiStepView[] = [
  {
    action: 'fill',
    description: '填写邮箱',
    target: { strategy: 'role', role: 'edit', name: '邮箱' },
    value: '{{email}}',
  },
  {
    action: 'fill',
    description: '填写密码',
    target: { strategy: 'role', role: 'edit', name: '密码' },
    value: '{{password}}',
  },
  {
    action: 'click',
    description: '点击登录',
    target: { strategy: 'role', role: 'button', name: '登录' },
  },
  {
    action: 'assertText',
    description: '显示待办页标题',
    target: { strategy: 'role', role: 'text', name: '待办事项' },
    expected: '待办事项',
  },
];

function defaultStepsForPlatform(platform: string): UiStepView[] {
  if (platform === 'electron') return DEFAULT_ELECTRON_STEPS;
  if (platform === 'windows') return DEFAULT_WINDOWS_STEPS;
  return DEFAULT_STEPS;
}

function CaseEditorModal({
  projectId,
  open,
  onClose,
  caseItem,
  platform,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  caseItem: UiCaseItem | null;
  platform: UiPlatformView;
}) {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!open) return;
    const formPlatform = (caseItem?.platform || platform) as UiPlatformView;
    form.setFieldsValue({
      name: caseItem?.name ?? '',
      description: caseItem?.description ?? '',
      path: caseItem?.path ?? (formPlatform === 'web' ? '/login' : ''),
      scenario: caseItem?.scenario ?? 'smoke',
      platform: formPlatform,
      variablesJson: JSON.stringify(caseItem?.request?.variables ?? {}, null, 2),
      stepsJson: JSON.stringify(caseItem?.steps ?? defaultStepsForPlatform(formPlatform), null, 2),
    });
  }, [open, caseItem, platform, form]);
  const watchedPlatform = Form.useWatch('platform', form) as string | undefined;
  const effectivePlatform = watchedPlatform || caseItem?.platform || platform;
  const mutation = useMutation({
    mutationFn: async (values: {
      name: string;
      description?: string;
      path?: string;
      scenario?: string;
      platform?: string;
      variablesJson?: string;
      stepsJson: string;
    }) => {
      let steps: UiStepView[];
      let variables: Record<string, string>;
      try {
        steps = JSON.parse(values.stepsJson) as UiStepView[];
      } catch {
        throw new Error('步骤 JSON 解析失败，请检查格式');
      }
      try {
        variables = values.variablesJson?.trim()
          ? (JSON.parse(values.variablesJson) as Record<string, string>)
          : {};
      } catch {
        throw new Error('变量 JSON 解析失败，请检查格式');
      }
      const body = {
        name: values.name,
        description: values.description,
        path: values.path,
        scenario: values.scenario,
        platform: values.platform,
        steps,
        variables,
      };
      if (caseItem) {
        return uiApi.updateCase(projectId, caseItem.id, body);
      }
      return uiApi.createCase(projectId, body);
    },
    onSuccess: (data) => {
      message.success(caseItem ? `已保存 UI 用例（v${data.version}）` : '已创建 UI 用例');
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
      onClose();
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Modal
      title={caseItem ? '编辑 UI 用例' : '新建 UI 用例'}
      open={open}
      width={780}
      onCancel={onClose}
      destroyOnHidden
      okText="保存"
      cancelText="取消"
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Row gutter={12}>
          <Col span={10}>
            <Form.Item
              name="name"
              label="用例名称"
              rules={[{ required: true, message: '请输入用例名称' }]}
            >
              <Input maxLength={300} />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item name="platform" label="平台">
              <Select options={PLATFORM_OPTIONS} />
            </Form.Item>
          </Col>
          <Col span={5}>
            <Form.Item
              name="path"
              label={effectivePlatform === 'web' ? '启动路径' : '应用入口（APP_PATH 可覆盖）'}
            >
              <Input
                placeholder={
                  effectivePlatform === 'web'
                    ? '/login'
                    : effectivePlatform === 'electron'
                      ? 'examples/sample-electron-app/main.cjs'
                      : 'SampleWindowsApp.exe'
                }
              />
            </Form.Item>
          </Col>
          <Col span={4}>
            <Form.Item name="scenario" label="场景">
              <Select
                options={[
                  { label: '登录流程', value: 'login' },
                  { label: '核心 CRUD', value: 'crud' },
                  { label: '关键路径', value: 'critical_path' },
                  { label: '冒烟', value: 'smoke' },
                ]}
              />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="description" label="描述">
          <Input maxLength={2000} />
        </Form.Item>
        <Form.Item name="variablesJson" label="变量（JSON）">
          <Input.TextArea rows={3} style={{ fontFamily: 'monospace', fontSize: 12 }} />
        </Form.Item>
        <Form.Item
          name="stepsJson"
          label={
            effectivePlatform === 'web'
              ? '步骤（JSON，语义定位器：role / label / placeholder / text / testid）'
              : effectivePlatform === 'electron'
                ? '步骤（JSON，Electron 复用 Web 语义定位器，支持 switchWindow / assertWindow）'
                : '步骤（JSON，Windows 控件树定位器：role / name / automationId / text，支持 switchWindow / assertWindow）'
          }
          rules={[{ required: true, message: '请输入步骤 JSON' }]}
        >
          <Input.TextArea rows={14} style={{ fontFamily: 'monospace', fontSize: 12 }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function RunCaseModal({
  projectId,
  open,
  onClose,
  caseIds,
  title,
  environments,
  onCreated,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  caseIds: string[];
  title: string;
  environments: Array<{ id: string; name: string; baseUrl: string }>;
  onCreated: (runId: string) => void;
}) {
  const [form] = Form.useForm();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({ environmentId: environments[0]?.id });
  }, [open, environments, form]);
  const mutation = useMutation({
    mutationFn: (values: { environmentId?: string }) =>
      runsApi.create(projectId, {
        caseIds,
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
      }),
    onSuccess: (run) => {
      message.success('已创建 UI 运行');
      queryClient.invalidateQueries({ queryKey: ['ui-runs', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      onClose();
      onCreated(run.id);
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Modal
      title={title}
      open={open}
      onCancel={onClose}
      destroyOnHidden
      okText="开始运行"
      cancelText="取消"
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Form.Item
          name="environmentId"
          label="运行环境"
          rules={[{ required: true, message: '请选择环境' }]}
        >
          <Select
            placeholder="选择环境（baseUrl 为被测 Web 应用地址）"
            options={environments.map((item) => ({
              label: `${item.name}（${item.baseUrl || '未配置 baseUrl'}）`,
              value: item.id,
            }))}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function CasesPane({
  projectId,
  role,
  cases,
  loading,
  environments,
  platform,
  onOpenRun,
}: {
  projectId: string;
  role: string;
  cases: UiCaseItem[];
  loading: boolean;
  environments: Array<{ id: string; name: string; baseUrl: string }>;
  platform: UiPlatformView;
  onOpenRun: (runId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [generateOpen, setGenerateOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<UiCaseItem | null>(null);
  const [runTarget, setRunTarget] = useState<{ ids: string[]; title: string } | null>(null);
  const statusMutation = useMutation({
    mutationFn: ({ caseId, action }: { caseId: string; action: 'approve' | 'archive' }) =>
      action === 'approve'
        ? uiApi.approveCase(projectId, caseId)
        : uiApi.archiveCase(projectId, caseId),
    onSuccess: () => {
      message.success('用例状态已更新');
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const deleteMutation = useMutation({
    mutationFn: (caseId: string) => uiApi.deleteCase(projectId, caseId),
    onSuccess: () => {
      message.success('UI 用例已删除');
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const canEdit = role !== 'viewer';
  const canDelete = role === 'owner' || role === 'admin';
  const runnableIds = useMemo(
    () => cases.filter((item) => item.status !== 'archived').map((item) => item.id),
    [cases],
  );
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        {canEdit && (
          <Button type="primary" onClick={() => setGenerateOpen(true)}>
            AI 生成 UI 用例
          </Button>
        )}
        {canEdit && (
          <Button
            onClick={() => {
              setEditingCase(null);
              setEditorOpen(true);
            }}
          >
            新建 UI 用例
          </Button>
        )}
        {canEdit && runnableIds.length > 0 && (
          <Button onClick={() => setRunTarget({ ids: runnableIds, title: '运行全部 UI 用例' })}>
            运行全部用例
          </Button>
        )}
      </Space>
      <Table<UiCaseItem>
        rowKey="id"
        loading={loading}
        dataSource={cases}
        pagination={false}
        scroll={{ x: 1200 }}
        columns={[
          {
            title: '用例名称',
            dataIndex: 'name',
            width: 260,
            render: (_value, record) => (
              <div>
                <div style={{ fontWeight: 600 }}>{record.name}</div>
                {record.description && (
                  <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {record.description}
                  </div>
                )}
                <Space size={4} wrap style={{ marginTop: 4 }}>
                  <Tag color={CASE_STATUS_META[record.status]?.color}>
                    {CASE_STATUS_META[record.status]?.label ?? record.status}
                  </Tag>
                  {record.platform && record.platform !== 'web' && (
                    <Tag color={PLATFORM_META[record.platform]?.color}>
                      {PLATFORM_META[record.platform]?.label ?? record.platform}
                    </Tag>
                  )}
                  <Tag>{scenarioLabel(record.scenario)}</Tag>
                  <Tag>v{record.version}</Tag>
                  <Tag>{record.steps?.length ?? 0} 步</Tag>
                  <Tag color={HEALTH_META[record.uiHealthStatus]?.color}>
                    {HEALTH_META[record.uiHealthStatus]?.label ?? record.uiHealthStatus}
                  </Tag>
                </Space>
              </div>
            ),
          },
          {
            title: '启动路径',
            dataIndex: 'path',
            width: 120,
            render: (value: string) => <code>{value}</code>,
          },
          {
            title: '自愈统计',
            width: 180,
            render: (_value, record) => (
              <span style={{ fontSize: 12 }}>
                累计自愈 {record.healCount ?? 0} 次
                <br />
                连续自愈 {record.consecutiveHealCount ?? 0} 次
                {record.lastHealedAt && (
                  <>
                    <br />
                    最近：{formatTime(record.lastHealedAt)}
                  </>
                )}
              </span>
            ),
          },
          {
            title: '最近运行',
            width: 180,
            render: (_value, record) =>
              record.lastRunStatus ? (
                <span style={{ fontSize: 12 }}>
                  <Tag color={record.lastRunStatus === 'passed' ? 'green' : 'red'}>
                    {record.lastRunStatus}
                  </Tag>
                  <br />
                  {formatTime(record.lastVerifiedAt)}
                </span>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>未运行</span>
              ),
          },
          {
            title: '操作',
            width: 280,
            fixed: 'right',
            render: (_value, record) => (
              <Space size={4} wrap>
                {canEdit && (
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => setRunTarget({ ids: [record.id], title: '运行 UI 用例' })}
                  >
                    运行
                  </Button>
                )}
                {canEdit && (
                  <Button
                    size="small"
                    onClick={() => {
                      setEditingCase(record);
                      setEditorOpen(true);
                    }}
                  >
                    编辑
                  </Button>
                )}
                {canEdit && record.status === 'draft' && (
                  <Button
                    size="small"
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'approve' })}
                  >
                    确认
                  </Button>
                )}
                {canEdit && record.status !== 'archived' && (
                  <Button
                    size="small"
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'archive' })}
                  >
                    归档
                  </Button>
                )}
                {canDelete && (
                  <Popconfirm
                    title="确认删除该 UI 用例？"
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button size="small" danger>
                      删除
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />
      <GenerateCasesModal
        projectId={projectId}
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        environments={environments}
        platform={platform}
      />
      <CaseEditorModal
        projectId={projectId}
        open={editorOpen}
        onClose={() => {
          setEditorOpen(false);
          setEditingCase(null);
        }}
        caseItem={editingCase}
        platform={platform}
      />
      <RunCaseModal
        projectId={projectId}
        open={Boolean(runTarget)}
        onClose={() => setRunTarget(null)}
        caseIds={runTarget?.ids ?? []}
        title={runTarget?.title ?? '运行 UI 用例'}
        environments={environments}
        onCreated={onOpenRun}
      />
    </>
  );
}

function RunsPane({
  projectId,
  onOpenRun,
}: {
  projectId: string;
  onOpenRun: (runId: string) => void;
}) {
  const queryClient = useQueryClient();
  const runsQuery = useQuery({
    queryKey: ['ui-runs', projectId],
    queryFn: () => runsApi.list(projectId, { type: 'ui', pageSize: 50 }),
    refetchInterval: (query) => {
      const data = query.state.data as { items: TestRun[] } | undefined;
      return data?.items?.some((item) => ['queued', 'running'].includes(item.status))
        ? 1500
        : false;
    },
  });
  const cancelMutation = useMutation({
    mutationFn: (runId: string) => runsApi.cancel(projectId, runId),
    onSuccess: () => {
      message.success('已取消运行');
      queryClient.invalidateQueries({ queryKey: ['ui-runs', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const retryMutation = useMutation({
    mutationFn: (runId: string) => runsApi.retry(projectId, runId),
    onSuccess: (run) => {
      message.success('已重新创建 UI 运行');
      queryClient.invalidateQueries({ queryKey: ['ui-runs', projectId] });
      onOpenRun(run.id);
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Table<TestRun>
      rowKey="id"
      loading={runsQuery.isLoading}
      dataSource={runsQuery.data?.items ?? []}
      pagination={false}
      columns={[
        { title: '运行名称', dataIndex: 'name' },
        {
          title: '状态',
          dataIndex: 'status',
          width: 110,
          render: (value: string) => (
            <Tag color={RUN_STATUS_META[value]?.color}>
              {RUN_STATUS_META[value]?.label ?? value}
            </Tag>
          ),
        },
        {
          title: '结果',
          width: 200,
          render: (_value, record) => {
            const stats = (record.stats ?? {}) as Record<string, number>;
            return (
              <span style={{ fontSize: 12 }}>
                通过 {stats.passed ?? 0} / 失败 {stats.failed ?? 0} / 错误 {stats.errors ?? 0}
                <br />
                用例 {stats.total ?? 0} · 耗时 {formatDuration(stats.durationMs)}
              </span>
            );
          },
        },
        { title: '触发', dataIndex: 'trigger', width: 90 },
        {
          title: '创建时间',
          dataIndex: 'createdAt',
          width: 170,
          render: (value: string) => formatTime(value),
        },
        {
          title: '操作',
          width: 220,
          render: (_value, record) => (
            <Space size={4} wrap>
              <Button size="small" type="primary" onClick={() => onOpenRun(record.id)}>
                查看报告
              </Button>
              {['queued', 'running'].includes(record.status) && (
                <Button size="small" onClick={() => cancelMutation.mutate(record.id)}>
                  取消
                </Button>
              )}
              {['failed', 'cancelled'].includes(record.status) && (
                <Button size="small" onClick={() => retryMutation.mutate(record.id)}>
                  重试
                </Button>
              )}
            </Space>
          ),
        },
      ]}
    />
  );
}

function ProposalsPane({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>('pending');
  const proposalsQuery = useQuery({
    queryKey: ['ui-proposals', projectId, statusFilter],
    queryFn: () =>
      uiApi.listProposals(projectId, statusFilter === 'all' ? {} : { status: statusFilter }),
  });
  const acceptMutation = useMutation({
    mutationFn: (proposalId: string) => uiApi.acceptProposal(projectId, proposalId),
    onSuccess: (data) => {
      message.success(`已应用自愈建议，用例版本更新为 v${data.case.version}`);
      queryClient.invalidateQueries({ queryKey: ['ui-proposals', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const rejectMutation = useMutation({
    mutationFn: (proposalId: string) => uiApi.rejectProposal(projectId, proposalId),
    onSuccess: () => {
      message.success('已拒绝该自愈建议');
      queryClient.invalidateQueries({ queryKey: ['ui-proposals', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <>
      <Space style={{ marginBottom: 12 }}>
        <span>状态筛选：</span>
        <Select
          value={statusFilter}
          style={{ width: 140 }}
          onChange={setStatusFilter}
          options={[
            { label: '待确认', value: 'pending' },
            { label: '已应用', value: 'applied' },
            { label: '已拒绝', value: 'rejected' },
            { label: '全部', value: 'all' },
          ]}
        />
      </Space>
      <Table<UiHealProposal>
        rowKey="id"
        loading={proposalsQuery.isLoading}
        dataSource={proposalsQuery.data?.items ?? []}
        pagination={false}
        scroll={{ x: 1300 }}
        columns={[
          {
            title: '类型',
            dataIndex: 'kind',
            width: 190,
            render: (value: string, record) => (
              <Space direction="vertical" size={2}>
                <Tag color={PROPOSAL_KIND_META[value]?.color}>
                  {PROPOSAL_KIND_META[value]?.label ?? value}
                </Tag>
                {record.autoApplied && <Tag color="blue">策略自动应用</Tag>}
              </Space>
            ),
          },
          {
            title: '用例 / 步骤',
            width: 220,
            render: (_value, record) => (
              <div>
                <div style={{ fontWeight: 600 }}>{record.caseName ?? '(用例已删除)'}</div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  步骤 {record.stepIndex + 1} · {stepActionLabel(record.stepAction)}
                </div>
              </div>
            ),
          },
          {
            title: '建议内容',
            render: (_value, record) => {
              const proposed = record.proposedChange ?? {};
              if (record.kind === 'locator') {
                return (
                  <div style={{ fontSize: 12 }}>
                    <code style={{ color: 'var(--tm-text-tertiary)' }}>
                      {locatorLabel(record.oldLocator)}
                    </code>
                    <br />→{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator)}</code>
                    <div style={{ color: 'var(--tm-text-secondary)', marginTop: 4 }}>
                      {record.rationale}
                    </div>
                  </div>
                );
              }
              if (record.kind === 'assertion') {
                return (
                  <div style={{ fontSize: 12 }}>
                    {typeof proposed.previous === 'string' && (
                      <div>
                        原期望：<code>{proposed.previous}</code>
                      </div>
                    )}
                    {typeof proposed.expected === 'string' && (
                      <div>
                        建议期望：<code style={{ color: '#1677ff' }}>{proposed.expected}</code>
                      </div>
                    )}
                    <div style={{ color: 'var(--tm-text-secondary)', marginTop: 4 }}>
                      {record.rationale}
                    </div>
                  </div>
                );
              }
              return <div style={{ fontSize: 12 }}>{record.rationale}</div>;
            },
          },
          {
            title: '层级 / 置信度',
            width: 150,
            render: (_value, record) => (
              <Space direction="vertical" size={2}>
                <Tag color={layerColor(record.layer)}>{layerLabel(record.layer)}</Tag>
                <span style={{ fontSize: 12 }}>置信度 {record.confidence.toFixed(2)}</span>
                {record.verified && <Tag color="green">已验证</Tag>}
              </Space>
            ),
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag color={PROPOSAL_STATUS_META[value]?.color}>
                {PROPOSAL_STATUS_META[value]?.label ?? value}
              </Tag>
            ),
          },
          {
            title: '创建时间',
            dataIndex: 'createdAt',
            width: 170,
            render: (value: string) => formatTime(value),
          },
          {
            title: '操作',
            width: 200,
            fixed: 'right',
            render: (_value, record) => {
              if (record.status !== 'pending') {
                return (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {record.reviewedAt ? `处理于 ${formatTime(record.reviewedAt)}` : '-'}
                    {record.reviewNote && (
                      <>
                        <br />
                        备注：{record.reviewNote}
                      </>
                    )}
                  </span>
                );
              }
              const canAccept = record.kind === 'locator' || record.kind === 'assertion';
              return (
                <Space size={4} wrap>
                  {canAccept ? (
                    <Popconfirm
                      title={
                        record.kind === 'assertion'
                          ? '确认按建议修改用例断言期望值？'
                          : '确认应用该定位器修复建议？'
                      }
                      onConfirm={() => acceptMutation.mutate(record.id)}
                    >
                      <Button size="small" type="primary" loading={acceptMutation.isPending}>
                        接受
                      </Button>
                    </Popconfirm>
                  ) : (
                    <Tooltip title="步骤变更需在用例编辑器中人工修改">
                      <Button size="small" disabled>
                        接受
                      </Button>
                    </Tooltip>
                  )}
                  <Popconfirm
                    title="确认拒绝该自愈建议？"
                    onConfirm={() => rejectMutation.mutate(record.id)}
                  >
                    <Button size="small" danger loading={rejectMutation.isPending}>
                      拒绝
                    </Button>
                  </Popconfirm>
                </Space>
              );
            },
          },
        ]}
      />
    </>
  );
}

function HealEventsPane({ projectId, cases }: { projectId: string; cases: UiCaseItem[] }) {
  const eventsQuery = useQuery({
    queryKey: ['ui-heal-events', projectId],
    queryFn: () => uiApi.listHealEvents(projectId, { limit: 100 }),
  });
  const caseNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of cases) map.set(item.id, item.name);
    return map;
  }, [cases]);
  const [evidenceKey, setEvidenceKey] = useState<string | null>(null);
  return (
    <>
      <Table<UiHealEventItem>
        rowKey="id"
        loading={eventsQuery.isLoading}
        dataSource={eventsQuery.data?.items ?? []}
        pagination={{ pageSize: 20 }}
        scroll={{ x: 1300 }}
        columns={[
          {
            title: '时间',
            dataIndex: 'createdAt',
            width: 165,
            render: (value: string) => formatTime(value),
          },
          {
            title: '用例 / 步骤',
            width: 220,
            render: (_value, record) => (
              <div>
                <div>
                  {record.caseId ? (caseNameById.get(record.caseId) ?? record.caseId) : '-'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  步骤 {record.stepIndex + 1} · {stepActionLabel(record.stepAction)}
                </div>
              </div>
            ),
          },
          {
            title: '层级',
            dataIndex: 'layer',
            width: 130,
            render: (value: number) => <Tag color={layerColor(value)}>{layerLabel(value)}</Tag>,
          },
          {
            title: '状态',
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag color={HEAL_STATUS_META[value]?.color}>
                {HEAL_STATUS_META[value]?.label ?? value}
              </Tag>
            ),
          },
          {
            title: '定位器变更',
            render: (_value, record) => (
              <div style={{ fontSize: 12 }}>
                {record.newLocator ? (
                  <>
                    <code style={{ color: 'var(--tm-text-tertiary)' }}>
                      {locatorLabel(record.oldLocator)}
                    </code>
                    <br />→{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator)}</code>
                  </>
                ) : (
                  <span>{record.reason}</span>
                )}
                {record.reason && record.newLocator && (
                  <div style={{ color: 'var(--tm-text-secondary)', marginTop: 2 }}>
                    {record.reason}
                  </div>
                )}
              </div>
            ),
          },
          {
            title: '验证',
            width: 190,
            render: (_value, record) => <VerificationTags record={record} />,
          },
          {
            title: '置信度 / 耗时',
            width: 120,
            render: (_value, record) => (
              <span style={{ fontSize: 12 }}>
                {record.confidence.toFixed(2)}
                <br />
                {formatDuration(record.durationMs)}
              </span>
            ),
          },
          {
            title: '证据',
            width: 100,
            render: (_value, record) =>
              record.screenshotKey ? (
                <Button size="small" onClick={() => setEvidenceKey(record.screenshotKey)}>
                  查看截图
                </Button>
              ) : (
                '-'
              ),
          },
        ]}
      />
      <Modal
        title="自愈证据截图"
        open={Boolean(evidenceKey)}
        footer={null}
        width={760}
        onCancel={() => setEvidenceKey(null)}
        destroyOnHidden
      >
        {evidenceKey && <KeyImage projectId={projectId} objectKey={evidenceKey} height={480} />}
      </Modal>
    </>
  );
}

export function UiTab({ projectId, role }: { projectId: string; role: string }) {
  const [activeKey, setActiveKey] = useState('cases');
  const [platform, setPlatform] = useState<UiPlatformView>('web');
  const [drawerRunId, setDrawerRunId] = useState<string | null>(null);
  const casesQuery = useQuery({
    queryKey: ['ui-cases', projectId, platform],
    queryFn: () => uiApi.listCases(projectId, { platform }),
  });
  const metricsQuery = useQuery({
    queryKey: ['ui-metrics', projectId],
    queryFn: () => uiApi.metrics(projectId),
  });
  const environmentsQuery = useQuery({
    queryKey: ['environments', projectId],
    queryFn: () => environmentsApi.list(projectId),
  });
  const cases = casesQuery.data?.items ?? [];
  const environments = environmentsQuery.data?.items ?? [];
  return (
    <div>
      <Space wrap style={{ marginBottom: 12 }} align="center">
        <span style={{ fontWeight: 600 }}>运行平台：</span>
        <Segmented
          value={platform}
          onChange={(value) => setPlatform(value as UiPlatformView)}
          options={PLATFORM_OPTIONS}
        />
        <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {platform === 'web'
            ? 'Playwright Chromium 执行，支持截图/录屏/Trace 与三层自愈'
            : platform === 'electron'
              ? 'Playwright Electron 执行（需在 Worker 主机安装 Electron 与应用），支持多窗口、截图/录屏/Trace 与三层自愈'
              : '通过独立 Windows Agent（FlaUI/UIA3）执行 Windows 原生应用，支持控件树快照脱敏、多窗口与三层自愈'}
        </span>
      </Space>
      <MetricsCards metrics={metricsQuery.data} />
      <Tabs
        activeKey={activeKey}
        onChange={setActiveKey}
        items={[
          {
            key: 'cases',
            label: 'UI 用例',
            children: (
              <CasesPane
                projectId={projectId}
                role={role}
                cases={cases}
                loading={casesQuery.isLoading}
                environments={environments}
                platform={platform}
                onOpenRun={(runId) => setDrawerRunId(runId)}
              />
            ),
          },
          {
            key: 'runs',
            label: 'UI 运行记录',
            children: (
              <RunsPane projectId={projectId} onOpenRun={(runId) => setDrawerRunId(runId)} />
            ),
          },
          {
            key: 'proposals',
            label: '自愈建议',
            children: <ProposalsPane projectId={projectId} />,
          },
          {
            key: 'events',
            label: '自愈记录',
            children: <HealEventsPane projectId={projectId} cases={cases} />,
          },
        ]}
      />
      <RunDetailDrawer
        projectId={projectId}
        runId={drawerRunId}
        open={Boolean(drawerRunId)}
        onClose={() => setDrawerRunId(null)}
      />
    </div>
  );
}
