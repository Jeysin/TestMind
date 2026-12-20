import { Injectable } from '@nestjs/common';
import { uuidv7 } from '@testmind/shared';
import { and, eq } from 'drizzle-orm';
import { notFound } from '../../common/errors';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { environments, secrets } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';

export interface SecretView {
  id: string;
  projectId: string;
  environmentId: string | null;
  key: string;
  description: string;
  valueMasked: string;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class SecretsService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(private readonly db: DbService) {}

  private toView(row: typeof secrets.$inferSelect): SecretView {
    return {
      id: row.id,
      projectId: row.projectId,
      environmentId: row.environmentId,
      key: row.key,
      description: row.description,
      valueMasked: '********',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async list(projectId: string) {
    const rows = await this.db.db.select().from(secrets).where(eq(secrets.projectId, projectId));
    return rows.map((row) => this.toView(row));
  }

  async create(
    projectId: string,
    input: { key: string; value: string; description?: string; environmentId?: string | null },
  ) {
    if (input.environmentId) {
      await this.assertEnvironment(projectId, input.environmentId);
    }
    const [created] = await this.db.db
      .insert(secrets)
      .values({
        id: uuidv7(),
        projectId,
        environmentId: input.environmentId ?? null,
        key: input.key,
        valueEncrypted: this.cipher.encrypt(input.value),
        description: input.description ?? '',
      })
      .returning();
    return this.toView(created);
  }

  async update(
    projectId: string,
    secretId: string,
    input: { value?: string; description?: string; environmentId?: string | null },
  ) {
    const [existing] = await this.db.db
      .select()
      .from(secrets)
      .where(and(eq(secrets.id, secretId), eq(secrets.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Secret not found');
    }
    if (input.environmentId) {
      await this.assertEnvironment(projectId, input.environmentId);
    }
    const [updated] = await this.db.db
      .update(secrets)
      .set({
        ...(input.value !== undefined ? { valueEncrypted: this.cipher.encrypt(input.value) } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.environmentId !== undefined ? { environmentId: input.environmentId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(secrets.id, secretId))
      .returning();
    return this.toView(updated);
  }

  async remove(projectId: string, secretId: string) {
    const [existing] = await this.db.db
      .select({ id: secrets.id })
      .from(secrets)
      .where(and(eq(secrets.id, secretId), eq(secrets.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Secret not found');
    }
    await this.db.db.delete(secrets).where(eq(secrets.id, secretId));
  }

  private async assertEnvironment(projectId: string, environmentId: string) {
    const [env] = await this.db.db
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!env) {
      throw notFound('Environment not found in this project');
    }
  }
}
