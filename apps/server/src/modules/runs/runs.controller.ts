import {
  Body,
  Controller,
  Delete,
  Get,
  type MessageEvent,
  Param,
  Patch,
  Post,
  Query,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { CurrentUser, Public, RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { RunsService } from './runs.service';

const suiteTypeSchema = z.enum(['smoke', 'regression', 'custom']);

const createSuiteSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  type: suiteTypeSchema.optional(),
  caseIds: z.array(z.string().uuid()).max(500).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  defaultDataSetId: z.string().uuid().nullable().optional(),
});

const updateSuiteSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  type: suiteTypeSchema.optional(),
  caseIds: z.array(z.string().uuid()).max(500).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  defaultDataSetId: z.string().uuid().nullable().optional(),
});

const runSuiteSchema = z.object({
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  name: z.string().min(1).max(200).optional(),
});

const runPlanSchema = z.object({
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  name: z.string().min(1).max(200).optional(),
  timeoutMs: z.number().int().min(100).max(120000).optional(),
  retries: z.number().int().min(0).max(3).optional(),
});

const createDataSetSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).max(1000).optional(),
});

const updateDataSetSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).max(1000).optional(),
});

const createRunSchema = z.object({
  suiteId: z.string().uuid().optional(),
  caseIds: z.array(z.string().uuid()).max(500).optional(),
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  name: z.string().min(1).max(200).optional(),
  timeoutMs: z.number().int().min(100).max(120000).optional(),
  retries: z.number().int().min(0).max(3).optional(),
});

@ApiTags('test-suites')
@Controller('projects/:projectId/suites')
@UseGuards(ProjectRoleGuard)
export class SuitesController {
  constructor(private readonly runs: RunsService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.runs.listSuites(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.runs.createSuite(projectId, user.id, parseInput(createSuiteSchema, body));
  }

  @Get(':suiteId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('suiteId') suiteId: string) {
    return this.runs.getSuite(projectId, suiteId);
  }

  @Patch(':suiteId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('suiteId') suiteId: string,
    @Body() body: unknown,
  ) {
    return this.runs.updateSuite(projectId, suiteId, parseInput(updateSuiteSchema, body));
  }

  @Delete(':suiteId')
  @RequireRole('member')
  async remove(@Param('projectId') projectId: string, @Param('suiteId') suiteId: string) {
    await this.runs.deleteSuite(projectId, suiteId);
    return { ok: true };
  }

  @Post(':suiteId/run')
  @RequireRole('member')
  async run(
    @Param('projectId') projectId: string,
    @Param('suiteId') suiteId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(runSuiteSchema, body ?? {});
    return this.runs.runSuite(projectId, user.id, suiteId, input);
  }
}

@ApiTags('test-data-sets')
@Controller('projects/:projectId/data-sets')
@UseGuards(ProjectRoleGuard)
export class DataSetsController {
  constructor(private readonly runs: RunsService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.runs.listDataSets(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.runs.createDataSet(projectId, parseInput(createDataSetSchema, body));
  }

  @Get(':dataSetId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('dataSetId') dataSetId: string) {
    return this.runs.getDataSet(projectId, dataSetId);
  }

  @Patch(':dataSetId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('dataSetId') dataSetId: string,
    @Body() body: unknown,
  ) {
    return this.runs.updateDataSet(projectId, dataSetId, parseInput(updateDataSetSchema, body));
  }

  @Delete(':dataSetId')
  @RequireRole('member')
  async remove(@Param('projectId') projectId: string, @Param('dataSetId') dataSetId: string) {
    await this.runs.deleteDataSet(projectId, dataSetId);
    return { ok: true };
  }
}

@ApiTags('test-runs')
@Controller('projects/:projectId/runs')
@UseGuards(ProjectRoleGuard)
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.runs.createRun(projectId, user.id, parseInput(createRunSchema, body ?? {}));
  }

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        suiteId: z.string().uuid().optional(),
        planId: z.string().uuid().optional(),
        type: z.string().optional(),
      }),
      { status: query.status, suiteId: query.suiteId, planId: query.planId, type: query.type },
    );
    const result = await this.runs.listRuns(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get(':runId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.runs.getRunDetail(projectId, runId);
  }

  @Get(':runId/report')
  @RequireRole('viewer')
  async report(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.runs.getReport(projectId, runId);
  }

  @Get(':runId/results')
  @RequireRole('viewer')
  async results(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return { items: await this.runs.listResults(projectId, runId) };
  }

  @Get(':runId/fixture-runs')
  @RequireRole('viewer')
  async fixtureRuns(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @Query('resultId') resultId?: string,
  ) {
    return { items: await this.runs.listFixtureRuns(projectId, runId, resultId) };
  }

  @Get(':runId/results/:resultId/artifact')
  @RequireRole('viewer')
  async artifact(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @Param('resultId') resultId: string,
  ) {
    return this.runs.getRunArtifact(projectId, runId, resultId);
  }

  @Post(':runId/cancel')
  @RequireRole('member')
  async cancel(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.runs.cancelRun(projectId, runId);
  }

  @Post(':runId/retry')
  @RequireRole('member')
  async retry(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.runs.retryRun(projectId, user.id, runId);
  }

  @Post(':runId/retry-blocked')
  @RequireRole('member')
  async retryBlocked(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.runs.retryBlockedRun(projectId, user.id, runId);
  }

  @Post(':runId/share')
  @RequireRole('member')
  async share(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.runs.createShare(projectId, runId);
  }

  @Delete(':runId/share')
  @RequireRole('member')
  async revokeShare(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.runs.revokeShare(projectId, runId);
  }

  @Sse(':runId/events')
  @RequireRole('viewer')
  events(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;

      const poll = async () => {
        if (stopped) return;
        try {
          const run = await this.runs.getRunDetail(projectId, runId);
          subscriber.next({
            data: JSON.stringify({
              id: run.id,
              status: run.status,
              stats: run.stats,
              error: run.error,
              startedAt: run.startedAt,
              finishedAt: run.finishedAt,
            }),
          } as MessageEvent);
          if (['succeeded', 'failed', 'cancelled', 'blocked'].includes(run.status)) {
            stopped = true;
            subscriber.complete();
            return;
          }
        } catch (error) {
          subscriber.error(error);
          return;
        }
        timer = setTimeout(() => void poll(), 500);
      };

      void poll();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    });
  }
}

@ApiTags('test-plan-runs')
@Controller('projects/:projectId/test-plans')
@UseGuards(ProjectRoleGuard)
export class PlanRunsController {
  constructor(private readonly runs: RunsService) {}

  @Get(':planId/runs')
  @RequireRole('viewer')
  async list(
    @Param('projectId') projectId: string,
    @Param('planId') planId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.runs.listPlanRuns(projectId, planId, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Post(':planId/runs')
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @Param('planId') planId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(runPlanSchema, body ?? {});
    return this.runs.createPlanRun(projectId, user.id, planId, input);
  }
}

@ApiTags('public-reports')
@Controller('public/runs')
export class PublicRunsController {
  constructor(private readonly runs: RunsService) {}

  @Public()
  @Get(':shareToken')
  async get(@Param('shareToken') shareToken: string) {
    return this.runs.getSharedReport(shareToken);
  }
}
