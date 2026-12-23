import { Injectable } from '@nestjs/common';
import {
  ERROR_CODES,
  normalizeLocale,
  type SupportedLocale,
  type UserSummary,
  uuidv7,
} from '@testmind/shared';
import { and, count, desc, eq, gt, isNull } from 'drizzle-orm';
import jwt from 'jsonwebtoken';
import { AppError, conflict, notFound } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { apiTokens, refreshTokens, users } from '../../db/schema';
import { logger } from '../../logger';
import { TokenService } from './token.service';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  user: UserSummary;
}

type UserRow = typeof users.$inferSelect;

function toUserSummary(row: UserRow): UserSummary {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === 'admin' ? 'admin' : 'user',
    locale: normalizeLocale(row.locale),
  };
}

@Injectable()
export class AuthService {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DbService,
    private readonly tokens: TokenService,
  ) {}

  async isSetupRequired(): Promise<boolean> {
    const [row] = await this.db.db.select({ value: count() }).from(users);
    return Number(row?.value ?? 0) === 0;
  }

  async setup(input: { email: string; password: string; name: string }): Promise<AuthTokens> {
    if (!(await this.isSetupRequired())) {
      throw new AppError(
        ERROR_CODES.SETUP_ALREADY_COMPLETED,
        'Initial admin has already been set up',
        409,
      );
    }
    const passwordHash = await this.tokens.hashPassword(input.password);
    const [created] = await this.db.db
      .insert(users)
      .values({
        id: uuidv7(),
        email: input.email.toLowerCase(),
        passwordHash,
        name: input.name,
        role: 'admin',
      })
      .returning();
    const user = toUserSummary(created);
    const tokens = await this.issueTokens(user);
    logger.info({ userId: user.id }, 'initial admin created');
    return tokens;
  }

  async login(email: string, password: string): Promise<AuthTokens> {
    const [row] = await this.db.db
      .select()
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);
    if (!row || !(await this.tokens.verifyPassword(row.passwordHash, password))) {
      throw new AppError(ERROR_CODES.AUTH_INVALID_CREDENTIALS, 'Invalid email or password', 401);
    }
    return this.issueTokens(toUserSummary(row));
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const payload = this.tokens.verifyRefreshToken(refreshToken);
    const tokenHash = this.tokens.hashToken(refreshToken);
    const [stored] = await this.db.db
      .select()
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.tokenHash, tokenHash),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!stored) {
      throw new AppError(
        ERROR_CODES.AUTH_TOKEN_INVALID,
        'Refresh token is invalid or revoked',
        401,
      );
    }
    const [userRow] = await this.db.db
      .select()
      .from(users)
      .where(eq(users.id, payload.sub))
      .limit(1);
    if (!userRow) {
      throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID, 'User no longer exists', 401);
    }
    await this.db.db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(eq(refreshTokens.id, stored.id));
    return this.issueTokens(toUserSummary(userRow));
  }

  async logout(refreshToken: string): Promise<void> {
    try {
      const hash = this.tokens.hashToken(refreshToken);
      await this.db.db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.tokenHash, hash), isNull(refreshTokens.revokedAt)));
    } catch (error) {
      logger.warn({ err: error }, 'logout failed');
    }
  }

  async getMe(userId: string): Promise<UserSummary> {
    const [row] = await this.db.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!row) {
      throw notFound('User not found');
    }
    return toUserSummary(row);
  }

  async updateLocale(userId: string, locale: SupportedLocale | null): Promise<UserSummary> {
    const [row] = await this.db.db
      .update(users)
      .set({ locale, updatedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    if (!row) {
      throw notFound('User not found');
    }
    return toUserSummary(row);
  }

  async validateAccessToken(token: string): Promise<UserSummary> {
    const payload = this.tokens.verifyAccessToken(token);
    return this.getMe(payload.sub);
  }

  async validateApiToken(rawToken: string): Promise<{ user: UserSummary; scopes: string[] }> {
    const tokenHash = this.tokens.hashToken(rawToken);
    const [tokenRow] = await this.db.db
      .select()
      .from(apiTokens)
      .where(and(eq(apiTokens.tokenHash, tokenHash), isNull(apiTokens.revokedAt)))
      .limit(1);
    if (!tokenRow) {
      throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID, 'Invalid API token', 401);
    }
    if (tokenRow.expiresAt && tokenRow.expiresAt.getTime() <= Date.now()) {
      throw new AppError(ERROR_CODES.AUTH_TOKEN_EXPIRED, 'API token expired', 401);
    }
    const [userRow] = await this.db.db
      .select()
      .from(users)
      .where(eq(users.id, tokenRow.userId))
      .limit(1);
    if (!userRow) {
      throw new AppError(ERROR_CODES.AUTH_TOKEN_INVALID, 'User no longer exists', 401);
    }
    await this.db.db
      .update(apiTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiTokens.id, tokenRow.id));
    return { user: toUserSummary(userRow), scopes: tokenRow.scopes };
  }

  async createApiToken(
    userId: string,
    input: { name: string; scopes?: string[]; expiresInDays?: number },
  ) {
    const generated = this.tokens.generateApiToken();
    const expiresAt = input.expiresInDays
      ? new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000)
      : null;
    const [created] = await this.db.db
      .insert(apiTokens)
      .values({
        id: uuidv7(),
        userId,
        name: input.name,
        tokenHash: generated.hash,
        tokenPrefix: generated.prefix,
        scopes: input.scopes ?? [],
        expiresAt,
      })
      .returning();
    return {
      token: generated.raw,
      apiToken: {
        id: created.id,
        name: created.name,
        tokenPrefix: created.tokenPrefix,
        scopes: created.scopes,
        expiresAt: created.expiresAt,
        createdAt: created.createdAt,
      },
    };
  }

  async listApiTokens(userId: string) {
    const rows = await this.db.db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        tokenPrefix: apiTokens.tokenPrefix,
        scopes: apiTokens.scopes,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
        lastUsedAt: apiTokens.lastUsedAt,
        createdAt: apiTokens.createdAt,
      })
      .from(apiTokens)
      .where(eq(apiTokens.userId, userId))
      .orderBy(desc(apiTokens.createdAt));
    return rows;
  }

  async revokeApiToken(userId: string, tokenId: string): Promise<void> {
    const [row] = await this.db.db
      .select()
      .from(apiTokens)
      .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)))
      .limit(1);
    if (!row) {
      throw notFound('API token not found');
    }
    if (row.revokedAt) {
      return;
    }
    await this.db.db
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(eq(apiTokens.id, tokenId));
  }

  private async issueTokens(user: UserSummary): Promise<AuthTokens> {
    const accessToken = this.tokens.signAccessToken(user);
    const refreshToken = this.tokens.signRefreshToken(user);
    const decoded = jwt.decode(refreshToken) as { exp?: number } | null;
    const expiresAt = decoded?.exp
      ? new Date(decoded.exp * 1000)
      : new Date(Date.now() + this.config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
    await this.db.db.insert(refreshTokens).values({
      id: uuidv7(),
      userId: user.id,
      tokenHash: this.tokens.hashToken(refreshToken),
      expiresAt,
    });
    return { accessToken, refreshToken, user };
  }
}

export function assertEmailNotTaken(existing: UserRow | undefined): void {
  if (existing) {
    throw conflict('Email already registered');
  }
}
