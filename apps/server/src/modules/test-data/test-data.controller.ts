import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { DataDashboardService } from './data-dashboard.service';
import { DataFixturesService } from './data-fixtures.service';
import { DataLifecycleService } from './data-lifecycle.service';
import { DataReadinessService } from './data-readiness.service';
import { DataResourcesService } from './data-resources.service';
import { DataSeedScriptsService } from './data-seed-scripts.service';
import { DataSourcesService } from './data-sources.service';

const sourceConfigSchema = z
  .object({
    host: z.string().max(300).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    database: z.string().max(200).optional(),
    user: z.string().max(200).optional(),
    password: z.string().max(500).optional(),
    ssl: z.boolean().optional(),
    allowTables: z.array(z.string().max(200)).max(200).optional(),
    connectTimeoutMs: z.number().int().min(100).max(120000).optional(),
    queryTimeoutMs: z.number().int().min(100).max(60000).optional(),
  })
  .optional();

const createDataSourceSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.enum(['postgres', 'mysql']).optional(),
  config: sourceConfigSchema,
});

const updateDataSourceSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  type: z.enum(['postgres', 'mysql']).optional(),
  config: sourceConfigSchema,
});

@ApiTags('data-sources')
@Controller('projects/:projectId/data-sources')
@UseGuards(ProjectRoleGuard)
export class DataSourcesController {
  constructor(private readonly sources: DataSourcesService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.sources.list(projectId) };
  }

  @Post()
  @RequireRole('admin')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.sources.create(projectId, user, parseInput(createDataSourceSchema, body));
  }

  @Patch(':sourceId')
  @RequireRole('admin')
  async update(
    @Param('projectId') projectId: string,
    @Param('sourceId') sourceId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.sources.update(projectId, user, sourceId, parseInput(updateDataSourceSchema, body));
  }

  @Delete(':sourceId')
  @RequireRole('admin')
  async remove(
    @Param('projectId') projectId: string,
    @Param('sourceId') sourceId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.sources.remove(projectId, user, sourceId);
  }

  @Post(':sourceId/test-connection')
  @RequireRole('admin')
  async testConnection(
    @Param('projectId') projectId: string,
    @Param('sourceId') sourceId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.sources.testConnection(projectId, sourceId, user);
  }
}

const resourceValidationSchema = z
  .object({
    nonEmpty: z.boolean().optional(),
    type: z.enum(['string', 'number']).optional(),
    regex: z.string().max(500).optional(),
    maxLength: z.number().int().min(1).max(100000).optional(),
  })
  .optional();

const createResourceSchema = z.object({
  name: z.string().min(1).max(150),
  description: z.string().max(2000).optional(),
  type: z.enum(['static', 'generator', 'sql', 'http']),
  config: z.record(z.string(), z.unknown()).optional(),
  value: z.string().max(10000).optional(),
  validation: resourceValidationSchema,
  sensitive: z.boolean().optional(),
  cacheTtlSeconds: z.number().int().min(0).max(86400).optional(),
  enabled: z.boolean().optional(),
  sourceId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
});

const updateResourceSchema = z.object({
  name: z.string().min(1).max(150).optional(),
  description: z.string().max(2000).optional(),
  type: z.enum(['static', 'generator', 'sql', 'http']).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  value: z.string().max(10000).optional(),
  validation: resourceValidationSchema,
  sensitive: z.boolean().optional(),
  cacheTtlSeconds: z.number().int().min(0).max(86400).optional(),
  enabled: z.boolean().optional(),
  sourceId: z.string().uuid().nullable().optional(),
  templateId: z.string().uuid().nullable().optional(),
});

const templateSchema = z.object({
  key: z.string().min(1).max(150),
  description: z.string().max(2000).optional(),
  type: z.enum(['static', 'generator', 'sql', 'http']).optional(),
  validation: z.record(z.string(), z.unknown()).optional(),
  sensitive: z.boolean().optional(),
});

@ApiTags('data-resources')
@Controller('projects/:projectId')
@UseGuards(ProjectRoleGuard)
export class DataResourcesController {
  constructor(private readonly resources: DataResourcesService) {}

