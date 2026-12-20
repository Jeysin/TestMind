import { Injectable } from '@nestjs/common';
import {
  type AiCallRecord,
  type AiProviderKind,
  createGateway,
  type ModelConfigLikeInput,
} from '@testmind/ai';
import { uuidv7 } from '@testmind/shared';
import { and, asc, desc, eq } from 'drizzle-orm';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { aiCallLogs, modelConfigs } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';

export interface ProjectGateway {
  gateway: ReturnType<typeof createGateway> | null;
  provider: string;
  model: string;
  isFixture: boolean;
}

@Injectable()
export class AiService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(private readonly db: DbService) {}

  async getDefaultModelConfig(projectId: string) {
    const [row] = await this.db.db
      .select()
      .from(modelConfigs)
      .where(and(eq(modelConfigs.projectId, projectId), eq(modelConfigs.enabled, true)))
      .orderBy(desc(modelConfigs.isDefault), asc(modelConfigs.createdAt))
      .limit(1);
    if (!row) return null;
    let apiKey = '';
    try {
      apiKey = this.cipher.decrypt(row.apiKeyEncrypted);
    } catch {
      apiKey = '';
    }
    return { ...row, apiKey };
  }

  async createGateway(projectId: string, taskId?: string): Promise<ProjectGateway> {
    const config = await this.getDefaultModelConfig(projectId);
    if (!config || !config.apiKey) {
      return {
        gateway: null,
        provider: 'fixture',
        model: 'deterministic-fixture',
        isFixture: true,
      };
    }

    const gateway = createGateway({
      provider: config.provider as ModelConfigLikeInput['provider'],
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      onCall: async (record: AiCallRecord) => {
        await this.db.db
          .insert(aiCallLogs)
          .values({
            id: uuidv7(),
            projectId,
            taskId: taskId ?? null,
            provider: record.provider,
            model: record.model,
            purpose: record.purpose,
            promptTokens: record.promptTokens,
            completionTokens: record.completionTokens,
            totalTokens: record.totalTokens,
            durationMs: record.durationMs,
            status: record.status,
            error: record.error ?? null,
            cacheHit: record.cacheHit ?? false,
          })
          .catch(() => undefined);
      },
    });

    return {
      gateway,
      provider: config.provider as AiProviderKind,
      model: config.model,
      isFixture: false,
    };
  }
}
