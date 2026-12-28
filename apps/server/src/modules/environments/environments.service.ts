import { Injectable } from '@nestjs/common';
import { normalizeBlueprint, normalizeDataPolicy, normalizeIsolationFields } from '@testmind/core';
import { uuidv7 } from '@testmind/shared';
import { and, eq } from 'drizzle-orm';
import { conflict, notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { environments } from '../../db/schema';

export interface DataPolicyInput {
  provisioningMode?: 'allow' | 'read_only';
  allowSeedScripts?: boolean;
  cleanupDelaySeconds?: number;
}

export interface IsolationInput {
  kind?: 'attached' | 'managed';
  isolation?: 'shared' | 'ephemeral' | 'hermetic';
  doubles?: string[];
  blueprint?: Record<string, unknown>;
}

function validateBlueprint(input: Record<string, unknown> | undefined) {
  if (input === undefined) return undefined;
  const { blueprint, issues } = normalizeBlueprint(input);
  if (issues.length > 0) throw validationError(undefined, issues.join('；'));
  return blueprint;
}

@Injectable()
export class EnvironmentsService {
  constructor(private readonly db: DbService) {}

  async list(projectId: string) {
    return this.db.db.select().from(environments).where(eq(environments.projectId, projectId));
  }

  async create(
    projectId: string,
    input: {
      name: string;
      baseUrl?: string;
      variables?: Record<string, string>;
      dataPolicy?: DataPolicyInput;
      kind?: 'attached' | 'managed';
      isolation?: 'shared' | 'ephemeral' | 'hermetic';
      doubles?: string[];
      blueprint?: Record<string, unknown>;
    },
  ) {
    const [existing] = await this.db.db
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.projectId, projectId), eq(environments.name, input.name)))
      .limit(1);
    if (existing) {
      throw conflict('Environment name already exists in this project');
    }
    const policy = normalizeDataPolicy(input.dataPolicy);
    const blueprint = validateBlueprint(input.blueprint);
    const isolationFields = normalizeIsolationFields({
      kind: input.kind,
      isolation: input.isolation,
      doubles: input.doubles,
      blueprint,
    });
    const [created] = await this.db.db
      .insert(environments)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name,
        baseUrl: input.baseUrl ?? '',
        variables: input.variables ?? {},
        kind: isolationFields.kind,
        isolation: isolationFields.isolation,
        doubles: isolationFields.doubles,
        blueprint: isolationFields.blueprint as unknown as Record<string, unknown>,
        dataPolicy: {
          provisioningMode: policy.provisioningMode,
          allowSeedScripts: policy.allowSeedScripts,
          ...(typeof input.dataPolicy?.cleanupDelaySeconds === 'number'
            ? {
                cleanupDelaySeconds: Math.max(
                  0,
                  Math.min(86400, Math.round(input.dataPolicy.cleanupDelaySeconds)),
                ),
              }
            : {}),
        },
      })
      .returning();
    return created;
  }

  async update(
    projectId: string,
    environmentId: string,
    input: {
      name?: string;
      baseUrl?: string;
      variables?: Record<string, string>;
      dataPolicy?: DataPolicyInput;
      kind?: 'attached' | 'managed';
      isolation?: 'shared' | 'ephemeral' | 'hermetic';
      doubles?: string[];
      blueprint?: Record<string, unknown>;
    },
  ) {
    const [existing] = await this.db.db
      .select()
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Environment not found');
    }
    if (input.name && input.name !== existing.name) {
      const [duplicate] = await this.db.db
        .select({ id: environments.id })
        .from(environments)
        .where(and(eq(environments.projectId, projectId), eq(environments.name, input.name)))
        .limit(1);
      if (duplicate) {
        throw conflict('Environment name already exists in this project');
      }
    }
    const currentPolicy = normalizeDataPolicy(existing.dataPolicy);
    const nextPolicy = input.dataPolicy
      ? {
          provisioningMode:
            input.dataPolicy.provisioningMode === 'read_only' ? 'read_only' : 'allow',
          allowSeedScripts: input.dataPolicy.allowSeedScripts ?? currentPolicy.allowSeedScripts,
          ...(input.dataPolicy.cleanupDelaySeconds !== undefined
            ? {
                cleanupDelaySeconds: Math.max(
                  0,
                  Math.min(86400, Math.round(input.dataPolicy.cleanupDelaySeconds)),
                ),
              }
            : typeof (existing.dataPolicy as Record<string, unknown> | null)
                  ?.cleanupDelaySeconds === 'number'
              ? {
                  cleanupDelaySeconds: (existing.dataPolicy as Record<string, unknown>)
                    .cleanupDelaySeconds,
                }
              : {}),
        }
      : existing.dataPolicy;
    const blueprint = validateBlueprint(input.blueprint);
    const existingIsolation = normalizeIsolationFields(existing);
    const nextIsolation = normalizeIsolationFields({
      kind: input.kind ?? existingIsolation.kind,
      isolation: input.isolation ?? existingIsolation.isolation,
      doubles: input.doubles ?? existingIsolation.doubles,
      blueprint: blueprint ?? existingIsolation.blueprint,
    });
    const [updated] = await this.db.db
      .update(environments)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        ...(input.variables !== undefined ? { variables: input.variables } : {}),
        ...(input.dataPolicy !== undefined ? { dataPolicy: nextPolicy } : {}),
        ...(input.kind !== undefined ||
        input.isolation !== undefined ||
        input.doubles !== undefined ||
        input.blueprint !== undefined
          ? {
              kind: nextIsolation.kind,
              isolation: nextIsolation.isolation,
              doubles: nextIsolation.doubles,
              blueprint: nextIsolation.blueprint as unknown as Record<string, unknown>,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(environments.id, environmentId))
      .returning();
    return updated;
  }

  async remove(projectId: string, environmentId: string) {
    const [existing] = await this.db.db
      .select({ id: environments.id })
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!existing) {
      throw notFound('Environment not found');
    }
    await this.db.db.delete(environments).where(eq(environments.id, environmentId));
  }
}
