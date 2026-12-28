import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import type { RequestWithContext } from '../../common/request';
import { parseInput } from '../../common/validation';
import { ProjectsService } from './projects.service';

const createProjectSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  repoUrl: z.string().max(500).optional(),
  repoBranch: z.string().max(120).optional(),
  modelConfigId: z.string().uuid().nullable().optional(),
  contentLocale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
});

const updateProjectSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  repoUrl: z.string().max(500).optional(),
  repoBranch: z.string().max(120).optional(),
  modelConfigId: z.string().uuid().nullable().optional(),
  contentLocale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
});

@ApiTags('projects')
@Controller('projects')
@UseGuards(ProjectRoleGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  async list(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.projects.listForUser(user, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Post()
  async create(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    return this.projects.create(user, parseInput(createProjectSchema, body));
  }

  @Get(':projectId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string) {
    return this.projects.getDetail(projectId);
  }

  @Get(':projectId/overview')
  @RequireRole('viewer')
  async overview(@Param('projectId') projectId: string, @Req() request: RequestWithContext) {
    const overview = await this.projects.overview(projectId);
    return { ...overview, role: request.auth?.projectRole };
  }

  @Patch(':projectId')
  @RequireRole('admin')
  async update(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.projects.update(projectId, parseInput(updateProjectSchema, body));
  }

  @Delete(':projectId')
  @RequireRole('owner')
  async remove(@Param('projectId') projectId: string) {
    return this.projects.remove(projectId);
  }
}
