import { Body, Controller, Get, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { UserSummary } from '@testmind/shared';
import { z } from 'zod';
import { CurrentUser } from '../../common/auth.decorators';
import { forbidden } from '../../common/errors';
import { parseInput } from '../../common/validation';
import { NetworkProxyService } from './network-proxy.service';

const updateSchema = z.object({
  enabled: z.boolean(),
  protocol: z.enum(['http', 'socks5']),
  host: z.string().trim().max(255),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(255).optional(),
  password: z.string().max(500).optional(),
  clearPassword: z.boolean().optional(),
});

@ApiTags('settings')
@Controller('settings/network-proxy')
export class NetworkProxyController {
  constructor(private readonly networkProxy: NetworkProxyService) {}

  @Get()
  async get() {
    return this.networkProxy.getConfig();
  }

  @Put()
  async update(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    if (user.role !== 'admin') {
      throw forbidden('仅实例管理员可在设置中管理网络代理配置');
    }
    return this.networkProxy.update(user.id, parseInput(updateSchema, body));
  }

  @Post('test')
  async test(@CurrentUser() user: UserSummary, @Body() body: unknown) {
    if (user.role !== 'admin') {
      throw forbidden('仅实例管理员可在设置中测试网络代理配置');
    }
    const input = parseInput(updateSchema.extend({ target: z.string().max(500).optional() }), body);
    return this.networkProxy.testConnection(input);
  }
}
