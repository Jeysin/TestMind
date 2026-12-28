import { Module } from '@nestjs/common';
import { DoublesController } from './doubles.controller';
import { DoublesService } from './doubles.service';
import { GatewayRuntimeService } from './gateway-runtime.service';
import { IsolationController } from './isolation.controller';
import { IsolationRuntimeService } from './isolation-runtime.service';
import { ManagedEnvironmentService } from './managed-environment.service';
import { StubController } from './stub.controller';

@Module({
  controllers: [DoublesController, IsolationController, StubController],
  providers: [
    DoublesService,
    IsolationRuntimeService,
    ManagedEnvironmentService,
    GatewayRuntimeService,
  ],
  exports: [
    DoublesService,
    IsolationRuntimeService,
    ManagedEnvironmentService,
    GatewayRuntimeService,
  ],
})
export class IsolationModule {}
