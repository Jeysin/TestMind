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
import { GenerationLanguageSelect } from '@/components/GenerationLanguageSelect';
import { formatDateTime, useI18n } from '@/i18n';
import { enumLabel } from '@/i18n/enums';
import {
  dataFixturesApi,
  dataSetsApi,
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
  uiApi,
} from '@/services/api';
import { PreflightResultView, usePreflightQuery } from './RunPreflight';
import { CaseEditorModal, PLATFORM_OPTIONS, type UiPlatformView } from './UiCaseEditorModal';

const CASE_STATUS_META: Record<string, { label: string; color: string }> = {
  draft: { label: '草稿', color: 'blue' },
  approved: { label: '已采纳', color: 'green' },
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
  blocked: { label: '阻塞', color: 'gold' },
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

const PLATFORM_META: Record<string, { label: string; color: string }> = {
  web: { label: 'Web', color: 'blue' },
  electron: { label: 'Electron', color: 'geekblue' },
  windows: { label: 'Windows', color: 'purple' },
};

function formatPercent(value?: number): string {
  return `${((Number(value) || 0) * 100).toFixed(2)}%`;
}

function formatDuration(ms?: number): string {
  const value = Number(ms) || 0;
  if (value >= 1000) return `${(value / 1000).toFixed(2)}s`;
  return `${Math.round(value)}ms`;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function locatorLabel(locator: UiLocatorView | null | undefined, t: Translate): string {
  if (!locator) return t('(无)');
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

function scenarioLabel(scenario: string, t: Translate): string {
  return enumLabel('scenario', scenario, t);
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
  const { t } = useI18n();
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
        {t('加载截图...')}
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
  const { t } = useI18n();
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
        {t('加载证据截图...')}
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noreferrer">
      <img
        src={src}
        alt={t('自愈证据截图')}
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
  const { t } = useI18n();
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
          {t(item.label)}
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
  const { t } = useI18n();
  if (!records || records.length === 0) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('自愈记录')}</div>
      <Space direction="vertical" size={8} style={{ width: '100%' }}>
        {records.map((record) => {
          const key = `${record.stepIndex}-${record.layer}-${record.status}-${record.reason ?? ''}-${record.newLocator ? locatorLabel(record.newLocator, t) : ''}`;
          const screenshotKey = record.screenshotKey || record.snapshotKey;
          return (
            <Card key={key} size="small" style={{ background: 'var(--tm-bg-subtle)' }}>
              <Space wrap size={6} style={{ marginBottom: 6 }}>
                <Tag>
                  {t('步骤 {index} · {action}', {
                    index: record.stepIndex + 1,
                    action: t(stepActionLabel(record.stepAction)),
                  })}
                </Tag>
                <Tag color={layerColor(record.layer)}>{t(layerLabel(record.layer))}</Tag>
                <Tag color={HEAL_STATUS_META[record.status]?.color}>
                  {t(HEAL_STATUS_META[record.status]?.label ?? record.status)}
                </Tag>
                {record.kind && <Tag color="geekblue">{record.kind}</Tag>}
                {record.confidence > 0 && (
                  <Tag>
                    {t('置信度 {confidence}', { confidence: record.confidence.toFixed(2) })}
                  </Tag>
                )}
                <Tag>{t('耗时 {duration}', { duration: formatDuration(record.durationMs) })}</Tag>
              </Space>
              <div style={{ marginBottom: 6 }}>
                {record.newLocator ? (
                  <span>
                    <code>{locatorLabel(record.oldLocator, t)}</code> →{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator, t)}</code>
                  </span>
                ) : (
                  <span>
                    {record.oldLocator ? <code>{locatorLabel(record.oldLocator, t)}</code> : null}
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
                  message={t('护栏：{guardrail}（断言/步骤变更必须人工确认）', {
                    guardrail: record.guardrail,
                  })}
                />
              )}
              <Space wrap size={12}>
                <VerificationTags record={record} />
                {(record.provider || record.model) && (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {t('来源：{provider} / {model}', {
                      provider: record.provider ?? '-',
                      model: record.model ?? '-',
                    })}
                  </span>
                )}
                {record.attempts && record.attempts.length > 0 && (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {t('尝试层级：{attempts}', {
                      attempts: record.attempts
                        .map((item) => `L${item.layer}:${item.status}`)
                        .join(' → '),
                    })}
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
  const { t } = useI18n();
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
            {t(result.status === 'passed' ? '通过' : result.status === 'failed' ? '失败' : '错误')}
          </Tag>
          {result.healed && <Tag color="cyan">{t('已自愈')}</Tag>}
          {platform !== 'web' && (
            <Tag color={PLATFORM_META[platform]?.color}>
              {t(PLATFORM_META[platform]?.label ?? platform)}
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
          {t('桌面应用：{platform}', {
            platform: platform === 'electron' ? 'Electron' : t('Windows 原生'),
          })}
          {appTitle ? ` · ${t('应用 {title}', { title: appTitle })}` : ''}
          {windowTitle ? ` · ${t('窗口 {title}', { title: windowTitle })}` : ''}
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
            {t('最终页面：{page}', {
              page: `${pageTitle ? `${pageTitle} · ` : ''}${finalUrl}`,
            })}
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
              title: t('步骤'),
              width: 220,
              render: (_value, record) => (
                <Space size={4} wrap>
                  <Tag>{record.index + 1}</Tag>
                  <span>{t(stepActionLabel(record.action))}</span>
                  {record.description && (
                    <span style={{ color: 'var(--tm-text-secondary)', fontSize: 12 }}>
                      {record.description}
                    </span>
                  )}
                </Space>
              ),
            },
            {
              title: t('结果'),
              width: 140,
              render: (_value, record) => (
                <Space size={4} wrap>
                  <Tag color={record.status === 'passed' ? 'green' : 'red'}>
                    {t(record.status === 'passed' ? '通过' : '失败')}
                  </Tag>
                  {record.healed && record.healLayer && (
                    <Tag color={layerColor(record.healLayer)}>
                      {t('L{layer} 自愈', { layer: record.healLayer })}
                    </Tag>
                  )}
                </Space>
              ),
            },
            {
              title: t('耗时'),
              width: 80,
              render: (_value, record) => formatDuration(record.durationMs),
            },
            {
              title: t('定位器'),
              width: 240,
              render: (_value, record) => {
                const target = record.target ? locatorLabel(record.target, t) : '';
                const effective = record.effectiveLocator
                  ? locatorLabel(record.effectiveLocator, t)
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
              title: t('预期 / 实际'),
              width: 180,
              render: (_value, record) => {
                if (record.expected == null && record.actual == null) return '-';
                return (
                  <span style={{ fontSize: 12 }}>
                    {record.expected != null && (
                      <div>{t('预期：{value}', { value: String(record.expected) })}</div>
                    )}
                    {record.actual != null && (
                      <div>{t('实际：{value}', { value: String(record.actual) })}</div>
                    )}
                  </span>
                );
              },
            },
            {
              title: t('错误'),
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
          message={t('以下变更建议被护栏拦截，需人工确认（不会自动修改断言或步骤）')}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {suggestions.map((item) => (
                <li key={`${item.stepIndex}-${item.kind}-${item.reason}`}>
                  {t('步骤 {index}（{kind}）：{reason}', {
                    index: item.stepIndex + 1,
                    kind: item.kind === 'assertion' ? t('断言') : t('步骤'),
                    reason: item.reason,
                  })}
                  {item.suggestedValue !== undefined &&
                    t('（建议值：{value}）', { value: item.suggestedValue })}
                </li>
              ))}
            </ul>
          }
        />
      )}
      <HealRecordList projectId={projectId} resultId={result.id} records={healRecords} />
      {fileNames.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t('运行产物')}</div>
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
  const { t } = useI18n();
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
    <Drawer title={t('UI 运行报告')} width={980} open={open} onClose={onClose} destroyOnHidden>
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
            <Descriptions.Item label={t('运行名称')}>{report.run.name}</Descriptions.Item>
            <Descriptions.Item label={t('状态')}>
              <Tag color={RUN_STATUS_META[report.run.status]?.color}>
                {t(RUN_STATUS_META[report.run.status]?.label ?? report.run.status)}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label={t('通过率')}>
              {t('{rate}（{passed}/{total}）', {
                rate: formatPercent(report.summary.passRate),
                passed: report.summary.passed,
                total: report.summary.total,
              })}
            </Descriptions.Item>
            <Descriptions.Item label={t('环境')}>
              {report.run.environmentName ?? '-'}
            </Descriptions.Item>
            <Descriptions.Item label={t('耗时')}>
              {formatDuration(report.summary.durationMs)}
            </Descriptions.Item>
            <Descriptions.Item label={t('开始时间')}>
              {formatDateTime(report.run.startedAt)}
            </Descriptions.Item>
          </Descriptions>
          {report.run.error && (
            <Alert type="error" showIcon message={report.run.error} style={{ marginBottom: 12 }} />
          )}
          {report.results.length === 0 && (
            <Empty
              description={t(report.run.status === 'running' ? '正在执行 UI 用例...' : '暂无结果')}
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
  const { t } = useI18n();
  if (!metrics) return null;
  return (
    <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title={t('UI 用例')}
            value={metrics.uiCaseCount}
            suffix={
              metrics.desktopCaseCount !== undefined ? (
                <span style={{ fontSize: 12 }}>
                  {t('桌面 {count}', { count: metrics.desktopCaseCount })}
                </span>
              ) : undefined
            }
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title={t('自愈尝试')}
            value={metrics.healAttempts}
            suffix={
              <span style={{ fontSize: 12 }}>
                {t('成功 {count}', { count: metrics.healedEvents })}
              </span>
            }
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title={t('自愈成功率')} value={formatPercent(metrics.healSuccessRate)} />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title={t('误修复率')}
            value={formatPercent(metrics.misRepairRate)}
            valueStyle={{ color: metrics.misRepairRate > 0 ? '#cf1322' : undefined }}
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title={t('平均自愈耗时')} value={metrics.avgHealDurationMs} suffix="ms" />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic
            title={t('flaky / 需维护')}
            value={`${metrics.flakyCases} / ${metrics.needsMaintenanceCases}`}
          />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title={t('待确认建议')} value={metrics.pendingProposals} />
        </Card>
      </Col>
      <Col xs={12} md={6} xl={3}>
        <Card size="small">
          <Statistic title={t('护栏拦截')} value={metrics.guardrailBlocked} />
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
  const { t } = useI18n();
  const [form] = Form.useForm();
  const [generateLocale, setGenerateLocale] = useState<'zh-CN' | 'en-US' | ''>('');
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (values: {
      name?: string;
      prompt?: string;
      environmentId?: string;
      includePageContext?: boolean;
    }) =>
      uiApi.generateCases(projectId, {
        ...values,
        platform,
        ...(generateLocale ? { locale: generateLocale } : {}),
      }),
    onSuccess: (data) => {
      const source = data.source === 'ai' ? 'AI' : t('确定性 fixture');
      message.success(
        data.pageContextUsed
          ? t('已生成 {count} 条 UI 用例（来源：{source}，已使用页面上下文）', {
              count: data.items.length,
              source,
            })
          : t('已生成 {count} 条 UI 用例（来源：{source}）', {
              count: data.items.length,
              source,
            }),
      );
      if (data.warnings && data.warnings.length > 0) {
        message.warning(data.warnings[0]);
      }
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId, platform] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
      form.resetFields();
      setGenerateLocale('');
      onClose();
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <Modal
      title={t('AI 生成 UI 用例')}
      open={open}
      onCancel={() => {
        setGenerateLocale('');
        onClose();
      }}
      destroyOnHidden
      okText={t('开始生成')}
      cancelText={t('取消')}
      confirmLoading={mutation.isPending}
      onOk={() => form.submit()}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ includePageContext: true }}
        onFinish={(values) => mutation.mutate(values)}
      >
        <GenerationLanguageSelect
          projectId={projectId}
          value={generateLocale}
          onChange={setGenerateLocale}
        />
        {platform === 'web' ? (
          <>
            <Form.Item name="name" label={t('用例名称前缀（可选）')}>
              <Input placeholder={t('例如：登录核心流程')} maxLength={200} />
            </Form.Item>
            <Form.Item name="environmentId" label={t('环境（可选，用于采集页面上下文）')}>
              <Select
                allowClear
                placeholder={t('默认使用第一个环境')}
                options={environments.map((item) => ({
                  label: t('{name}（{url}）', {
                    name: item.name,
                    url: item.baseUrl || t('未配置 baseUrl'),
                  }),
                  value: item.id,
                }))}
              />
            </Form.Item>
            <Form.Item name="includePageContext" valuePropName="checked">
              <Checkbox>{t('采集环境首页的可访问性树作为 AI 生成上下文')}</Checkbox>
            </Form.Item>
          </>
        ) : (
          <>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 12 }}
              message={t('当前生成平台：{platform}', {
                platform:
                  platform === 'electron' ? t('Electron 桌面应用') : t('Windows 原生桌面应用'),
              })}
              description={t(
                '桌面用例基于接口模型与桌面控件树约定生成（role / name / automationId / switchWindow / assertWindow）；未配置模型或 AI 不合规时回退确定性 fixture。应用入口可通过环境变量 APP_PATH 覆盖。',
              )}
            />
            <Form.Item name="name" label={t('用例名称前缀（可选）')}>
              <Input placeholder={t('例如：桌面登录核心流程')} maxLength={200} />
            </Form.Item>
          </>
        )}
        <Form.Item
          name="prompt"
          label={t('提示词（可选）')}
          extra={t(
            '不填写时使用系统内置提示词；填写后会在内置提示词基础上进一步引导 AI，不会改变生成结构。',
          )}
        >
          <Input.TextArea
            rows={3}
            maxLength={2000}
            placeholder={
              platform === 'web'
                ? t('例如：重点覆盖登录与待办核心 CRUD 流程，使用中文语义定位器')
                : t('例如：重点覆盖登录、待办 CRUD 与多窗口切换流程')
            }
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

interface RunCaseFormValues {
  environmentId?: string;
  dataSetId?: string;
  fixtureIds?: string[];
  onlyReady?: boolean;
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
  const { t } = useI18n();
  const [form] = Form.useForm<RunCaseFormValues>();
  const queryClient = useQueryClient();
  const environmentId = Form.useWatch('environmentId', form);
  const dataSetId = Form.useWatch('dataSetId', form);
  const fixtureIds = Form.useWatch('fixtureIds', form);
  const onlyReady = Form.useWatch('onlyReady', form);

  const dataSetsQuery = useQuery({
    queryKey: ['project', projectId, 'data-sets'],
    queryFn: () => dataSetsApi.list(projectId),
    enabled: open,
  });
  const fixturesQuery = useQuery({
    queryKey: ['project', projectId, 'data-fixtures', 'approved'],
    queryFn: () => dataFixturesApi.list(projectId, { status: 'approved' }),
    enabled: open,
  });
  const preflightQuery = usePreflightQuery(
    projectId,
    {
      caseIds,
      ...(environmentId ? { environmentId } : {}),
      ...(dataSetId ? { dataSetId } : {}),
      ...(fixtureIds ? { fixtureIds } : {}),
    },
    open && Boolean(environmentId) && caseIds.length > 0,
  );

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      environmentId: environments[0]?.id,
      dataSetId: undefined,
      fixtureIds: [],
      onlyReady: false,
    });
  }, [open, environments, form]);

  const mutation = useMutation({
    mutationFn: (values: RunCaseFormValues) => {
      const statusByCase = new Map(
        (preflightQuery.data?.cases ?? []).map((item) => [item.caseId, item.readiness]),
      );
      const effectiveCaseIds = values.onlyReady
        ? caseIds.filter((id) => statusByCase.get(id) === 'ready')
        : caseIds;
      if (effectiveCaseIds.length === 0) {
        throw new Error(t('没有就绪用例可执行，请取消「仅执行就绪用例」或先修复数据绑定'));
      }
      return runsApi.create(projectId, {
        caseIds: effectiveCaseIds,
        ...(values.environmentId ? { environmentId: values.environmentId } : {}),
        ...(values.dataSetId ? { dataSetId: values.dataSetId } : {}),
        ...(values.fixtureIds ? { fixtureIds: values.fixtureIds } : {}),
      });
    },
    onSuccess: (run) => {
      message.success(t('已创建 UI 运行'));
      queryClient.invalidateQueries({ queryKey: ['ui-runs', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      onClose();
      onCreated(run.id);
    },
    onError: (error: Error) => message.error(error.message),
  });
  const dataSets = dataSetsQuery.data?.items ?? [];
  const approvedFixtures = fixturesQuery.data?.items ?? [];
  const readyCount = preflightQuery.data?.summary.ready ?? 0;
  return (
    <Modal
      title={title}
      open={open}
      onCancel={onClose}
      destroyOnHidden
      okText={t('开始运行')}
      cancelText={t('取消')}
      confirmLoading={mutation.isPending}
      okButtonProps={{
        disabled: onlyReady === true && Boolean(preflightQuery.data) && readyCount === 0,
      }}
      onOk={() => form.submit()}
      width={720}
    >
      <Form form={form} layout="vertical" onFinish={(values) => mutation.mutate(values)}>
        <Form.Item
          name="environmentId"
          label={t('运行环境')}
          rules={[{ required: true, message: t('请选择环境') }]}
        >
          <Select
            placeholder={t('选择环境（baseUrl 为被测 Web 应用地址）')}
            options={environments.map((item) => ({
              label: t('{name}（{url}）', {
                name: item.name,
                url: item.baseUrl || t('未配置 baseUrl'),
              }),
              value: item.id,
            }))}
          />
        </Form.Item>
        <Form.Item name="dataSetId" label={t('数据集（可选）')}>
          <Select
            allowClear
            placeholder={t('选择数据集后每条用例按数据行迭代执行')}
            loading={dataSetsQuery.isLoading}
            options={dataSets.map((item) => ({
              value: item.id,
              label: t('{name}（{count} 行）', { name: item.name, count: item.rows.length }),
            }))}
          />
        </Form.Item>
        <Form.Item name="fixtureIds" label={t('前置造数夹具（可选，仅已批准夹具）')}>
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder={t('选择本次运行执行的夹具')}
            loading={fixturesQuery.isLoading}
            options={approvedFixtures.map((fixture) => ({
              value: fixture.id,
              label:
                (fixture.provides ?? []).length > 0
                  ? `${fixture.name}（${t('提供')}：${fixture.provides.join(', ')}）`
                  : fixture.name,
            }))}
          />
        </Form.Item>
        <Form.Item name="onlyReady" valuePropName="checked" style={{ marginBottom: 8 }}>
          <Checkbox>{t('仅执行就绪用例')}</Checkbox>
        </Form.Item>
        <PreflightResultView
          result={preflightQuery.data}
          loading={preflightQuery.isLoading}
          error={preflightQuery.error as Error | null}
        />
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
  const { t } = useI18n();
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
      message.success(t('用例状态已更新'));
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const deleteMutation = useMutation({
    mutationFn: (caseId: string) => uiApi.deleteCase(projectId, caseId),
    onSuccess: () => {
      message.success(t('UI 用例已删除'));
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
            {t('AI 生成 UI 用例')}
          </Button>
        )}
        {canEdit && (
          <Button
            onClick={() => {
              setEditingCase(null);
              setEditorOpen(true);
            }}
          >
            {t('新建 UI 用例')}
          </Button>
        )}
        {canEdit && runnableIds.length > 0 && (
          <Button onClick={() => setRunTarget({ ids: runnableIds, title: t('运行全部 UI 用例') })}>
            {t('运行全部用例')}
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
            title: t('用例名称'),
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
                    {t(CASE_STATUS_META[record.status]?.label ?? record.status)}
                  </Tag>
                  {record.platform && record.platform !== 'web' && (
                    <Tag color={PLATFORM_META[record.platform]?.color}>
                      {t(PLATFORM_META[record.platform]?.label ?? record.platform)}
                    </Tag>
                  )}
                  <Tag>{scenarioLabel(record.scenario, t)}</Tag>
                  <Tag>v{record.version}</Tag>
                  <Tag>{t('{count} 步', { count: record.steps?.length ?? 0 })}</Tag>
                  <Tag color={HEALTH_META[record.uiHealthStatus]?.color}>
                    {t(HEALTH_META[record.uiHealthStatus]?.label ?? record.uiHealthStatus)}
                  </Tag>
                </Space>
              </div>
            ),
          },
          {
            title: t('启动路径'),
            dataIndex: 'path',
            width: 120,
            render: (value: string) => <code>{value}</code>,
          },
          {
            title: t('自愈统计'),
            width: 180,
            render: (_value, record) => (
              <span style={{ fontSize: 12 }}>
                {t('累计自愈 {count} 次', { count: record.healCount ?? 0 })}
                <br />
                {t('连续自愈 {count} 次', { count: record.consecutiveHealCount ?? 0 })}
                {record.lastHealedAt && (
                  <>
                    <br />
                    {t('最近：{time}', { time: formatDateTime(record.lastHealedAt) })}
                  </>
                )}
              </span>
            ),
          },
          {
            title: t('最近运行'),
            width: 180,
            render: (_value, record) =>
              record.lastRunStatus ? (
                <span style={{ fontSize: 12 }}>
                  <Tag color={record.lastRunStatus === 'passed' ? 'green' : 'red'}>
                    {t(
                      record.lastRunStatus === 'passed'
                        ? '通过'
                        : record.lastRunStatus === 'failed'
                          ? '失败'
                          : record.lastRunStatus === 'error'
                            ? '错误'
                            : record.lastRunStatus,
                    )}
                  </Tag>
                  <br />
                  {formatDateTime(record.lastVerifiedAt)}
                </span>
              ) : (
                <span style={{ color: 'var(--tm-text-tertiary)' }}>{t('未运行')}</span>
              ),
          },
          {
            title: t('操作'),
            width: 280,
            fixed: 'right',
            render: (_value, record) => (
              <Space size={4} wrap>
                {canEdit && (
                  <Button
                    type="primary"
                    size="small"
                    onClick={() => setRunTarget({ ids: [record.id], title: t('运行 UI 用例') })}
                  >
                    {t('运行')}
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
                    {t('编辑')}
                  </Button>
                )}
                {canEdit && record.status === 'draft' && (
                  <Button
                    size="small"
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'approve' })}
                  >
                    {t('采纳')}
                  </Button>
                )}
                {canEdit && record.status !== 'archived' && (
                  <Button
                    size="small"
                    onClick={() => statusMutation.mutate({ caseId: record.id, action: 'archive' })}
                  >
                    {t('归档')}
                  </Button>
                )}
                {canDelete && (
                  <Popconfirm
                    title={t('确认删除该 UI 用例？')}
                    onConfirm={() => deleteMutation.mutate(record.id)}
                  >
                    <Button size="small" danger>
                      {t('删除')}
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
        title={runTarget?.title ?? t('运行 UI 用例')}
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
  const { t } = useI18n();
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
      message.success(t('已取消运行'));
      queryClient.invalidateQueries({ queryKey: ['ui-runs', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const retryMutation = useMutation({
    mutationFn: (runId: string) => runsApi.retry(projectId, runId),
    onSuccess: (run) => {
      message.success(t('已重新创建 UI 运行'));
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
        { title: t('运行名称'), dataIndex: 'name' },
        {
          title: t('状态'),
          dataIndex: 'status',
          width: 110,
          render: (value: string) => (
            <Tag color={RUN_STATUS_META[value]?.color}>
              {t(RUN_STATUS_META[value]?.label ?? value)}
            </Tag>
          ),
        },
        {
          title: t('结果'),
          width: 200,
          render: (_value, record) => {
            const stats = (record.stats ?? {}) as Record<string, number>;
            return (
              <span style={{ fontSize: 12 }}>
                {t('通过 {passed} / 失败 {failed} / 错误 {errors}', {
                  passed: stats.passed ?? 0,
                  failed: stats.failed ?? 0,
                  errors: stats.errors ?? 0,
                })}
                <br />
                {t('用例 {total} · 耗时 {duration}', {
                  total: stats.total ?? 0,
                  duration: formatDuration(stats.durationMs),
                })}
              </span>
            );
          },
        },
        { title: t('触发'), dataIndex: 'trigger', width: 90 },
        {
          title: t('创建时间'),
          dataIndex: 'createdAt',
          width: 170,
          render: (value: string) => formatDateTime(value),
        },
        {
          title: t('操作'),
          width: 220,
          render: (_value, record) => (
            <Space size={4} wrap>
              <Button size="small" type="primary" onClick={() => onOpenRun(record.id)}>
                {t('查看报告')}
              </Button>
              {['queued', 'running'].includes(record.status) && (
                <Button size="small" onClick={() => cancelMutation.mutate(record.id)}>
                  {t('取消')}
                </Button>
              )}
              {['failed', 'cancelled'].includes(record.status) && (
                <Button size="small" onClick={() => retryMutation.mutate(record.id)}>
                  {t('重试')}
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
  const { t } = useI18n();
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
      message.success(
        t('已应用自愈建议，用例版本更新为 v{version}', { version: data.case.version }),
      );
      queryClient.invalidateQueries({ queryKey: ['ui-proposals', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-cases', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  const rejectMutation = useMutation({
    mutationFn: (proposalId: string) => uiApi.rejectProposal(projectId, proposalId),
    onSuccess: () => {
      message.success(t('已拒绝该自愈建议'));
      queryClient.invalidateQueries({ queryKey: ['ui-proposals', projectId] });
      queryClient.invalidateQueries({ queryKey: ['ui-metrics', projectId] });
    },
    onError: (error: Error) => message.error(error.message),
  });
  return (
    <>
      <Space style={{ marginBottom: 12 }}>
        <span>{t('状态筛选：')}</span>
        <Select
          value={statusFilter}
          style={{ width: 140 }}
          onChange={setStatusFilter}
          options={[
            { label: t('待确认'), value: 'pending' },
            { label: t('已应用'), value: 'applied' },
            { label: t('已拒绝'), value: 'rejected' },
            { label: t('全部'), value: 'all' },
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
            title: t('类型'),
            dataIndex: 'kind',
            width: 190,
            render: (value: string, record) => (
              <Space direction="vertical" size={2}>
                <Tag color={PROPOSAL_KIND_META[value]?.color}>
                  {t(PROPOSAL_KIND_META[value]?.label ?? value)}
                </Tag>
                {record.autoApplied && <Tag color="blue">{t('策略自动应用')}</Tag>}
              </Space>
            ),
          },
          {
            title: t('用例 / 步骤'),
            width: 220,
            render: (_value, record) => (
              <div>
                <div style={{ fontWeight: 600 }}>{record.caseName ?? t('(用例已删除)')}</div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {t('步骤 {index} · {action}', {
                    index: record.stepIndex + 1,
                    action: t(stepActionLabel(record.stepAction)),
                  })}
                </div>
              </div>
            ),
          },
          {
            title: t('建议内容'),
            render: (_value, record) => {
              const proposed = record.proposedChange ?? {};
              if (record.kind === 'locator') {
                return (
                  <div style={{ fontSize: 12 }}>
                    <code style={{ color: 'var(--tm-text-tertiary)' }}>
                      {locatorLabel(record.oldLocator, t)}
                    </code>
                    <br />→{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator, t)}</code>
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
                        {t('原期望：')}
                        <code>{proposed.previous}</code>
                      </div>
                    )}
                    {typeof proposed.expected === 'string' && (
                      <div>
                        {t('建议期望：')}
                        <code style={{ color: '#1677ff' }}>{proposed.expected}</code>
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
            title: t('层级 / 置信度'),
            width: 150,
            render: (_value, record) => (
              <Space direction="vertical" size={2}>
                <Tag color={layerColor(record.layer)}>{t(layerLabel(record.layer))}</Tag>
                <span style={{ fontSize: 12 }}>
                  {t('置信度 {confidence}', { confidence: record.confidence.toFixed(2) })}
                </span>
                {record.verified && <Tag color="green">{t('已验证')}</Tag>}
              </Space>
            ),
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag color={PROPOSAL_STATUS_META[value]?.color}>
                {t(PROPOSAL_STATUS_META[value]?.label ?? value)}
              </Tag>
            ),
          },
          {
            title: t('创建时间'),
            dataIndex: 'createdAt',
            width: 170,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('操作'),
            width: 200,
            fixed: 'right',
            render: (_value, record) => {
              if (record.status !== 'pending') {
                return (
                  <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                    {record.reviewedAt
                      ? t('处理于 {time}', { time: formatDateTime(record.reviewedAt) })
                      : '-'}
                    {record.reviewNote && (
                      <>
                        <br />
                        {t('备注：{note}', { note: record.reviewNote })}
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
                          ? t('确认按建议修改用例断言期望值？')
                          : t('确认应用该定位器修复建议？')
                      }
                      onConfirm={() => acceptMutation.mutate(record.id)}
                    >
                      <Button size="small" type="primary" loading={acceptMutation.isPending}>
                        {t('接受')}
                      </Button>
                    </Popconfirm>
                  ) : (
                    <Tooltip title={t('步骤变更需在用例编辑器中人工修改')}>
                      <Button size="small" disabled>
                        {t('接受')}
                      </Button>
                    </Tooltip>
                  )}
                  <Popconfirm
                    title={t('确认拒绝该自愈建议？')}
                    onConfirm={() => rejectMutation.mutate(record.id)}
                  >
                    <Button size="small" danger loading={rejectMutation.isPending}>
                      {t('拒绝')}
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
  const { t } = useI18n();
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
            title: t('时间'),
            dataIndex: 'createdAt',
            width: 165,
            render: (value: string) => formatDateTime(value),
          },
          {
            title: t('用例 / 步骤'),
            width: 220,
            render: (_value, record) => (
              <div>
                <div>
                  {record.caseId ? (caseNameById.get(record.caseId) ?? record.caseId) : '-'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                  {t('步骤 {index} · {action}', {
                    index: record.stepIndex + 1,
                    action: t(stepActionLabel(record.stepAction)),
                  })}
                </div>
              </div>
            ),
          },
          {
            title: t('层级'),
            dataIndex: 'layer',
            width: 130,
            render: (value: number) => <Tag color={layerColor(value)}>{t(layerLabel(value))}</Tag>,
          },
          {
            title: t('状态'),
            dataIndex: 'status',
            width: 100,
            render: (value: string) => (
              <Tag color={HEAL_STATUS_META[value]?.color}>
                {t(HEAL_STATUS_META[value]?.label ?? value)}
              </Tag>
            ),
          },
          {
            title: t('定位器变更'),
            render: (_value, record) => (
              <div style={{ fontSize: 12 }}>
                {record.newLocator ? (
                  <>
                    <code style={{ color: 'var(--tm-text-tertiary)' }}>
                      {locatorLabel(record.oldLocator, t)}
                    </code>
                    <br />→{' '}
                    <code style={{ color: '#1677ff' }}>{locatorLabel(record.newLocator, t)}</code>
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
            title: t('验证'),
            width: 190,
            render: (_value, record) => <VerificationTags record={record} />,
          },
          {
            title: t('置信度 / 耗时'),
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
            title: t('证据'),
            width: 100,
            render: (_value, record) =>
              record.screenshotKey ? (
                <Button size="small" onClick={() => setEvidenceKey(record.screenshotKey)}>
                  {t('查看截图')}
                </Button>
              ) : (
                '-'
              ),
          },
        ]}
      />
      <Modal
        title={t('自愈证据截图')}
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
  const { t } = useI18n();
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
        <span style={{ fontWeight: 600 }}>{t('运行平台：')}</span>
        <Segmented
          value={platform}
          onChange={(value) => setPlatform(value as UiPlatformView)}
          options={PLATFORM_OPTIONS.map((item) => ({ ...item, label: t(item.label) }))}
        />
        <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {platform === 'web'
            ? t('Playwright Chromium 执行，支持截图/录屏/Trace 与三层自愈')
            : platform === 'electron'
              ? t(
                  'Playwright Electron 执行（需在 Worker 主机安装 Electron 与应用），支持多窗口、截图/录屏/Trace 与三层自愈',
                )
              : t(
                  '通过独立 Windows Agent（FlaUI/UIA3）执行 Windows 原生应用，支持控件树快照脱敏、多窗口与三层自愈',
                )}
        </span>
      </Space>
      <MetricsCards metrics={metricsQuery.data} />
      <Tabs
        activeKey={activeKey}
        onChange={setActiveKey}
        items={[
          {
            key: 'cases',
            label: t('UI 用例'),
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
            label: t('UI 运行记录'),
            children: (
              <RunsPane projectId={projectId} onOpenRun={(runId) => setDrawerRunId(runId)} />
            ),
          },
          {
            key: 'proposals',
            label: t('自愈建议'),
            children: <ProposalsPane projectId={projectId} />,
          },
          {
            key: 'events',
            label: t('自愈记录'),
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
