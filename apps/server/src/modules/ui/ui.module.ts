import { Module } from '@nestjs/common';
import { SystemModelModule } from '../system-model/system-model.module';
import { UiController } from './ui.controller';
import { UiService } from './ui.service';
import { UiWebExecutorService } from './ui-web-executor.service';

@Module({
  imports: [SystemModelModule],
  controllers: [UiController],
  providers: [UiService, UiWebExecutorService],
  exports: [UiService, UiWebExecutorService],
})
export class UiModule {}
