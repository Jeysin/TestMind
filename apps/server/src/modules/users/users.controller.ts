import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser } from '../../common/auth.decorators';
import { forbidden } from '../../common/errors';
import { parseInput } from '../../common/validation';
import { UsersService } from './users.service';

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(80),
  role: z.enum(['admin', 'user']).optional(),
});

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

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
