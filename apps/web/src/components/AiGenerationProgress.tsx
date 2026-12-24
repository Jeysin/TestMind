import {
  CheckCircleFilled,
  CloseCircleFilled,
  CloseOutlined,
  LoadingOutlined,
  ReloadOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { history } from '@umijs/max';
import { Button, message, Popconfirm, Progress, Space, Tag, Tooltip } from 'antd';
import type { CSSProperties } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/i18n';
import { type GenerationTask, generationApi } from '@/services/api';
import {
  displayGenerationError,
  filterRelevantGenerationTasks,
  formatGenerationDuration,
  GENERATION_STATUS_META,
  type GenerationTaskType,
  generationStepState,
  generationTaskTitle,
  isActiveGenerationTask,
  pickDisplayedGenerationTask,
  resolveGenerationStage,
  taskResultSummary,
} from './ai-generation-utils';

const DISMISSED_STORAGE_KEY = 'tm-dismissed-generation-tasks';
const AUTO_HIDE_MS = 10_000;

function readDismissed(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.sessionStorage.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeDismissed(ids: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...ids].slice(-50)));
  } catch {
    // Ignore storage failures (private mode / quota) — only affects dismiss persistence.
  }
}

export function AiGenerationProgress({
  projectId,
  tasks,
  type,
  planId,
  title,
  style,
}: {
  projectId: string;
  tasks: GenerationTask[];
  type: GenerationTaskType;
  planId?: string;
  title?: string;
  style?: CSSProperties;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState<Set<string>>(readDismissed);
  const [now, setNow] = useState(() => Date.now());

  const relevant = useMemo(
    () => filterRelevantGenerationTasks(tasks, type, planId),
    [tasks, type, planId],
  );
  const task = pickDisplayedGenerationTask(relevant);
  const active = task ? isActiveGenerationTask(task) : false;
  const isDismissed = task ? dismissed.has(task.id) : false;

  const markDismissed = (taskId: string) => {
    setDismissed((previous) => {
      const next = new Set(previous);
      next.add(taskId);
      writeDismissed(next);
      return next;
    });
  };

  useEffect(() => {
    if (!task || isDismissed) return;
    if (task.status !== 'succeeded' && task.status !== 'cancelled') return;
    const finishedAt = new Date(task.finishedAt ?? task.updatedAt).getTime();
    const finishedMs = Number.isFinite(finishedAt) ? finishedAt : Date.now();
    const remaining = Math.max(0, AUTO_HIDE_MS - (Date.now() - finishedMs));
    const taskId = task.id;
    const timer = window.setTimeout(() => {
      setDismissed((previous) => {
        if (previous.has(taskId)) return previous;
        const next = new Set(previous);
        next.add(taskId);
        writeDismissed(next);
        return next;
      });
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [task, isDismissed]);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const invalidateTasks = () => {
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
    queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
  };

  const cancelMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.cancelTask(projectId, taskId),
    onSuccess: () => {
      message.info(t('已取消任务'));
      invalidateTasks();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const retryMutation = useMutation({
    mutationFn: (taskId: string) => generationApi.retryTask(projectId, taskId),
    onSuccess: () => {
      message.success(t('已重新提交任务'));
      invalidateTasks();
    },
    onError: (error: Error) => message.error(error.message),
  });

  if (!task || isDismissed) return null;

  const statusMeta = GENERATION_STATUS_META[task.status];
  const stageInfo = resolveGenerationStage(task, t);
  const startedAt = task.startedAt ?? task.createdAt;
  const startedMs = new Date(startedAt).getTime();
  const endMs = active ? now : new Date(task.finishedAt ?? task.updatedAt).getTime();
  const elapsedSeconds =
    Number.isFinite(startedMs) && Number.isFinite(endMs)
      ? Math.max(0, Math.floor((endMs - startedMs) / 1000))
      : 0;
  const durationText = formatGenerationDuration(elapsedSeconds, t);
  const accentColor =
    task.status === 'failed'
      ? 'var(--tm-danger)'
      : task.status === 'succeeded'
        ? 'var(--tm-success)'
        : 'var(--tm-brand)';

  const progressStatus =
    task.status === 'failed'
      ? 'exception'
      : task.status === 'succeeded'
        ? 'success'
        : task.status === 'running'
          ? 'active'
          : 'normal';

  return (
    <div
      style={{
        marginBottom: 16,
        padding: '12px 14px',
        borderRadius: 12,
        border: '1px solid var(--tm-border)',
        borderLeft: `3px solid ${accentColor}`,
        background: 'var(--tm-surface-solid)',
        ...style,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <Space size={8} wrap>
          {active ? (
            <LoadingOutlined spin style={{ color: 'var(--tm-brand)', fontSize: 16 }} />
          ) : task.status === 'succeeded' ? (
            <CheckCircleFilled style={{ color: 'var(--tm-success)', fontSize: 16 }} />
          ) : task.status === 'failed' ? (
            <CloseCircleFilled style={{ color: 'var(--tm-danger)', fontSize: 16 }} />
          ) : (
            <CloseCircleFilled style={{ color: 'var(--tm-text-tertiary)', fontSize: 16 }} />
          )}
          <span style={{ fontWeight: 600 }}>{title ?? generationTaskTitle(task, t)}</span>
          <Tag color={statusMeta.color} style={{ marginInlineEnd: 0 }}>
            {t(statusMeta.label)}
          </Tag>
          <span style={{ fontSize: 12, color: 'var(--tm-text-secondary)' }}>{stageInfo.label}</span>
        </Space>
        <Space size={4} wrap>
          <span
            style={{
              fontSize: 12,
              color: 'var(--tm-text-tertiary)',
              fontVariantNumeric: 'tabular-nums',
              marginRight: 4,
            }}
          >
            {active
              ? t('已用时 {duration}', { duration: durationText })
              : t('耗时 {duration}', { duration: durationText })}
          </span>
          {active && (
            <Popconfirm
              title={t('确定取消当前生成任务？')}
              okText={t('取消任务')}
              cancelText={t('继续等待')}
              onConfirm={() => cancelMutation.mutate(task.id)}
            >
              <Button
                size="small"
                type="text"
                danger
                loading={cancelMutation.isPending}
                icon={<CloseOutlined />}
              >
                {t('取消任务')}
              </Button>
            </Popconfirm>
          )}
          {(task.status === 'failed' || task.status === 'cancelled') && (
            <Button
              size="small"
              type="text"
              loading={retryMutation.isPending}
              icon={<ReloadOutlined />}
              onClick={() => retryMutation.mutate(task.id)}
            >
              {t('重试任务')}
            </Button>
          )}
          <Button
            size="small"
            type="text"
            icon={<UnorderedListOutlined />}
            onClick={() => history.push(`/tasks?projectId=${projectId}`)}
          >
            {t('查看任务')}
          </Button>
          <Tooltip title={active ? t('隐藏进度（任务会继续在后台执行）') : t('关闭')}>
            <Button
              size="small"
              type="text"
              aria-label={t('关闭')}
              icon={<CloseOutlined />}
              onClick={() => markDismissed(task.id)}
            />
          </Tooltip>
        </Space>
      </div>

      <Progress
        percent={task.progress}
        size="small"
        status={progressStatus}
        style={{ margin: '8px 0 4px' }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }}>
        {stageInfo.steps.map((step, index) => {
          const state = generationStepState(task, index, stageInfo.stepIndex);
          const color =
            state === 'done'
              ? 'var(--tm-success)'
              : state === 'error'
                ? 'var(--tm-danger)'
                : state === 'cancelled'
                  ? 'var(--tm-text-tertiary)'
                  : state === 'active'
                    ? 'var(--tm-brand)'
                    : 'var(--tm-text-tertiary)';
          return (
            <span
              key={step}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 12,
                color: state === 'active' || state === 'error' ? color : 'var(--tm-text-secondary)',
                fontWeight: state === 'active' ? 600 : 400,
                opacity: state === 'pending' ? 0.65 : 1,
              }}
            >
              {state === 'done' ? (
                <CheckCircleFilled style={{ fontSize: 12, color }} />
              ) : state === 'active' ? (
                <LoadingOutlined spin style={{ fontSize: 12, color }} />
              ) : state === 'error' ? (
                <CloseCircleFilled style={{ fontSize: 12, color }} />
              ) : (
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'currentColor',
                    display: 'inline-block',
                  }}
                />
              )}
              {step}
            </span>
          );
        })}
      </div>

      <div
        style={{
          marginTop: 8,
          fontSize: 12,
          lineHeight: 1.6,
          color: task.status === 'failed' ? 'var(--tm-danger)' : 'var(--tm-text-secondary)',
          whiteSpace: task.status === 'failed' ? 'pre-wrap' : 'normal',
          wordBreak: 'break-word',
        }}
      >
        {task.status === 'failed'
          ? displayGenerationError(task.error, t)
          : task.status === 'succeeded'
            ? taskResultSummary(task, t)
            : task.status === 'cancelled'
              ? t('任务已取消，可点击「重试任务」重新执行。')
              : t('生成在后台进行中，可继续处理当前页面其他操作，完成后数据会自动刷新。')}
      </div>
    </div>
  );
}
