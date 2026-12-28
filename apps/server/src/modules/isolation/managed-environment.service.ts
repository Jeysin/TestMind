import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  type ManagedBlueprint,
  normalizeIsolationFields,
  resolveBlueprintEnv,
} from '@testmind/core';
import { ERROR_CODES, type IsolationLevel, uuidv7 } from '@testmind/shared';
import {
  type GatewayConfig,
  type InvocationEvent,
  issueLeafCertificateFiles,
} from '@testmind/stub-gateway';
import { and, desc, eq, inArray, isNotNull, lte, or } from 'drizzle-orm';
import { AppError, notFound, validationError } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { dependencyDoubles, environmentSessions, environments } from '../../db/schema';
import { logger } from '../../logger';
import { DoublesService } from './doubles.service';
import { execFileAsync, IsolationRuntimeService } from './isolation-runtime.service';

type EnvironmentRow = typeof environments.$inferSelect;
type SessionRow = typeof environmentSessions.$inferSelect;

function randomPassword(): string {
  return randomBytes(12).toString('hex');
}

@Injectable()
export class ManagedEnvironmentService implements OnModuleInit, OnModuleDestroy {
  private sweepTimer?: NodeJS.Timeout;
  private sweeperRunning = false;

  constructor(
    private readonly db: DbService,
    private readonly runtime: IsolationRuntimeService,
    private readonly doubles: DoublesService,
  ) {}

