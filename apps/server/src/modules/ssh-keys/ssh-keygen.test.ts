import { describe, expect, it } from 'vitest';
import { deriveSshPublicKey, generateSshKeyPair } from './ssh-keygen';

describe('ssh key helpers', () => {
  it('generates an ed25519 key pair with fingerprint', () => {
    const pair = generateSshKeyPair('tester@example.com');
    expect(pair.publicKey.startsWith('ssh-ed25519 ')).toBe(true);
    expect(pair.publicKey.endsWith('tester@example.com')).toBe(true);
    expect(pair.privateKey).toContain('PRIVATE KEY');
    expect(pair.fingerprint).toMatch(/^SHA256:/);
  });

  it('derives the matching public key from a private key', () => {
    const pair = generateSshKeyPair('first@example.com');
    const derived = deriveSshPublicKey(pair.privateKey, 'second@example.com');
    const pairKeyBody = pair.publicKey.split(/\s+/)[1];
    expect(derived.publicKey.split(/\s+/)[1]).toBe(pairKeyBody);
    expect(derived.publicKey.endsWith('second@example.com')).toBe(true);
    expect(derived.fingerprint).toBe(pair.fingerprint);
  });

  it('rejects invalid private key content', () => {
    expect(() => deriveSshPublicKey('not a private key')).toThrow(/无效的 SSH 私钥/);
    expect(() =>
      deriveSshPublicKey('-----BEGIN PRIVATE KEY-----\nbroken\n-----END PRIVATE KEY-----'),
    ).toThrow(/无法解析 SSH 私钥/);
  });
});
