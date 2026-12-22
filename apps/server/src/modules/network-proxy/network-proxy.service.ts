import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { validationError } from '../../common/errors';
import type { GitProxyConfig, GitProxyProtocol } from '../../common/git-ssh';
import {
  type ProxyProbeResult,
  type ProxyProbeTarget,
  probeNetworkProxy,
} from '../../common/proxy-probe';
import { loadConfig } from '../../config';
import { DbService } from '../../db/db.service';
import { instanceSettings } from '../../db/schema';
import { SecretCipher } from '../../infra/crypto/secret-cipher';

const SETTINGS_KEY = 'network_proxy';

type StoredNetworkProxy = {
  enabled: boolean;
  protocol: GitProxyProtocol;
  host: string;
  port: number;
  username: string;
  passwordEncrypted: string;
};

export interface NetworkProxyView {
  enabled: boolean;
  protocol: GitProxyProtocol;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  updatedAt: Date | null;
}

export interface NetworkProxyInput {
  enabled: boolean;
  protocol: GitProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  clearPassword?: boolean;
}

function parseProbeTarget(raw?: string): ProxyProbeTarget | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  let host = '';
  let port: number | undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      host = url.hostname.replace(/^\[|\]$/g, '');
      port = url.port ? Number(url.port) : url.protocol === 'http:' ? 80 : 443;
    } catch {
      throw validationError('测试目标格式应为 host:port，例如 gitlab.example.com:443');
    }
  } else {
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
    const plain = /^([^:\s/]+)(?::(\d+))?$/.exec(text);
    const match = bracketed ?? plain;
    if (!match) {
      throw validationError('测试目标格式应为 host:port，例如 gitlab.example.com:443');
    }
    host = match[1] ?? '';
    port = match[2] ? Number(match[2]) : 443;
  }
  if (!host || !port || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw validationError('测试目标端口范围为 1 - 65535，例如 gitlab.example.com:443');
  }
  return { host, port };
}

const DEFAULT_PROXY: StoredNetworkProxy = {
  enabled: false,
  protocol: 'http',
  host: '',
  port: 8080,
  username: '',
  passwordEncrypted: '',
};

@Injectable()
export class NetworkProxyService {
  private readonly cipher = new SecretCipher(loadConfig().masterKey);

  constructor(private readonly db: DbService) {}

  private parseStored(value: Record<string, unknown> | undefined): StoredNetworkProxy {
    if (!value) return { ...DEFAULT_PROXY };
    return {
      enabled: value.enabled === true,
      protocol: value.protocol === 'socks5' ? 'socks5' : 'http',
      host: typeof value.host === 'string' ? value.host : '',
      port:
        typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0
          ? value.port
          : DEFAULT_PROXY.port,
      username: typeof value.username === 'string' ? value.username : '',
      passwordEncrypted: typeof value.passwordEncrypted === 'string' ? value.passwordEncrypted : '',
    };
  }

  private async readRow() {
    const [row] = await this.db.db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.key, SETTINGS_KEY))
      .limit(1);
    return row ?? null;
  }

  async getConfig(): Promise<NetworkProxyView> {
    const row = await this.readRow();
    const stored = this.parseStored(row?.value);
    return {
      enabled: stored.enabled,
      protocol: stored.protocol,
      host: stored.host,
      port: stored.port,
      username: stored.username,
      hasPassword: Boolean(stored.passwordEncrypted),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async update(userId: string, input: NetworkProxyInput): Promise<NetworkProxyView> {
    const host = input.host.trim();
    const username = (input.username ?? '').trim();
    if (input.enabled && !host) {
      throw validationError('启用网络代理时必须填写代理主机地址');
    }
    if (host && (/[\s/@]/.test(host) || host.includes('://'))) {
      throw validationError('代理主机只填写主机名或 IP，不要包含协议前缀、路径、空格或 @ 符号');
    }
    if (input.password && !username) {
      throw validationError('填写代理密码时必须同时填写代理用户名');
    }

    const existingRow = await this.readRow();
    const existing = this.parseStored(existingRow?.value);
    let passwordEncrypted = existing.passwordEncrypted;
    if (input.password) {
      passwordEncrypted = this.cipher.encrypt(input.password);
    } else if (input.clearPassword) {
      passwordEncrypted = '';
    }

    const stored: StoredNetworkProxy = {
      enabled: input.enabled,
      protocol: input.protocol,
      host,
      port: input.port,
      username,
      passwordEncrypted,
    };
    const now = new Date();
    await this.db.db
      .insert(instanceSettings)
      .values({
        key: SETTINGS_KEY,
        value: stored,
        updatedBy: userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: instanceSettings.key,
        set: { value: stored, updatedBy: userId, updatedAt: now },
      });
    return this.getConfig();
  }

  async testConnection(input: {
    protocol: GitProxyProtocol;
    host: string;
    port: number;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    target?: string;
  }): Promise<ProxyProbeResult> {
    const host = input.host.trim().replace(/^\[|\]$/g, '');
    const username = (input.username ?? '').trim();
    if (!host) throw validationError('请先填写代理主机地址');
    if (/[\s/@]/.test(host) || host.includes('://')) {
      throw validationError('代理主机只填写主机名或 IP，不要包含协议前缀、路径、空格或 @ 符号');
    }
    if (input.password && !username) {
      throw validationError('填写代理密码时必须同时填写代理用户名');
    }
    const target = parseProbeTarget(input.target);
    const existingRow = await this.readRow();
    const existing = this.parseStored(existingRow?.value);
    let password: string | undefined = input.password || undefined;
    if (!password && !input.clearPassword && existing.passwordEncrypted) {
      try {
        password = this.cipher.decrypt(existing.passwordEncrypted);
      } catch {
        password = undefined;
      }
    }
    const proxy: GitProxyConfig = {
      protocol: input.protocol,
      host,
      port: input.port,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    };
    return probeNetworkProxy({ proxy, ...(target ? { target } : {}) });
  }

  /** Resolve the effective proxy config for server-side Git operations. */
  async getResolvedConfig(): Promise<GitProxyConfig | null> {
    const row = await this.readRow();
    const stored = this.parseStored(row?.value);
    if (!stored.enabled || !stored.host) return null;
    let password = '';
    if (stored.passwordEncrypted) {
      try {
        password = this.cipher.decrypt(stored.passwordEncrypted);
      } catch {
        throw validationError('网络代理密码无法解密，请在「设置 → 网络代理」中重新填写并保存');
      }
    }
    return {
      protocol: stored.protocol,
      host: stored.host,
      port: stored.port,
      ...(stored.username ? { username: stored.username } : {}),
      ...(password ? { password } : {}),
    };
  }
}
