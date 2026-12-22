import { describe, expect, it } from 'vitest';
import { extractProcessError, isGitAuthError, isGitNetworkError } from './git-ssh';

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
});
