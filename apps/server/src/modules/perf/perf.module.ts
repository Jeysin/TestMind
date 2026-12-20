import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import { PerfController } from './perf.controller';
import { PerfService } from './perf.service';
import { PerfWorkerService } from './perf-worker.service';

@Module({
  imports: [SystemModelModule],
  controllers: [PerfController],
  providers: [PerfService, PerfWorkerService],
  exports: [PerfService],
})
export class PerfModule {}
