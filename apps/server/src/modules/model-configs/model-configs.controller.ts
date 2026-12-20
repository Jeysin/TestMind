import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MODEL_PROVIDERS } from '@testmind/shared';
import { z } from 'zod';
import { RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { ModelConfigsService } from './model-configs.service';

const providerSchema = z.enum(MODEL_PROVIDERS);

const createSchema = z.object({
  name: z.string().min(1).max(80),
  provider: providerSchema,
  baseUrl: z.string().url().max(500),
  model: z.string().min(1).max(120),
  apiKey: z.string().min(1).max(500),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  provider: providerSchema.optional(),
  baseUrl: z.string().url().max(500).optional(),
  model: z.string().min(1).max(120).optional(),
  apiKey: z.string().min(1).max(500).optional(),
  isDefault: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

@ApiTags('model-configs')
@Controller('projects/:projectId/model-configs')
@UseGuards(ProjectRoleGuard)
export class ModelConfigsController {
  constructor(private readonly modelConfigs: ModelConfigsService) {}

  @Get()
  @RequireRole('member')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.modelConfigs.list(projectId) };
  }

  @Post()
  @RequireRole('admin')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.modelConfigs.create(projectId, parseInput(createSchema, body));
  }

  @Patch(':id')
  @RequireRole('admin')
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.modelConfigs.update(projectId, id, parseInput(updateSchema, body));
  }

  @Delete(':id')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('id') id: string) {
    await this.modelConfigs.remove(projectId, id);
    return { ok: true };
  }
}
