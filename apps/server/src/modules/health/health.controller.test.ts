import { describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const db = { ping: vi.fn(async () => undefined) };
  const queue = { healthCheck: vi.fn(async () => undefined) };
  const storage = { healthCheck: vi.fn(async () => undefined) };
  const controller = new HealthController(db as never, queue as never, storage as never);

  it('returns ok for healthz', () => {
    const result = controller.healthz();
    expect(result.status).toBe('ok');
    expect(result.service).toBe('testmind-server');
  });

  it('reports all readiness checks as ok', async () => {
    const response = { status: vi.fn() };
    const result = await controller.readyz(response as never);
    expect(result.status).toBe('ok');
    expect(result.checks.database.ok).toBe(true);
    expect(result.checks.objectStorage.ok).toBe(true);
    expect(result.checks.queue.ok).toBe(true);
    expect(result.supportedPostgresMajorVersions).toEqual([16, 17, 18, 19]);
    expect(response.status).not.toHaveBeenCalled();
  });

  it('sets 503 when a check fails', async () => {
    const failingQueue = { healthCheck: vi.fn(async () => Promise.reject(new Error('down'))) };
    const failingController = new HealthController(
      db as never,
      failingQueue as never,
      storage as never,
    );
    const response = { status: vi.fn() };
    const result = await failingController.readyz(response as never);
    expect(result.status).toBe('degraded');
    expect(result.checks.queue.ok).toBe(false);
    expect(response.status).toHaveBeenCalledWith(503);
  });
});
