import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildGitProxyUrl,
  cleanGitErrorDetail,
  extractProcessError,
  isGitAuthError,
  isGitNetworkError,
  isGitTransientError,
  withGitNetwork,
} from './git-ssh';

describe('git ssh error helpers', () => {
  it('classifies connection timeout and DNS failures as network errors', () => {
    expect(
      isGitNetworkError('ssh: connect to host gitlab.example.com port 8022: Connection timed out'),
    ).toBe(true);
    expect(isGitNetworkError('ssh: Could not resolve hostname gitlab.example.com')).toBe(true);
    expect(isGitNetworkError('fatal: Network is unreachable')).toBe(true);
    expect(
      isGitAuthError('ssh: connect to host gitlab.example.com port 8022: Connection timed out'),
    ).toBe(false);
  });

  it('classifies public key failures as authentication errors', () => {
    expect(isGitAuthError('git@gitlab.example.com: Permission denied (publickey).')).toBe(true);
    expect(isGitAuthError('Host key verification failed.')).toBe(true);
    expect(isGitNetworkError('git@gitlab.example.com: Permission denied (publickey).')).toBe(false);
  });

  it('extracts stderr or falls back to the error message', () => {
    expect(
      extractProcessError({ stderr: Buffer.from('fatal: repository not found'), message: 'cmd' }),
    ).toBe('fatal: repository not found');
    expect(extractProcessError({ message: 'Command failed' })).toBe('Command failed');
  });

  it('classifies interrupted SSH transfers as retryable network errors and cleans noisy lines', () => {
    const detail = [
      "正克隆到 '/tmp/testmind-git-abc'...",
      "Warning: Permanently added '[gitlab.example.com]:8022' (ED25519) to the list of known hosts.",
      'Connection to gitlab.example.com closed by remote host.',
      'client_loop: send disconnect: Broken pipe',
      'fetch-pack: unexpected disconnect while reading sideband packet',
      '致命错误：过早的文件结束符（EOF）',
    ].join('\n');
    expect(isGitNetworkError(detail)).toBe(true);
    expect(isGitTransientError(detail)).toBe(true);
    expect(isGitTransientError('Connection timed out')).toBe(false);
    const cleaned = cleanGitErrorDetail(detail);
    expect(cleaned).not.toContain('正克隆到');
    expect(cleaned).not.toContain('Permanently added');
    expect(cleaned).toContain('closed by remote host');
    expect(cleaned).toContain('过早的文件结束符');
  });

  it('builds proxy URLs with escaped credentials and socks5h scheme', () => {
    expect(buildGitProxyUrl({ protocol: 'http', host: 'proxy.local', port: 3128 })).toBe(
      'http://proxy.local:3128',
    );
    expect(
      buildGitProxyUrl({
        protocol: 'http',
        host: 'proxy.local',
        port: 3128,
        username: 'user@corp',
        password: 'p:ss',
      }),
    ).toBe('http://user%40corp:p%3Ass@proxy.local:3128');
    expect(
      buildGitProxyUrl({
        protocol: 'socks5',
        host: 'socks-proxy.example',
        port: 1080,
        username: 'u',
      }),
    ).toBe('socks5h://u:@socks-proxy.example:1080');
  });

  it('applies proxy env vars and SSH ProxyCommand, then cleans the temp directory', () => {
    const httpsHandle = withGitNetwork({
      proxy: { protocol: 'http', host: 'proxy.example', port: 8080 },
    });
    expect(httpsHandle.env.HTTPS_PROXY).toBe('http://proxy.example:8080');
    expect(httpsHandle.env.http_proxy).toBe('http://proxy.example:8080');
    expect(httpsHandle.env.GIT_SSH_COMMAND).toBeUndefined();
    httpsHandle.cleanup();

    const sshHandle = withGitNetwork({
      privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\ndummy\n-----END OPENSSH PRIVATE KEY-----',
      proxy: {
        protocol: 'socks5',
        host: 'proxy.example',
        port: 1080,
        username: 'u',
        password: 'p',
      },
    });
    expect(sshHandle.env.GIT_SSH_COMMAND).toContain('ProxyCommand=');
    expect(sshHandle.env.TESTMIND_GIT_PROXY_URL).toBe('socks5h://u:p@proxy.example:1080');
    const scriptPath = /proxy-command\.cjs'/.exec(sshHandle.env.GIT_SSH_COMMAND ?? '')?.[0];
    expect(scriptPath).toBeTruthy();
    sshHandle.cleanup();
    expect(existsSync(scriptPath?.replace("'", '') ?? '')).toBe(false);
  });
});
