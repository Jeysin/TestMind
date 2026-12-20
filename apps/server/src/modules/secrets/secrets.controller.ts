import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { SecretsService } from './secrets.service';

const keySchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Key must be a valid identifier');

const createSchema = z.object({
  key: keySchema,
  value: z.string().min(1),
  description: z.string().max(500).optional(),
  environmentId: z.string().uuid().nullable().optional(),
});

const updateSchema = z.object({
  value: z.string().min(1).optional(),
  description: z.string().max(500).optional(),
  environmentId: z.string().uuid().nullable().optional(),
});

@ApiTags('secrets')
@Controller('projects/:projectId/secrets')
@UseGuards(ProjectRoleGuard)
export class SecretsController {
  constructor(private readonly secrets: SecretsService) {}

  @Get()
  @RequireRole('member')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.secrets.list(projectId) };
  }

  @Post()
  @RequireRole('admin')
  async create(@Param('projectId') projectId: string, @Body() body: unknown) {
    return this.secrets.create(projectId, parseInput(createSchema, body));
  }

  @Patch(':id')
  @RequireRole('admin')
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.secrets.update(projectId, id, parseInput(updateSchema, body));
  }

  @Delete(':id')
  @RequireRole('admin')
  async remove(@Param('projectId') projectId: string, @Param('id') id: string) {
    await this.secrets.remove(projectId, id);
    return { ok: true };
  }
}
