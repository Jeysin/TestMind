import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node --env-file=deploy/.env apps/server/dist/main.js',
      url: 'http://127.0.0.1:3000/api/healthz',
      reuseExistingServer: true,
      timeout: 60_000,
      env: {
        PORT: '3000',
        AUTO_MIGRATE: 'false',
        SSRF_ALLOW_PRIVATE_NETWORK: 'true',
      },
    },
    {
      command: 'pnpm --filter @testmind/web dev',
      url: 'http://127.0.0.1:8000',
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
