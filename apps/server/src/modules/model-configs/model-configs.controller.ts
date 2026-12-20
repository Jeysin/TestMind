import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MODEL_PROVIDERS, type UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser } from '../../common/auth.decorators';
import { forbidden } from '../../common/errors';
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

function assertInstanceAdmin(user: UserSummary) {
  if (user.role !== 'admin') {
    throw forbidden('仅实例管理员可在设置中管理模型配置');
  }
}

@ApiTags('model-configs')
@Controller('model-configs')
export class ModelConfigsController {
  constructor(private readonly modelConfigs: ModelConfigsService) {}

  @Get()
  async list() {
    return { items: await this.modelConfigs.list() };
  }

  @Post()
  async create(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    assertInstanceAdmin(user);
    return this.modelConfigs.create(parseInput(createSchema, body));
  }

  @Patch(':id')
  async update(@Param('id') id: string, @CurrentUser() user: UserSummary, @Body() body: unknown) {
    assertInstanceAdmin(user);
    return this.modelConfigs.update(id, parseInput(updateSchema, body));
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @CurrentUser() user: UserSummary) {
    assertInstanceAdmin(user);
    await this.modelConfigs.remove(id);
    return { ok: true };
  }
}
