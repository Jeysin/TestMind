import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { SystemModelService } from './system-model.service';

const importOpenApiSchema = z.object({
  sourceType: z.enum(['paste', 'url', 'file']),
  url: z.string().url().optional(),
  content: z.string().optional(),
  filename: z.string().max(200).optional(),
});

const riskLevelSchema = z.enum(['high', 'medium', 'low']);

const createEndpointSchema = z.object({
  method: z.string().trim().min(1).max(12),
  path: z.string().trim().min(1).max(500),
  operationId: z.string().trim().max(200).optional(),
  summary: z.string().max(2000).optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
  parameters: z.array(z.unknown()).max(100).optional(),
  requestContentType: z.string().trim().max(100).optional(),
  requestSchema: z.unknown().optional(),
  responseSchema: z.unknown().optional(),
  successCode: z.number().int().min(100).max(599).optional(),
  requiresAuth: z.boolean().optional(),
  riskLevel: riskLevelSchema.optional(),
});

const updateEndpointSchema = createEndpointSchema.partial().extend({
  operationId: z.string().max(200).nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
  requestContentType: z.string().max(100).nullable().optional(),
});

const createFlowSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  endpointRefs: z.array(z.string().min(1).max(500)).max(200).optional(),
  riskLevel: riskLevelSchema.optional(),
});

const updateFlowSchema = createFlowSchema.partial();

@ApiTags('system-model')
@Controller('projects/:projectId/system-model')
@UseGuards(ProjectRoleGuard)
export class SystemModelController {
  constructor(private readonly systemModel: SystemModelService) {}

  @Get()
  @RequireRole('viewer')
  async latest(@Param('projectId') projectId: string) {
    return { model: await this.systemModel.getLatest(projectId) };
  }

  @Get('versions')
  @RequireRole('viewer')
  async versions(@Param('projectId') projectId: string) {
    return { items: await this.systemModel.listVersions(projectId) };
  }

  @Post('import-openapi')
  @RequireRole('member')
  async importOpenApi(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.systemModel.importOpenApi(
      projectId,
      user.id,
      parseInput(importOpenApiSchema, body),
    );
  }

  @Post('connect-git')
  @RequireRole('member')
  async connectGit(@Param('projectId') projectId: string, @CurrentUser() user: UserSummary) {
    return this.systemModel.connectGit(projectId, user.id);
  }

  @Post('endpoints')
  @RequireRole('member')
  async createEndpoint(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.systemModel.createEndpoint(
      projectId,
      user.id,
      parseInput(createEndpointSchema, body),
    );
  }

  @Patch('endpoints/:endpointId')
  @RequireRole('member')
  async updateEndpoint(
    @Param('projectId') projectId: string,
    @Param('endpointId') endpointId: string,
    @Body() body: unknown,
  ) {
    return this.systemModel.updateEndpoint(
      projectId,
      endpointId,
      parseInput(updateEndpointSchema, body),
    );
  }

  @Delete('endpoints/:endpointId')
  @RequireRole('member')
  async deleteEndpoint(
    @Param('projectId') projectId: string,
    @Param('endpointId') endpointId: string,
  ) {
    return this.systemModel.deleteEndpoint(projectId, endpointId);
  }

  @Post('flows')
  @RequireRole('member')
  async createFlow(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.systemModel.createFlow(projectId, user.id, parseInput(createFlowSchema, body));
  }

  @Patch('flows/:flowId')
  @RequireRole('member')
  async updateFlow(
    @Param('projectId') projectId: string,
    @Param('flowId') flowId: string,
    @Body() body: unknown,
  ) {
    return this.systemModel.updateFlow(projectId, flowId, parseInput(updateFlowSchema, body));
  }

  @Delete('flows/:flowId')
  @RequireRole('member')
  async deleteFlow(@Param('projectId') projectId: string, @Param('flowId') flowId: string) {
    return this.systemModel.deleteFlow(projectId, flowId);
  }
}
