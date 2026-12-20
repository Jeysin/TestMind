import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PROJECT_ROLES, type ProjectRole } from '@testmind/shared';
import { z } from 'zod';
import { RequireRole } from '../../common/auth.decorators';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import type { RequestWithContext } from '../../common/request';
import { parseInput } from '../../common/validation';
import { MembersService } from './members.service';

const roleSchema = z.enum(PROJECT_ROLES);

const addMemberSchema = z.object({
  email: z.string().email(),
  role: roleSchema,
});

const updateMemberSchema = z.object({
  role: roleSchema,
});

@ApiTags('members')
@Controller('projects/:projectId/members')
@UseGuards(ProjectRoleGuard)
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequireRole('viewer')
  async list(@Param('projectId') projectId: string) {
    return { items: await this.members.list(projectId) };
  }

  @Post()
  @RequireRole('admin')
  async add(
    @Param('projectId') projectId: string,
    @Body() body: unknown,
    @Req() request: RequestWithContext,
  ) {
    const input = parseInput(addMemberSchema, body);
    return this.members.add(projectId, input, request.auth?.projectRole ?? 'member');
  }

  @Patch(':memberId')
  @RequireRole('admin')
  async updateRole(
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
    @Body() body: unknown,
    @Req() request: RequestWithContext,
  ) {
    const input = parseInput(updateMemberSchema, body);
    const actorRole: ProjectRole = request.auth?.projectRole ?? 'member';
    return this.members.updateRole(projectId, memberId, input.role, actorRole);
  }

  @Delete(':memberId')
  @RequireRole('admin')
  async remove(
    @Param('projectId') projectId: string,
    @Param('memberId') memberId: string,
    @Req() request: RequestWithContext,
  ) {
    const actorRole: ProjectRole = request.auth?.projectRole ?? 'member';
    await this.members.remove(projectId, memberId, actorRole);
    return { ok: true };
  }
}
