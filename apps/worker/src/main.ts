import { APP_NAME, QUEUE_NAMES } from '@testmind/shared';

const queues = Object.values(QUEUE_NAMES);
console.log(
  `[testmind] ${APP_NAME} standalone worker skeleton ready; queues: ${queues.join(', ')}. ` +
    'Queue workers are embedded in apps/server by default (see RUNNER_WORKER_* / PERF_WORKER_* / UI_*_WORKER_* env vars).',
);

process.on('SIGTERM', () => {
  console.log('[testmind] worker stopping');
  process.exit(0);
});
