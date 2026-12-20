import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { ERROR_CODES, type UserSummary } from '@testmind/shared';
import jwt from 'jsonwebtoken';
import { AppError } from '../../common/errors';
import { loadConfig } from '../../config';

export interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
  type: 'access' | 'refresh';
  jti?: string;
}

@Injectable()
export class TokenService {
  private readonly config = loadConfig();

  async hashPassword(password: string): Promise<string> {
    return hash(password);
  }

  async verifyPassword(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  signAccessToken(user: UserSummary): string {
    return jwt.sign(
      { sub: user.id, email: user.email, name: user.name, role: user.role, type: 'access' },
      this.config.jwtSecret,
      {
        expiresIn: this.config.accessTokenTtl as jwt.SignOptions['expiresIn'],
        jwtid: randomUUID(),
      },
    );
  }

  signRefreshToken(user: UserSummary): string {
    return jwt.sign(
      { sub: user.id, email: user.email, name: user.name, role: user.role, type: 'refresh' },
      this.config.jwtSecret,
      {
        expiresIn: `${this.config.refreshTokenTtlDays}d` as jwt.SignOptions['expiresIn'],
        jwtid: randomUUID(),
      },
    );
  }

  verifyAccessToken(token: string): TokenPayload {
    const payload = this.verifyToken(token, 'access');
    return payload;
  }

  verifyRefreshToken(token: string): TokenPayload {
    return this.verifyToken(token, 'refresh');
  }

  private verifyToken(token: string, expectedType: 'access' | 'refresh'): TokenPayload {
    try {
      const decoded = jwt.verify(token, this.config.jwtSecret) as TokenPayload;
      if (decoded.type !== expectedType) {
        throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID, 'Invalid token type', 401);
      }
      return decoded;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new AppError(ERROR_CODES.AUTH_TOKEN_EXPIRED, 'Token expired', 401);
      }
      throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID, 'Invalid token', 401);
    }
  }

  hashToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  generateApiToken(): { raw: string; hash: string; prefix: string } {
    const raw = `tm_${randomBytes(24).toString('base64url')}`;
    return { raw, hash: this.hashToken(raw), prefix: raw.slice(0, 10) };
  }
}
