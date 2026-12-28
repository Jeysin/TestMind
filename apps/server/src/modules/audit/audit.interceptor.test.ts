import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AuditInterceptor } from './audit.interceptor';

function makeContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('AuditInterceptor', () => {
  it('records mutating requests with sanitized bodies', async () => {
    const record = vi.fn(async () => undefined);
    const interceptor = new AuditInterceptor({ record } as never);
    const request = {
      method: 'POST',
      originalUrl: '/api/projects/111/members?x=1',
      params: { projectId: '111' },
      body: { email: 'a@example.com', password: 'secret', apiKey: 'sk-123' },
      auth: { user: { id: 'u1', email: 'admin@example.com' } },
      requestId: 'req-1',
      ip: '127.0.0.1',
    };
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(interceptor.intercept(makeContext(request), next));
    expect(record).toHaveBeenCalledTimes(1);
    const entry = (record.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(entry.action).toBe('POST /api/projects/111/members');
    expect(entry.projectId).toBe('111');
    expect(entry.requestId).toBe('req-1');
    expect((entry.detail as { body: Record<string, string> }).body.password).toBe('[REDACTED]');
    expect((entry.detail as { body: Record<string, string> }).body.apiKey).toBe('[REDACTED]');
  });

  it('skips GET requests', async () => {
    const record = vi.fn(async () => undefined);
    const interceptor = new AuditInterceptor({ record } as never);
    const next: CallHandler = { handle: () => of([]) };
    await lastValueFrom(
      interceptor.intercept(makeContext({ method: 'GET', originalUrl: '/api/projects' }), next),
    );
    expect(record).not.toHaveBeenCalled();
  });

  it('records project deletion as an instance-level audit entry', async () => {
    const record = vi.fn(async () => undefined);
    const interceptor = new AuditInterceptor({ record } as never);
    const request = {
      method: 'DELETE',
      originalUrl: '/api/projects/111',
      params: { projectId: '111' },
      auth: { user: { id: 'u1', email: 'admin@example.com' } },
      requestId: 'req-2',
      ip: '127.0.0.1',
    };
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(interceptor.intercept(makeContext(request), next));
    expect(record).toHaveBeenCalledTimes(1);
    const entry = (record.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(entry.action).toBe('DELETE /api/projects/111');
    expect(entry.projectId).toBeNull();
    expect((entry.detail as { deletedProjectId: string }).deletedProjectId).toBe('111');
  });
});
