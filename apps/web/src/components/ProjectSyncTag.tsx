import { Tag, Tooltip } from 'antd';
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
  syncing: {
    label: '同步中',
    color: 'processing',
    description: '正在分析最新代码或接口变更，请稍候。',
  },
  synced: {
    label: '已同步最新代码',
    color: 'green',
    description: '接口模型与测试资产已基于最新代码完成同步。',
  },
  pending: {
    label: '有变更待同步',
    color: 'gold',
    description: '检测到代码/接口变更或待处理的更新建议，请在概览的「变更同步」中处理。',
  },
  failed: {
    label: '同步失败',
    color: 'red',
    description: '最近一次变更分析失败，请在概览的「变更同步」中重新分析或检查仓库配置。',
  },
};

function formatTime(value?: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

export function ProjectSyncTag({
  status,
  sync,
  showTooltip = true,
}: {
  status?: ProjectSyncStatus | string;
  sync?: ProjectSyncInfo | null;
  showTooltip?: boolean;
}) {
  const key = (status && status in PROJECT_SYNC_META ? status : 'unlinked') as ProjectSyncStatus;
  const meta = PROJECT_SYNC_META[key];
  const tag = <Tag color={meta.color}>{meta.label}</Tag>;
  if (!showTooltip) return tag;
  const detailLines = [meta.description];
  if (sync?.latestEventAt) {
    detailLines.push(
      `最近变更事件：${sync.latestEventTitle || '-'}（${formatTime(sync.latestEventAt)}）`,
    );
  }
  if (sync?.pendingProposals) {
    detailLines.push(`待处理更新建议：${sync.pendingProposals} 条`);
  }
  return (
    <Tooltip title={detailLines.join(' ')}>
      <span>{tag}</span>
    </Tooltip>
  );
}
