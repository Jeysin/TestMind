import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function shellQuote(value: string): string {
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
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
