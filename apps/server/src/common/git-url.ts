import { validationError } from './errors';

const REMOTE_PATTERNS = [
  /^https?:\/\/[^\s/]+\/[^\s]+$/i,
  /^ssh:\/\/[^\s]+$/i,
  /^git:\/\/[^\s]+$/i,
  /^[A-Za-z0-9._-]+@[^\s:/]+:[^\s]+$/,
];

/**
 * TestMind runs inside containers, so a local filesystem path is meaningless to the server.
 * Accepts only remote Git URLs (http/https/ssh/git or scp-like git@host:path).
 */
export function normalizeGitRepoUrl(value: string | null | undefined): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\/[^/?#@]+@/i.test(trimmed)) {
    throw validationError(
      undefined,
      'Git 仓库地址不能包含账号或密码，请使用 SSH 地址（如 git@github.com:org/repo.git）',
    );
  }
  if (REMOTE_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return trimmed;
  }
  throw validationError(
    undefined,
    'Git 仓库地址必须是远程地址（如 https://github.com/org/repo.git 或 git@github.com:org/repo.git），不支持本地路径',
  );
}

export function normalizeGitBranch(value: string | null | undefined): string {
  return (value ?? '').trim();
}

/** Whether the repository URL should be accessed over SSH (ssh:// or scp-like git@host:path). */
export function isSshRepoUrl(value: string | null | undefined): boolean {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return false;
  return /^ssh:\/\//i.test(trimmed) || /^[A-Za-z0-9._-]+@[^\s:/]+:[^\s]+$/.test(trimmed);
}
