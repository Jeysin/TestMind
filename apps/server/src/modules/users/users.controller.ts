import { Body, Controller, Get, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SUPPORTED_LOCALES, type UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser } from '../../common/auth.decorators';
import { forbidden } from '../../common/errors';
import { parseInput } from '../../common/validation';
import { AuthService } from '../auth/auth.service';
import { UsersService } from './users.service';

const updateProfileSchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
});

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(80),
  role: z.enum(['admin', 'user']).optional(),
});

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  @Patch('me')
  async updateMe(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    const input = parseInput(updateProfileSchema, body);
    if (input.locale === undefined) {
      return this.auth.getMe(user.id);
    }
    return this.auth.updateLocale(user.id, input.locale);
  }

  @Get()
  async list(@CurrentUser() user: UserSummary) {
    if (user.role !== 'admin') {
      throw forbidden('Only instance administrators can list users');
    }
    return { items: await this.users.list() };
  }

  @Get('lookup')
  async lookup(@CurrentUser() user: UserSummary, @Query('email') email?: string) {
    if (user.role !== 'admin') {
      throw forbidden('Only instance administrators can look up users');
    }
    if (!email) {
      return { user: null };
    }
    return { user: await this.users.findByEmail(email) };
  }

  @Post()
  async create(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    if (user.role !== 'admin') {
      throw forbidden('Only instance administrators can create users');
    }
    return this.users.create(parseInput(createUserSchema, body));
  }
}
