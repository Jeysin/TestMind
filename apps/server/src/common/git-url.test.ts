import { describe, expect, it } from 'vitest';
import { isSshRepoUrl, normalizeGitBranch, normalizeGitRepoUrl } from './git-url';

describe('normalizeGitRepoUrl', () => {
  it.each([
    'https://github.com/org/repo.git',
    'http://git.example.com/team/repo',
    'ssh://git@git.example.com:2222/org/repo.git',
    'git://git.example.com/org/repo.git',
    'git@github.com:org/repo.git',
    '  https://github.com/org/repo.git  ',
  ])('accepts remote url %s', (url) => {
    expect(normalizeGitRepoUrl(url)).toBe(url.trim());
  });

  it.each([
    '/srv/repos/app',
    './repo',
    '../repo',
    'C:\\repos\\app',
    'D:/repos/app',
    'file:///srv/repos/app',
    '\\\\server\\share\\repo',
    'repo.git',
    'https://github.com/',
  ])('rejects local or non-remote value %s', (url) => {
    expect(() => normalizeGitRepoUrl(url)).toThrow(/远程地址/);
  });

  it.each([
    'https://user:token@github.com/org/repo.git',
    'http://token@git.example.com/team/repo.git',
  ])('rejects credentials embedded in url %s', (url) => {
    expect(() => normalizeGitRepoUrl(url)).toThrow(/不能包含账号或密码/);
  });

  it('treats empty values as not configured', () => {
    expect(normalizeGitRepoUrl('')).toBe('');
    expect(normalizeGitRepoUrl('   ')).toBe('');
    expect(normalizeGitRepoUrl(undefined)).toBe('');
  });

  it('trims branch names', () => {
    expect(normalizeGitBranch(' main ')).toBe('main');
    expect(normalizeGitBranch(undefined)).toBe('');
  });

  it('detects SSH repository urls', () => {
    expect(isSshRepoUrl('ssh://git@gitlab.example.com:8022/team/app.git')).toBe(true);
    expect(isSshRepoUrl('git@github.com:org/repo.git')).toBe(true);
    expect(isSshRepoUrl('https://github.com/org/repo.git')).toBe(false);
    expect(isSshRepoUrl('git://127.0.0.1:9418/repo.git')).toBe(false);
    expect(isSshRepoUrl('')).toBe(false);
  });
});
