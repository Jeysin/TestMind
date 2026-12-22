import { Module } from '@nestjs/common';
import { GenerationModule } from '../generation/generation.module';
import { NetworkProxyModule } from '../network-proxy/network-proxy.module';
import { RunsModule } from '../runs/runs.module';
import { SshKeysModule } from '../ssh-keys/ssh-keys.module';
import { SystemModelModule } from '../system-model/system-model.module';
import {
  ChangeEventsController,
  GitWebhookController,
  UpdateProposalsController,
} from './changes.controller';
import { ChangesService } from './changes.service';

@Module({
  imports: [SystemModelModule, GenerationModule, RunsModule, SshKeysModule, NetworkProxyModule],
  controllers: [ChangeEventsController, UpdateProposalsController, GitWebhookController],
  providers: [ChangesService],
  exports: [ChangesService],
})
export class ChangesModule {}
