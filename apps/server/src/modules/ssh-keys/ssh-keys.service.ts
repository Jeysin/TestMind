import { Injectable } from '@nestjs/common';
import type { UserSummary } from '@testmind/shared';
import { eq } from 'drizzle-orm';
import { notFound, validationError } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { userSshKeys, users } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';
import { deriveSshPublicKey, generateSshKeyPair } from './ssh-keygen';

type SshKeyRow = typeof userSshKeys.$inferSelect;

@Injectable()
export class SshKeysService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(private readonly db: DbService) {}

  private toDto(row: SshKeyRow) {
    return {
      publicKey: row.publicKey,
      fingerprint: row.fingerprint,
      algorithm: row.publicKey.trim().split(/\s+/)[0] ?? 'ssh-ed25519',
      comment: row.comment,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async upsertKey(
    userId: string,
    email: string,
    material: { publicKey: string; privateKey: string; fingerprint: string; comment: string },
  ) {
    const now = new Date();
    const [row] = await this.db.db
      .insert(userSshKeys)
      .values({
        userId,
        publicKey: material.publicKey,
        privateKeyEncrypted: this.cipher.encrypt(material.privateKey),
        fingerprint: material.fingerprint,
        comment: material.comment,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userSshKeys.userId,
        set: {
          publicKey: material.publicKey,
          privateKeyEncrypted: this.cipher.encrypt(material.privateKey),
          fingerprint: material.fingerprint,
          comment: material.comment,
          updatedAt: now,
        },
      })
      .returning();
    return this.toDto(row);
  }

  private async createGeneratedKey(userId: string, email: string) {
    const comment = `${email || userId}@testmind`;
    const pair = generateSshKeyPair(comment);
    return this.upsertKey(userId, email, pair);
  }

  async getOrCreate(userId: string, email: string) {
    const [existing] = await this.db.db
      .select()
      .from(userSshKeys)
      .where(eq(userSshKeys.userId, userId))
      .limit(1);
    if (existing) return this.toDto(existing);
    return this.createGeneratedKey(userId, email);
  }

  async regenerate(user: UserSummary) {
    return this.createGeneratedKey(user.id, user.email);
  }

  async updatePrivateKey(
    user: UserSummary,
    input: {
      privateKey: string;
      comment?: string;
    },
  ) {
    const privateKey = input.privateKey.trim();
    if (!privateKey) {
      throw validationError(undefined, '请输入 SSH 私钥内容');
    }
    const comment = (input.comment ?? '').trim() || `${user.email}@testmind`;
    const derived = deriveSshPublicKey(privateKey, comment);
    return this.upsertKey(user.id, user.email, {
      publicKey: derived.publicKey,
      privateKey,
      fingerprint: derived.fingerprint,
      comment: derived.comment,
    });
  }

  async getPrivateKeyForUser(userId: string): Promise<{
    privateKey: string;
    publicKey: string;
    fingerprint: string;
  }> {
    const [user] = await this.db.db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) {
      throw notFound('User not found');
    }
    let [row] = await this.db.db
      .select()
      .from(userSshKeys)
      .where(eq(userSshKeys.userId, userId))
      .limit(1);
    if (!row) {
      await this.createGeneratedKey(user.id, user.email);
      [row] = await this.db.db
        .select()
        .from(userSshKeys)
        .where(eq(userSshKeys.userId, userId))
        .limit(1);
    }
    if (!row) {
      throw validationError(undefined, '无法为该用户生成 SSH 密钥');
    }
    return {
      privateKey: this.cipher.decrypt(row.privateKeyEncrypted),
      publicKey: row.publicKey,
      fingerprint: row.fingerprint,
    };
  }
}
