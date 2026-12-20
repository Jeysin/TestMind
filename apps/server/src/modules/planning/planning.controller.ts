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
import { ITERATION_STATUSES, REQUIREMENT_PRIORITIES, REQUIREMENT_STATUSES } from '@testmind/shared';
import { z } from 'zod';
import { RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { PlanningService } from './planning.service';

const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .nullable()
  .optional();

const iterationCreateSchema = z.object({
  name: z.string().min(1).max(120),
  goal: z.string().max(2000).optional(),
  status: z.enum(ITERATION_STATUSES).optional(),
  startAt: dateStringSchema,
  endAt: dateStringSchema,
});

const iterationUpdateSchema = iterationCreateSchema.partial();

const requirementCreateSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  priority: z.enum(REQUIREMENT_PRIORITIES).optional(),
  status: z.enum(REQUIREMENT_STATUSES).optional(),
  iterationId: z.string().uuid().nullable().optional(),
  linkedCaseIds: z.array(z.string()).optional(),
});

const requirementUpdateSchema = requirementCreateSchema.partial();

@ApiTags('iterations')
@Controller('projects/:projectId/iterations')
@UseGuards(ProjectRoleGuard)
export class IterationsController {
  constructor(private readonly planning: PlanningService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.planning.listIterations(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.planning.createIteration(projectId, parseInput(iterationCreateSchema, body));
  }

  @Patch(':iterationId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('iterationId') iterationId: string,
    @Body() body: unknown,
  ) {
    return this.planning.updateIteration(
      projectId,
      iterationId,
      parseInput(iterationUpdateSchema, body),
    );
  }

  @Delete(':iterationId')
  @RequireRole('member')
  async remove(@Param('projectId') projectId: string, @Param('iterationId') iterationId: string) {
    await this.planning.removeIteration(projectId, iterationId);
    return { ok: true };
  }
}

@ApiTags('requirements')
@Controller('projects/:projectId/requirements')
@UseGuards(ProjectRoleGuard)
export class RequirementsController {
  constructor(private readonly planning: PlanningService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.enum(REQUIREMENT_STATUSES).optional(),
        priority: z.enum(REQUIREMENT_PRIORITIES).optional(),
        iterationId: z.string().uuid().optional(),
      }),
      {
        status: query.status,
        priority: query.priority,
        iterationId: query.iterationId,
      },
    );
    const result = await this.planning.listRequirements(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Post()
  @RequireRole('member')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.planning.createRequirement(projectId, parseInput(requirementCreateSchema, body));
  }

  @Patch(':requirementId')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('requirementId') requirementId: string,
    @Body() body: unknown,
  ) {
    return this.planning.updateRequirement(
      projectId,
      requirementId,
      parseInput(requirementUpdateSchema, body),
    );
  }

  @Delete(':requirementId')
  @RequireRole('member')
  async remove(
    @Param('projectId') projectId: string,
    @Param('requirementId') requirementId: string,
  ) {
    await this.planning.removeRequirement(projectId, requirementId);
    return { ok: true };
  }
}
