import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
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

const connectGitSchema = z.object({
  repoUrl: z.string().min(1).max(500),
  branch: z.string().min(1).max(120).optional(),
});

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
  async connectGit(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.systemModel.connectGit(projectId, user.id, parseInput(connectGitSchema, body));
  }
}
