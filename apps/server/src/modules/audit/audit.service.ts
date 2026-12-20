import { Global, Injectable, Module } from '@nestjs/common';
import { uuidv7 } from '@testmind/shared';
import { count, desc, eq } from 'drizzle-orm';
import { notFound } from '../../common/errors';
import { DbService } from '../../db/db.service';
import { auditLogs, projects } from '../../db/schema';
import { logger } from '../../logger';

export interface AuditEntry {
  projectId?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  action: string;
  resourceType?: string | null;
  resourceId?: string | null;
  detail?: Record<string, unknown>;
  requestId?: string | null;
  ip?: string | null;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DbService) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.db.db.insert(auditLogs).values({
        id: uuidv7(),
        projectId: entry.projectId ?? null,
        actorId: entry.actorId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        resourceType: entry.resourceType ?? null,
        resourceId: entry.resourceId ?? null,
        detail: entry.detail ?? {},
        requestId: entry.requestId ?? null,
        ip: entry.ip ?? null,
      });
    } catch (error) {
      logger.warn({ err: error }, 'failed to write audit log');
    }
  }

  async list(projectId: string, page: number, pageSize: number, offset: number) {
    const [project] = await this.db.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project) {
      throw notFound('Project not found');
    }
    const [totalRow] = await this.db.db
      .select({ value: count() })
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId));
    const items = await this.db.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.projectId, projectId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(pageSize)
      .offset(offset);
    return { items, total: Number(totalRow?.value ?? 0), page, pageSize };
  }
}

@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
