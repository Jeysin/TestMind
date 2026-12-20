import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ProjectRole, UserSummary } from '@testmind/shared';
import type { RequestWithContext } from './request';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const REQUIRED_ROLE_KEY = 'requiredRole';
export const RequireRole = (role: ProjectRole) => SetMetadata(REQUIRED_ROLE_KEY, role);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): UserSummary => {
    const request = ctx.switchToHttp().getRequest<RequestWithContext>();
    if (!request.auth?.user) {
      throw new Error('Missing authentication context');
    }
    return request.auth.user;
  },
);
