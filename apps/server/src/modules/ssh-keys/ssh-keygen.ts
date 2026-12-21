import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validationError } from '../../common/errors';

export interface GeneratedSshKeyPair {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
  comment: string;
}

export interface DerivedSshPublicKey {
  publicKey: string;
  fingerprint: string;
  comment: string;
}

function fingerprintPublicKeyFile(pubKeyPath: string): string {
  const output = execFileSync('ssh-keygen', ['-lf', pubKeyPath], {
    encoding: 'utf8',
    timeout: 10_000,
  }).trim();
  return output.split(/\s+/)[1] ?? '';
}

export function generateSshKeyPair(comment: string): GeneratedSshKeyPair {
  const dir = mkdtempSync(join(tmpdir(), 'testmind-sshkey-'));
  const keyPath = join(dir, 'id_ed25519');
  try {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', keyPath], {
      stdio: 'pipe',
      timeout: 15_000,
    });
    const privateKey = readFileSync(keyPath, 'utf8');
    const publicKey = readFileSync(`${keyPath}.pub`, 'utf8').trim();
    const fingerprint = fingerprintPublicKeyFile(`${keyPath}.pub`);
    return { publicKey, privateKey, fingerprint, comment };
  } catch (error) {
    throw validationError(
      undefined,
      `生成 SSH 密钥失败，请确认服务端已安装 ssh-keygen：${(error as Error).message}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function deriveSshPublicKey(privateKeyInput: string, comment?: string): DerivedSshPublicKey {
  const trimmed = privateKeyInput.trim();
  if (!trimmed.includes('PRIVATE KEY')) {
    throw validationError(undefined, '无效的 SSH 私钥：请粘贴完整的 OpenSSH 或 PEM 私钥内容');
  }
  const dir = mkdtempSync(join(tmpdir(), 'testmind-sshkey-import-'));
  const keyPath = join(dir, 'id_key');
  const pubPath = `${keyPath}.pub`;
  try {
    writeFileSync(keyPath, `${trimmed}\n`, { mode: 0o600 });
    const derived = execFileSync('ssh-keygen', ['-y', '-P', '', '-f', keyPath], {
      encoding: 'utf8',
      timeout: 10_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const finalComment = (comment ?? '').trim();
    const publicKey = finalComment ? `${derived} ${finalComment}` : derived;
    writeFileSync(pubPath, `${publicKey}\n`, { mode: 0o600 });
    return { publicKey, fingerprint: fingerprintPublicKeyFile(pubPath), comment: finalComment };
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'VALIDATION_ERROR'
    ) {
      throw error;
    }
    throw validationError(
      undefined,
      '无法解析 SSH 私钥：请使用未设置口令的 OpenSSH / PEM 格式私钥',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
