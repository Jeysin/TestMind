import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { mergeMap, type Observable } from 'rxjs';
import type { RequestWithContext } from '../../common/request';
import { AuditService } from './audit.service';

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'apiKey',
  'value',
  'secret',
]);

function sanitize(value: unknown): unknown {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(sanitize);
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = SENSITIVE_KEYS.has(key) ? '[REDACTED]' : sanitize(item);
  }
  return result;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<RequestWithContext>();
    const method = request.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next.handle();
    }

    const path = (request.originalUrl ?? request.url ?? '').split('?')[0];
    const projectId =
      (request.params?.projectId as string | undefined) ??
      ((request.body as Record<string, unknown> | undefined)?.projectId as string | undefined);
    const resourceId = (request.params?.id as string | undefined) ?? null;

    return next.handle().pipe(
      mergeMap(async (data) => {
        await this.audit.record({
          projectId: projectId ?? null,
          actorId: request.auth?.user.id ?? null,
          actorEmail: request.auth?.user.email ?? null,
          action: `${method} ${path}`,
          resourceType: path.split('/').filter(Boolean).slice(-2, -1)[0] ?? null,
          resourceId,
          detail: { body: sanitize(request.body), params: request.params },
          requestId: request.requestId ?? null,
          ip: request.ip ?? null,
        });
        return data;
      }),
    );
  }
}
