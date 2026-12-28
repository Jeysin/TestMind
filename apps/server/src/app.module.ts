import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RequestContextMiddleware } from './common/request-context.middleware';
import { DbModule } from './db/db.service';
import { QueueModule } from './infra/queue/queue.service';
import { StorageModule } from './infra/storage/object-storage';
import { AiModule } from './modules/ai/ai.module';
import { AuditController } from './modules/audit/audit.controller';
import { AuditInterceptor } from './modules/audit/audit.interceptor';
import { AuditModule } from './modules/audit/audit.service';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthModule } from './modules/auth/auth.module';
import { ChangesModule } from './modules/changes/changes.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DefectsModule } from './modules/defects/defects.module';
import { GenerationModule } from './modules/generation/generation.module';
import { GlobalModule } from './modules/global/global.module';
import { HealthModule } from './modules/health/health.module';
import { IsolationModule } from './modules/isolation/isolation.module';
import { ModelConfigsModule } from './modules/model-configs/model-configs.module';
import { NetworkProxyModule } from './modules/network-proxy/network-proxy.module';
import { PerfModule } from './modules/perf/perf.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { RunsModule } from './modules/runs/runs.module';
import { SecretsModule } from './modules/secrets/secrets.module';
import { SshKeysModule } from './modules/ssh-keys/ssh-keys.module';
import { SystemModelModule } from './modules/system-model/system-model.module';
import { TestDataModule } from './modules/test-data/test-data.module';
import { UiModule } from './modules/ui/ui.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    DbModule,
    StorageModule,
    QueueModule,
    AuditModule,
    AuthModule,
    ProjectsModule,
    SecretsModule,
    SshKeysModule,
    NetworkProxyModule,
    ModelConfigsModule,
    UsersModule,
    AiModule,
    SystemModelModule,
    DashboardModule,
    GlobalModule,
    GenerationModule,
    TestDataModule,
    IsolationModule,
    RunsModule,
    DefectsModule,
    ChangesModule,
    PerfModule,
    UiModule,
    HealthModule,
  ],
  controllers: [AuditController],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