  @Get('environments/:environmentId/data-resources')
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Param('environmentId') environmentId: string) {
    return { items: await this.resources.list(projectId, environmentId) };
  }

  @Post('environments/:environmentId/data-resources')
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.resources.create(
      projectId,
      environmentId,
      user,
      parseInput(createResourceSchema, body),
    );
  }

  @Patch('environments/:environmentId/data-resources/:resourceId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Param('resourceId') resourceId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.resources.update(
      projectId,
      environmentId,
      resourceId,
      user,
      parseInput(updateResourceSchema, body),
    );
  }

  @Delete('environments/:environmentId/data-resources/:resourceId')
  @RequireRole('member')
  async remove(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Param('resourceId') resourceId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.resources.remove(projectId, environmentId, resourceId, user);
  }

  @Post('environments/:environmentId/data-resources/:resourceId/preview')
  @RequireRole('member')
  async preview(
    @Param('projectId') projectId: string,
    @Param('environmentId') environmentId: string,
    @Param('resourceId') resourceId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.resources.preview(projectId, environmentId, resourceId, user);
  }

  @Get('data-resource-templates')
  @RequireRole('viewer')
  async listTemplates(@Param('projectId') projectId: string) {
    return { items: await this.resources.listTemplates(projectId) };
  }

  @Post('data-resource-templates')
  @RequireRole('member')
  async createTemplate(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.resources.createTemplate(projectId, user, parseInput(templateSchema, body));
  }

  @Patch('data-resource-templates/:templateId')
  @RequireRole('member')
  async updateTemplate(
    @Param('projectId') projectId: string,
    @Param('templateId') templateId: string,
    @Body() body: unknown,
  ) {
    return this.resources.updateTemplate(
      projectId,
      templateId,
      parseInput(templateSchema.partial(), body),
    );
  }

  @Delete('data-resource-templates/:templateId')
  @RequireRole('member')
  async removeTemplate(
    @Param('projectId') projectId: string,
    @Param('templateId') templateId: string,
  ) {
    return this.resources.removeTemplate(projectId, templateId);
  }
}

const fixtureSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  config: z.unknown().optional(),
  source: z.enum(['human', 'ai']).optional(),
  confidence: z.number().min(0).max(1).optional(),
  rationale: z.string().max(5000).optional(),
});

const fixtureTestRunSchema = z.object({
  environmentId: z.string().uuid(),
});

const fixtureImportSchema = z.object({
  format: z.string().min(1),
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  config: z.unknown(),
  rationale: z.string().max(5000).optional(),
});

@ApiTags('data-fixtures')
@Controller('projects/:projectId/data-fixtures')
@UseGuards(ProjectRoleGuard)
export class DataFixturesController {
  constructor(private readonly fixtures: DataFixturesService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const parsed = parseInput(
      z.object({
        status: z.string().optional(),
        source: z.string().optional(),
        q: z.string().optional(),
      }),
      { status: query.status, source: query.source, q: query.q },
    );
    return { items: await this.fixtures.list(projectId, parsed) };
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.fixtures.create(projectId, user, parseInput(fixtureSchema, body));
  }

  @Post('import')
  @RequireRole('member')
  async importTemplate(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.fixtures.importFixture(projectId, user, parseInput(fixtureImportSchema, body));
  }

  @Get(':fixtureId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('fixtureId') fixtureId: string) {
    return this.fixtures.getDetail(projectId, fixtureId);
  }

  @Patch(':fixtureId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.fixtures.update(projectId, fixtureId, user, parseInput(fixtureSchema, body));
  }

  @Post(':fixtureId/approve')
  @RequireRole('member')
  async approve(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.fixtures.approve(projectId, fixtureId, user);
  }

  @Post(':fixtureId/archive')
  @RequireRole('member')
  async archive(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.fixtures.archive(projectId, fixtureId, user);
  }

  @Delete(':fixtureId')
  @RequireRole('member')
  async remove(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.fixtures.remove(projectId, fixtureId, user);
  }

  @Post(':fixtureId/test-run')
  @RequireRole('member')
  async testRun(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(fixtureTestRunSchema, body ?? {});
    return this.fixtures.testRun(projectId, fixtureId, input.environmentId, user);
  }

  @Get(':fixtureId/versions')
  @RequireRole('viewer')
  async versions(@Param('projectId') projectId: string, @Param('fixtureId') fixtureId: string) {
    return { items: await this.fixtures.listVersions(projectId, fixtureId) };
  }

  @Get(':fixtureId/runs')
  @RequireRole('viewer')
  async runs(@Param('projectId') projectId: string, @Param('fixtureId') fixtureId: string) {
    return { items: await this.fixtures.listRunsForFixture(projectId, fixtureId) };
  }

