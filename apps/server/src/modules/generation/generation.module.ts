import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import { TestDataModule } from '../test-data/test-data.module';
import {
  AssetsController,
  EndpointCoverageController,
  GenerationController,
  TestCasesController,
  TestPlansController,
} from './generation.controller';
import { GenerationService } from './generation.service';

@Module({
  imports: [SystemModelModule, TestDataModule],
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
