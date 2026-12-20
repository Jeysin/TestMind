import {
  Global,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { loadConfig } from '../config';
import * as schema from './schema';

@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);
  private readonly pool: Pool;
  readonly db: NodePgDatabase<typeof schema>;

  constructor() {
    const config = loadConfig();
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: Number(process.env.DB_POOL_MAX ?? 10),
    });
    this.pool.on('error', (error) => this.logger.warn(`PostgreSQL pool error: ${error.message}`));
    this.db = drizzle(this.pool, { schema });
  }

  async onModuleInit(): Promise<void> {
    try {
      const result = await this.pool.query('SELECT version() AS version');
      const version = String(result.rows[0]?.version ?? 'unknown');
      // Record version only; do NOT enforce a minimum version (PostgreSQL 16-19 supported).
      this.logger.log(`PostgreSQL connected: ${version.split(' ').slice(0, 2).join(' ')}`);
    } catch (error) {
      this.logger.warn(`PostgreSQL not reachable at startup: ${(error as Error).message}`);
    }
  }

  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [DbService],
  exports: [DbService],
})
export class DbModule {}
