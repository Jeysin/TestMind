import type { DefectPriority, DefectSeverity, DefectStatus } from '@/services/api';

export const DEFECT_STATUS_META: Record<DefectStatus, { label: string; color: string }> = {
  new: { label: '新建', color: 'blue' },
  in_progress: { label: '处理中', color: 'processing' },
  fixed: { label: '已修复', color: 'cyan' },
  verified: { label: '已验证', color: 'green' },
  closed: { label: '已关闭', color: 'default' },
  rejected: { label: '已拒绝', color: 'default' },
  reopened: { label: '已重新打开', color: 'red' },
};

export const DEFECT_SEVERITY_META: Record<DefectSeverity, { label: string; color: string }> = {
  blocker: { label: '阻断', color: 'magenta' },
  critical: { label: '严重', color: 'red' },
  major: { label: '主要', color: 'orange' },
  minor: { label: '次要', color: 'blue' },
  trivial: { label: '轻微', color: 'default' },
};

export const DEFECT_PRIORITY_META: Record<DefectPriority, { label: string; color: string }> = {
  urgent: { label: '紧急', color: 'red' },
  high: { label: '高', color: 'orange' },
  medium: { label: '中', color: 'blue' },
  low: { label: '低', color: 'default' },
};

export const DEFECT_TRANSITION_LABELS: Record<DefectStatus, string> = {
  new: '重新打开为新建',
  in_progress: '开始处理',
  fixed: '标记已修复',
  verified: '标记已验证',
  closed: '关闭缺陷',
  rejected: '拒绝',
  reopened: '重新打开',
};

export const DEFECT_ACTIVITY_LABELS: Record<string, string> = {
  created: '创建',
  status_changed: '状态变更',
  assigned: '指派',
  edited: '编辑',
  comment: '评论',
  linked: '关联',
  unlinked: '解除关联',
  regression_run: '触发回归',
  regression_passed: '回归通过',
  regression_failed: '回归失败',
  regression_cancelled: '回归取消',
  regression_evaluated: '回归评估',
  reopened: '重新打开',
};
