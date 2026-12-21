import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser } from '../../common/auth.decorators';
import { parseInput } from '../../common/validation';
import { SshKeysService } from './ssh-keys.service';

const updateSshKeySchema = z.object({
  privateKey: z.string().trim().min(1).max(20000),
  comment: z.string().trim().max(120).optional(),
});

@ApiTags('ssh-keys')
@Controller('me/ssh-key')
export class SshKeysController {
  constructor(private readonly sshKeys: SshKeysService) {}

  @Get()
  async get(@CurrentUser() user: UserSummary) {
    return this.sshKeys.getOrCreate(user.id, user.email);
  }

  @Post('regenerate')
  async regenerate(@CurrentUser() user: UserSummary) {
    return this.sshKeys.regenerate(user);
  }

  @Put()
  async update(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    return this.sshKeys.updatePrivateKey(user, parseInput(updateSshKeySchema, body));
  }
}
