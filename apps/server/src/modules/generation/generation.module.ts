import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import {
  AssetsController,
  GenerationController,
  TestCasesController,
  TestPlansController,
} from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [SystemModelModule],
  controllers: [GenerationController, TestPlansController, TestCasesController, AssetsController],
  providers: [GenerationService],
  exports: [GenerationService],
})
export class GenerationModule {}
