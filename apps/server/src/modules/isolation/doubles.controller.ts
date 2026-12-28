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
import { DOUBLE_TEMPLATE_META } from '@testmind/core';
import { ISOLATION, type UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { DoublesService } from './doubles.service';

const templateSchema = z.enum(ISOLATION.doubleTemplates);
const hostsSchema = z.union([z.array(z.string().max(255)).max(50), z.string().max(2000)]);

const createSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().max(48).optional(),
  template: templateSchema,
  description: z.string().max(500).optional(),
  hosts: hostsSchema.optional(),
  config: z.unknown().optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  hosts: hostsSchema.optional(),
  config: z.unknown().optional(),
});

const promoteSchema = z.object({
  invocationIds: z.array(z.string().min(1)).min(1).max(50),
});

@ApiTags('dependency-doubles')
@Controller('projects/:projectId/doubles')
@UseGuards(ProjectRoleGuard)
export class DoublesController {
  constructor(private readonly doubles: DoublesService) {}

  @Get('templates')
  @RequireRole('viewer')
  templates() {
    return {
      items: ISOLATION.doubleTemplates.map((template) => ({
        template,
        ...DOUBLE_TEMPLATE_META[template],
      })),
    };
  }

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.doubles.list(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.doubles.create(projectId, user.id, parseInput(createSchema, body));
  }

  @Get(':id')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('id') id: string) {
    return this.doubles.get(projectId, id);
  }

  @Patch(':id')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.doubles.update(projectId, id, parseInput(updateSchema, body));
  }

  @Post(':id/approve')
  @RequireRole('member')
  async approve(@Param('projectId') projectId: string, @Param('id') id: string) {
    return this.doubles.approve(projectId, id);
  }

  @Post(':id/archive')
  @RequireRole('member')
  async archive(@Param('projectId') projectId: string, @Param('id') id: string) {
    return this.doubles.archive(projectId, id);
  }

  @Post(':id/restore')
  @RequireRole('member')
  async restore(@Param('projectId') projectId: string, @Param('id') id: string) {
    return this.doubles.restore(projectId, id);
  }

  @Delete(':id')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('id') id: string) {
    await this.doubles.remove(projectId, id);
    return { ok: true };
  }

  @Get(':id/invocations')
  @RequireRole('viewer')
  async invocations(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Query('runId') runId?: string,
    @Query('kind') kind?: string,
    @Query('limit') limit?: string,
  ) {
    const rows = await this.doubles.listInvocations(projectId, id, {
      ...(runId ? { runId } : {}),
      ...(kind ? { kind } : {}),
      ...(limit ? { limit: Number(limit) || 50 } : {}),
    });
    return { items: rows };
  }

  @Get(':id/inbox')
  @RequireRole('viewer')
  async inbox(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Query('to') to?: string,
    @Query('runId') runId?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      items: await this.doubles.inbox(projectId, id, {
        ...(to ? { to } : {}),
        ...(runId ? { runId } : {}),
        ...(limit ? { limit: Number(limit) || 50 } : {}),
      }),
    };
  }

  @Post(':id/promote')
  @RequireRole('member')
  async promote(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = parseInput(promoteSchema, body);
    return this.doubles.promoteRecorded(projectId, id, input.invocationIds);
  }
}
