import { join } from 'node:path';
import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { DoubleTemplate } from '@testmind/core';
import { normalizeDoubleConfig } from '@testmind/core';
import {
  createGatewayState,
  type GatewayConfig,
  type InvocationEvent,
  type RunningGateway,
  startGatewayServer,
} from '@testmind/stub-gateway';
import { eq } from 'drizzle-orm';
import { DbService } from '../../db/db.service';
import { dependencyDoubles } from '../../db/schema';
import { logger } from '../../logger';
import { DoublesService } from './doubles.service';
import { IsolationRuntimeService } from './isolation-runtime.service';

/**
 * In-process gateway listener (default port 18085). It lets an attached environment's SUT point
 * HTTP_PROXY/HTTPS_PROXY at TestMind, and enables host-based stub routing without containers.
 */
@Injectable()
export class GatewayRuntimeService implements OnModuleInit, OnModuleDestroy {
  private running: RunningGateway | null = null;
  private slugProjects = new Map<string, string>();

  constructor(
    private readonly db: DbService,
    private readonly doubles: DoublesService,
    private readonly runtime: IsolationRuntimeService,
  ) {}

  async onModuleInit(): Promise<void> {
    const port = this.runtime.config.isolationGatewayPort;
    if (!Number.isFinite(port) || port <= 0) return;
    let ca: { certPath: string; keyPath: string } | null = null;
    try {
      ca = this.runtime.ensureCa();
    } catch (error) {
      logger.warn({ err: error }, 'isolation gateway TLS interception disabled (CA unavailable)');
    }
    try {
      this.running = await startGatewayServer({
        port,
        host: '0.0.0.0',
        getConfig: () => this.loadConfig(),
        report: (event) => this.report(event),
        state: createGatewayState(),
        ca,
        tlsWorkDir: join(this.runtime.baseDir, 'gateway-certs'),
        log: (message, meta) => logger.warn({ ...meta }, `isolation gateway: ${message}`),
      });
      logger.info({ port: this.running.port }, 'isolation gateway listener started');
    } catch (error) {
      logger.warn(
        { err: error, port },
        'failed to start isolation gateway listener; endpoint override via /api/stub still works',
      );
    }
  }

  onModuleDestroy(): void {
    void this.running?.close().catch(() => undefined);
    this.running = null;
  }

  private async loadConfig(): Promise<GatewayConfig> {
    const rows = await this.db.db
      .select()
      .from(dependencyDoubles)
      .where(eq(dependencyDoubles.status, 'approved'));
    const projects = new Map<string, string>();
    const doubles = rows.map((row) => {
      projects.set(row.slug, row.projectId);
      return {
        slug: row.slug,
        name: row.name,
        template: (row.template as DoubleTemplate) ?? 'http_stub',
        hosts: Array.isArray(row.hosts) ? row.hosts : [],
        config: normalizeDoubleConfig(row.config),
      };
    });
    this.slugProjects = projects;
    return { doubles };
  }

  private async report(event: InvocationEvent): Promise<void> {
    const projectId = event.doubleSlug ? this.slugProjects.get(event.doubleSlug) : undefined;
    if (!projectId) {
      if (event.kind === 'egress_blocked') {
        logger.warn(
          { host: event.host, method: event.method, path: event.path },
          'isolation gateway blocked undeclared egress',
        );
      }
      return;
    }
    await this.doubles.recordEvent(projectId, event);
  }
}