  onModuleInit(): void {
    this.sweepTimer = setInterval(() => {
      void this.sweepExpired().catch((error) => {
        logger.warn({ err: error }, 'failed to sweep expired environment sessions');
      });
    }, 30000);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  private async docker(args: string[], timeoutMs = 30000): Promise<string> {
    try {
      const { stdout } = await execFileAsync('docker', args, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
      return stdout.toString();
    } catch (error) {
      const record = error as { stderr?: string; stdout?: string; message?: string };
      const detail = (record.stderr || record.stdout || record.message || String(error))
        .toString()
        .trim()
        .slice(0, 400);
      throw new Error(`docker ${args.slice(0, 2).join(' ')} 失败：${detail}`);
    }
  }

  private async dockerLogs(name: string): Promise<string> {
    try {
      return (await this.docker(['logs', '--tail', '20', name], 5000)).trim().slice(-800);
    } catch {
      return '';
    }
  }

  async listSessions(projectId: string, limit = 20): Promise<SessionRow[]> {
    return this.db.db
      .select()
      .from(environmentSessions)
      .where(eq(environmentSessions.projectId, projectId))
      .orderBy(desc(environmentSessions.createdAt))
      .limit(Math.min(100, limit));
  }

  async getSession(projectId: string, sessionId: string): Promise<SessionRow> {
    const [row] = await this.db.db
      .select()
      .from(environmentSessions)
      .where(
        and(eq(environmentSessions.id, sessionId), eq(environmentSessions.projectId, projectId)),
      )
      .limit(1);
    if (!row) throw notFound('环境会话不存在');
    return row;
  }

  private effectiveIsolation(level: IsolationLevel): IsolationLevel {
    return level === 'hermetic' ? 'hermetic' : 'ephemeral';
  }

  private async compileDoubles(
    projectId: string,
    linkedIds: string[],
  ): Promise<GatewayConfig['doubles']> {
    const conditions = [
      eq(dependencyDoubles.projectId, projectId),
      eq(dependencyDoubles.status, 'approved'),
    ];
    if (linkedIds.length > 0) conditions.push(inArray(dependencyDoubles.id, linkedIds));
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(and(...conditions));
    const compiled = rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      template: row.template as GatewayConfig['doubles'][number]['template'],
      hosts: Array.isArray(row.hosts) ? row.hosts : [],
      config: {
        ...(row.config as Record<string, unknown>),
        scenarios: Array.isArray((row.config as { scenarios?: unknown }).scenarios)
          ? ((row.config as { scenarios: unknown[] })
              .scenarios as GatewayConfig['doubles'][number]['config']['scenarios'])
          : [],
      },
    }));
    return compiled;
  }

  private async startInfra(
    infra: 'postgres' | 'redis' | 'minio',
    sessionId: string,
    suffix: string,
    network: string,
  ): Promise<{ name: string; context: Record<string, string>; wait: () => Promise<void> }> {
    const label = `testmind.session=${sessionId}`;
    if (infra === 'postgres') {
      const name = `tm-db-${suffix}`;
      const password = randomPassword();
      await this.docker([
        'run',
        '-d',
        '--name',
        name,
        '--network',
        network,
        '--network-alias',
        'db',
        '--hostname',
        'db',
        '--label',
        label,
        '-e',
        'POSTGRES_USER=testmind',
        '-e',
        `POSTGRES_PASSWORD=${password}`,
        '-e',
        'POSTGRES_DB=testmind',
        process.env.ISOLATION_POSTGRES_IMAGE ?? 'postgres:16-alpine',
      ]);
      return {
        name,
        context: { url: `postgres://testmind:${password}@db:5432/testmind` },
        wait: async () => {
          for (let i = 0; i < 40; i += 1) {
            try {
              await this.docker(
                ['exec', name, 'pg_isready', '-U', 'testmind', '-d', 'testmind'],
                5000,
              );
              return;
            } catch {
              await sleep(500);
            }
          }
          throw new Error(`postgres 在 20 秒内未就绪：${await this.dockerLogs(name)}`);
        },
      };
    }
    if (infra === 'redis') {
      const name = `tm-redis-${suffix}`;
      await this.docker([
        'run',
        '-d',
        '--name',
        name,
        '--network',
        network,
        '--network-alias',
        'redis',
        '--hostname',
        'redis',
        '--label',
        label,
        process.env.ISOLATION_REDIS_IMAGE ?? 'redis:7-alpine',
      ]);
      return {
        name,
        context: { url: 'redis://redis:6379' },
        wait: async () => {
          for (let i = 0; i < 40; i += 1) {
            try {
              const out = await this.docker(['exec', name, 'redis-cli', 'ping'], 5000);
              if (out.includes('PONG')) return;
            } catch {
              // retry
            }
            await sleep(250);
          }
          throw new Error(`redis 在 20 秒内未就绪：${await this.dockerLogs(name)}`);
        },
      };
    }
    const name = `tm-minio-${suffix}`;
    const password = randomPassword();
    await this.docker([
      'run',
      '-d',
      '--name',
      name,
      '--network',
      network,
      '--network-alias',
      'minio',
      '--hostname',
      'minio',
      '--label',
      label,
      '-e',
      'MINIO_ROOT_USER=testmind',
      '-e',
      `MINIO_ROOT_PASSWORD=${password}`,
      process.env.ISOLATION_MINIO_IMAGE ?? 'minio/minio:RELEASE.2024-11-07T00-52-20Z',
      'server',
      '/data',
    ]);
    return {
      name,
      context: {
        endpoint: 'http://minio:9000',
        accessKey: 'testmind',
        secretKey: password,
        bucket: 'testmind',
      },
      wait: async () => {
        await sleep(1500);
        const state = (
          await this.docker(['inspect', '-f', '{{.State.Running}}', name], 5000)
        ).trim();
        if (state !== 'true') throw new Error(`minio 启动失败：${await this.dockerLogs(name)}`);
      },
    };
  }

  /**
   * Boots an ephemeral managed environment: network + gateway + infra + SUT.
   * On failure everything is cleaned up and the session row is marked failed.
   */
  async startSession(input: {
    projectId: string;
    environment: EnvironmentRow;
    runId?: string | null;
    trigger?: 'run' | 'manual';
  }): Promise<SessionRow> {
    const environment = input.environment;
    const fields = normalizeIsolationFields(environment);
    if (fields.kind !== 'managed') {
      throw validationError(undefined, '仅托管式（managed）环境需要启动运行时会话');
    }
    const blueprint: ManagedBlueprint = fields.blueprint;
    if (!blueprint.sut?.image) {
      throw new AppError(
        ERROR_CODES.ISOLATION_RUNTIME_FAILED,
        '托管式环境缺少蓝图配置：请先在环境设置中填写 sut.image（被测系统容器镜像）',
        400,
      );
    }
    const isolation = this.effectiveIsolation(fields.isolation);
    const sessionId = uuidv7();
    const suffix = sessionId.replace(/-/g, '').slice(-8);
    const names = {
      network: `tm-${suffix}`,
      gateway: `tm-gw-${suffix}`,
      sut: `tm-sut-${suffix}`,
    };
    const label = `testmind.session=${sessionId}`;
    const [created] = await this.db.db
      .insert(environmentSessions)
      .values({
        id: sessionId,
        projectId: input.projectId,
        environmentId: environment.id,
        runId: input.runId ?? null,
        status: 'starting',
        isolation,
        trigger: input.trigger ?? 'run',
        network: names.network,
        containers: [],
        endpoints: {},
      })
      .returning();

    const createdContainers: string[] = [];
    const startedAt = Date.now();
    try {
      const ca = this.runtime.ensureCa();
      const gatewayDist = this.runtime.resolveGatewayDistDir();
      if (!gatewayDist) {
        throw new Error('未找到 stub-gateway 构建产物（packages/stub-gateway/dist），请先执行构建');
      }
      const workDir = this.runtime.sessionDir(sessionId);
      const spoolDir = join(workDir, 'spool');
      mkdirSync(spoolDir, { recursive: true });
      const publicCaDir = this.runtime.writePublicCa(sessionId);
      const compiledDoubles = await this.compileDoubles(input.projectId, fields.doubles ?? []);
      const certsDir = join(workDir, 'certs');
      const tlsHosts = [
        'localhost',
        ...new Set(compiledDoubles.flatMap((item) => item.hosts ?? [])),
      ];
      const tlsCerts = tlsHosts.map((host) => {
        const issued = issueLeafCertificateFiles(ca, host, certsDir);
        return {
          host,
          certPath: `/gateway/config/certs/${issued.certPath.split(/[\\/]/).pop() ?? ''}`,
          keyPath: `/gateway/config/certs/${issued.keyPath.split(/[\\/]/).pop() ?? ''}`,
        };
      });
      const gatewayConfig: GatewayConfig = {
        doubles: compiledDoubles,
        caCertPath: '/gateway/ca/ca.pem',
        caKeyPath: '/gateway/ca/ca-key.pem',
        tlsCerts,
      };
      writeFileSync(join(workDir, 'gateway-config.json'), JSON.stringify(gatewayConfig), {
        mode: 0o644,
      });

      await this.docker([
        'network',
        'create',
        ...(isolation === 'hermetic' ? ['--internal'] : []),
        '--label',
        label,
        names.network,
      ]);
      createdContainers.push(`network:${names.network}`);

      await this.docker([
        'run',
        '-d',
        '--name',
        names.gateway,
        '--network',
        names.network,
        '--label',
        label,
        '-v',
        `${this.runtime.caDir()}:/gateway/ca:ro`,
        '-v',
        `${workDir}:/gateway/config:ro`,
        '-v',
        `${gatewayDist}:/gateway/app:ro`,
        '-v',
        `${spoolDir}:/gateway/spool`,
        '-e',
        'GATEWAY_PORT=8080',
        '-e',
        'GATEWAY_TLS_PORT=443',
        '-e',
        'GATEWAY_CONFIG_FILE=/gateway/config/gateway-config.json',
        '-e',
        'GATEWAY_CA_CERT=/gateway/ca/ca.pem',
        '-e',
        'GATEWAY_CA_KEY=/gateway/ca/ca-key.pem',
        '-e',
        'GATEWAY_SPOOL_FILE=/gateway/spool/invocations.jsonl',
        this.runtime.config.isolationGatewayImage,
        'node',
        '/gateway/app/cli/gateway.js',
      ]);
      createdContainers.push(names.gateway);
      const gatewayIp = (
        await this.docker([
          'inspect',
          '-f',
          '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
          names.gateway,
        ])
      ).trim();
      if (!gatewayIp) throw new Error('无法获取替身网关容器 IP');

      const containers: Array<Record<string, unknown>> = [
        {
          name: names.gateway,
          role: 'gateway',
          image: this.runtime.config.isolationGatewayImage,
          ip: gatewayIp,
        },
      ];
      const infraContext: Record<string, Record<string, string>> = {};
      const infraWaiters: Array<() => Promise<void>> = [];
      for (const infra of blueprint.infra ?? []) {
        const started = await this.startInfra(infra, sessionId, suffix, names.network);
        createdContainers.push(started.name);
        infraContext[infra] = started.context;
        infraWaiters.push(started.wait);
        containers.push({ name: started.name, role: infra });
      }

      const gatewayContext = {
        proxyUrl: `http://${gatewayIp}:8080`,
        proxyHost: gatewayIp,
        proxyPort: '8080',
        caCertPath: '/testmind/ca/ca.pem',
      };
      const userEnv = resolveBlueprintEnv(blueprint.sut.env ?? {}, {
        infra: infraContext,
        gateway: gatewayContext,
      });
      const autoEnv: Record<string, string> = {};
      if (infraContext.postgres?.url) {
        autoEnv.TESTMIND_DB_URL = infraContext.postgres.url;
        autoEnv.DATABASE_URL = infraContext.postgres.url;
      }
      if (infraContext.redis?.url) {
        autoEnv.TESTMIND_REDIS_URL = infraContext.redis.url;
        autoEnv.REDIS_URL = infraContext.redis.url;
      }
      if (infraContext.minio) {
        autoEnv.TESTMIND_S3_ENDPOINT = infraContext.minio.endpoint ?? '';
        autoEnv.TESTMIND_S3_ACCESS_KEY = infraContext.minio.accessKey ?? '';
        autoEnv.TESTMIND_S3_SECRET_KEY = infraContext.minio.secretKey ?? '';
        autoEnv.TESTMIND_S3_BUCKET = infraContext.minio.bucket ?? '';
      }
      const enforcedEnv: Record<string, string> = {
        HTTP_PROXY: gatewayContext.proxyUrl,
        HTTPS_PROXY: gatewayContext.proxyUrl,
        http_proxy: gatewayContext.proxyUrl,
        https_proxy: gatewayContext.proxyUrl,
        NO_PROXY: 'localhost,127.0.0.1,db,redis,minio',
        no_proxy: 'localhost,127.0.0.1,db,redis,minio',
        NODE_EXTRA_CA_CERTS: gatewayContext.caCertPath,
        SSL_CERT_FILE: gatewayContext.caCertPath,
        REQUESTS_CA_BUNDLE: gatewayContext.caCertPath,
        CURL_CA_BUNDLE: gatewayContext.caCertPath,
        GIT_SSL_CAINFO: gatewayContext.caCertPath,
      };
      const finalEnv: Record<string, string> = { ...autoEnv, ...userEnv, ...enforcedEnv };

      const doublesHosts = compiledDoubles.flatMap((item) => item.hosts ?? []);
      const runArgs: string[] = [
        'run',
        '-d',
        '--name',
        names.sut,
        '--network',
        names.network,
        '--label',
        label,
      ];
      for (const host of doublesHosts) {
        runArgs.push('--add-host', `${host}:${gatewayIp}`);
      }
      runArgs.push('-v', `${publicCaDir}:/testmind/ca:ro`);
      for (const volume of blueprint.sut.volumes ?? []) {
        runArgs.push(
          '-v',
          `${volume.hostPath}:${volume.containerPath}${volume.readOnly ? ':ro' : ''}`,
        );
      }
      for (const [key, value] of Object.entries(finalEnv)) {
        runArgs.push('-e', `${key}=${value}`);
      }
      runArgs.push(blueprint.sut.image);
      if (blueprint.sut.command && blueprint.sut.command.length > 0) {
        runArgs.push(...blueprint.sut.command);
      }
      await this.docker(runArgs, 60000);
      createdContainers.push(names.sut);
      containers.push({
        name: names.sut,
        role: 'sut',
        image: blueprint.sut.image,
        port: blueprint.sut.port ?? null,
      });

      for (const wait of infraWaiters) await wait();

      let baseUrl = environment.baseUrl ?? '';
      if (blueprint.sut.port) {
        let sutIp = '';
        let lastError = '';
        const ipDeadline = Date.now() + 8000;
        while (Date.now() < ipDeadline) {
          try {
            const ip = (
              await this.docker(
                [
                  'inspect',
                  '-f',
                  '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
                  names.sut,
                ],
                5000,
              )
            ).trim();
            if (ip) {
              sutIp = ip;
              break;
            }
            lastError = '容器尚未分配网络地址';
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
          }
          await sleep(200);
        }
        if (!sutIp) {
          throw new Error(
            `无法获取被测系统容器 IP（${lastError.slice(0, 300)}）：${await this.dockerLogs(names.sut)}`,
          );
        }
        baseUrl = `http://${sutIp}:${blueprint.sut.port}`;
        const timeoutSec = Math.min(
          600,
          Math.max(
            5,
            blueprint.sut.startTimeoutSec ?? this.runtime.config.isolationStartTimeoutSec ?? 60,
          ),
        );
        const healthUrl = `${baseUrl}${blueprint.sut.healthPath ?? '/'}`;
        const deadline = Date.now() + timeoutSec * 1000;
        let ready = false;
        while (Date.now() < deadline) {
          try {
            const state = (
              await this.docker(['inspect', '-f', '{{.State.Status}}', names.sut], 5000)
            ).trim();
            if (state === 'exited' || state === 'dead') {
              throw new Error(
                `被测系统容器已退出（${state}）：${await this.dockerLogs(names.sut)}`,
              );
            }
            const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
            if (response.status < 500) {
              ready = true;
              break;
            }
            lastError = `HTTP ${response.status}`;
          } catch (error) {
            if (String(error).includes('容器已退出')) throw error;
            lastError = error instanceof Error ? error.message : String(error);
          }
          await sleep(500);
        }
        if (!ready) {
          throw new Error(
            `被测系统在 ${timeoutSec} 秒内未就绪（${healthUrl}：${lastError}）${await this.dockerLogs(names.sut)}`,
          );
        }
      }

      const endpoints = {
        baseUrl,
        gatewayUrl: `http://${gatewayIp}:8080`,
        proxyUrl: gatewayContext.proxyUrl,
        infra: infraContext,
        doubles: compiledDoubles.map((item) => ({ slug: item.slug, hosts: item.hosts })),
        durationMs: Date.now() - startedAt,
      };
      const expiresAt =
        (input.trigger ?? 'run') === 'manual'
          ? new Date(Date.now() + Math.max(60, blueprint.keepAliveSeconds ?? 600) * 1000)
          : null;
      const [running] = await this.db.db
        .update(environmentSessions)
        .set({
          status: 'running',
          containers,
          endpoints,
          startedAt: new Date(),
          expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(environmentSessions.id, sessionId))
        .returning();
      return running;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(
        { err: error, sessionId, projectId: input.projectId },
        'managed environment start failed',
      );
      await this.cleanupDocker(createdContainers, names.network);
      const [failed] = await this.db.db
        .update(environmentSessions)
        .set({
          status: 'failed',
          error: message.slice(0, 1500),
          stoppedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(environmentSessions.id, sessionId))
        .returning();
      return failed ?? { ...created, status: 'failed', error: message };
    }
  }

  private async cleanupDocker(containers: string[], network: string): Promise<void> {
    for (const item of [...containers].reverse()) {
      try {
        if (item.startsWith('network:')) continue;
        await this.docker(['rm', '-f', item], 15000);
      } catch {
        // best effort
      }
    }
    try {
      await this.docker(['network', 'rm', network], 15000);
    } catch {
      // best effort
    }
  }

  /** Reads invocation events written by the gateway container and persists them. */
  async flushSpool(
    sessionId: string,
    context?: { runId?: string | null; environmentId?: string | null },
  ): Promise<number> {
    const spoolFile = join(this.runtime.sessionDir(sessionId), 'spool', 'invocations.jsonl');
    if (!existsSync(spoolFile)) return 0;
    const [row] = await this.db.db
      .select()
      .from(environmentSessions)
      .where(eq(environmentSessions.id, sessionId))
      .limit(1);
    if (!row) return 0;
    const processing = `${spoolFile}.${Date.now()}.processing`;
    try {
      renameSync(spoolFile, processing);
    } catch {
      return 0;
    }
    let count = 0;
    try {
      const lines = readFileSync(processing, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 5000);
      for (const line of lines) {
        try {
          const event = JSON.parse(line) as InvocationEvent;
          await this.doubles.recordEvent(row.projectId, event, {
            runId: context?.runId ?? row.runId ?? null,
            environmentId: context?.environmentId ?? row.environmentId,
          });
          count += 1;
        } catch (error) {
          logger.warn({ err: error, sessionId }, 'failed to parse spooled invocation');
        }
      }
    } finally {
      try {
        unlinkSync(processing);
      } catch {
        // ignore
      }
    }
    return count;
  }

  /** Stops a session: flushes invocation spool, removes containers and network. */
  async stopSession(
    projectId: string,
    sessionId: string,
    options?: { skipFetch?: boolean },
  ): Promise<SessionRow> {
    const row = options?.skipFetch
      ? ((
          await this.db.db
            .select()
            .from(environmentSessions)
            .where(eq(environmentSessions.id, sessionId))
            .limit(1)
        )[0] as SessionRow | undefined)
      : await this.getSession(projectId, sessionId);
    if (!row) throw notFound('环境会话不存在');
    if (row.status === 'stopped') return row;
    await this.flushSpool(sessionId).catch((error) => {
      logger.warn({ err: error, sessionId }, 'failed to flush spool before stop');
    });
    const containerNames = (row.containers ?? [])
      .map((item) => item.name)
      .filter((name): name is string => typeof name === 'string');
    await this.cleanupDocker(containerNames, row.network);
    const [stopped] = await this.db.db
      .update(environmentSessions)
      .set({ status: 'stopped', stoppedAt: new Date(), updatedAt: new Date() })
      .where(eq(environmentSessions.id, sessionId))
      .returning();
    return stopped ?? row;
  }

  /** Stops all running/starting sessions of a project before the project is deleted. */
  async stopActiveSessionsForProject(projectId: string): Promise<void> {
    const rows = await this.db.db
      .select({ id: environmentSessions.id })
      .from(environmentSessions)
      .where(
        and(
          eq(environmentSessions.projectId, projectId),
          inArray(environmentSessions.status, ['starting', 'running']),
        ),
      );
    for (const row of rows) {
      await this.stopSession(projectId, row.id).catch((error) => {
        logger.warn(
          { err: error, sessionId: row.id, projectId },
          'failed to stop managed environment session for project deletion',
        );
      });
    }
  }

  async sweepExpired(): Promise<void> {
    if (this.sweeperRunning) return;
    this.sweeperRunning = true;
    try {
      const now = new Date();
      const stale = await this.db.db
        .select()
        .from(environmentSessions)
        .where(
          and(
            or(
              eq(environmentSessions.status, 'running'),
              eq(environmentSessions.status, 'starting'),
            ),
            isNotNull(environmentSessions.expiresAt),
            lte(environmentSessions.expiresAt, now),
          ),
        )
        .limit(20);
      for (const row of stale) {
        logger.info({ sessionId: row.id }, 'stopping expired environment session');
        await this.stopSession(row.projectId, row.id).catch((error) => {
          logger.warn({ err: error, sessionId: row.id }, 'failed to stop expired session');
        });
      }
    } finally {
      this.sweeperRunning = false;
    }
  }
}
