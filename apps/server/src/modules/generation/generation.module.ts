import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import {
  AssetsController,
  EndpointCoverageController,
  GenerationController,
  TestCasesController,
  TestPlansController,
} from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [SystemModelModule],
  controllers: [
    GenerationController,
    TestPlansController,
    EndpointCoverageController,
    TestCasesController,
    AssetsController,
  ],
  providers: [GenerationService],
  exports: [GenerationService],
})
export class GenerationModule {}
