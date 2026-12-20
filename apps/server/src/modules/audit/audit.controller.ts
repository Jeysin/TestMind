import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequireRole } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { ProjectRoleGuard } from '../../common/project-role.guard';
import { AuditService } from './audit.service';

@ApiTags('audit')
@Controller('projects/:projectId/audit-logs')
@UseGuards(ProjectRoleGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequireRole('admin')
  async list(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.audit.list(projectId, page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }
}
