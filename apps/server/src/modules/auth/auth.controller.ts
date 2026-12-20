import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser, Public } from '../../common/auth.decorators';
import { parseInput } from '../../common/validation';
import { AuthService } from './auth.service';

const setupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(80),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const scopeSchema = z
  .string()
  .max(60)
  .regex(/^(\*|[a-z][a-z0-9-]*:(read|write|\*))$/, 'scope must be "*" or resource:action');

const createApiTokenSchema = z.object({
  name: z.string().min(1).max(80),
  scopes: z.array(scopeSchema).max(20).optional(),
  expiresInDays: z.number().int().min(1).max(3650).optional(),
});

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Get('setup-status')
  async setupStatus() {
    return { setupRequired: await this.auth.isSetupRequired() };
  }

  @Public()
  @Post('setup')
  async setup(@Body() body: unknown) {
    return this.auth.setup(parseInput(setupSchema, body));
  }

  @Public()
  @Post('login')
  async login(@Body() body: unknown) {
    const input = parseInput(loginSchema, body);
    return this.auth.login(input.email, input.password);
  }

  @Public()
  @Post('refresh')
  async refresh(@Body() body: unknown) {
    const input = parseInput(refreshSchema, body);
    return this.auth.refresh(input.refreshToken);
  }

  @Public()
  @Post('logout')
  async logout(@Body() body: unknown) {
    const input = parseInput(refreshSchema, body);
    await this.auth.logout(input.refreshToken);
    return { ok: true };
  }

  @Get('me')
  async me(@CurrentUser() user: UserSummary) {
    return this.auth.getMe(user.id);
  }

  @Post('api-tokens')
  async createApiToken(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    const input = parseInput(createApiTokenSchema, body);
    return this.auth.createApiToken(user.id, input);
  }

  @Get('api-tokens')
  async listApiTokens(@CurrentUser() user: UserSummary) {
    return { items: await this.auth.listApiTokens(user.id) };
  }

  @Delete('api-tokens/:id')
  async revokeApiToken(@CurrentUser() user: UserSummary, @Param('id') id: string) {
    await this.auth.revokeApiToken(user.id, id);
    return { ok: true };
  }
}
