const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function normalizeScopePath(rawPath: string): string {
  const pathOnly = (rawPath.split('?')[0] || '/').replace(/\/+$/, '') || '/';
  const withoutPrefix = pathOnly.startsWith('/api/')
    ? pathOnly.slice('/api'.length)
    : pathOnly === '/api'
      ? '/'
      : pathOnly;
  return withoutPrefix.startsWith('/') ? withoutPrefix : `/${withoutPrefix}`;
}

/**
 * 根据请求路径与方法推导 API Token 所需的 scope（resource:read / resource:write）。
 * - 任意已认证 Token 均允许访问 /auth/me 以确认自身身份；
 * - 项目下的嵌套资源（运行、用例、缺陷等）统一归入 projects scope。
 */
export function requiredScopeForRequest(method: string, rawPath: string): string | null {
  const path = normalizeScopePath(rawPath);
  const upperMethod = method.toUpperCase();
  if (path === '/auth/me' && READ_METHODS.has(upperMethod)) {
    return null;
  }
  const segments = path.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  const resource = segments[0];
  const action = READ_METHODS.has(upperMethod) ? 'read' : 'write';
  return `${resource}:${action}`;
}

/**
 * 空 scopes 表示完整权限（向后兼容默认 Token）；支持 `*`、`resource:*` 与精确 `resource:action`。
 */
export function isApiTokenScopeAllowed(
  scopes: string[] | undefined,
  method: string,
  rawPath: string,
): boolean {
  if (!scopes || scopes.length === 0) return true;
  if (scopes.includes('*')) return true;
  const required = requiredScopeForRequest(method, rawPath);
  if (!required) return true;
  const [resource] = required.split(':');
  return scopes.includes(required) || scopes.includes(`${resource}:*`);
}
