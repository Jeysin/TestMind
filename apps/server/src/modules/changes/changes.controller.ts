import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentUser, Public, RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { parseInput } from '../../common/validation';
import { ChangesService } from './changes.service';

const openApiChangeSchema = z.object({
  content: z
    .string()
    .max(3 * 1024 * 1024)
    .optional(),
  url: z.string().url().max(1000).optional(),
  filename: z.string().max(200).optional(),
  apply: z.boolean().optional(),
});

const gitChangeSchema = z.object({
  repoUrl: z.string().max(500).optional(),
  baseCommit: z.string().min(1).max(100),
  headCommit: z.string().min(1).max(100),
  branch: z.string().max(120).optional(),
});

const runAffectedSchema = z.object({
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
});

const acceptProposalSchema = z.object({
  runAffectedSuites: z.boolean().optional(),
  environmentId: z.string().uuid().optional(),
  dataSetId: z.string().uuid().optional(),
  comment: z.string().max(2000).optional(),
});

const rejectProposalSchema = z.object({
  note: z.string().max(2000).optional(),
});

@ApiTags('change-events')
@Controller('projects/:projectId/change-events')
@UseGuards(ProjectRoleGuard)
export class ChangeEventsController {
  constructor(private readonly changes: ChangesService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        source: z.string().optional(),
      }),
      { status: query.status, source: query.source },
    );
    const result = await this.changes.listEvents(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Post('webhook-secret')
  @RequireRole('admin')
  async rotateWebhookSecret(@Param('projectId') projectId: string) {
    return this.changes.rotateWebhookSecret(projectId);
  }

  @Post('openapi')
  @RequireRole('member')
  async createOpenApiEvent(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.changes.createOpenApiChangeEvent(
      projectId,
      user.id,
      parseInput(openApiChangeSchema, body ?? {}),
    );
  }

  @Post('git')
  @RequireRole('member')
  async createGitEvent(
    @Param('projectId') projectId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.changes.createGitChangeEvent(projectId, user.id, parseInput(gitChangeSchema, body));
  }

  @Get(':eventId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('eventId') eventId: string) {
    return this.changes.getEventDetail(projectId, eventId);
  }

  @Post(':eventId/analyze')
  @RequireRole('member')
  async reanalyze(
    @Param('projectId') projectId: string,
    @Param('eventId') eventId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.changes.reanalyzeEvent(projectId, eventId, user.id);
  }

  @Post(':eventId/apply')
  @RequireRole('member')
  async apply(
    @Param('projectId') projectId: string,
    @Param('eventId') eventId: string,
    @CurrentUser() user: UserSummary,
  ) {
    return this.changes.applyOpenApiEvent(projectId, user.id, eventId);
  }

  @Post(':eventId/run-affected')
  @RequireRole('member')
  async runAffected(
    @Param('projectId') projectId: string,
    @Param('eventId') eventId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(runAffectedSchema, body ?? {});
    return this.changes.runAffectedSuites(projectId, eventId, user.id, input);
  }
}

@ApiTags('update-proposals')
@Controller('projects/:projectId/update-proposals')
@UseGuards(ProjectRoleGuard)
export class UpdateProposalsController {
  constructor(private readonly changes: ChangesService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const filters = parseInput(
      z.object({
        status: z.string().optional(),
        changeEventId: z.string().uuid().optional(),
        caseId: z.string().uuid().optional(),
      }),
      {
        status: query.status,
        changeEventId: query.changeEventId,
        caseId: query.caseId,
      },
    );
    const result = await this.changes.listProposals(projectId, filters, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get(':proposalId')
  @RequireRole('viewer')
  async get(@Param('projectId') projectId: string, @Param('proposalId') proposalId: string) {
    return this.changes.getProposal(projectId, proposalId);
  }

  @Post(':proposalId/accept')
  @RequireRole('member')
  async accept(
    @Param('projectId') projectId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    return this.changes.acceptProposal(
      projectId,
      proposalId,
      user.id,
      parseInput(acceptProposalSchema, body ?? {}),
    );
  }

  @Post(':proposalId/reject')
  @RequireRole('member')
  async reject(
    @Param('projectId') projectId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: UserSummary,
    @Body() body: unknown,
  ) {
    const input = parseInput(rejectProposalSchema, body ?? {});
    return this.changes.rejectProposal(projectId, proposalId, user.id, input.note);
  }
}

@ApiTags('git-webhooks')
@Controller('webhooks/git')
export class GitWebhookController {
  constructor(private readonly changes: ChangesService) {}

  @Public()
  @Post(':projectId')
  async receive(
    @Param('projectId') projectId: string,
    @Req() request: Request & { rawBody?: Buffer },
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: unknown,
  ) {
    const rawBody = request.rawBody ? request.rawBody.toString('utf8') : JSON.stringify(body ?? {});
    return this.changes.handleGitWebhook(projectId, rawBody, headers);
  }
}
