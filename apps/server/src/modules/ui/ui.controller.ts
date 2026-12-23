import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { UiService } from './ui.service';

const platformSchema = z.enum(['web', 'electron', 'windows']);

const generateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  prompt: z.string().max(2000).optional(),
  scenario: z.string().max(40).optional(),
  environmentId: z.string().uuid().optional(),
  includePageContext: z.boolean().optional(),
  platform: platformSchema.optional(),
  locale: z.enum(SUPPORTED_LOCALES).optional(),
});

const stepsSchema = z.array(z.record(z.string(), z.unknown())).min(1).max(200);
const variablesSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

const createCaseSchema = z.object({
  name: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  path: z.string().max(500).optional(),
  scenario: z.string().max(40).optional(),
  platform: platformSchema.optional(),
  steps: stepsSchema,
  variables: variablesSchema.optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
});

const updateCaseSchema = z.object({
  name: z.string().min(1).max(300).optional(),
  description: z.string().max(5000).optional(),
  path: z.string().max(500).optional(),
  scenario: z.string().max(40).optional(),
  platform: platformSchema.optional(),
  steps: stepsSchema.optional(),
  variables: variablesSchema.optional(),
  tags: z.array(z.string().min(1).max(60)).max(30).optional(),
  changeSummary: z.string().max(500).optional(),
});

const noteSchema = z.object({ note: z.string().max(1000).optional() });

function normalizeVariables(
  input: Record<string, string | number | boolean> | undefined,
): Record<string, string> | undefined {
  if (!input) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) result[key] = String(value);
  return result;
}

@ApiTags('ui-web')
@Controller('projects/:projectId/ui')
@UseGuards(ProjectRoleGuard)
export class UiController {
  constructor(private readonly ui: UiService) {}

  @Post('cases/generate')
  @RequireRole('member')
  async generate(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.ui.generateCases(projectId, user.id, parseInput(generateSchema, body ?? {}));
  }

  @Get('cases')
  @RequireRole('viewer')
  async listCases(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        scenario: z.string().optional(),
        q: z.string().max(200).optional(),
        platform: z.enum(['web', 'electron', 'windows', 'desktop', 'all']).optional(),
      }),
      { status: query.status, scenario: query.scenario, q: query.q, platform: query.platform },
    );
    return { items: await this.ui.listCases(projectId, filters) };
  }

  @Post('cases')
  @RequireRole('member')
  async createCase(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(createCaseSchema, body);
    const { steps, variables, ...rest } = input;
    return this.ui.createCase(projectId, user.id, {
      ...rest,
      steps: steps as never,
      variables: normalizeVariables(variables),
    });
  }

  @Get('cases/:caseId')
  @RequireRole('viewer')
  async getCase(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.ui.getCase(projectId, caseId);
  }

  @Patch('cases/:caseId')
  @RequireRole('member')
  async updateCase(
    @Param('projectId') projectId: string,
    @Param('caseId') caseId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(updateCaseSchema, body);
    const { steps, variables, ...rest } = input;
    return this.ui.updateCase(
      projectId,
      caseId,
      {
        ...rest,
        ...(steps ? { steps: steps as never } : {}),
        variables: normalizeVariables(variables),
      },
      user.id,
    );
  }

  @Post('cases/:caseId/approve')
  @RequireRole('member')
  async approveCase(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.ui.setCaseStatus(projectId, caseId, 'approved');
  }

  @Post('cases/:caseId/archive')
  @RequireRole('member')
  async archiveCase(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    return this.ui.setCaseStatus(projectId, caseId, 'archived');
  }

  @Delete('cases/:caseId')
  @RequireRole('admin')
  async deleteCase(@Param('projectId') projectId: string, @Param('caseId') caseId: string) {
    await this.ui.deleteCase(projectId, caseId);
    return { ok: true };
  }

  @Get('proposals')
  @RequireRole('viewer')
  async listProposals(
    @Param('projectId') projectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        kind: z.string().optional(),
        caseId: z.string().uuid().optional(),
      }),
      { status: query.status, kind: query.kind, caseId: query.caseId },
    );
    return { items: await this.ui.listProposals(projectId, filters) };
  }

  @Post('proposals/:proposalId/accept')
  @RequireRole('member')
  async acceptProposal(
    @Param('projectId') projectId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(noteSchema, body ?? {});
    return this.ui.acceptProposal(projectId, proposalId, user.id, input.note);
  }

  @Post('proposals/:proposalId/reject')
  @RequireRole('member')
  async rejectProposal(
    @Param('projectId') projectId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(noteSchema, body ?? {});
    return this.ui.rejectProposal(projectId, proposalId, user.id, input.note);
  }

  @Get('heal-events')
  @RequireRole('viewer')
  async listHealEvents(
    @Param('projectId') projectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const filters = parseInput(
      z.object({
        runId: z.string().uuid().optional(),
        caseId: z.string().uuid().optional(),
        status: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      }),
      {
        runId: query.runId,
        caseId: query.caseId,
        status: query.status,
        limit: query.limit,
      },
    );
    return { items: await this.ui.listHealEvents(projectId, filters) };
  }

  @Get('metrics')
  @RequireRole('viewer')
  async metrics(@Param('projectId') projectId: string) {
    return this.ui.getMetrics(projectId);
  }

  @Get('artifact')
  @RequireRole('viewer')
  async artifactByKey(
    @Param('projectId') projectId: string,
    @Query('key') key: string,
    @Res() res: Response,
  ) {
    const file = await this.ui.getArtifactByKey(projectId, String(key ?? ''));
    res.setHeader('content-type', file.contentType);
    res.setHeader('content-disposition', `inline; filename="${file.filename}"`);
    res.send(file.buffer);
  }

  @Get('results/:resultId/artifacts/:artifact')
  @RequireRole('viewer')
  async artifact(
    @Param('projectId') projectId: string,
    @Param('resultId') resultId: string,
    @Param('artifact') artifact: string,
    @Res() res: Response,
  ) {
    const file = await this.ui.getResultArtifact(projectId, resultId, artifact);
    res.setHeader('content-type', file.contentType);
    res.setHeader('content-disposition', `inline; filename="${file.filename}"`);
    res.send(file.buffer);
  }
}
