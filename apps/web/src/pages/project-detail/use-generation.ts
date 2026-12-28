import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { message } from 'antd';
import { useEffect, useRef } from 'react';
import { useI18n } from '@/i18n';
import { type GenerationTask, generationApi } from '@/services/api';

export type GenerationTaskType = GenerationTask['type'];

export function useGenerationTasks(projectId: string, onCompleted?: () => void) {
  const queryClient = useQueryClient();
  const onCompletedRef = useRef(onCompleted);
  onCompletedRef.current = onCompleted;

  const tasksQuery = useQuery({
    queryKey: ['project', projectId, 'generation-tasks'],
    queryFn: () => generationApi.listTasks(projectId),
    refetchInterval: (query) => {
      const items = (query.state.data as { items?: GenerationTask[] } | undefined)?.items ?? [];
      return items.some((item) => ['pending', 'running'].includes(item.status)) ? 1000 : false;
    },
  });

  const tasks = tasksQuery.data?.items ?? [];
  const hasActiveTask = tasks.some((item) => ['pending', 'running'].includes(item.status));
  const previousActive = useRef(false);
  useEffect(() => {
    if (previousActive.current && !hasActiveTask) {
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
      onCompletedRef.current?.();
    }
    previousActive.current = hasActiveTask;
  }, [hasActiveTask, projectId, queryClient]);

  return {
    tasks,
    hasActiveTask,
    isLoading: tasksQuery.isLoading,
    refetch: () => tasksQuery.refetch(),
  };
}

export function useCreateGenerationTask(projectId: string) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      type: GenerationTaskType;
      planId?: string;
      modelId?: string;
      environmentId?: string;
      caseIds?: string[];
      fixtureIds?: string[];
      requirement?: Record<string, unknown>;
      prompt?: string;
      locale?: 'zh-CN' | 'en-US';
      mode?: 'full' | 'fill_gaps';
      cellKeys?: string[];
      endpointRefs?: string[];
    }) => generationApi.createTask(projectId, body),
    onSuccess: () => {
      message.success(t('生成任务已创建，进度将在当前页面实时展示'));
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'generation-tasks'] });
      queryClient.invalidateQueries({ queryKey: ['project', projectId, 'overview'] });
    },
    onError: (error: Error) => message.error(error.message),
  });
}
