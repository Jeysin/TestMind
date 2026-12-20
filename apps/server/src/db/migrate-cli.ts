import { runMigrations } from './migrate';

runMigrations()
  .then(() => {
    console.log('[testmind] migrations applied');
  })
  .catch((error) => {
    console.error('[testmind] migration failed:', error);
    process.exitCode = 1;
  });
