import type { ProjectRole, UserSummary } from '@testmind/shared';
import type { Request } from 'express';

export interface AuthContext {
  user: UserSummary;
  authType: 'jwt' | 'api_token';
  scopes?: string[];
  projectRole?: ProjectRole;
}

export interface RequestWithContext extends Request {
  requestId?: string;
  auth?: AuthContext;
}

export function getRequestId(request: { requestId?: string }): string {
  return request.requestId ?? 'unknown';
}
