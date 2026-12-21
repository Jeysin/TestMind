const REMOTE_GIT_RE =
  /^(https?:\/\/[^\s/]+\/[^\s]+|ssh:\/\/[^\s]+|git:\/\/[^\s]+|[A-Za-z0-9._-]+@[^\s:/]+:[^\s]+)$/i;

export function validateRemoteGitRepo(_: unknown, value?: string) {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return Promise.resolve();
  if (/^https?:\/\/[^/?#@]+@/i.test(trimmed)) {
    return Promise.reject(
      new Error(
        'Git 仓库地址不能包含账号或密码，请使用 SSH 地址（如 git@github.com:org/repo.git）',
      ),
    );
  }
  if (REMOTE_GIT_RE.test(trimmed)) return Promise.resolve();
  return Promise.reject(
    new Error('请输入远程 Git 仓库地址（如 https://github.com/org/repo.git），不支持本地路径'),
  );
}
