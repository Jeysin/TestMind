import { Module } from '@nestjs/common';
import { NetworkProxyController } from './network-proxy.controller';
import { NetworkProxyService } from './network-proxy.service';

@Module({
  controllers: [NetworkProxyController],
  providers: [NetworkProxyService],
  exports: [NetworkProxyService],
})
export class NetworkProxyModule {}
