import { Button, Modal, message, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { useMemo, useState } from 'react';
import { EllipsisText } from '@/components/EllipsisText';
import { useI18n } from '@/i18n';
import { enumColor, enumLabel } from '@/i18n/enums';
import type { PlanCoverage, PlanCoverageCell, PlanCoverageGap } from '@/services/api';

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

function coverageTagMeta(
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

export function PlanCoveragePanel({
  coverage,
  canEdit,
  hasModel,
  hasActiveTask,
  creatingTask,
  draftCaseIds,
  bulkApproving,
  onFillGaps,
  onManualAdd,
  onBulkApprove,
}: {
  coverage: PlanCoverage;
  canEdit: boolean;
  hasModel: boolean;
  hasActiveTask: boolean;
  creatingTask: boolean;
  draftCaseIds: string[];
  bulkApproving: boolean;
  onFillGaps: (cellKeys?: string[]) => void;
  onManualAdd: (gap: PlanCoverageGap) => void;
  onBulkApprove: () => void;
}) {
  const { t } = useI18n();
  const [selectedGap, setSelectedGap] = useState<PlanCoverageGap | null>(null);
  const { summary, scenarios, endpoints, cells } = coverage;

  const cellMap = useMemo(() => {
    const map = new Map<string, PlanCoverageCell>();
    for (const cell of cells) {
      map.set(`${cell.method} ${cell.path}::${cell.scenario}`, cell);
    }
    return map;
  }, [cells]);

  const gapByKey = useMemo(() => {
    const map = new Map<string, PlanCoverageGap>();
    for (const gap of coverage.gaps) map.set(gap.cellKey, gap);
    return map;
  }, [coverage.gaps]);

  const columns = [
    {
      title: t('接口'),
      key: 'endpoint',
      width: 320,
      fixed: 'left' as const,
      render: (_: unknown, record: (typeof endpoints)[number]) => (
        <div style={{ minWidth: 0 }}>
          <Space size={4}>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {record.method}
            </Tag>
            <EllipsisText title={record.path} style={{ fontWeight: 500, maxWidth: 230 }}>
              {record.path}
            </EllipsisText>
          </Space>
          {record.summary && (
            <EllipsisText
              title={record.summary}
              style={{ fontSize: 12, color: 'var(--tm-text-secondary)', maxWidth: 300 }}
            >
              {record.summary}
            </EllipsisText>
          )}
        </div>
      ),
    },
    ...scenarios.map((scenario) => ({
      title: (
        <Tag color={enumColor('scenario', scenario)} style={{ marginInlineEnd: 0 }}>
          {enumLabel('scenario', scenario, t)}
        </Tag>
      ),
      key: scenario,
      width: 96,
      align: 'center' as const,
      render: (_: unknown, record: (typeof endpoints)[number]) => {
        const key = `${record.method} ${record.path}::${scenario}`;
        const cell = cellMap.get(key);
        if (!cell) {
          return (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              -
            </Typography.Text>
          );
        }
        const meta = coverageTagMeta(cell, t);
        const tooltip =
          cell.status === 'gap'
            ? reasonLabel(cell.reason, t)
            : cell.case
              ? `${cell.case.name} · ${enumLabel('caseStatus', cell.case.status, t)}`
              : meta.label;
        const tag = (
          <Tag
            color={meta.color}
            style={{ marginInlineEnd: 0, cursor: cell.status === 'gap' ? 'pointer' : 'default' }}
          >
            {meta.label}
          </Tag>
        );
        if (cell.status === 'gap' && canEdit) {
          const gap: PlanCoverageGap = gapByKey.get(key) ?? {
            cellKey: key,
            method: record.method,
            path: record.path,
            scenario,
            reason: cell.reason ?? 'no_case',
            summary: record.summary,
            requiresAuth: record.requiresAuth,
            successCode: record.successCode,
          };
          return (
            <Tooltip title={tooltip}>
              <Button
                type="link"
                size="small"
                style={{ paddingInline: 0, height: 'auto' }}
                onClick={() => setSelectedGap(gap)}
              >
                {meta.label}
              </Button>
            </Tooltip>
          );
        }
        return <Tooltip title={tooltip}>{tag}</Tooltip>;
      },
    })),
  ];

  return (
    <div
      style={{
        marginBottom: 12,
        padding: '10px 12px',
        borderRadius: 10,
        border: '1px solid var(--tm-border)',
        background: 'var(--tm-surface-solid)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 8,
        }}
      >
        <Space wrap size={6}>
          <Typography.Text strong>{t('覆盖概览')}</Typography.Text>
          <Tag color="geekblue">
            {t('接口 {covered}/{total}', {
              covered: summary.endpointCovered,
              total: summary.endpointTotal,
            })}
          </Tag>
          <Tag color="blue">
            {t('场景 {covered}/{total}', {
              covered: summary.coveredCells,
              total: summary.targetCells,
            })}
          </Tag>
          <Tag>{t('待确认草稿 {count}', { count: summary.draftCells })}</Tag>
          {summary.reviewCells > 0 && (
            <Tag color="orange">{t('建议复核 {count}', { count: summary.reviewCells })}</Tag>
          )}
          {summary.gapCells > 0 && (
            <Tag color="red">{t('待补齐 {count}', { count: summary.gapCells })}</Tag>
          )}
          {summary.gapCells === 0 && summary.targetCells > 0 && (
            <Tag color="green">{t('场景目标已全部覆盖')}</Tag>
          )}
        </Space>
        <Space wrap size={6}>
          {canEdit && draftCaseIds.length > 0 && (
            <Button size="small" loading={bulkApproving} onClick={onBulkApprove}>
              {t('批量确认草稿（{count}）', { count: draftCaseIds.length })}
            </Button>
          )}
          {canEdit && summary.gapCells > 0 && (
            <Button
              size="small"
              type="primary"
              loading={creatingTask}
              disabled={!hasModel || hasActiveTask}
              onClick={() => onFillGaps()}
            >
              {t('AI 补齐缺失场景（{count}）', { count: summary.gapCells })}
            </Button>
          )}
        </Space>
      </div>
      <Table
        rowKey={(record) => `${record.method} ${record.path}`}
        size="small"
        dataSource={endpoints}
        columns={columns}
        pagination={{ pageSize: 10, size: 'small' }}
        scroll={{ x: 360 + scenarios.length * 96 }}
      />

      <Modal
        title={t('补齐缺失场景')}
        open={Boolean(selectedGap)}
        onCancel={() => setSelectedGap(null)}
        footer={
          selectedGap ? (
            <Space>
              <Button onClick={() => setSelectedGap(null)}>{t('取消')}</Button>
              <Button
                disabled={!hasModel || hasActiveTask}
                onClick={() => {
                  onFillGaps([selectedGap.cellKey]);
                  setSelectedGap(null);
                  message.info(t('已提交该场景的 AI 补齐任务'));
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
            <div style={{ marginTop: 6, color: 'var(--tm-text-secondary)' }}>
              {t(
                '可以让 AI 仅补齐该场景，或人工新增：人工表单会自动预填接口、场景、请求与期望状态码。',
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
