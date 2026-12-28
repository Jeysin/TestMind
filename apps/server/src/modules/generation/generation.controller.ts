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
  Res,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { GenerationService } from './generation.service';

const createTaskSchema = z.object({
  type: z.enum([
    'test_plan',
    'api_cases',
    'test_suites',
    'test_data_sets',
    'business_flows',
    'endpoint_schemas',
    'data_fixtures',
    'data_binding_suggestions',
    'case_data_requirements_backfill',
    'managed_environment',
  ]),
  planId: z.string().uuid().optional(),
  modelId: z.string().uuid().optional(),
  environmentId: z.string().uuid().optional(),
  caseIds: z.array(z.string().uuid()).max(200).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  requirement: z.record(z.string(), z.unknown()).optional(),
  prompt: z.string().max(2000).optional(),
  locale: z.enum(SUPPORTED_LOCALES).optional(),
  mode: z.enum(['full', 'fill_gaps']).optional(),
  cellKeys: z.array(z.string().min(1).max(600)).max(500).optional(),
  endpointRefs: z.array(z.string().trim().min(1).max(600)).max(1000).optional(),
});

const createPlanSchema = z.object({
  name: z.string().trim().min(1).max(200),
  summary: z.string().max(2000).optional(),
  riskLevel: z.enum(['high', 'medium', 'low']).optional(),
  scope: z.object({ endpoints: z.array(z.string()), excluded: z.array(z.string()) }).optional(),
  strategy: z
    .object({
      approach: z.string(),
      scenarios: z.array(z.string()),
      notes: z.array(z.string()).optional(),
    })
    .optional(),
  passCriteria: z
    .object({
      minPassRate: z.number(),
      minCoverage: z.number(),
      maxHighRiskFailures: z.number(),
    })
    .optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  defaultDataSetId: z.string().uuid().nullable().optional(),
});

const createCaseSchema = z.object({
  name: z.string().trim().min(1).max(300),
  description: z.string().max(5000).optional(),
  method: z.string().trim().min(1).max(12),
  path: z.string().trim().min(1).max(500),
  scenario: z.string().trim().min(1).max(40).optional(),
  request: z.record(z.string(), z.unknown()).optional(),
  assertions: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
  variables: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
  dataRequirements: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
  scripts: z
    .object({
      pre: z.string().max(20000).optional(),
      post: z.string().max(20000).optional(),
    })
    .optional(),
  extractions: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
  planId: z.string().uuid().optional(),
  planIds: z.array(z.string().uuid()).max(50).optional(),
});

const updatePlanSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  scope: z.object({ endpoints: z.array(z.string()), excluded: z.array(z.string()) }).optional(),
  riskLevel: z.enum(['high', 'medium', 'low']).optional(),
  strategy: z
    .object({
      approach: z.string(),
      scenarios: z.array(z.string()),
      notes: z.array(z.string()).optional(),
    })
    .optional(),
  passCriteria: z
    .object({
      minPassRate: z.number(),
      minCoverage: z.number(),
      maxHighRiskFailures: z.number(),
    })
    .optional(),
  summary: z.string().max(2000).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  defaultDataSetId: z.string().uuid().nullable().optional(),
});

const updateCaseSchema = z.object({
  name: z.string().min(1).max(300).optional(),
  description: z.string().max(5000).optional(),
  method: z.string().min(1).max(12).optional(),
  path: z.string().min(1).max(500).optional(),
  request: z.record(z.string(), z.unknown()).optional(),
  assertions: z.array(z.record(z.string(), z.unknown())).optional(),
  variables: z.array(z.record(z.string(), z.unknown())).optional(),
  dataRequirements: z.array(z.record(z.string(), z.unknown())).optional(),
  fixtureIds: z.array(z.string().uuid()).max(50).optional(),
  scenario: z.string().min(1).max(40).optional(),
  confidence: z.number().min(0).max(1).optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
  scripts: z
    .object({
      pre: z.string().max(20000).optional(),
      post: z.string().max(20000).optional(),
    })
    .optional(),
  extractions: z.array(z.record(z.string(), z.unknown())).optional(),
  changeSummary: z.string().max(500).optional(),
  planId: z.string().uuid().nullable().optional(),
  planIds: z.array(z.string().uuid()).max(50).nullable().optional(),
});