  @Get(':fixtureId/export')
  @RequireRole('viewer')
  async exportFixture(
    @Param('projectId') projectId: string,
    @Param('fixtureId') fixtureId: string,
  ) {
    return this.fixtures.exportFixture(projectId, fixtureId);
  }
}

const seedScriptSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  environmentId: z.string().uuid().nullable().optional(),
  config: z
    .object({
      sourceId: z.string().uuid().optional(),
      sql: z.string().max(100000).optional(),
      teardownSql: z.string().max(100000).optional(),
      params: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

@ApiTags('data-seed-scripts')
@Controller('projects/:projectId/data-seed-scripts')
@UseGuards(ProjectRoleGuard)
export class DataSeedScriptsController {
  constructor(private readonly seeds: DataSeedScriptsService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.seeds.list(projectId) };
  }

  @Post()
  @RequireRole('admin')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.seeds.create(projectId, user, parseInput(seedScriptSchema, body));
  }

  @Patch(':scriptId')
  @RequireRole('admin')
  async update(
    @Param('projectId') projectId: string,
    @Param('scriptId') scriptId: string,
    @Body() body: unknown,
  ) {
    return this.seeds.update(projectId, scriptId, parseInput(seedScriptSchema, body));
  }

  @Post(':scriptId/approve')
  @RequireRole('admin')
  async approve(
    @Param('projectId') projectId: string,
    @Param('scriptId') scriptId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.seeds.approve(projectId, scriptId, user);
  }

  @Post(':scriptId/archive')
  @RequireRole('admin')
  async archive(
    @Param('projectId') projectId: string,
    @Param('scriptId') scriptId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.seeds.archive(projectId, scriptId, user);
  }

  @Delete(':scriptId')
  @RequireRole('admin')
  async remove(
    @Param('projectId') projectId: string,
    @Param('scriptId') scriptId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.seeds.remove(projectId, scriptId, user);
  }

  @Post(':scriptId/execute')
  @RequireRole('admin')
  async execute(
    @Param('projectId') projectId: string,
    @Param('scriptId') scriptId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(
      z.object({
        environmentId: z.string().uuid(),
        phase: z.enum(['setup', 'teardown']).optional(),
      }),
      body ?? {},
    );
    return this.seeds.execute(projectId, scriptId, input.environmentId, {
      phase: input.phase ?? 'setup',
      actorId: user.id,
    });
  }
}

@ApiTags('data-lifecycle')
@Controller('projects/:projectId/data-cleanup-jobs')
@UseGuards(ProjectRoleGuard)
export class DataLifecycleController {
  constructor(private readonly lifecycle: DataLifecycleService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const status = typeof query.status === 'string' ? query.status : undefined;
    return { items: await this.lifecycle.listJobs(projectId, status) };
  }

  @Post('process')
  @RequireRole('member')
  async process() {
    const processed = await this.lifecycle.processDueJobs();
    return { processed };
  }

  @Post(':jobId/retry')
  @RequireRole('member')
  async retry(@Param('projectId') projectId: string, @Param('jobId') jobId: string) {
    return this.lifecycle.retryJob(projectId, jobId, true);
  }
}

const preflightSchema = z.object({
  caseIds: z.array(z.string().uuid()).max(500).optional(),
  suiteId: z.string().uuid().optional(),
  planId: z.string().uuid().optional(),
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
});

@ApiTags('test-data-readiness')
@Controller('projects/:projectId')
@UseGuards(ProjectRoleGuard)
export class DataReadinessController {
  constructor(
    private readonly readiness: DataReadinessService,
    private readonly dashboard: DataDashboardService,
  ) {}

  @Post('runs/preflight')
  @RequireRole('viewer')
  async preflight(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.readiness.preflight(projectId, parseInput(preflightSchema, body ?? {}));
  }

  @Get('test-cases/:caseId/data-readiness')
  @RequireRole('viewer')
  async caseReadiness(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseInput(
      z.object({
        environmentId: z.string().uuid().optional(),
        dataSetId: z.string().uuid().optional(),
      }),
      { environmentId: query.environmentId, dataSetId: query.dataSetId },
    );
    return this.readiness.getCaseReadiness(
      projectId,
      caseId,
      parsed.environmentId,
      parsed.dataSetId,
    );
  }

  @Get('data-dashboard')
  @RequireRole('viewer')
  async dataDashboard(@Param('projectId') projectId: string) {
    return this.dashboard.getDashboard(projectId);
  }
}
