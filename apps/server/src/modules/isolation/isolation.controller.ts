import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { buildStubPath, DOUBLE_TEMPLATE_META, normalizeIsolationFields } from '@testmind/core';
import { ISOLATION } from '@testmind/shared';
import { and, desc, eq, gte } from 'drizzle-orm';
import type { Request } from 'express';
import { RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { dependencyDoubles, doubleInvocations, environments } from '../../db/schema';
import { DoublesService } from './doubles.service';
import { IsolationRuntimeService } from './isolation-runtime.service';
import { ManagedEnvironmentService } from './managed-environment.service';

const SUGGESTED_ENV_KEY: Record<string, string> = {
  wechat: 'WECHAT_API_BASE',
  sms: 'SMS_API_BASE',
  email: 'MAIL_API_BASE',
  http_stub: 'SERVICE_BASE_URL',
};

@ApiTags('isolation')
@Controller('projects/:projectId/isolation')
@UseGuards(ProjectRoleGuard)
export class IsolationController {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DbService,
    private readonly doubles: DoublesService,
    private readonly runtime: IsolationRuntimeService,
    private readonly managed: ManagedEnvironmentService,
  ) {}

  private publicBaseUrl(req: Request): string {
    if (this.config.isolationPublicUrl) return this.config.isolationPublicUrl;
    // Prefer the browser-provided origin so reverse proxies that strip the port (Host: $host)
    // still yield a usable stub endpoint URL for the console.
    const origin = String(req.headers.origin ?? '');
    if (/^https?:\/\/[^/]+$/i.test(origin)) return origin;
    const referer = String(req.headers.referer ?? '');
    if (referer) {
      try {
        return new URL(referer).origin;
      } catch {
        // ignore malformed referer
      }
    }
    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      .trim();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '')
      .split(',')[0]
      .trim();
    const forwardedPort = String(req.headers['x-forwarded-port'] ?? '')
      .split(',')[0]
      .trim();
    const proto = forwardedProto || req.protocol || 'http';
    let host = forwardedHost || req.headers.host || 'localhost';
    if (forwardedPort && !host.includes(':')) host = `${host}:${forwardedPort}`;
    return `${proto}://${host}`;
  }

  private async loadEnvironments(projectId: string) {
    const rows = await this.db.db
      .select()
      .from(environments)
      .where(eq(environments.projectId, projectId))
      .orderBy(environments.createdAt);
    return rows.map((row) => {
      const fields = normalizeIsolationFields(row);
      return { row, fields };
    });
  }

  @Get('overview')
  @RequireRole('viewer')
  async overview(@Param('projectId') projectId: string, @Req() req: Request) {
    const baseUrl = this.publicBaseUrl(req);
    const [envRows, doubles, sessionRows, drifts] = await Promise.all([
      this.loadEnvironments(projectId),
      this.doubles.list(projectId),
      this.managed.listSessions(projectId, 10),
      this.doubles.listDrifts(projectId, { limit: 10 }),
    ]);
    const doubleById = new Map(doubles.map((item) => [item.id, item]));
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const invocations = await this.db.db
      .select({
        kind: doubleInvocations.kind,
        createdAt: doubleInvocations.createdAt,
      })
      .from(doubleInvocations)
      .where(
        and(eq(doubleInvocations.projectId, projectId), gte(doubleInvocations.createdAt, since)),
      );
    const docker = await this.runtime.dockerAvailable();
    return {
      gateway: {
        stubBasePath: `/api/stub/${projectId}`,
        publicBaseUrl: baseUrl,
        listenerPort: this.config.isolationGatewayPort,
        managedSupported: docker.available,
        dockerVersion: docker.version ?? null,
        gatewayImage: this.config.isolationGatewayImage,
      },
      environments: envRows.map(({ row, fields }) => {
        const linked = (fields.doubles ?? [])
          .map((id) => doubleById.get(id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item));
        return {
          id: row.id,
          name: row.name,
          baseUrl: row.baseUrl,
          kind: fields.kind,
          isolation: fields.isolation,
          doubles: fields.doubles,
          blueprint: fields.blueprint,
          linkedDoubles: linked.map((item) => ({
            id: item.id,
            name: item.name,
            slug: item.slug,
            status: item.status,
            template: item.template,
          })),
          missingDoubleIds: (fields.doubles ?? []).filter((id) => !doubleById.has(id)),
        };
      }),
      doubles: doubles.map((item) => ({
        id: item.id,
        name: item.name,
        slug: item.slug,
        template: item.template,
        status: item.status,
        hosts: item.hosts,
        config: item.config,
        version: item.version,
        stubUrl: `${baseUrl}${buildStubPath(projectId, item.slug)}`,
        invocationCount: item.invocationCount,
        lastInvocationAt: item.lastInvocationAt,
      })),
      counts: {
        doubles: doubles.length,
        approved: doubles.filter((item) => item.status === 'approved').length,
        invocations24h: invocations.length,
        egressBlocked24h: invocations.filter((item) => item.kind === 'egress_blocked').length,
        drifts: drifts.filter((item) => !item.resolved).length,
      },
      sessions: sessionRows,
      drifts,
      templates: ISOLATION.doubleTemplates.map((template) => ({
        template,
        ...DOUBLE_TEMPLATE_META[template],
      })),
    };
  }

  @Get('preflight')
  @RequireRole('viewer')
  async preflight(
    @Param('projectId') projectId: string,
    @Req() req: Request,
    @Query('environmentId') environmentId?: string,
  ) {
    const baseUrl = this.publicBaseUrl(req);
    const envs = await this.loadEnvironments(projectId);
    const selected = environmentId ? envs.find((item) => item.row.id === environmentId) : envs[0];
    if (!selected) {
      return { found: false, checks: [], endpoints: [], doubles: [] };
    }
    const doubles = await this.doubles.list(projectId);
    const approved = doubles.filter((item) => item.status === 'approved');
    const linked = selected.fields.doubles
      .map((id) => doubles.find((item) => item.id === id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const missingIds = selected.fields.doubles.filter(
      (id) => !doubles.some((item) => item.id === id),
    );
    const checks: Array<{
      key: string;
      label: string;
      status: 'pass' | 'warn' | 'fail';
      message: string;
      hint?: string;
    }> = [];

    checks.push({
      key: 'isolation',
      label: '隔离等级',
      status: 'pass',
      message:
        selected.fields.kind === 'attached'
          ? '接入式环境：只做端点覆盖（Endpoint Override），不托管被测系统'
          : selected.fields.isolation === 'hermetic'
            ? '托管式封闭环境：每次运行独立网络，出站默认拒绝，仅可访问替身网关'
            : '托管式一次性环境：每次运行独立容器与网络，出站经替身网关',
    });

    if (selected.fields.kind === 'attached') {
      if (!selected.row.baseUrl) {
        checks.push({
          key: 'base_url',
          label: '被测系统地址',
          status: 'fail',
          message: '接入式环境缺少 baseUrl',
          hint: '在「环境与密钥」中为环境填写 baseUrl',
        });
      } else {
        checks.push({
          key: 'base_url',
          label: '被测系统地址',
          status: 'pass',
          message: selected.row.baseUrl,
        });
      }
    } else {
      const sut = selected.fields.blueprint.sut;
      checks.push({
        key: 'blueprint',
        label: '环境蓝图',
        status: sut?.image ? 'pass' : 'fail',
        message: sut?.image
          ? `被测系统镜像 ${sut.image}${sut.port ? `，端口 ${sut.port}` : ''}`
          : '缺少 sut.image，托管式环境无法启动',
        ...(sut?.image ? {} : { hint: '在「环境与密钥」中编辑环境，填写蓝图 JSON' }),
      });
      const docker = await this.runtime.dockerAvailable();
      checks.push({
        key: 'docker',
        label: '容器运行时',
        status: docker.available ? 'pass' : 'fail',
        message: docker.available
          ? `Docker ${docker.version ?? '可用'}`
          : `Docker 不可用：${docker.error ?? '未知错误'}`,
      });
      const dist = this.runtime.resolveGatewayDistDir();
      checks.push({
        key: 'gateway',
        label: '替身网关组件',
        status: dist ? 'pass' : 'fail',
        message: dist ? `已就绪：${dist}` : '未找到 stub-gateway 构建产物',
        ...(dist ? {} : { hint: '执行 pnpm --filter @testmind/stub-gateway build 后重试' }),
      });
    }

    for (const double of linked) {
      checks.push({
        key: `double:${double.slug}`,
        label: `替身 ${double.name}`,
        status:
          double.status === 'approved' ? 'pass' : double.status === 'archived' ? 'fail' : 'fail',
        message:
          double.status === 'approved'
            ? `${double.hosts.length > 0 ? double.hosts.join(', ') : double.slug} · 已批准`
            : double.status === 'archived'
              ? '已归档，请恢复并重新批准'
              : '尚未批准，运行时不会生效',
        ...(double.status === 'approved' ? {} : { hint: '在「依赖隔离」页批准该替身' }),
      });
    }
    for (const id of missingIds) {
      checks.push({
        key: `missing:${id}`,
        label: '环境关联的替身',
        status: 'fail',
        message: `替身 ${id} 已被删除，请从环境中移除`,
      });
    }
    if (selected.fields.kind !== 'managed') {
      if (linked.length === 0) {
        checks.push({
          key: 'linked',
          label: '环境绑定替身',
          status: 'warn',
          message: '当前环境尚未绑定任何依赖替身，SUT 的外呼不会被拦截',
          hint: '编辑环境并勾选要启用的替身',
        });
      }
    } else if (linked.filter((item) => item.status === 'approved').length === 0) {
      checks.push({
        key: 'linked',
        label: '环境绑定替身',
        status: 'warn',
        message: '没有已批准的替身，被测系统的外呼将全部被出站守卫阻断',
      });
    }
    if (selected.fields.kind === 'attached' && approved.length > 0) {
      checks.push({
        key: 'endpoint_override',
        label: '端点覆盖',
        status: 'pass',
        message: '接入式环境通过把 SUT 的外部端点配置指向替身地址生效，见下方端点列表',
      });
    }

    const endpoints = linked.map((item) => ({
      doubleId: item.id,
      slug: item.slug,
      name: item.name,
      template: item.template,
      status: item.status,
      hosts: item.hosts,
      stubPath: buildStubPath(projectId, item.slug),
      stubUrl: `${baseUrl}${buildStubPath(projectId, item.slug)}`,
      suggestedEnvKey: SUGGESTED_ENV_KEY[item.template] ?? 'SERVICE_BASE_URL',
    }));

    return {
      found: true,
      environmentId: selected.row.id,
      environmentName: selected.row.name,
      kind: selected.fields.kind,
      isolation: selected.fields.isolation,
      canRun: checks.every((item) => item.status !== 'fail'),
      checks,
      endpoints,
      doubles: doubles.map((item) => ({
        id: item.id,
        name: item.name,
        slug: item.slug,
        template: item.template,
        status: item.status,
        hosts: item.hosts,
      })),
    };
  }

  @Post('environments/:environmentId/sessions')
  @RequireRole('member')
  async startSession(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Query('runId') runId?: string,
  ) {
    const [row] = await this.db.db
      .select()
      .from(environments)
      .where(and(eq(environments.id, environmentId), eq(environments.projectId, projectId)))
      .limit(1);
    if (!row) {
      return { error: 'environment_not_found' };
    }
    return this.managed.startSession({
      projectId,
      environment: row,
      ...(runId ? { runId } : {}),
      trigger: 'manual',
    });
  }

  @Get('sessions')
  @RequireRole('viewer')
  async sessions(@Param('projectId') projectId: string, @Query('limit') limit?: string) {
    return {
      items: await this.managed.listSessions(projectId, Number(limit) || 20),
      gatewayListenerPort: this.config.isolationGatewayPort,
    };
  }

  @Post('sessions/:sessionId/stop')
  @RequireRole('member')
  async stopSession(@Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    return this.managed.stopSession(projectId, sessionId);
  }

  @Get('runs/:runId/external')
  @RequireRole('viewer')
  async runExternalDependencies(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
  ) {
    const rows = await this.db.db
      .select()
      .from(doubleInvocations)
      .where(and(eq(doubleInvocations.projectId, projectId), eq(doubleInvocations.runId, runId)))
      .orderBy(desc(doubleInvocations.createdAt))
      .limit(2000);
    const doubles = await this.db.db
      .select({
        id: dependencyDoubles.id,
        slug: dependencyDoubles.slug,
        name: dependencyDoubles.name,
        template: dependencyDoubles.template,
      })
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.projectId, projectId));
    const doubleById = new Map(doubles.map((item) => [item.id, item]));
    const grouped = new Map<
      string,
      {
        doubleId: string | null;
        slug: string;
        name: string;
        template: string;
        calls: number;
        faults: number;
        scenarios: Record<string, number>;
        lastAt: Date;
      }
    >();
    const egressBlocked: Array<{
      host: string;
      method: string;
      path: string;
      count: number;
      lastAt: Date;
    }> = [];
    const blockedMap = new Map<
      string,
      { host: string; method: string; path: string; count: number; lastAt: Date }
    >();
    for (const row of rows) {
      if (row.kind === 'egress_blocked') {
        const key = `${row.host}|${row.method}|${row.path}`;
        const current = blockedMap.get(key);
        if (current) {
          current.count += 1;
          if (row.createdAt > current.lastAt) current.lastAt = row.createdAt;
        } else {
          blockedMap.set(key, {
            host: row.host,
            method: row.method,
            path: row.path,
            count: 1,
            lastAt: row.createdAt,
          });
        }
        continue;
      }
      const key = row.doubleId ?? row.doubleSlug ?? 'unknown';
      const info = row.doubleId ? doubleById.get(row.doubleId) : undefined;
      const current = grouped.get(key);
      if (current) {
        current.calls += 1;
        if (row.fault && row.fault !== 'none') current.faults += 1;
        if (row.scenario)
          current.scenarios[row.scenario] = (current.scenarios[row.scenario] ?? 0) + 1;
        if (row.createdAt > current.lastAt) current.lastAt = row.createdAt;
      } else {
        grouped.set(key, {
          doubleId: row.doubleId,
          slug: row.doubleSlug,
          name: info?.name ?? row.doubleSlug ?? '未知替身',
          template: info?.template ?? '',
          calls: 1,
          faults: row.fault && row.fault !== 'none' ? 1 : 0,
          scenarios: row.scenario ? { [row.scenario]: 1 } : {},
          lastAt: row.createdAt,
        });
      }
    }
    for (const item of blockedMap.values()) egressBlocked.push(item);
    return {
      runId,
      totalInvocations: rows.length,
      doubles: [...grouped.values()],
      egressBlocked,
      drifts: await this.doubles.listDrifts(projectId, { limit: 10 }),
    };
  }

  @Get('drifts')
  @RequireRole('viewer')
  async drifts(
    @Param('projectId') projectId: string,
    @Query('doubleId') doubleId?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      items: await this.doubles.listDrifts(projectId, {
        ...(doubleId ? { doubleId } : {}),
        ...(limit ? { limit: Number(limit) || 50 } : {}),
      }),
    };
  }

  @Post('drifts/:driftId/resolve')
  @RequireRole('member')
  async resolveDrift(@Param('projectId') projectId: string, @Param('driftId') driftId: string) {
    return this.doubles.resolveDrift(projectId, driftId);
  }
}