const attachCasesSchema = z.object({
  caseIds: z.array(z.string().uuid()).min(1).max(500),
});

const rollbackSchema = z.object({
  version: z.number().int().min(1),
});

const bulkApproveSchema = z.object({
  caseIds: z.array(z.string().uuid()).optional(),
});

@ApiTags('generation')
@Controller('projects/:projectId/generation-tasks')
@UseGuards(ProjectRoleGuard)
export class GenerationController {
  constructor(private readonly generation: GenerationService) {}

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(createTaskSchema, body);
    return this.generation.createTask(projectId, user.id, input);
  }

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.generation.listTasks(projectId) };
  }

  @Get(':taskId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('taskId') taskId: string) {
    return this.generation.getTask(projectId, taskId);
  }

  @Post(':taskId/cancel')
  @RequireRole('member')
  async cancel(@Param('projectId') projectId: string, @Param('taskId') taskId: string) {
    return this.generation.cancelTask(projectId, taskId);
  }

  @Post(':taskId/retry')
  @RequireRole('member')
  async retry(@Param('projectId') projectId: string, @Param('taskId') taskId: string) {
    return this.generation.retryTask(projectId, taskId);
  }

  @Sse(':taskId/events')
  @RequireRole('viewer')
  events(
    @Param('projectId') projectId: string,
    @Param('taskId') taskId: string,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;

      const poll = async () => {
        if (stopped) return;
        try {
          const task = await this.generation.getTask(projectId, taskId);
          subscriber.next({ data: JSON.stringify(task) } as MessageEvent);
          if (['succeeded', 'failed', 'cancelled'].includes(task.status)) {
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

@ApiTags('test-plans')
@Controller('projects/:projectId/test-plans')
@UseGuards(ProjectRoleGuard)
export class TestPlansController {
  constructor(private readonly generation: GenerationService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.generation.listPlans(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.generation.createPlan(projectId, user.id, parseInput(createPlanSchema, body));
  }

  @Get(':planId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    return this.generation.getPlan(projectId, planId);
  }

  @Patch(':planId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
  ) {
    return this.generation.updatePlan(projectId, planId, parseInput(updatePlanSchema, body));
  }

  @Post(':planId/approve')
  @RequireRole('member')
  async approve(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    return this.generation.setPlanStatus(projectId, planId, 'approved');
  }

  @Post(':planId/archive')
  @RequireRole('member')
  async archive(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    return this.generation.setPlanStatus(projectId, planId, 'archived');
  }

  @Delete(':planId')
  @RequireRole('member')
  async remove(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    await this.generation.deletePlan(projectId, planId);
    return { ok: true };
  }

  @Get(':planId/coverage')
  @RequireRole('viewer')
  async coverage(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    return this.generation.getPlanCoverage(projectId, planId);
  }

  @Get(':planId/cases')
  @RequireRole('viewer')
  async cases(@Param('projectId') projectId: string, @Param('planId') planId: string) {
    return { items: await this.generation.listPlanCases(projectId, planId) };
  }

  @Post(':planId/cases')
  @RequireRole('member')
  async addCases(
    @Param('projectId') projectId: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(attachCasesSchema, body);
    return this.generation.addCasesToPlan(projectId, planId, input.caseIds);
  }

  @Delete(':planId/cases/:caseId')
  @RequireRole('member')
  async removeCase(
    @Param('projectId') projectId: string,
    @Param('planId') planId: string,
    @Param('caseId') caseId: string,
  ) {
    return this.generation.removeCaseFromPlan(projectId, planId, caseId);
  }
}

@ApiTags('endpoint-coverage')
@Controller('projects/:projectId/endpoint-coverage')
@UseGuards(ProjectRoleGuard)
export class EndpointCoverageController {
  constructor(private readonly generation: GenerationService) {}

  @Get()
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string) {
    return this.generation.getProjectEndpointCoverage(projectId);
  }
}

@ApiTags('test-cases')
@Controller('projects/:projectId/test-cases')
@UseGuards(ProjectRoleGuard)
export class TestCasesController {
  constructor(private readonly generation: GenerationService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        planId: z.string().uuid().optional(),
        scenario: z.string().optional(),
        q: z.string().max(200).optional(),
        tag: z.string().max(60).optional(),
        source: z.string().optional(),
        method: z.string().optional(),
        type: z.string().optional(),
      }),
      {
        status: query.status,
        planId: query.planId,
        scenario: query.scenario,
        q: query.q,
        tag: query.tag,
        source: query.source,
        method: query.method,
        type: query.type,
      },
    );
    const result = await this.generation.listCases(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.generation.createManualCase(projectId, user.id, parseInput(createCaseSchema, body));
  }

  @Get(':caseId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.generation.getCaseDetail(projectId, caseId);
  }

  @Patch(':caseId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.generation.updateCase(
      projectId,
      caseId,
      parseInput(updateCaseSchema, body),
      user.id,
    );
  }

  @Post(':caseId/approve')
  @RequireRole('member')
  async approve(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.generation.setCaseStatus(projectId, caseId, 'approved');
  }

  @Post(':caseId/reject')
  @RequireRole('member')
  async reject(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.generation.setCaseStatus(projectId, caseId, 'rejected');
  }

  @Post(':caseId/archive')
  @RequireRole('member')
  async archive(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.generation.setCaseStatus(projectId, caseId, 'archived');
  }

  @Post(':caseId/restore')
  @RequireRole('member')
  async restore(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.generation.setCaseStatus(projectId, caseId, 'draft');
  }

  @Get(':caseId/versions')
  @RequireRole('viewer')
  async versions(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return { items: await this.generation.listCaseVersions(projectId, caseId) };
  }

  @Get(':caseId/versions/:version')
  @RequireRole('viewer')
  async version(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @Param('version') version: string,
  ) {
    return this.generation.getCaseVersion(projectId, caseId, Number(version));
  }

  @Get(':caseId/diff')
  @RequireRole('viewer')
  async diff(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const input = parseInput(
      z.object({
        from: z.coerce.number().int().min(1),
        to: z.coerce.number().int().min(1),
      }),
      { from: query.from, to: query.to },
    );
    return this.generation.diffCaseVersions(projectId, caseId, input.from, input.to);
  }

  @Post(':caseId/rollback')
  @RequireRole('member')
  async rollback(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(rollbackSchema, body);
    return this.generation.rollbackCase(projectId, caseId, input.version, user.id);
  }

  @Post('bulk-approve')
  @RequireRole('member')
  async bulkApprove(@Param('projectId') projectId: string, @Body() body: unknown) {
    const input = parseInput(bulkApproveSchema, body ?? {});
    return this.generation.bulkApprove(projectId, input.caseIds);
  }

  @Delete(':caseId')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    await this.generation.deleteCase(projectId, caseId);
    return { ok: true };
  }
}

