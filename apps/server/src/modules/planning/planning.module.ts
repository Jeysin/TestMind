import { Module } from '@nestjs/common';
import { IterationsController, RequirementsController } from './planning.controller';
import { PlanningService } from './planning.service';

@Module({
  controllers: [IterationsController, RequirementsController],
  providers: [PlanningService],
})
export class PlanningModule {}
