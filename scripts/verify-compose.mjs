#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docker = process.platform === 'win32' ? 'docker.exe' : 'docker';

function run(args, env = process.env) {
  execFileSync(docker, args, { cwd: ROOT, stdio: 'inherit', env });
}

run(['compose', '-f', 'deploy/docker-compose.yml', 'config', '-q']);
run(['compose', '-f', 'deploy/docker-compose.external.yml', 'config', '-q'], {
  ...process.env,
  DATABASE_URL: 'postgres://testmind:testmind@db:5432/testmind',
  S3_ENDPOINT: 'http://s3:9000',
  JWT_SECRET: 'check',
  SECRET_MASTER_KEY: 'check',
});
console.log('[verify:compose] full and external compose configs are valid');
