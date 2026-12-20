import { describe, expect, it } from 'vitest';
import { maskSecret, SecretCipher } from './secret-cipher';

describe('SecretCipher', () => {
  const cipher = new SecretCipher('unit-test-master-key');

  it('encrypts and decrypts values', () => {
    const encrypted = cipher.encrypt('super-secret-value');
    expect(encrypted).not.toContain('super-secret-value');
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(cipher.decrypt(encrypted)).toBe('super-secret-value');
  });

  it('produces different ciphertexts for the same plaintext', () => {
    expect(cipher.encrypt('same')).not.toBe(cipher.encrypt('same'));
  });

  it('rejects tampered payloads', () => {
    const encrypted = cipher.encrypt('value');
    const tampered = `${encrypted.slice(0, -2)}xx`;
    expect(() => cipher.decrypt(tampered)).toThrow();
  });

  it('masks secret values', () => {
    expect(maskSecret('sk-1234567890abcdef')).toBe('****cdef');
    expect(maskSecret('abc')).toBe('****');
  });
});
