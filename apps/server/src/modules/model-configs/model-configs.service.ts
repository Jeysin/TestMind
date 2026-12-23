import { Injectable } from '@nestjs/common';
import { MODEL_PROVIDERS, type ModelProvider, uuidv7 } from '@testmind/shared';
import { asc, desc, eq } from 'drizzle-orm';
import { notFound } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { modelConfigs } from '../../db/schema';
import { maskSecret, SecretCipher } from '../../infra/crypto/secret-cipher';

export interface ModelConfigView {
  id: string;
  name: string;
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  isDefault: boolean;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ModelConfigsService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(private readonly db: DbService) {}

  private toView(row: typeof modelConfigs.$inferSelect): ModelConfigView {
    let apiKeyMasked = '****';
    try {
      apiKeyMasked = maskSecret(this.cipher.decrypt(row.apiKeyEncrypted));
    } catch {
      apiKeyMasked = '****';
    }
    return {
      id: row.id,
      name: row.name,
      provider: normalizeProvider(row.provider),
      baseUrl: row.baseUrl,
      model: row.model,
      apiKeyMasked,
      isDefault: row.isDefault,
      enabled: row.enabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async list() {
    const rows = await this.db.db
      .select()
      .from(modelConfigs)
      .orderBy(desc(modelConfigs.isDefault), desc(modelConfigs.createdAt));
    return rows.map((row) => this.toView(row));
  }

  async create(input: {
    name: string;
    provider: ModelProvider;
    baseUrl: string;
    model: string;
    apiKey: string;
    isDefault?: boolean;
    enabled?: boolean;
  }) {
    if (input.isDefault) {
      await this.clearDefault();
    }
    const [created] = await this.db.db
      .insert(modelConfigs)
      .values({
        id: uuidv7(),
        name: input.name,
        provider: input.provider,
        baseUrl: input.baseUrl,
        model: input.model,
        apiKeyEncrypted: this.cipher.encrypt(input.apiKey),
        isDefault: input.isDefault ?? false,
        enabled: input.enabled ?? true,
      })
      .returning();
    return this.toView(created);
  }

  async update(
    id: string,
    input: {
      name?: string;
      provider?: ModelProvider;
      baseUrl?: string;
      model?: string;
      apiKey?: string;
      isDefault?: boolean;
      enabled?: boolean;
    },
  ) {
    const [existing] = await this.db.db
      .select()
      .from(modelConfigs)
      .where(eq(modelConfigs.id, id))
      .limit(1);
    if (!existing) {
      throw notFound('Model config not found');
    }
    if (input.isDefault) {
      await this.clearDefault();
    }
    const [updated] = await this.db.db
      .update(modelConfigs)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.apiKey !== undefined
          ? { apiKeyEncrypted: this.cipher.encrypt(input.apiKey) }
          : {}),
        ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        updatedAt: new Date(),
      })
      .where(eq(modelConfigs.id, id))
      .returning();
    return this.toView(updated);
  }

  async remove(id: string) {
    const [existing] = await this.db.db
      .select({ id: modelConfigs.id })
      .from(modelConfigs)
      .where(eq(modelConfigs.id, id))
      .limit(1);
    if (!existing) {
      throw notFound('Model config not found');
    }
    await this.db.db.delete(modelConfigs).where(eq(modelConfigs.id, id));
  }

  async getDefaultConfig() {
    const [row] = await this.db.db
      .select()
      .from(modelConfigs)
      .where(eq(modelConfigs.enabled, true))
      .orderBy(desc(modelConfigs.isDefault), asc(modelConfigs.createdAt))
      .limit(1);
    if (!row) return null;
    return { ...row, provider: normalizeProvider(row.provider) };
  }

  private async clearDefault() {
    await this.db.db
      .update(modelConfigs)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(modelConfigs.isDefault, true));
  }
}

export function isSupportedProvider(value: string): value is ModelProvider {
  return (MODEL_PROVIDERS as readonly string[]).includes(value);
}

export function normalizeProvider(value: string): ModelProvider {
  return value === 'anthropic' ? 'anthropic' : 'openai-compatible';
}
