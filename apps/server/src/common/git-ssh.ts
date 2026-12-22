import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function shellQuote(value: string): string {
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

const NETWORK_ERROR_PATTERN =
  /Connection timed out|Connection refused|Network is unreachable|No route to host|Could not resolve hostname|Temporary failure in name resolution|Name or service not known|Connection reset|Operation timed out/i;

const SSH_AUTH_ERROR_PATTERN =
  /Permission denied|publickey|Host key verification failed|Authentication failed|No more authentication methods/i;

/** Whether a Git/SSH command failure is caused by network or DNS reachability. */
export function isGitNetworkError(message: string): boolean {
  return NETWORK_ERROR_PATTERN.test(message);
}

/** Whether a Git/SSH command failure is caused by SSH key or host authentication. */
export function isGitAuthError(message: string): boolean {
  return SSH_AUTH_ERROR_PATTERN.test(message);
}

/** Extract stderr (or fallback message) from a failed child process error. */
export function extractProcessError(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as { stderr?: string | Buffer; message?: string };
    const stderr =
      typeof candidate.stderr === 'string'
        ? candidate.stderr
        : Buffer.isBuffer(candidate.stderr)
          ? candidate.stderr.toString('utf8')
          : '';
    const text = stderr.trim() || (candidate.message ?? '').trim();
    if (text) return text.slice(0, 800);
  }
  return String(error).slice(0, 800);
}

/**
 * Creates a temporary SSH key + known_hosts sandbox for Git operations.
 * The key is only written to a temp directory with restricted permissions and removed afterwards.
 */
export function withGitSshKey(privateKey: string): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'testmind-git-ssh-'));
  const keyPath = join(dir, 'id_ed25519');
  const knownHostsPath = join(dir, 'known_hosts');
  writeFileSync(keyPath, privateKey.endsWith('\n') ? privateKey : `${privateKey}\n`, {
    mode: 0o600,
  });
  writeFileSync(knownHostsPath, '', { mode: 0o600 });
  const sshCommand = [
    'ssh',
    '-i',
    shellQuote(keyPath),
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${shellQuote(knownHostsPath)}`,
  ].join(' ');
  return {
    env: {
      ...process.env,
      GIT_SSH_COMMAND: sshCommand,
      GIT_TERMINAL_PROMPT: '0',
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
