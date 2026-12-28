import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@testmind/shared';
import { type CertificateAuthority, ensureCertificateAuthority } from '@testmind/stub-gateway';
import { AppError } from '../../common/errors';
import { loadConfig } from '../../config';

const execFileAsync = promisify(execFile);

export interface DockerAvailability {
  available: boolean;
  version?: string;
  error?: string;
}

@Injectable()
export class IsolationRuntimeService {
  readonly config = loadConfig();
  private dockerCache: { at: number; value: DockerAvailability } | null = null;

  get baseDir(): string {
    return this.config.isolationCaDir;
  }

  sessionDir(sessionId: string): string {
    return join(this.baseDir, 'sessions', sessionId);
  }

  caDir(): string {
    return join(this.baseDir, 'ca');
  }

  /** Ensures the local test CA exists; requires the openssl binary. */
  ensureCa(): CertificateAuthority {
    mkdirSync(this.caDir(), { recursive: true });
    try {
      return ensureCertificateAuthority(this.caDir());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new AppError(
        ERROR_CODES.ISOLATION_RUNTIME_FAILED,
        `生成本地测试 CA 失败（托管环境需要 openssl）：${message.slice(0, 300)}`,
        500,
      );
    }
  }

  /** Exposes only the CA certificate (never the private key) for mounting into SUT containers. */
  writePublicCa(sessionId: string): string {
    const ca = this.ensureCa();
    const publicDir = join(this.sessionDir(sessionId), 'ca-public');
    mkdirSync(publicDir, { recursive: true });
    const certPem = readFileSync(ca.certPath, 'utf8');
    const target = join(publicDir, 'ca.pem');
    writeFileSync(target, certPem, { mode: 0o644 });
    return publicDir;
  }

  /** Locates packages/stub-gateway/dist so it can be mounted into the gateway container. */
  resolveGatewayDistDir(): string | null {
    const candidates: string[] = [];
    if (this.config.isolationGatewayDistDir) candidates.push(this.config.isolationGatewayDistDir);
    candidates.push(resolve(__dirname, '../../../../../packages/stub-gateway/dist'));
    candidates.push(resolve(process.cwd(), 'packages/stub-gateway/dist'));
    for (const candidate of candidates) {
      if (existsSync(join(candidate, 'bin', 'gateway.js'))) return candidate;
    }
    return null;
  }

  async dockerAvailable(force = false): Promise<DockerAvailability> {
    if (!force && this.dockerCache && Date.now() - this.dockerCache.at < 30000) {
      return this.dockerCache.value;
    }
    try {
      const { stdout } = await execFileAsync(
        'docker',
        ['version', '--format', '{{.Server.Version}}'],
        {
          timeout: 4000,
        },
      );
      const value: DockerAvailability = { available: true, version: stdout.toString().trim() };
      this.dockerCache = { at: Date.now(), value };
      return value;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const value: DockerAvailability = { available: false, error: message.slice(0, 300) };
      this.dockerCache = { at: Date.now(), value };
      return value;
    }
  }
}

export { execFileAsync };
