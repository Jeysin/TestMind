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
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { PerfService } from './perf.service';

const templateSchema = z.enum(['smoke', 'ramp', 'peak', 'soak']);
const stagesSchema = z.array(
  z.object({
    duration: z.string().min(1).max(20),
    target: z.number().int().min(0).max(100000),
  }),
);
const thresholdsSchema = z.object({
  p95Ms: z.number().positive().optional(),
  p99Ms: z.number().positive().optional(),
  errorRate: z.number().min(0).max(0.999999).optional(),
  rpsMin: z.number().min(0).optional(),
});

const generateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  template: templateSchema.optional(),
  targetEndpoints: z.array(z.string().min(1).max(300)).max(50).optional(),
  prompt: z.string().max(2000).optional(),
  locale: z.enum(SUPPORTED_LOCALES).optional(),
});

const createScenarioSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  template: templateSchema.optional(),
  targetEndpoints: z.array(z.string().min(1).max(300)).max(50).optional(),
  stages: stagesSchema.optional(),
  thresholds: thresholdsSchema.optional(),
  script: z.string().max(200000).optional(),
});

const updateScenarioSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  template: templateSchema.optional(),
  targetEndpoints: z.array(z.string().min(1).max(300)).max(50).optional(),
  stages: stagesSchema.optional(),
  thresholds: thresholdsSchema.optional(),
  script: z.string().max(200000).optional(),
  regenerateScript: z.boolean().optional(),
});

const runScenarioSchema = z.object({
  environmentId: z.string().uuid().optional(),
});

const baselineSchema = z.object({
  name: z.string().min(1).max(200).optional(),
});

@ApiTags('performance')
@Controller('projects/:projectId/perf')
@UseGuards(ProjectRoleGuard)
export class PerfController {
  constructor(private readonly perf: PerfService) {}

  @Get('templates')
  @RequireRole('viewer')
  templates() {
    return { items: this.perf.getTemplates() };
  }

  @Post('scenarios/generate')
  @RequireRole('member')
  async generate(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.perf.generateScenario(projectId, user.id, parseInput(generateSchema, body ?? {}));
  }

  @Get('scenarios')
  @RequireRole('viewer')
  async listScenarios(@Param('projectId') projectId: string) {
    return { items: await this.perf.listScenarios(projectId) };
  }

  @Post('scenarios')
  @RequireRole('member')
  async createScenario(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.perf.createScenario(projectId, user.id, parseInput(createScenarioSchema, body));
  }

  @Get('scenarios/:scenarioId')
  @RequireRole('viewer')
  async getScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
  ) {
    return this.perf.getScenario(projectId, scenarioId);
  }

  @Patch('scenarios/:scenarioId')
  @RequireRole('member')
  async updateScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
    @Body() body: unknown,
  ) {
    return this.perf.updateScenario(
      projectId,
      scenarioId,
      parseInput(updateScenarioSchema, body ?? {}),
    );
  }

  @Post('scenarios/:scenarioId/approve')
  @RequireRole('member')
  async approveScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
  ) {
    return this.perf.setScenarioStatus(projectId, scenarioId, 'approved');
  }

  @Post('scenarios/:scenarioId/archive')
  @RequireRole('member')
  async archiveScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
  ) {
    return this.perf.setScenarioStatus(projectId, scenarioId, 'archived');
  }

  @Delete('scenarios/:scenarioId')
  @RequireRole('admin')
  async deleteScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
  ) {
    await this.perf.deleteScenario(projectId, scenarioId);
    return { ok: true };
  }

  @Post('scenarios/:scenarioId/run')
  @RequireRole('member')
  async runScenario(
    @Param('projectId') projectId: string,
    @Param('scenarioId') scenarioId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.perf.createRun(
      projectId,
      user.id,
      scenarioId,
      parseInput(runScenarioSchema, body ?? {}),
    );
  }

  @Get('runs')
  @RequireRole('viewer')
  async listRuns(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        scenarioId: z.string().uuid().optional(),
        status: z.string().optional(),
      }),
      { scenarioId: query.scenarioId, status: query.status },
    );
    const result = await this.perf.listRuns(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('runs/:runId')
  @RequireRole('viewer')
  async getRun(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.perf.getRunDetail(projectId, runId);
  }

  @Get('runs/:runId/report')
  @RequireRole('viewer')
  async runReport(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.perf.getRunReport(projectId, runId);
  }

  @Get('runs/:runId/artifacts/:artifact')
  @RequireRole('viewer')
  async runArtifact(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @Param('artifact') artifact: string,
  ) {
    return this.perf.getRunArtifact(projectId, runId, artifact);
  }

  @Post('runs/:runId/cancel')
  @RequireRole('member')
  async cancelRun(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.perf.cancelRun(projectId, runId);
  }

  @Post('runs/:runId/retry')
  @RequireRole('member')
  async retryRun(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.perf.retryRun(projectId, user.id, runId);
  }

  @Post('runs/:runId/interpret')
  @RequireRole('member')
  async interpretRun(@Param('projectId') projectId: string, @Param('runId') runId: string) {
    return this.perf.regenerateInterpretation(projectId, runId);
  }

  @Post('runs/:runId/baseline')
  @RequireRole('member')
  async createBaseline(
    @Param('projectId') projectId: string,
    @Param('runId') runId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.perf.createBaselineFromRun(
      projectId,
      user.id,
      runId,
      parseInput(baselineSchema, body ?? {}),
    );
  }

  @Get('baselines')
  @RequireRole('viewer')
  async listBaselines(
    @Param('projectId') projectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const filters = parseInput(
      z.object({
        scenarioId: z.string().uuid().optional(),
        environmentId: z.string().uuid().optional(),
        status: z.string().optional(),
      }),
      {
        scenarioId: query.scenarioId,
        environmentId: query.environmentId,
        status: query.status,
      },
    );
    return { items: await this.perf.listBaselines(projectId, filters) };
  }

  @Post('baselines/:baselineId/activate')
  @RequireRole('member')
  async activateBaseline(
    @Param('projectId') projectId: string,
    @Param('baselineId') baselineId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.perf.activateBaseline(projectId, baselineId, user.id);
  }

  @Post('baselines/:baselineId/archive')
  @RequireRole('member')
  async archiveBaseline(
    @Param('projectId') projectId: string,
    @Param('baselineId') baselineId: string,
  ) {
    return this.perf.archiveBaseline(projectId, baselineId);
  }
}
