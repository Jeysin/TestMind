import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface CliUser {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'user';
}

export interface CliConfig {
  serverUrl: string;
  token?: string;
  refreshToken?: string;
  user?: CliUser;
}

const DEFAULT_CONFIG: CliConfig = {
  serverUrl: 'http://localhost:3000',
};

export function configPath(): string {
  const baseDir = process.env.TESTMIND_CONFIG_DIR ?? join(homedir(), '.testmind');
  return join(baseDir, 'config.json');
}

export function loadConfig(): CliConfig {
  try {
    const raw = readFileSync(configPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<CliConfig>;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: CliConfig): void {
  const filePath = configPath();
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}
