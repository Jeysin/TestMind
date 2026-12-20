import { Module } from '@nestjs/common';
import { EnvironmentsController } from '../environments/environments.controller';
import { EnvironmentsService } from '../environments/environments.service';
import { SecretsController } from './secrets.controller';
import { SecretsService } from './secrets.service';

@Module({
  controllers: [EnvironmentsController, SecretsController],
  providers: [EnvironmentsService, SecretsService],
})
export class SecretsModule {}
