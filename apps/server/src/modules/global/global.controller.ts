import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import { CurrentUser, Public } from '../../common/auth.decorators';
import { paginated, parsePagination } from '../../common/pagination';
import { loadConfig } from '../../config';
import { GlobalListFilters, GlobalService, queryString } from './global.service';

@ApiTags('meta')
@Controller('meta')
export class MetaController {
  @Public()
  @Get()
  meta() {
    const config = loadConfig();
    return {
      defaultLocale: config.defaultLocale,
      supportedLocales: [...SUPPORTED_LOCALES],
    };
  }
}

function parseFilters(query: Record<string, unknown>): GlobalListFilters {
  return {
    projectId: queryString(query.projectId),
    q: queryString(query.q),
    status: queryString(query.status),
    type: queryString(query.type),
    method: queryString(query.method),
    riskLevel: queryString(query.riskLevel),
    platform: queryString(query.platform),
    severity: queryString(query.severity),
    priority: queryString(query.priority),
  };
}

@ApiTags('global')
@Controller('global')
export class GlobalController {
  constructor(private readonly global: GlobalService) {}

  @Get('projects')
  async projects(@CurrentUser() user: UserSummary) {
    return this.global.listProjects(user);
  }

  @Get('flows')
  async flows(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listFlows(user, parseFilters(query), page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('endpoints')
  async endpoints(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listEndpoints(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('test-plans')
  async testPlans(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listTestPlans(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('test-cases')
  async testCases(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listTestCases(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('suites')
  async suites(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listSuites(user, parseFilters(query), page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('data-sets')
  async dataSets(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listDataSets(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('perf')
  async perf(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listPerfScenarios(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('ui-cases')
  async uiCases(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listUiCases(user, parseFilters(query), page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('runs')
  async runs(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listRuns(user, parseFilters(query), page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('defects')
  async defects(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listDefects(user, parseFilters(query), page, pageSize, offset);
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('tasks')
  async tasks(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listGenerationTasks(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }

  @Get('tasks/:taskId')
  async task(@CurrentUser() user: UserSummary, @Param('taskId') taskId: string) {
    const task = await this.global.getGenerationTask(user, taskId);
    if (!task) throw new NotFoundException('Generation task not found');
    return task;
  }

  @Get('audit-logs')
  async auditLogs(@CurrentUser() user: UserSummary, @Query() query: Record<string, unknown>) {
    const { page, pageSize, offset } = parsePagination(query);
    const result = await this.global.listAuditLogs(
      user,
      parseFilters(query),
      page,
      pageSize,
      offset,
    );
    return paginated(result.items, result.total, page, pageSize);
  }
}
