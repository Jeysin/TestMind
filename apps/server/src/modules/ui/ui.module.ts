import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import { UiController } from './ui.controller';
import { UiService } from './ui.service';
import { UiDesktopExecutorService } from './ui-desktop-executor.service';
import { UiExecutionRecorder } from './ui-execution-recorder.service';
import { UiWebExecutorService } from './ui-web-executor.service';

@Module({
  imports: [SystemModelModule],
  controllers: [UiController],
  providers: [UiService, UiExecutionRecorder, UiWebExecutorService, UiDesktopExecutorService],
  exports: [UiService, UiWebExecutorService, UiDesktopExecutorService],
})
export class UiModule {}
