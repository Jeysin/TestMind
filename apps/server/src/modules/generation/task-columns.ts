import { generationTasks } from '../../db/schema';

/** Columns safe to return from task APIs: excludes the potentially large checkpoint payload. */
export const generationTaskPublicColumns = {
  id: generationTasks.id,
  projectId: generationTasks.projectId,
  type: generationTasks.type,
  status: generationTasks.status,
  progress: generationTasks.progress,
  stage: generationTasks.stage,
  input: generationTasks.input,
  result: generationTasks.result,
  attempts: generationTasks.attempts,
  error: generationTasks.error,
  provider: generationTasks.provider,
  model: generationTasks.model,
  promptVersion: generationTasks.promptVersion,
  createdBy: generationTasks.createdBy,
  createdAt: generationTasks.createdAt,
  updatedAt: generationTasks.updatedAt,
  startedAt: generationTasks.startedAt,
  finishedAt: generationTasks.finishedAt,
};
