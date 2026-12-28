import { Injectable } from '@nestjs/common';
import {
  type DoubleConfig,
  type DoubleTemplate,
  jsonShapeSignature,
  normalizeDoubleConfig,
  normalizeHosts,
  normalizeSlug,
  type VariableBinding,
} from '@testmind/core';
import { ISOLATION, uuidv7 } from '@testmind/shared';
import type { GatewayDouble, InvocationEvent } from '@testmind/stub-gateway';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { conflict, notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import {
  dependencyDoubles,
  doubleDriftEvents,
  doubleInvocations,
  environments,
} from '../../db/schema';
import { logger } from '../../logger';

type DoubleRow = typeof dependencyDoubles.$inferSelect;
type InvocationRow = typeof doubleInvocations.$inferSelect;
type DriftRow = typeof doubleDriftEvents.$inferSelect;

export interface CreateDoubleInput {
  name: string;
  slug?: string;
  template: DoubleTemplate;
  description?: string;
  hosts?: string[] | string;
  config?: unknown;
}

export interface UpdateDoubleInput {
  name?: string;
  slug?: string;
  description?: string;
  hosts?: string[] | string;
  config?: unknown;
}

export interface DoubleView extends Record<string, unknown> {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  template: DoubleTemplate;
  description: string;
  hosts: string[];
  config: DoubleConfig;
  status: string;
  version: number;
  stubPath: string;
  createdAt: Date;
  updatedAt: Date;
  invocationCount: number;
  lastInvocationAt: Date | null;
}

function safeJson(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function uniqueSlug(base: string, existing: Set<string>): string {
  const root = base || `stub-${Math.random().toString(36).slice(2, 6)}`;
  let candidate = root;
  let index = 2;
  while (existing.has(candidate)) {
    candidate = `${root}-${index}`;
    index += 1;
  }
  return candidate;
}

function readNested(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const segment of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

@Injectable()
export class DoublesService {
  constructor(private readonly db: DbService) {}

  private toView(row: DoubleRow, stats?: { count: number; last: Date | null }): DoubleView {
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      slug: row.slug,
      template: (row.template as DoubleTemplate) ?? 'http_stub',
      description: row.description,
      hosts: Array.isArray(row.hosts) ? row.hosts : [],
      config: normalizeDoubleConfig(row.config),
      status: row.status,
      version: row.version,
      stubPath: `/api/stub/${row.projectId}/${row.slug}`,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      invocationCount: stats?.count ?? 0,
      lastInvocationAt: stats?.last ?? null,
    };
  }

  async list(projectId: string): Promise<DoubleView[]> {
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.projectId, projectId))
      .orderBy(desc(dependencyDoubles.updatedAt));
    if (rows.length === 0) return [];
    const invocations = await this.db.db
      .select({
        doubleId: doubleInvocations.doubleId,
        createdAt: doubleInvocations.createdAt,
      })
      .from(doubleInvocations)
      .where(eq(doubleInvocations.projectId, projectId));
    const stats = new Map<string, { count: number; last: Date | null }>();
    for (const item of invocations) {
      if (!item.doubleId) continue;
      const current = stats.get(item.doubleId) ?? { count: 0, last: null };
      current.count += 1;
      if (!current.last || item.createdAt > current.last) current.last = item.createdAt;
      stats.set(item.doubleId, current);
    }
    return rows.map((row) => this.toView(row, stats.get(row.id)));
  }

  async getRow(projectId: string, id: string): Promise<DoubleRow> {
    const [row] = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(and(eq(dependencyDoubles.id, id), eq(dependencyDoubles.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('依赖替身不存在');
    return row;
  }

  async get(projectId: string, id: string): Promise<DoubleView> {
    const row = await this.getRow(projectId, id);
    const invocations = await this.db.db
      .select({ createdAt: doubleInvocations.createdAt })
      .from(doubleInvocations)
      .where(eq(doubleInvocations.doubleId, id));
    const last = invocations.reduce<Date | null>(
      (acc, item) => (!acc || item.createdAt > acc ? item.createdAt : acc),
      null,
    );
    return this.toView(row, { count: invocations.length, last });
  }

  private async hostConflict(
    projectId: string,
    hosts: string[],
    excludeId?: string,
  ): Promise<string | null> {
    if (hosts.length === 0) return null;
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.projectId, projectId));
    for (const row of rows) {
      if (excludeId && row.id === excludeId) continue;
      if (row.status === 'archived') continue;
      const overlap = (Array.isArray(row.hosts) ? row.hosts : []).find((host) =>
        hosts.includes(host),
      );
      if (overlap) return overlap;
    }
    return null;
  }

  async create(projectId: string, userId: string, input: CreateDoubleInput): Promise<DoubleView> {
    const hosts = normalizeHosts(input.hosts);
    const rows = await this.db.db
      .select({ slug: dependencyDoubles.slug })
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.projectId, projectId));
    const existingSlugs = new Set(rows.map((item) => item.slug));
    const requestedSlug = input.slug ? normalizeSlug(input.slug) : '';
    let slug =
      requestedSlug ||
      normalizeSlug(input.name) ||
      `stub-${Math.random().toString(36).slice(2, 8)}`;
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug)) {
      slug = `stub-${Math.random().toString(36).slice(2, 8)}`;
    }
    if (requestedSlug && existingSlugs.has(requestedSlug)) {
      throw conflict('同项目下替身标识（slug）已存在');
    }
    slug = uniqueSlug(slug, existingSlugs);
    const conflictHost = await this.hostConflict(projectId, hosts);
    if (conflictHost) {
      throw conflict(`域名 ${conflictHost} 已被其他依赖替身占用`);
    }
    const [created] = await this.db.db
      .insert(dependencyDoubles)
      .values({
        id: uuidv7(),
        projectId,
        name: input.name.trim().slice(0, 120),
        slug,
        template: input.template,
        description: (input.description ?? '').slice(0, 500),
        hosts,
        config: normalizeDoubleConfig(input.config) as unknown as Record<string, unknown>,
        status: 'draft',
        version: 1,
        createdBy: userId,
      })
      .returning();
    return this.toView(created);
  }

  async update(projectId: string, id: string, input: UpdateDoubleInput): Promise<DoubleView> {
    const existing = await this.getRow(projectId, id);
    const nextHosts = input.hosts !== undefined ? normalizeHosts(input.hosts) : existing.hosts;
    if (input.hosts !== undefined) {
      const conflictHost = await this.hostConflict(projectId, nextHosts, id);
      if (conflictHost) throw conflict(`域名 ${conflictHost} 已被其他依赖替身占用`);
    }
    const config =
      input.config !== undefined
        ? normalizeDoubleConfig(input.config)
        : normalizeDoubleConfig(existing.config);
    const changed =
      (input.hosts !== undefined && JSON.stringify(nextHosts) !== JSON.stringify(existing.hosts)) ||
      (input.config !== undefined &&
        JSON.stringify(config) !== JSON.stringify(normalizeDoubleConfig(existing.config))) ||
      (input.name !== undefined && input.name.trim() !== existing.name) ||
      (input.description !== undefined && input.description !== existing.description);
    const [updated] = await this.db.db
      .update(dependencyDoubles)
      .set({
        ...(input.name !== undefined ? { name: input.name.trim().slice(0, 120) } : {}),
        ...(input.description !== undefined
          ? { description: input.description.slice(0, 500) }
          : {}),
        ...(input.hosts !== undefined ? { hosts: nextHosts } : {}),
        ...(input.config !== undefined
          ? { config: config as unknown as Record<string, unknown> }
          : {}),
        ...(changed ? { version: existing.version + 1 } : {}),
        updatedAt: new Date(),
      })
      .where(eq(dependencyDoubles.id, id))
      .returning();
    return this.get(projectId, updated.id);
  }

  async approve(projectId: string, id: string): Promise<DoubleView> {
    const existing = await this.getRow(projectId, id);
    if (existing.status === 'archived') throw validationError(undefined, '已归档的替身不能批准');
    const hosts = Array.isArray(existing.hosts) ? existing.hosts : [];
    const conflictHost = await this.hostConflict(projectId, hosts, id);
    if (conflictHost) throw conflict(`域名 ${conflictHost} 已被其他依赖替身占用`);
    await this.db.db
      .update(dependencyDoubles)
      .set({ status: 'approved', updatedAt: new Date() })
      .where(eq(dependencyDoubles.id, id));
    return this.get(projectId, id);
  }

  async archive(projectId: string, id: string): Promise<DoubleView> {
    await this.getRow(projectId, id);
    await this.db.db
      .update(dependencyDoubles)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(eq(dependencyDoubles.id, id));
    return this.get(projectId, id);
  }

  async restore(projectId: string, id: string): Promise<DoubleView> {
    await this.getRow(projectId, id);
    await this.db.db
      .update(dependencyDoubles)
      .set({ status: 'draft', updatedAt: new Date() })
      .where(eq(dependencyDoubles.id, id));
    return this.get(projectId, id);
  }

  async remove(projectId: string, id: string): Promise<void> {
    await this.getRow(projectId, id);
    const envRows = await this.db.db
      .select({ id: environments.id, doubles: environments.doubles })
      .from(environments)
      .where(eq(environments.projectId, projectId));
    const linked = envRows.filter((row) => (row.doubles ?? []).includes(id));
    if (linked.length > 0) {
      throw conflict('该替身已被环境关联，请先解除环境关联后再删除');
    }
    await this.db.db.delete(dependencyDoubles).where(eq(dependencyDoubles.id, id));
  }

  /** Compiles approved doubles into the gateway runtime config (hosts + slug routing). */
  async compileGatewayConfig(projectId: string): Promise<GatewayDouble[]> {
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(
        and(eq(dependencyDoubles.projectId, projectId), eq(dependencyDoubles.status, 'approved')),
      );
    return rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      template: (row.template as DoubleTemplate) ?? 'http_stub',
      hosts: Array.isArray(row.hosts) ? row.hosts : [],
      config: normalizeDoubleConfig(row.config),
    }));
  }

  async findBySlug(projectId: string, slug: string): Promise<DoubleRow | undefined> {
    const [row] = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(and(eq(dependencyDoubles.projectId, projectId), eq(dependencyDoubles.slug, slug)))
      .limit(1);
    return row;
  }

  async recordEvent(
    projectId: string,
    event: InvocationEvent,
    context?: { runId?: string | null; environmentId?: string | null },
  ): Promise<void> {
    try {
      let doubleId: string | null = null;
      let row: DoubleRow | undefined;
      if (event.doubleSlug) {
        row = await this.findBySlug(projectId, event.doubleSlug);
        doubleId = row?.id ?? null;
      }
      const responseSnapshot = {
        status: event.statusCode ?? null,
        headers: event.responseHeaders ?? {},
        body: event.responseBody ?? null,
      };
      await this.db.db.insert(doubleInvocations).values({
        id: uuidv7(),
        projectId,
        doubleId,
        doubleSlug: event.doubleSlug ?? '',
        environmentId: context?.environmentId ?? null,
        runId: context?.runId ?? null,
        kind: event.kind,
        host: (event.host ?? '').slice(0, 255),
        method: (event.method ?? '').toUpperCase().slice(0, 12),
        path: (event.path ?? '').slice(0, 500),
        scenario: (event.matchedScenario ?? '').slice(0, 120),
        fault: (event.matchedFault ?? '').slice(0, 60),
        statusCode: event.statusCode ?? null,
        durationMs: Math.max(0, Math.round(event.durationMs ?? 0)),
        request: {
          query: event.query ?? {},
          headers: event.requestHeaders ?? {},
          body: event.requestBody ?? null,
        },
        response: responseSnapshot,
        result: event.result ?? {},
        createdAt: new Date(),
      });
      if (event.kind === 'recorded' && row) {
        await this.detectDrift(projectId, row, event);
      }
    } catch (error) {
      logger.warn(
        { err: error, projectId, slug: event.doubleSlug },
        'failed to record double invocation',
      );
    }
  }

  private scenarioMatchesRequest(
    scenario: { when?: { method?: string; path?: string } },
    method: string,
    path: string,
  ): boolean {
    const when = scenario.when;
    if (!when) return false;
    if (when.method && when.method.toUpperCase() !== method.toUpperCase()) return false;
    if (!when.path) return false;
    if (when.path.endsWith('*')) return path.startsWith(when.path.slice(0, -1));
    return when.path === path;
  }

  private async detectDrift(
    projectId: string,
    row: DoubleRow,
    event: InvocationEvent,
  ): Promise<void> {
    const config = normalizeDoubleConfig(row.config);
    const scenario = config.scenarios.find(
      (item) =>
        item.body !== undefined && this.scenarioMatchesRequest(item, event.method, event.path),
    );
    if (!scenario) return;
    const expected = jsonShapeSignature(scenario.body);
    const actual = jsonShapeSignature(event.responseBody);
    if (expected === actual) return;
    const recent = await this.db.db
      .select()
      .from(doubleDriftEvents)
      .where(
        and(
          eq(doubleDriftEvents.doubleId, row.id),
          eq(doubleDriftEvents.resolved, false),
          eq(doubleDriftEvents.path, event.path),
        ),
      )
      .orderBy(desc(doubleDriftEvents.createdAt))
      .limit(1);
    if (recent[0] && recent[0].expected === expected && recent[0].actual === actual) return;
    await this.db.db.insert(doubleDriftEvents).values({
      id: uuidv7(),
      projectId,
      doubleId: row.id,
      method: event.method,
      path: event.path,
      expected,
      actual,
      sample: {
        scenario: scenario.id,
        recordedBody: event.responseBody ?? null,
      },
      resolved: false,
      createdAt: new Date(),
    });
  }

  async listInvocations(
    projectId: string,
    doubleId: string,
    options?: { runId?: string; kind?: string; limit?: number },
  ): Promise<InvocationRow[]> {
    const conditions = [
      eq(doubleInvocations.projectId, projectId),
      eq(doubleInvocations.doubleId, doubleId),
    ];
    if (options?.runId) conditions.push(eq(doubleInvocations.runId, options.runId));
    if (options?.kind) conditions.push(eq(doubleInvocations.kind, options.kind));
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    return this.db.db
      .select()
      .from(doubleInvocations)
      .where(and(...conditions))
      .orderBy(desc(doubleInvocations.createdAt))
      .limit(limit);
  }

  async inbox(
    projectId: string,
    doubleId: string,
    options?: { to?: string; runId?: string; limit?: number },
  ): Promise<
    Array<{
      id: string;
      createdAt: Date;
      kind: string;
      to: string;
      code: string;
      subject: string;
      content: string;
      links: string[];
      result: Record<string, unknown>;
    }>
  > {
    const rows = await this.listInvocations(projectId, doubleId, {
      ...(options?.runId ? { runId: options.runId } : {}),
      limit: (options?.limit ?? 50) * 2,
    });
    const items: Array<{
      id: string;
      createdAt: Date;
      kind: string;
      to: string;
      code: string;
      subject: string;
      content: string;
      links: string[];
      result: Record<string, unknown>;
    }> = [];
    for (const row of rows) {
      if (row.kind === 'egress_blocked') continue;
      const result = safeJson(row.result);
      const to = stringifyValue(result.phone ?? result.to ?? '');
      if (options?.to && to !== options.to && !to.includes(options.to)) continue;
      items.push({
        id: row.id,
        createdAt: row.createdAt,
        kind: row.kind,
        to,
        code: stringifyValue(result.code ?? ''),
        subject: stringifyValue(result.subject ?? ''),
        content: stringifyValue(result.content ?? result.text ?? ''),
        links: Array.isArray(result.links)
          ? result.links.filter((item): item is string => typeof item === 'string')
          : [],
        result,
      });
      if (items.length >= (options?.limit ?? 50)) break;
    }
    return items;
  }

  async promoteRecorded(
    projectId: string,
    doubleId: string,
    invocationIds: string[],
  ): Promise<DoubleView> {
    if (invocationIds.length === 0)
      throw validationError(undefined, '请选择要提升为场景的录制记录');
    const row = await this.getRow(projectId, doubleId);
    const config = normalizeDoubleConfig(row.config);
    const invocations = await this.db.db
      .select()
      .from(doubleInvocations)
      .where(
        and(
          eq(doubleInvocations.projectId, projectId),
          eq(doubleInvocations.doubleId, doubleId),
          inArray(doubleInvocations.id, invocationIds.slice(0, 50)),
        ),
      );
    const recorded = invocations.filter((item) => item.kind === 'recorded');
    if (recorded.length === 0) throw validationError(undefined, '未找到可提升的录制记录');
    let added = 0;
    for (const item of recorded) {
      const response = safeJson(item.response);
      const existing = config.scenarios.find(
        (scenario) =>
          scenario.when?.method === item.method &&
          scenario.when?.path === item.path &&
          !scenario.fault,
      );
      const body = response.body ?? null;
      const headers: Record<string, string> = {};
      const rawHeaders = safeJson(response.headers);
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (typeof value !== 'string') continue;
        if (
          ['content-type', 'content-length', 'connection', 'transfer-encoding'].includes(
            key.toLowerCase(),
          )
        ) {
          continue;
        }
        headers[key] = value;
      }
      const scenario = {
        id: `rec_${item.id.slice(-8)}`,
        name: `${item.method} ${item.path}`.slice(0, 80),
        when: { method: item.method, path: item.path },
        fault: 'none' as const,
        status: typeof response.status === 'number' ? response.status : 200,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        body,
      };
      if (existing) {
        Object.assign(existing, {
          status: scenario.status,
          body: scenario.body,
          name: scenario.name,
        });
      } else {
        config.scenarios.push(scenario);
      }
      added += 1;
    }
    if (added === 0) throw validationError(undefined, '没有新增的场景');
    const [updated] = await this.db.db
      .update(dependencyDoubles)
      .set({
        config: normalizeDoubleConfig(config) as unknown as Record<string, unknown>,
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(eq(dependencyDoubles.id, doubleId))
      .returning();
    return this.toView(updated);
  }

  async extractValue(params: {
    projectId: string;
    binding: VariableBinding;
    runId?: string;
    runStartedAt?: Date;
  }): Promise<
    { ok: true; value: string; field: string } | { ok: false; code: string; message: string }
  > {
    const ref = params.binding.double ?? params.binding.key ?? '';
    const field = params.binding.field ?? 'code';
    if (!ref) {
      return { ok: false, code: 'double_unavailable', message: '未指定依赖替身' };
    }
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(
        and(eq(dependencyDoubles.projectId, params.projectId), eq(dependencyDoubles.slug, ref)),
      )
      .limit(1);
    let row = rows[0];
    if (!row) {
      const byId = await this.db.db
        .select()
        .from(dependencyDoubles)
        .where(
          and(eq(dependencyDoubles.projectId, params.projectId), eq(dependencyDoubles.id, ref)),
        )
        .limit(1);
      row = byId[0];
    }
    if (!row) {
      return { ok: false, code: 'double_unavailable', message: `依赖替身 ${ref} 不存在` };
    }
    if (row.status === 'archived') {
      return { ok: false, code: 'double_archived', message: `依赖替身 ${row.name} 已归档` };
    }
    if (row.status !== 'approved') {
      return { ok: false, code: 'double_not_approved', message: `依赖替身 ${row.name} 尚未批准` };
    }
    const since = new Date(
      Math.min(
        Date.now(),
        (params.runStartedAt ?? new Date(Date.now() - 10 * 60 * 1000)).getTime() - 5000,
      ),
    );
    const invocations = await this.db.db
      .select()
      .from(doubleInvocations)
      .where(
        and(
          eq(doubleInvocations.projectId, params.projectId),
          eq(doubleInvocations.doubleId, row.id),
          gte(doubleInvocations.createdAt, since),
        ),
      )
      .orderBy(desc(doubleInvocations.createdAt))
      .limit(40);
    const match = params.binding.match;
    for (const item of invocations) {
      if (item.kind === 'egress_blocked') continue;
      const result = safeJson(item.result);
      const response = safeJson(item.response);
      let value = '';
      if (field === 'body' || field === 'response') {
        value = stringifyValue(response.body);
      } else if (field === 'link' || field === 'links') {
        const links = Array.isArray(result.links) ? result.links : [];
        value = field === 'link' ? stringifyValue(links[0] ?? '') : links.join('\n');
      } else if (field.includes('.')) {
        value = stringifyValue(readNested(result, field));
      } else {
        value = stringifyValue(result[field]);
      }
      if (!value) continue;
      if (match) {
        const haystack = `${JSON.stringify(result)} ${JSON.stringify(safeJson(item.request))}`;
        if (!haystack.includes(match)) continue;
      }
      return { ok: true, value, field };
    }
    return {
      ok: false,
      code: 'double_field_missing',
      message: `尚未从依赖替身「${row.name}」捕获到字段 ${field}${match ? `（匹配 ${match}）` : ''}`,
    };
  }

  async listDrifts(
    projectId: string,
    options?: { doubleId?: string; limit?: number },
  ): Promise<Array<DriftRow & { doubleName: string; doubleSlug: string }>> {
    const conditions = [eq(doubleDriftEvents.projectId, projectId)];
    if (options?.doubleId) conditions.push(eq(doubleDriftEvents.doubleId, options.doubleId));
    const rows = await this.db.db
      .select()
      .from(doubleDriftEvents)
      .where(and(...conditions))
      .orderBy(desc(doubleDriftEvents.createdAt))
      .limit(Math.min(200, options?.limit ?? 50));
    if (rows.length === 0) return [];
    const doubles = await this.db.db
      .select({
        id: dependencyDoubles.id,
        name: dependencyDoubles.name,
        slug: dependencyDoubles.slug,
      })
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.projectId, projectId));
    const byId = new Map(doubles.map((item) => [item.id, item]));
    return rows.map((row) => ({
      ...row,
      doubleName: byId.get(row.doubleId)?.name ?? '',
      doubleSlug: byId.get(row.doubleId)?.slug ?? '',
    }));
  }

  async resolveDrift(projectId: string, driftId: string): Promise<{ ok: true }> {
    const [row] = await this.db.db
      .select({ id: doubleDriftEvents.id })
      .from(doubleDriftEvents)
      .where(and(eq(doubleDriftEvents.id, driftId), eq(doubleDriftEvents.projectId, projectId)))
      .limit(1);
    if (!row) throw notFound('契约漂移记录不存在');
    await this.db.db
      .update(doubleDriftEvents)
      .set({ resolved: true })
      .where(eq(doubleDriftEvents.id, driftId));
    return { ok: true };
  }
}
