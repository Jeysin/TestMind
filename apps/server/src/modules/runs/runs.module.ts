import { Module } from '@nestjs/common';
import { IsolationModule } from '../isolation/isolation.module';
import { SystemModelModule } from '../system-model/system-model.module';
import { TestDataModule } from '../test-data/test-data.module';
import { UiModule } from '../ui/ui.module';
import { RunWorkerService } from './run-worker.service';
import {
  DataSetsController,
  PlanRunsController,
  PublicRunsController,
  RunsController,
  SuitesController,
} from './runs.controller';
import { RunsService } from './runs.service';

@Module({
  imports: [SystemModelModule, UiModule, TestDataModule, IsolationModule],
  controllers: [
    SuitesController,
    DataSetsController,
    RunsController,
    PlanRunsController,
    PublicRunsController,
  ],
  providers: [RunsService, RunWorkerService],
  exports: [RunsService],
})
export class RunsModule {}
