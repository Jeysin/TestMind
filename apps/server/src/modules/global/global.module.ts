import { Module } from '@nestjs/common';
import { GlobalController, MetaController } from './global.controller';
import { GlobalService } from './global.service';

@Module({
  controllers: [GlobalController, MetaController],
  providers: [GlobalService],
})
export class GlobalModule {}
