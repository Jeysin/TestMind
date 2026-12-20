import { describe, expect, it } from 'vitest';
import {
  isApiTokenScopeAllowed,
  normalizeScopePath,
  requiredScopeForRequest,
} from './api-token-scope';

describe('API token scopes', () => {
  it('normalizes API paths', () => {
    expect(normalizeScopePath('/api/projects/123/runs?x=1')).toBe('/projects/123/runs');
    expect(normalizeScopePath('/projects')).toBe('/projects');
    expect(normalizeScopePath('/api')).toBe('/');
  });

  it('derives required scope from resource and HTTP method', () => {
    expect(requiredScopeForRequest('GET', '/api/projects')).toBe('projects:read');
    expect(requiredScopeForRequest('POST', '/api/projects/abc/runs')).toBe('projects:write');
    expect(requiredScopeForRequest('GET', '/api/users')).toBe('users:read');
    expect(requiredScopeForRequest('GET', '/api/auth/me')).toBeNull();
  });

  it('treats empty scopes as full access (backward compatible default tokens)', () => {
    expect(isApiTokenScopeAllowed([], 'POST', '/api/projects')).toBe(true);
    expect(isApiTokenScopeAllowed(undefined, 'DELETE', '/api/users/1')).toBe(true);
  });

  it('enforces resource:action scopes', () => {
    const scopes = ['projects:read'];
    expect(isApiTokenScopeAllowed(scopes, 'GET', '/api/projects')).toBe(true);
    expect(isApiTokenScopeAllowed(scopes, 'GET', '/api/projects/p1/test-cases')).toBe(true);
    expect(isApiTokenScopeAllowed(scopes, 'POST', '/api/projects')).toBe(false);
    expect(isApiTokenScopeAllowed(scopes, 'POST', '/api/projects/p1/runs')).toBe(false);
    expect(isApiTokenScopeAllowed(scopes, 'GET', '/api/users')).toBe(false);
  });

  it('supports wildcard scopes and always allows /auth/me', () => {
    expect(isApiTokenScopeAllowed(['projects:*'], 'DELETE', '/api/projects/p1')).toBe(true);
    expect(isApiTokenScopeAllowed(['*'], 'POST', '/api/users')).toBe(true);
    expect(isApiTokenScopeAllowed(['projects:read'], 'GET', '/api/auth/me')).toBe(true);
    expect(isApiTokenScopeAllowed(['projects:read'], 'POST', '/api/auth/api-tokens')).toBe(false);
  });
});
