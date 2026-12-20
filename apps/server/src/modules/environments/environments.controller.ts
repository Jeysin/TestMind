import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { EnvironmentsService } from './environments.service';

const variablesSchema = z.record(z.string(), z.string());

const createSchema = z.object({
  name: z.string().min(1).max(80),
  baseUrl: z.string().max(500).optional(),
  variables: variablesSchema.optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  baseUrl: z.string().max(500).optional(),
  variables: variablesSchema.optional(),
});

@ApiTags('environments')
@Controller('projects/:projectId/environments')
@UseGuards(ProjectRoleGuard)
export class EnvironmentsController {
  constructor(private readonly environments: EnvironmentsService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.environments.list(projectId) };
  }

  @Post()
  @RequireRole('member')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.environments.create(projectId, parseInput(createSchema, body));
  }

  @Patch(':id')
  @RequireRole('member')
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.environments.update(projectId, id, parseInput(updateSchema, body));
  }

  @Delete(':id')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('id') id: string) {
    await this.environments.remove(projectId, id);
    return { ok: true };
  }
}
