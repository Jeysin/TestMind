import { describe, expect, it } from 'vitest';
import { TokenService } from './token.service';

describe('TokenService', () => {
  const service = new TokenService();
  const user = {
    id: 'user-1',
    email: 'admin@example.com',
    name: 'Admin',
    role: 'admin' as const,
  };

  it('hashes and verifies passwords with argon2', async () => {
    const hash = await service.hashPassword('password-123');
    expect(hash).not.toBe('password-123');
    expect(await service.verifyPassword(hash, 'password-123')).toBe(true);
    expect(await service.verifyPassword(hash, 'wrong-password')).toBe(false);
  });

  it('signs and verifies access and refresh tokens', () => {
    const access = service.signAccessToken(user);
    const refresh = service.signRefreshToken(user);
    expect(service.verifyAccessToken(access).sub).toBe(user.id);
    expect(service.verifyRefreshToken(refresh).sub).toBe(user.id);
    expect(() => service.verifyAccessToken(refresh)).toThrow();
    expect(() => service.verifyRefreshToken(access)).toThrow();
  });

  it('generates hashed API tokens with tm_ prefix', () => {
    const token = service.generateApiToken();
    expect(token.raw.startsWith('tm_')).toBe(true);
    expect(token.prefix).toBe(token.raw.slice(0, 10));
    expect(token.hash).toBe(service.hashToken(token.raw));
    expect(token.hash).not.toContain(token.raw);
  });
});
