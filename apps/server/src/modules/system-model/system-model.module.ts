import { Module } from '@nestjs/common';
import { SystemModelController } from './system-model.controller';
import { SystemModelService } from './system-model.service';

@Module({
  controllers: [SystemModelController],
  providers: [SystemModelService],
  exports: [SystemModelService],
})
export class SystemModelModule {}
