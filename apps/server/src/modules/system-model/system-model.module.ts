import { Module } from '@nestjs/common';
import { NetworkProxyModule } from '../network-proxy/network-proxy.module';
import { SshKeysModule } from '../ssh-keys/ssh-keys.module';
import { SystemModelController } from './system-model.controller';
import { SystemModelService } from './system-model.service';

@Module({
  imports: [SshKeysModule, NetworkProxyModule],
  controllers: [SystemModelController],
  providers: [SystemModelService],
  exports: [SystemModelService],
})
export class SystemModelModule {}
