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
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { DEFECT_PRIORITIES, DEFECT_SEVERITIES, DEFECT_STATUSES } from './defect-state';
import { DefectsService } from './defects.service';

const severitySchema = z.enum(DEFECT_SEVERITIES);
const prioritySchema = z.enum(DEFECT_PRIORITIES);
const statusSchema = z.enum(DEFECT_STATUSES);

const createDefectSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(10000).optional(),
  severity: severitySchema.optional(),
  priority: prioritySchema.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  environmentId: z.string().uuid().nullable().optional(),
  foundVersion: z.string().max(100).optional(),
  fixedVersion: z.string().max(100).optional(),
  caseId: z.string().uuid().nullable().optional(),
  runId: z.string().uuid().nullable().optional(),
  resultId: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
});

const fromResultSchema = z.object({
  resultId: z.string().uuid(),
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(10000).optional(),
  severity: severitySchema.optional(),
  priority: prioritySchema.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  environmentId: z.string().uuid().nullable().optional(),
  foundVersion: z.string().max(100).optional(),
  fixedVersion: z.string().max(100).optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
});

const updateDefectSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(10000).optional(),
  severity: severitySchema.optional(),
  priority: prioritySchema.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  environmentId: z.string().uuid().nullable().optional(),
  foundVersion: z.string().max(100).optional(),
  fixedVersion: z.string().max(100).optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
});

const transitionSchema = z.object({
  status: statusSchema,
  comment: z.string().max(2000).optional(),
  fixedVersion: z.string().max(100).optional(),
});

const commentSchema = z.object({
  content: z.string().min(1).max(5000),
});

const linkSchema = z.object({
  targetType: z.enum(['case', 'run', 'result', 'artifact']),
  targetId: z.string().min(1).max(500),
  label: z.string().max(200).optional(),
});

const regressionSchema = z.object({
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional(),
});

@ApiTags('defects')
@Controller('projects/:projectId/defects')
@UseGuards(ProjectRoleGuard)
export class DefectsController {
  constructor(private readonly defects: DefectsService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        severity: z.string().optional(),
        priority: z.string().optional(),
        assigneeId: z.string().max(60).optional(),
        environmentId: z.string().uuid().optional(),
        q: z.string().max(200).optional(),
        caseId: z.string().uuid().optional(),
        runId: z.string().uuid().optional(),
      }),
      {
        status: query.status,
        severity: query.severity,
        priority: query.priority,
        assigneeId: query.assigneeId,
        environmentId: query.environmentId,
        q: query.q,
        caseId: query.caseId,
        runId: query.runId,
      },
    );
    const result = await this.defects.listDefects(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('stats')
  @RequireRole('viewer')
  async stats(@Param('projectId') projectId: string) {
    return this.defects.getDefectStats(projectId);
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.defects.createDefect(projectId, user.id, parseInput(createDefectSchema, body));
  }

  @Post('from-result')
  @RequireRole('member')
  async fromResult(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.defects.createDefectFromResult(
      projectId,
      user.id,
      parseInput(fromResultSchema, body),
    );
  }

  @Get(':defectId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('defectId') defectId: string) {
    return this.defects.getDefectDetail(projectId, defectId);
  }

  @Patch(':defectId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.defects.updateDefect(
      projectId,
      defectId,
      user.id,
      parseInput(updateDefectSchema, body),
    );
  }

  @Delete(':defectId')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('defectId') defectId: string) {
    await this.defects.deleteDefect(projectId, defectId);
    return { ok: true };
  }

  @Post(':defectId/transition')
  @RequireRole('member')
  async transition(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.defects.transitionDefect(
      projectId,
      defectId,
      user.id,
      parseInput(transitionSchema, body),
    );
  }

  @Get(':defectId/activities')
  @RequireRole('viewer')
  async activities(@Param('projectId') projectId: string, @Param('defectId') defectId: string) {
    return { items: await this.defects.listActivities(projectId, defectId) };
  }

  @Post(':defectId/comments')
  @RequireRole('member')
  async comment(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(commentSchema, body);
    return this.defects.addComment(projectId, defectId, user.id, input.content);
  }

  @Post(':defectId/links')
  @RequireRole('member')
  async addLink(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.defects.addLink(projectId, defectId, user.id, parseInput(linkSchema, body));
  }

  @Delete(':defectId/links/:linkId')
  @RequireRole('member')
  async removeLink(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @Param('linkId') linkId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.defects.removeLink(projectId, defectId, linkId, user.id);
  }

  @Post(':defectId/regression')
  @RequireRole('member')
  async regression(
    @Param('projectId') projectId: string,
    @Param('defectId') defectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(regressionSchema, body ?? {});
    return this.defects.triggerRegression(projectId, defectId, user.id, input);
  }
}
