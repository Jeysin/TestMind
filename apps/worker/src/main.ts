import { APP_NAME, QUEUE_NAMES } from '@testmind/shared';

const queues = Object.values(QUEUE_NAMES);
console.log(`[testmind] ${APP_NAME} worker skeleton ready; queues: ${queues.join(', ')}`);

process.on('SIGTERM', () => {
  console.log('[testmind] worker stopping');
  process.exit(0);
});
