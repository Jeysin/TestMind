import { Module } from '@nestjs/common';
import { DataDashboardService } from './data-dashboard.service';
import { DataFixturesService } from './data-fixtures.service';
import { DataLifecycleService } from './data-lifecycle.service';
import { DataProviderService } from './data-provider.service';
import { DataReadinessService } from './data-readiness.service';
import { DataResolverService } from './data-resolver.service';
import { DataResourcesService } from './data-resources.service';
import { DataSeedScriptsService } from './data-seed-scripts.service';
import { DataSourcesService } from './data-sources.service';
import { FixtureExecutorService } from './fixture-executor.service';
import {
  DataFixturesController,
  DataLifecycleController,
  DataReadinessController,
  DataResourcesController,
  DataSeedScriptsController,
  DataSourcesController,
} from './test-data.controller';

@Module({
  controllers: [
    DataSourcesController,
    DataResourcesController,
    DataFixturesController,
    DataSeedScriptsController,
    DataLifecycleController,
    DataReadinessController,
  ],
  providers: [
    DataSourcesService,
    DataProviderService,
    DataResourcesService,
    DataSeedScriptsService,
    FixtureExecutorService,
    DataFixturesService,
    DataResolverService,
    DataReadinessService,
    DataLifecycleService,
    DataDashboardService,
  ],
  exports: [
    DataSourcesService,
    DataProviderService,
    DataResourcesService,
    DataSeedScriptsService,
    FixtureExecutorService,
    DataFixturesService,
    DataResolverService,
    DataReadinessService,
    DataLifecycleService,
    DataDashboardService,
  ],
})
export class TestDataModule {}
