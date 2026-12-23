import { Tag, Tooltip } from 'antd';
import { formatDateTime, useI18n } from '@/i18n';
import type { ProjectSyncInfo, ProjectSyncStatus } from '@/services/api';

export const PROJECT_SYNC_META: Record<
  ProjectSyncStatus,
  { label: string; color: string; description: string }
> = {
  unlinked: {
    label: '未接入仓库',
    color: 'default',
    description: '尚未关联 Git 仓库，当前仅基于接口文档或手工资产进行分析与测试。',
  },
  unscanned: {
    label: '待扫描仓库',
    color: 'blue',
    description: '已配置 Git 仓库但尚未成功扫描，请进入项目「接口列表」点击「扫描 Git 仓库」。',
  },
  syncing: {
    label: '同步中',
    color: 'processing',
    description: '正在分析最新代码或接口变更，请稍候。',
  },
  synced: {
    label: '已同步最新代码',
    color: 'green',
    description: '最近一次扫描 Git 仓库或变更分析已成功，接口模型基于当前代码。',
  },
  pending: {
    label: '有变更待同步',
    color: 'gold',
    description: '检测到代码/接口变更或待处理的更新建议，请在概览的「变更同步」中处理。',
  },
  failed: {
    label: '同步失败',
    color: 'red',
    description:
      '最近一次扫描 Git 仓库或变更分析失败，请检查仓库地址、分支、网络连通性与 SSH 公钥配置后重试。',
  },
};

export function ProjectSyncTag({
  status,
  sync,
  showTooltip = true,
}: {
  status?: ProjectSyncStatus | string;
  sync?: ProjectSyncInfo | null;
  showTooltip?: boolean;
}) {
  const { t } = useI18n();
  const key = (status && status in PROJECT_SYNC_META ? status : 'unlinked') as ProjectSyncStatus;
  const meta = PROJECT_SYNC_META[key];
  const tag = <Tag color={meta.color}>{t(meta.label)}</Tag>;
  if (!showTooltip) return tag;
  const detailLines = [t(meta.description)];
  if (sync?.latestEventAt) {
    detailLines.push(
      t('最近变更事件：{title}（{time}）', {
        title: sync.latestEventTitle || '-',
        time: formatDateTime(sync.latestEventAt),
      }),
    );
  }
  if (sync?.pendingProposals) {
    detailLines.push(t('待处理更新建议：{count} 条', { count: sync.pendingProposals }));
  }
  if (sync?.lastScanAt) {
    detailLines.push(t('最近扫描 Git 仓库：{time}', { time: formatDateTime(sync.lastScanAt) }));
  }
  if (key === 'failed' && sync?.lastScanError) {
    const errorText =
      sync.lastScanError.length > 240 ? `${sync.lastScanError.slice(0, 240)}…` : sync.lastScanError;
    detailLines.push(t('失败原因：{reason}', { reason: errorText }));
  }
  return (
    <Tooltip title={detailLines.join(' ')}>
      <span>{tag}</span>
    </Tooltip>
  );
}
