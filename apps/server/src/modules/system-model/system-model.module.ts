import { Module } from '@nestjs/common';
import { SshKeysModule } from '../ssh-keys/ssh-keys.module';
import { SystemModelController } from './system-model.controller';
import { SystemModelService } from './system-model.service';

@Module({
  imports: [SshKeysModule],
  controllers: [SystemModelController],
  providers: [SystemModelService],
  exports: [SystemModelService],
})
export class SystemModelModule {}
