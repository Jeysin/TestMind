export const DEFECT_STATUSES = [
  'new',
  'in_progress',
  'fixed',
  'verified',
  'closed',
  'rejected',
  'reopened',
] as const;
export type DefectStatus = (typeof DEFECT_STATUSES)[number];

export const DEFECT_SEVERITIES = ['blocker', 'critical', 'major', 'minor', 'trivial'] as const;
export type DefectSeverity = (typeof DEFECT_SEVERITIES)[number];

export const DEFECT_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type DefectPriority = (typeof DEFECT_PRIORITIES)[number];

export const DEFECT_STATUS_LABELS: Record<DefectStatus, string> = {
  new: '新建',
  in_progress: '处理中',
  fixed: '已修复',
  verified: '已验证',
  closed: '已关闭',
  rejected: '已拒绝',
  reopened: '已重新打开',
};

export const DEFECT_TRANSITIONS: Record<DefectStatus, DefectStatus[]> = {
  new: ['in_progress', 'rejected'],
  in_progress: ['fixed', 'rejected'],
  fixed: ['verified', 'reopened', 'in_progress'],
  verified: ['closed', 'reopened'],
  closed: ['reopened'],
  rejected: ['reopened', 'new'],
  reopened: ['in_progress', 'fixed', 'rejected'],
};

export function isDefectStatus(value: string): value is DefectStatus {
  return (DEFECT_STATUSES as readonly string[]).includes(value);
}

export function isDefectSeverity(value: string): value is DefectSeverity {
  return (DEFECT_SEVERITIES as readonly string[]).includes(value);
}

export function isDefectPriority(value: string): value is DefectPriority {
  return (DEFECT_PRIORITIES as readonly string[]).includes(value);
}

export function allowedTransitions(from: string): DefectStatus[] {
  return isDefectStatus(from) ? [...DEFECT_TRANSITIONS[from]] : [];
}

export function canTransition(from: string, to: string): boolean {
  if (!isDefectStatus(from) || !isDefectStatus(to)) return false;
  return DEFECT_TRANSITIONS[from].includes(to);
}

export function isDefectOpen(status: string): boolean {
  return status !== 'closed' && status !== 'rejected';
}

export type RegressionOutcome = 'passed' | 'failed' | 'cancelled' | 'unknown';

export function evaluateRegressionOutcome(
  runStatus: string,
  results: Array<{ status: string }>,
): RegressionOutcome {
  if (runStatus === 'queued' || runStatus === 'running') return 'unknown';
  if (runStatus === 'cancelled') return 'cancelled';
  if (results.some((item) => item.status === 'failed' || item.status === 'error')) return 'failed';
  if (runStatus === 'failed') return 'failed';
  if (
    runStatus === 'succeeded' &&
    results.length > 0 &&
    results.every((item) => item.status === 'passed')
  ) {
    return 'passed';
  }
  return 'unknown';
}

export function computeRegressionHint(defect: {
  status: string;
  lastRegressionStatus: string | null;
}): string | null {
  if (defect.lastRegressionStatus === 'failed') {
    if (defect.status === 'reopened') {
      return '关联用例回归失败，缺陷可能复发，已重新打开';
    }
    return '最近一次回归验证失败，请检查缺陷是否仍然存在';
  }
  if (defect.lastRegressionStatus === 'passed') {
    if (defect.status === 'verified') return '关联用例回归通过，缺陷已验证，可关闭';
    if (defect.status === 'closed') return '关联用例回归通过，缺陷已关闭';
    return '最近一次回归验证通过';
  }
  return null;
}
