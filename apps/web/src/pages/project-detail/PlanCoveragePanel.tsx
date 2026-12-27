import { InfoCircleOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { type ReactNode, useMemo, useState } from 'react';
import { EllipsisText } from '@/components/EllipsisText';
import { useI18n } from '@/i18n';
import { enumColor, enumLabel, enumTagMeta } from '@/i18n/enums';
import type {
  PlanCoverage,
  PlanCoverageCell,
  PlanCoverageGap,
  TestCase,
  TestPlan,
} from '@/services/api';

type ViewMode = 'cases' | 'coverage';
type StatusFilter = 'all' | 'approved' | 'draft' | 'review' | 'gap';

const NOT_APPLICABLE_REASON_KEYS: Record<string, string> = {
  auth_not_required: '该接口无需鉴权',
  no_path_params: '该接口无路径参数',
  no_required_input: '该接口无必填参数或请求体',
  no_typed_input: '该接口无结构化入参',
  no_boundary_constraint: 'Schema 无边界约束',
  method_not_write: '仅写操作需要幂等验证',
  unsupported_scenario: '该场景不适用',
};

function reasonLabel(
  reason: string | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  if (!reason || reason === 'no_case') return t('尚未生成用例');
  if (reason === 'llm_missing') return t('AI 未生成该场景');
  if (reason.startsWith('invalid:'))
    return t('AI 生成未通过校验：{detail}', { detail: reason.slice(8) });
  if (reason === 'invalid_generated_case') return t('AI 生成未通过校验');
  if (reason === 'generation_failed') return t('场景生成失败');
  return reason;
}

function notApplicableLabel(
  reason: string | undefined,
  t: (key: string, vars?: Record<string, unknown>) => string,
): string {
  if (!reason) return t('该场景不适用于此接口');
  const key = NOT_APPLICABLE_REASON_KEYS[reason];
  return key ? t(key) : reason;
}

function cellStatusMeta(
  cell: PlanCoverageCell,
  t: (key: string, vars?: Record<string, unknown>) => string,
) {
  switch (cell.status) {
    case 'covered_approved':
      return { color: 'green', label: t('已确认') };
    case 'covered_draft':
      return { color: 'blue', label: t('待确认') };
    case 'needs_review':
      return { color: 'orange', label: t('需复核') };
    default:
      return { color: 'red', label: t('待补齐') };
  }
}

interface ScenarioCellView {
  scenario: string;
  status: 'approved' | 'draft' | 'review' | 'gap' | 'not_applicable';
  color: string;
  label: string;
  tooltip: string;
  cases: TestCase[];
  gap?: PlanCoverageGap;
}

export function PlanCoveragePanel({
  coverage,
  planCases,
  planStatus,
  approvedCaseCount,
  canEdit,
  draftCaseIds,
  bulkApproving,
  addingCases,
  extraActions,
  onFillGaps,
  onManualAdd,
  onAddExistingCases,
  onOpenAddCases,
  onOpenCase,
  onApproveCases,
  onRemoveCase,
  onBulkApprove,
}: {
  coverage: PlanCoverage;
  planCases: TestCase[];
  planStatus: TestPlan['status'];
  approvedCaseCount: number;
  canEdit: boolean;
  draftCaseIds: string[];
  bulkApproving: boolean;
  addingCases: boolean;
  extraActions?: ReactNode;
  onFillGaps: (cellKeys?: string[]) => void;
  onManualAdd: (gap: PlanCoverageGap) => void;
  onAddExistingCases: (caseIds: string[]) => void;
  onOpenAddCases: () => void;
  onOpenCase: (caseId: string) => void;
  onApproveCases: (caseIds: string[]) => void;
  onRemoveCase: (caseId: string) => void;
  onBulkApprove: () => void;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<ViewMode>('cases');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [onlyProblemEndpoints, setOnlyProblemEndpoints] = useState(true);
  const [selectedGap, setSelectedGap] = useState<PlanCoverageGap | null>(null);
  const [explainOpen, setExplainOpen] = useState(false);

  const { summary, scenarios, endpoints, cells } = coverage;
  const notApplicable = coverage.notApplicable ?? [];
  const notApplicableCells = summary.notApplicableCells ?? notApplicable.length;
  const draftCaseCount = summary.draftCaseCount ?? draftCaseIds.length;
  const approvedCases = planCases.filter((item) => item.status === 'approved');
  const approvedCount = Math.max(approvedCaseCount, approvedCases.length);

  const cellMap = useMemo(() => {
    const map = new Map<string, PlanCoverageCell>();
    for (const cell of cells) map.set(cell.cellKey, cell);
    return map;
  }, [cells]);

  const notApplicableMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of notApplicable) map.set(item.cellKey, item.reason);
    return map;
  }, [notApplicable]);

  const gapByKey = useMemo(() => {
    const map = new Map<string, PlanCoverageGap>();
    for (const gap of coverage.gaps) map.set(gap.cellKey, gap);
    return map;
  }, [coverage.gaps]);

  const casesByCell = useMemo(() => {
    const map = new Map<string, TestCase[]>();
    for (const item of planCases) {
      if (['rejected', 'archived'].includes(item.status)) continue;
      const key = `${item.method.toUpperCase()} ${item.path}::${item.scenario}`;
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [planCases]);

  const endpointViews = useMemo(() => {
    return endpoints.map((endpoint) => {
      const method = endpoint.method.toUpperCase();
      const scenarioViews: ScenarioCellView[] = scenarios.map((scenario) => {
        const key = `${method} ${endpoint.path}::${scenario}`;
        const cell = cellMap.get(key);
        if (!cell) {
          const naReason = notApplicableMap.get(key);
          return {
            scenario,
            status: 'not_applicable' as const,
            color: 'default',
            label: t('不适用'),
            tooltip: notApplicableLabel(naReason, t),
            cases: [],
          };
        }
        const meta = cellStatusMeta(cell, t);
        const statusKey =
          cell.status === 'covered_approved'
            ? 'approved'
            : cell.status === 'covered_draft'
              ? 'draft'
              : cell.status === 'needs_review'
                ? 'review'
                : 'gap';
        const tooltip =
          cell.status === 'gap'
            ? reasonLabel(cell.reason, t)
            : cell.case
              ? `${cell.case.name} · ${enumLabel('caseStatus', cell.case.status, t)}`
              : meta.label;
        return {
          scenario,
          status: statusKey as ScenarioCellView['status'],
          color: meta.color,
          label: meta.label,
          tooltip,
          cases: casesByCell.get(key) ?? [],
          gap:
            cell.status === 'gap'
              ? (gapByKey.get(key) ?? {
                  cellKey: key,
                  method,
                  path: endpoint.path,
                  scenario,
                  reason: cell.reason ?? 'no_case',
                  summary: endpoint.summary,
                  requiresAuth: endpoint.requiresAuth,
                  successCode: endpoint.successCode,
                })
              : undefined,
        };
      });
      const hasProblem = scenarioViews.some((item) =>
        ['draft', 'review', 'gap'].includes(item.status),
      );
      const counts = {
        approved: scenarioViews.filter((item) => item.status === 'approved').length,
        draft: scenarioViews.filter((item) => item.status === 'draft').length,
        review: scenarioViews.filter((item) => item.status === 'review').length,
        gap: scenarioViews.filter((item) => item.status === 'gap').length,
      };
      return { endpoint, scenarioViews, hasProblem, counts };
    });
  }, [endpoints, scenarios, cellMap, notApplicableMap, casesByCell, gapByKey, t]);

  const normalizedKeyword = keyword.trim().toLowerCase();

  const filteredCases = useMemo(() => {
    const matchesKeyword = (item: TestCase) => {
      if (!normalizedKeyword) return true;
      return [item.name, item.path, item.method, item.scenario, item.description ?? '']
        .join(' ')
        .toLowerCase()
        .includes(normalizedKeyword);
    };
    return planCases.filter((item) => {
      if (!matchesKeyword(item)) return false;
      const needsReview =
        item.status !== 'approved' &&
        item.status !== 'rejected' &&
        item.status !== 'archived' &&
        item.validationReport?.reviewStatus === 'needs_review';
      switch (statusFilter) {
        case 'approved':
          return item.status === 'approved';
        case 'draft':
          return item.status === 'draft';
        case 'review':
          return needsReview;
        default:
          return true;
      }
    });
  }, [planCases, normalizedKeyword, statusFilter]);

  const gapGroups = useMemo(() => {
    const groups = new Map<
      string,
      { key: string; method: string; path: string; summary: string | null; gaps: PlanCoverageGap[] }
    >();
    for (const gap of coverage.gaps) {
      if (
        normalizedKeyword &&
        !`${gap.method} ${gap.path} ${gap.summary ?? ''}`.toLowerCase().includes(normalizedKeyword)
      ) {
        continue;
      }
      const key = `${gap.method} ${gap.path}`;
      const group = groups.get(key) ?? {
        key,
        method: gap.method,
        path: gap.path,
        summary: gap.summary,
        gaps: [],
      };
      group.gaps.push(gap);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [coverage.gaps, normalizedKeyword]);

  const filteredEndpoints = useMemo(() => {
    return endpointViews.filter((item) => {
      const text = `${item.endpoint.method} ${item.endpoint.path} ${item.endpoint.summary ?? ''}`;
      if (normalizedKeyword && !text.toLowerCase().includes(normalizedKeyword)) return false;
      if (statusFilter === 'approved' && item.counts.approved === 0) return false;
      if (statusFilter === 'draft' && item.counts.draft === 0) return false;
      if (statusFilter === 'review' && item.counts.review === 0) return false;
      if (statusFilter === 'gap' && item.counts.gap === 0) return false;
      if (onlyProblemEndpoints && statusFilter === 'all' && !item.hasProblem) return false;
      return true;
    });
  }, [endpointViews, normalizedKeyword, statusFilter, onlyProblemEndpoints]);

  const coveragePercent =
    summary.targetCells === 0 ? 0 : Math.round((summary.approvedCells / summary.targetCells) * 100);

  const filterChips: Array<{
    key: StatusFilter;
    label: string;
    color?: string;
    count?: number;
  }> = [
    { key: 'all', label: t('全部') },
    {
      key: 'approved',
      label: t('已确认'),
      color: 'green',
      count: summary.approvedCells,
    },
    {
      key: 'draft',
      label: t('待确认'),
      color: 'blue',
      count: summary.draftCells,
    },
    {
      key: 'review',
      label: t('需复核'),
      color: 'orange',
      count: summary.reviewCells,
    },
    { key: 'gap', label: t('待补齐'), color: 'red', count: summary.gapCells },
  ];

  const applyFilter = (key: StatusFilter) => {
    setStatusFilter(key);
    if (key === 'gap') setView('cases');
  };

  const activeCaseCount = planCases.length;

  const statusLegend = (
    <Space wrap size={4} style={{ fontSize: 12 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('状态口径：')}
      </Typography.Text>
      <Tooltip title={t('至少有一条已确认用例，可执行并计入覆盖率与通过标准')}>
        <Tag color="green" style={{ marginInlineEnd: 0 }}>
          {t('已确认')}
        </Tag>
      </Tooltip>
      <Tooltip title={t('仅有草稿用例，需人工确认后才可执行，不计入通过标准')}>
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
          {t('待确认')}
        </Tag>
      </Tooltip>
      <Tooltip title={t('用例通过校验但沙箱预检有提示，建议人工复核后确认')}>
        <Tag color="orange" style={{ marginInlineEnd: 0 }}>
          {t('需复核')}
        </Tag>
      </Tooltip>
      <Tooltip title={t('该接口适用此场景，但本计划尚未关联任何有效用例')}>
        <Tag color="red" style={{ marginInlineEnd: 0 }}>
          {t('待补齐')}
        </Tag>
      </Tooltip>
      <Tooltip title={t('该接口无需或不涉及此场景，不计入目标分母，也不算缺口')}>
        <Tag style={{ marginInlineEnd: 0 }}>{t('不适用')}</Tag>
      </Tooltip>
      <Button
        type="link"
        size="small"
        icon={<InfoCircleOutlined />}
        style={{ paddingInline: 0, height: 'auto' }}
        onClick={() => setExplainOpen(true)}
      >
        {t('口径说明')}
      </Button>
    </Space>
  );

  const openGap = (gap: PlanCoverageGap) => setSelectedGap(gap);

  const renderGapInline = (gap: PlanCoverageGap) => {
    const availableCount = gap.availableCases?.length ?? 0;
    return (
      <Tag
        key={gap.cellKey}
        color={enumColor('scenario', gap.scenario)}
        style={{ cursor: 'pointer', marginInlineEnd: 4 }}
        onClick={() => openGap(gap)}
      >
        {enumLabel('scenario', gap.scenario, t)}
        {availableCount > 0 ? ` · ${t('可复用 {count}', { count: availableCount })}` : ''}
      </Tag>
    );
  };

  const renderCasesView = () => {
    if (statusFilter === 'gap') {
      return (
        <div>
          <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
            {t(
              '共 {count} 个接口存在待补齐场景；点击场景可进行 AI 补齐、人工新增或关联项目已有用例。',
              {
                count: gapGroups.length,
              },
            )}
          </div>
          <Table
            rowKey="key"
            size="small"
            dataSource={gapGroups}
            pagination={{ pageSize: 8, size: 'small' }}
            columns={[
              {
                title: t('接口'),
                width: 360,
                render: (_, record) => (
                  <div>
                    <Space size={4}>
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        {record.method}
                      </Tag>
                      <EllipsisText title={record.path} style={{ maxWidth: 280, fontWeight: 500 }}>
                        {record.path}
                      </EllipsisText>
                    </Space>
                    {record.summary && (
                      <div style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>
                        {record.summary}
                      </div>
                    )}
                  </div>
                ),
              },
              {
                title: t('缺失场景'),
                render: (_, record) => (
                  <Space wrap size={4}>
                    {record.gaps.map((gap) => (
                      <Tooltip key={gap.cellKey} title={reasonLabel(gap.reason, t)}>
                        {renderGapInline(gap)}
                      </Tooltip>
                    ))}
                  </Space>
                ),
              },
            ]}
          />
        </div>
      );
    }
    return (
      <Table<TestCase>
        rowKey="id"
        size="small"
        dataSource={filteredCases}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                activeCaseCount === 0
                  ? t('尚未关联用例。可以点击右上角「AI 补齐缺失场景」或「添加已有用例」。')
                  : t('当前筛选条件下没有用例')
              }
            />
          ),
        }}
        pagination={{ pageSize: 8, size: 'small', hideOnSinglePage: true }}
        scroll={{ x: 760 }}
        columns={[
          {
            title: t('用例'),
            width: 420,
            render: (_, record) => {
              const subline = `${
                record.type === 'api' ? `${record.method} ${record.path}` : record.path || '/'
              } · ${enumLabel('scenario', record.scenario, t)} · v${record.version}`;
              return (
                <div style={{ minWidth: 0 }}>
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingInline: 0, height: 'auto', textAlign: 'left' }}
                    onClick={() => onOpenCase(record.id)}
                  >
                    <EllipsisText title={record.name} style={{ fontWeight: 500, maxWidth: 380 }}>
                      {record.name}
                    </EllipsisText>
                  </Button>
                  <EllipsisText
                    title={subline}
                    style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}
                  >
                    {subline}
                  </EllipsisText>
                </div>
              );
            },
          },
          {
            title: t('状态'),
            width: 170,
            render: (_, record) => {
              const meta = enumTagMeta('caseStatus', record.status, t);
              const warnings = Array.isArray(record.validationReport?.warnings)
                ? (record.validationReport.warnings as unknown[]).join('\n')
                : '';
              const needsReview =
                record.status !== 'approved' &&
                record.status !== 'rejected' &&
                record.status !== 'archived' &&
                record.validationReport?.reviewStatus === 'needs_review';
              return (
                <Space size={4} wrap>
                  <Tag color={meta.color}>{meta.label}</Tag>
                  {needsReview && (
                    <Tooltip title={warnings || t('沙箱预检存在提示，请人工复核')}>
                      <Tag color="orange">{t('需复核')}</Tag>
                    </Tooltip>
                  )}
                </Space>
              );
            },
          },
          {
            title: t('来源'),
            dataIndex: 'source',
            width: 80,
            render: (value: string) => (value === 'human' ? t('手工') : 'AI'),
          },
          {
            title: t('操作'),
            width: 220,
            render: (_, record) => (
              <Space size={0} wrap>
                <Button type="link" size="small" onClick={() => onOpenCase(record.id)}>
                  {t('查看/编辑')}
                </Button>
                {canEdit && record.status === 'draft' && (
                  <Button
                    type="link"
                    size="small"
                    loading={bulkApproving}
                    onClick={() => onApproveCases([record.id])}
                  >
                    {t('确认')}
                  </Button>
                )}
                {canEdit && (
                  <Popconfirm
                    title={t('确定从该计划中移除这条用例？')}
                    onConfirm={() => onRemoveCase(record.id)}
                  >
                    <Button type="link" danger size="small">
                      {t('移除')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />
    );
  };

  const renderScenarioTag = (item: ScenarioCellView) => (
    <Tooltip key={item.scenario} title={`${item.label} · ${item.tooltip}`}>
      <Tag
        color={item.color}
        style={{
          marginInlineEnd: 0,
          cursor: item.gap && canEdit ? 'pointer' : 'default',
        }}
        onClick={() => {
          if (item.gap && canEdit) openGap(item.gap);
        }}
      >
        {enumLabel('scenario', item.scenario, t)} {item.label}
        {item.cases.length > 1 ? ` ×${item.cases.length}` : ''}
      </Tag>
    </Tooltip>
  );

  const renderCoverageView = () => {
    const columns = [
      {
        title: t('接口'),
        key: 'endpoint',
        width: 300,
        render: (_: unknown, record: (typeof endpointViews)[number]) => (
          <div style={{ minWidth: 0 }}>
            <Space size={4}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {record.endpoint.method}
              </Tag>
              <EllipsisText title={record.endpoint.path} style={{ fontWeight: 500, maxWidth: 210 }}>
                {record.endpoint.path}
              </EllipsisText>
              {record.endpoint.riskLevel === 'high' && (
                <Tag color="red" style={{ marginInlineEnd: 0 }}>
                  {t('高风险')}
                </Tag>
              )}
            </Space>
            {record.endpoint.summary && (
              <EllipsisText
                title={record.endpoint.summary}
                style={{ fontSize: 12, color: 'var(--tm-text-secondary)', maxWidth: 280 }}
              >
                {record.endpoint.summary}
              </EllipsisText>
            )}
          </div>
        ),
      },
      {
        title: t('各场景状态'),
        key: 'scenarios',
        render: (_: unknown, record: (typeof endpointViews)[number]) => (
          <Space wrap size={4}>
            {record.scenarioViews.map((item) => renderScenarioTag(item))}
          </Space>
        ),
      },
      {
        title: t('覆盖统计'),
        key: 'counts',
        width: 190,
        render: (_: unknown, record: (typeof endpointViews)[number]) => (
          <Space wrap size={4}>
            <Tag color="green" style={{ marginInlineEnd: 0 }}>
              {t('已确认 {count}', { count: record.counts.approved })}
            </Tag>
            {record.counts.draft > 0 && (
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                {t('待确认 {count}', { count: record.counts.draft })}
              </Tag>
            )}
            {record.counts.review > 0 && (
              <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                {t('需复核 {count}', { count: record.counts.review })}
              </Tag>
            )}
            {record.counts.gap > 0 && (
              <Tag color="red" style={{ marginInlineEnd: 0 }}>
                {t('待补齐 {count}', { count: record.counts.gap })}
              </Tag>
            )}
          </Space>
        ),
      },
    ];

    return (
      <div>
        <Space wrap style={{ marginBottom: 8 }}>
          <Checkbox
            checked={onlyProblemEndpoints}
            onChange={(event) => setOnlyProblemEndpoints(event.target.checked)}
          >
            {t('仅看有问题的接口')}
          </Checkbox>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('展开接口可查看每个场景的用例与补齐操作；不适用格不计入目标。')}
          </Typography.Text>
        </Space>
        <Table
          rowKey={(record) => `${record.endpoint.method} ${record.endpoint.path}`}
          size="small"
          dataSource={filteredEndpoints}
          pagination={{ pageSize: 8, size: 'small', hideOnSinglePage: true }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('当前筛选条件下没有接口')}
              />
            ),
          }}
          columns={columns}
          expandable={{
            expandedRowRender: (record) => (
              <Table<ScenarioCellView>
                rowKey="scenario"
                size="small"
                pagination={false}
                dataSource={record.scenarioViews}
                columns={[
                  {
                    title: t('场景'),
                    dataIndex: 'scenario',
                    width: 120,
                    render: (value: string) => (
                      <Tag color={enumColor('scenario', value)}>
                        {enumLabel('scenario', value, t)}
                      </Tag>
                    ),
                  },
                  {
                    title: t('状态'),
                    width: 100,
                    render: (_, cellRecord) => (
                      <Tooltip title={cellRecord.tooltip}>
                        <Tag color={cellRecord.color}>{cellRecord.label}</Tag>
                      </Tooltip>
                    ),
                  },
                  {
                    title: t('用例 / 原因'),
                    render: (_, cellRecord) => {
                      if (cellRecord.status === 'not_applicable') {
                        return (
                          <Typography.Text type="secondary">{cellRecord.tooltip}</Typography.Text>
                        );
                      }
                      if (cellRecord.status === 'gap') {
                        return (
                          <Typography.Text type="secondary">{cellRecord.tooltip}</Typography.Text>
                        );
                      }
                      return (
                        <Space wrap size={4}>
                          {cellRecord.cases.map((item) => (
                            <Space key={item.id} size={4}>
                              <Button
                                type="link"
                                size="small"
                                style={{ paddingInline: 0, height: 'auto' }}
                                onClick={() => onOpenCase(item.id)}
                              >
                                {item.name}
                              </Button>
                              <Tag color={enumTagMeta('caseStatus', item.status, t).color}>
                                {enumLabel('caseStatus', item.status, t)}
                              </Tag>
                            </Space>
                          ))}
                        </Space>
                      );
                    },
                  },
                  {
                    title: t('操作'),
                    width: 240,
                    render: (_, cellRecord) => {
                      if (cellRecord.status !== 'gap' || !cellRecord.gap) {
                        return <span style={{ color: 'var(--tm-text-tertiary)' }}>-</span>;
                      }
                      const gap = cellRecord.gap;
                      const available = gap.availableCases ?? [];
                      return canEdit ? (
                        <Space wrap size={4}>
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 0 }}
                            onClick={() => onFillGaps([gap.cellKey])}
                          >
                            {t('AI 补齐')}
                          </Button>
                          <Button
                            type="link"
                            size="small"
                            style={{ paddingInline: 0 }}
                            onClick={() => onManualAdd(gap)}
                          >
                            {t('人工新增')}
                          </Button>
                          {available.length > 0 && (
                            <Button
                              type="link"
                              size="small"
                              style={{ paddingInline: 0 }}
                              loading={addingCases}
                              onClick={() => onAddExistingCases(available.map((item) => item.id))}
                            >
                              {t('关联已有（{count}）', { count: available.length })}
                            </Button>
                          )}
                        </Space>
                      ) : (
                        <Typography.Text type="secondary">{t('无编辑权限')}</Typography.Text>
                      );
                    },
                  },
                ]}
              />
            ),
          }}
        />
      </div>
    );
  };

  const selectedGapAvailable = selectedGap?.availableCases ?? [];

  return (
    <div
      style={{
        marginBottom: 12,
        padding: '12px 12px',
        borderRadius: 10,
        border: '1px solid var(--tm-border)',
        background: 'var(--tm-surface-solid)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ flex: '1 1 420px', minWidth: 0 }}>
          <Space wrap size={6}>
            <Typography.Text strong>{t('覆盖概览')}</Typography.Text>
            <Tag color="green">
              {t('已确认覆盖（可执行） {approved}/{total} 场景', {
                approved: summary.approvedCells,
                total: summary.targetCells,
              })}
            </Tag>
            <Tag>
              {t('已确认接口 {covered}/{total}', {
                covered: summary.endpointApproved,
                total: summary.endpointTotal,
              })}
            </Tag>
            <Tag>{t('已确认用例 {count} 条', { count: approvedCount })}</Tag>
          </Space>
          <Progress
            percent={coveragePercent}
            size="small"
            strokeColor={coveragePercent >= 100 ? 'var(--tm-success)' : undefined}
            style={{ marginTop: 6, marginBottom: 4 }}
          />
          <Space wrap size={4} style={{ marginBottom: 6 }}>
            {filterChips.map((chip) => (
              <Button
                key={chip.key}
                size="small"
                type={statusFilter === chip.key ? 'primary' : 'default'}
                onClick={() => applyFilter(chip.key)}
              >
                {chip.color ? <Tag color={chip.color}>{chip.label}</Tag> : chip.label}
                {chip.key === 'draft'
                  ? ` ${chip.count ?? 0} 格 · ${draftCaseCount} 条`
                  : chip.count !== undefined
                    ? ` ${chip.count}`
                    : ''}
              </Button>
            ))}
            <Tooltip title={t('该接口无需或不涉及此场景，不计入目标分母，也不算缺口')}>
              <Button size="small" onClick={() => setExplainOpen(true)}>
                {t('不适用')} {notApplicableCells}
              </Button>
            </Tooltip>
          </Space>
          {statusLegend}
        </div>
        <Space wrap size={6} align="start">
          {canEdit && (
            <Button size="small" onClick={onOpenAddCases}>
              {t('添加已有用例')}
            </Button>
          )}
          {extraActions}
          {canEdit && draftCaseIds.length > 0 && (
            <Popconfirm
              title={t(
                '将确认 {count} 条草稿用例，涉及 {cells} 个待确认场景格（同一格可能包含多条用例）。确认后这些用例可被执行并计入覆盖率。',
                { count: draftCaseIds.length, cells: summary.draftCells },
              )}
              onConfirm={onBulkApprove}
            >
              <Button size="small" loading={bulkApproving}>
                {t('批量确认草稿（{count} 条）', { count: draftCaseIds.length })}
              </Button>
            </Popconfirm>
          )}
        </Space>
      </div>

      {planStatus === 'approved' && approvedCount === 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 10, marginBottom: 4 }}
          message={t('计划已评审，但暂无可执行的已确认用例（0 条）')}
          description={t('草稿用例不会被执行。请先确认草稿用例或补充用例，再执行测试计划。')}
        />
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          marginTop: 10,
          marginBottom: 8,
        }}
      >
        <Segmented
          size="small"
          value={view}
          onChange={(value) => setView(value as ViewMode)}
          options={[
            { label: t('用例与待办（{count}）', { count: activeCaseCount }), value: 'cases' },
            { label: t('覆盖视图（按接口）'), value: 'coverage' },
          ]}
        />
        <Input
          allowClear
          size="small"
          placeholder={t('搜索用例名称 / 接口 / 场景')}
          style={{ width: 240 }}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
      </div>

      {view === 'cases' ? renderCasesView() : renderCoverageView()}

      <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
        {t('AI 生成与手工新建的用例默认均为草稿，确认后才可执行；同一用例可被多个测试计划复用。')}
      </div>

      <Modal
        title={t('补齐缺失场景')}
        open={Boolean(selectedGap)}
        onCancel={() => setSelectedGap(null)}
        footer={
          selectedGap ? (
            <Space wrap>
              <Button onClick={() => setSelectedGap(null)}>{t('取消')}</Button>
              {selectedGapAvailable.length > 0 && (
                <Button
                  loading={addingCases}
                  onClick={() => {
                    onAddExistingCases(selectedGapAvailable.map((item) => item.id));
                    setSelectedGap(null);
                  }}
                >
                  {t('关联已有用例（{count}）', { count: selectedGapAvailable.length })}
                </Button>
              )}
              <Button
                onClick={() => {
                  onFillGaps([selectedGap.cellKey]);
                  setSelectedGap(null);
                }}
              >
                {t('AI 补齐此场景')}
              </Button>
              <Button
                type="primary"
                onClick={() => {
                  onManualAdd(selectedGap);
                  setSelectedGap(null);
                }}
              >
                {t('人工新增用例')}
              </Button>
            </Space>
          ) : null
        }
        destroyOnHidden
      >
        {selectedGap && (
          <div style={{ lineHeight: 1.8 }}>
            <div>
              <Tag color="blue">{selectedGap.method}</Tag>
              <span style={{ fontFamily: 'monospace' }}>{selectedGap.path}</span>
            </div>
            <div>
              {t('场景')}：
              <Tag color={enumColor('scenario', selectedGap.scenario)}>
                {enumLabel('scenario', selectedGap.scenario, t)}
              </Tag>
            </div>
            {selectedGap.summary && (
              <div style={{ color: 'var(--tm-text-secondary)' }}>{selectedGap.summary}</div>
            )}
            <div style={{ marginTop: 6, color: 'var(--tm-text-secondary)' }}>
              {t('缺失原因')}：{reasonLabel(selectedGap.reason, t)}
            </div>
            {selectedGapAvailable.length > 0 && (
              <div
                style={{
                  marginTop: 10,
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--tm-surface-subtle)',
                  border: '1px solid var(--tm-border-subtle)',
                }}
              >
                <div style={{ fontWeight: 500 }}>
                  {t('项目内已有 {count} 条匹配此接口与场景的用例，可直接关联：', {
                    count: selectedGapAvailable.length,
                  })}
                </div>
                {selectedGapAvailable.map((item) => (
                  <div key={item.id} style={{ marginTop: 4 }}>
                    <Tag color={enumTagMeta('caseStatus', item.status, t).color}>
                      {enumLabel('caseStatus', item.status, t)}
                    </Tag>
                    <span>{item.name}</span>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 6, color: 'var(--tm-text-secondary)' }}>
              {t(
                '可以让 AI 仅补齐该场景，或人工新增：人工表单会自动预填接口、场景、请求与期望状态码。',
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        title={t('覆盖状态口径说明')}
        open={explainOpen}
        onCancel={() => setExplainOpen(false)}
        footer={<Button onClick={() => setExplainOpen(false)}>{t('知道了')}</Button>}
        destroyOnHidden
      >
        <Descriptions bordered column={1} size="small">
          <Descriptions.Item label={t('已确认')}>
            {t('至少有一条已确认用例，可被执行并计入覆盖率与通过标准。')}
          </Descriptions.Item>
          <Descriptions.Item label={t('待确认')}>
            {t('仅有草稿用例，不计入通过标准；确认后可执行。')}
          </Descriptions.Item>
          <Descriptions.Item label={t('需复核')}>
            {t('用例通过校验但沙箱预检有提示，建议人工复核后再确认。')}
          </Descriptions.Item>
          <Descriptions.Item label={t('待补齐')}>
            {t('该接口适用该场景，但当前计划尚未关联任何有效用例。')}
          </Descriptions.Item>
          <Descriptions.Item label={t('不适用')}>
            {t('该接口无需或不涉及此场景，不计入目标分母也不算缺口；当前共 {count} 格。', {
              count: notApplicableCells,
            })}
          </Descriptions.Item>
        </Descriptions>
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--tm-text-secondary)' }}>
          {t(
            '当前主指标「已确认覆盖（可执行）」只统计已确认用例；草稿与需复核不计入通过标准，与计划执行时的覆盖率口径保持一致。',
          )}
        </div>
      </Modal>
    </div>
  );
}