@ApiTags('assets')
@Controller('projects/:projectId/assets')
@UseGuards(ProjectRoleGuard)
export class AssetsController {
  constructor(private readonly generation: GenerationService) {}

  @Get('export')
  @RequireRole('viewer')
  async export(
    @Param('projectId') projectId: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void },
  ) {
    const input = parseInput(
      z.object({
        format: z.enum(['json', 'yaml']).optional(),
        status: z.string().optional(),
        tag: z.string().optional(),
        type: z.string().optional(),
        includeVersions: z
          .union([z.boolean(), z.string()])
          .optional()
          .transform((value) => value === true || value === 'true' || value === '1'),
      }),
      {
        format: query.format,
        status: query.status,
        tag: query.tag,
        type: query.type,
        includeVersions: query.includeVersions,
      },
    );
    const result = await this.generation.exportAssets(projectId, {
      format: input.format ?? 'json',
      ...(input.status ? { status: input.status } : {}),
      ...(input.tag ? { tag: input.tag } : {}),
      ...(input.type ? { type: input.type } : {}),
      ...(input.includeVersions ? { includeVersions: true } : {}),
    });
    res.setHeader('content-type', result.contentType);
    res.setHeader('content-disposition', `attachment; filename="${result.filename}"`);
    return result.content;
  }
}
