import { QUEUE_NAMES } from '@testmind/shared';
import { describe, expect, it } from 'vitest';

describe('worker queues', () => {
  it('declares all first-phase queues', () => {
    expect(Object.values(QUEUE_NAMES)).toEqual([
      'ai',
      'api',
      'perf',
      'ui-web',
      'ui-desktop',
      'system',
    ]);
  });
});
