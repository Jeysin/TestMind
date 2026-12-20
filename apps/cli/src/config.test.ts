import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configPath, loadConfig, saveConfig } from './config';

describe('cli config', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'testmind-cli-'));
    process.env.TESTMIND_CONFIG_DIR = dir;
  });

  afterEach(() => {
    delete process.env.TESTMIND_CONFIG_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns default config when no config file exists', () => {
    expect(loadConfig()).toEqual({ serverUrl: 'http://localhost:3000' });
  });

  it('persists and loads config', () => {
    saveConfig({
      serverUrl: 'http://testmind.local:3000',
      token: 'tm_test_token',
      refreshToken: 'refresh_token',
      user: { id: 'u1', email: 'admin@example.com', name: 'Admin', role: 'admin' },
    });
    expect(configPath()).toBe(join(dir, 'config.json'));
    expect(loadConfig()).toEqual({
      serverUrl: 'http://testmind.local:3000',
      token: 'tm_test_token',
      refreshToken: 'refresh_token',
      user: { id: 'u1', email: 'admin@example.com', name: 'Admin', role: 'admin' },
    });
  });
});
