import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES } from '@testmind/shared';
import { isApiTokenScopeAllowed, requiredScopeForRequest } from '../../common/api-token-scope';
import { IS_PUBLIC_KEY } from '../../common/auth.decorators';
import { AppError } from '../../common/errors';
import type { RequestWithContext } from '../../common/request';
import { AuthService } from './auth.service';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithContext>();
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new AppError(ERROR_CODES.AUTH_REQUIRED, 'Authentication required', 401);
    }
    const rawToken = header.slice('Bearer '.length).trim();

    if (rawToken.startsWith('tm_')) {
      const result = await this.auth.validateApiToken(rawToken);
      const requestPath = request.originalUrl ?? request.url ?? '/';
      if (!isApiTokenScopeAllowed(result.scopes, request.method, requestPath)) {
        const required = requiredScopeForRequest(request.method, requestPath) ?? 'unknown';
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          `API token lacks required scope: ${required}`,
          403,
        );
      }
      request.auth = {
        user: result.user,
        authType: 'api_token',
        scopes: result.scopes,
      };
      return true;
    }

    const user = await this.auth.validateAccessToken(rawToken);
    request.auth = { user, authType: 'jwt' };
    return true;
  }
}
