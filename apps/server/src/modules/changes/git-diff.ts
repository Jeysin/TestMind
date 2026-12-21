import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenApiChange } from '@testmind/core';
import { normalizeGitRepoUrl } from '../../common/git-url';
import { isRouteSourceFile, parseRoutesFromFiles, type RepoFile } from '../system-model/git-parser';

export interface GitChangedFile {
  path: string;
  status: string;
}

export interface GitDiffResult {
  files: GitChangedFile[];
  baseRoutes: string[];
  headRoutes: string[];
  changes: OpenApiChange[];
  routeChangesFound: boolean;
  degraded: boolean;
  degradedReason?: string;
  engine: 'git-routes' | 'degraded';
  confidence: number;
}

export function diffRepoCommits(input: {
  repoUrl: string;
  baseCommit: string;
  headCommit: string;
  env?: NodeJS.ProcessEnv;
}): GitDiffResult {
  const repoUrl = normalizeGitRepoUrl(input.repoUrl);
  if (!repoUrl) {
    throw new Error('Git repository URL is not configured');
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'testmind-git-diff-'));
  try {
    try {
      execFileSync('git', ['clone', '--no-checkout', repoUrl, tempDir], {
        timeout: 60_000,
        stdio: 'pipe',
        ...(input.env ? { env: input.env } : {}),
      });
    } catch (error) {
      throw new Error(`Failed to clone repository: ${(error as Error).message}`);
    }
    const git = (args: string[]) =>
      execFileSync('git', ['-C', tempDir, ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 20 * 1024 * 1024,
        ...(input.env ? { env: input.env } : {}),
      });
    git(['cat-file', '-e', `${input.baseCommit}^{commit}`]);
    git(['cat-file', '-e', `${input.headCommit}^{commit}`]);

    const statusOutput = git(['diff', '--name-status', input.baseCommit, input.headCommit]);
    const files: GitChangedFile[] = statusOutput
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\t+/);
        return { status: parts[0], path: parts[parts.length - 1] };
      });

    const readAt = (commit: string, filePath: string): string | null => {
      try {
        return git(['show', `${commit}:${filePath}`]);
      } catch {
        return null;
      }
    };
    const baseFiles: RepoFile[] = [];
    const headFiles: RepoFile[] = [];
    for (const file of files) {
      if (!isRouteSourceFile(file.path)) continue;
      const baseContent = readAt(input.baseCommit, file.path);
      if (baseContent !== null) baseFiles.push({ path: file.path, content: baseContent });
      const headContent = readAt(input.headCommit, file.path);
      if (headContent !== null) headFiles.push({ path: file.path, content: headContent });
    }

    const baseEndpoints = parseRoutesFromFiles(baseFiles);
    const headEndpoints = parseRoutesFromFiles(headFiles);
    const baseMap = new Map(baseEndpoints.map((item) => [`${item.method} ${item.path}`, item]));
    const headMap = new Map(headEndpoints.map((item) => [`${item.method} ${item.path}`, item]));
    const drafts: Array<Omit<OpenApiChange, 'id' | 'breaking'>> = [];

    for (const [key, endpoint] of baseMap) {
      if (headMap.has(key)) continue;
      drafts.push({
        kind: 'endpoint_removed',
        severity: 'breaking',
        location: 'code',
        method: endpoint.method,
        path: endpoint.path,
        description: `代码路由已删除：${key}`,
      });
    }
    for (const [key, endpoint] of headMap) {
      if (baseMap.has(key)) continue;
      drafts.push({
        kind: 'endpoint_added',
        severity: 'non_breaking',
        location: 'code',
        method: endpoint.method,
        path: endpoint.path,
        description: `代码路由新增：${key}`,
      });
    }

    const routeChangesFound = drafts.length > 0;
    let changes: OpenApiChange[] = drafts.map((item, index) => ({
      id: `chg-${index + 1}`,
      breaking: item.severity === 'breaking',
      ...item,
    }));
    let degraded = false;
    let degradedReason: string | undefined;
    if (!routeChangesFound) {
      degraded = true;
      degradedReason =
        files.length > 0 ? '未识别到路由级变更，降级为文件级影响分析' : '提交之间没有文件变更';
      changes =
        files.length > 0
          ? files.slice(0, 50).map((file, index) => ({
              id: `chg-${index + 1}`,
              kind: 'code_file_changed' as const,
              severity: 'info' as const,
              breaking: false,
              location: 'code' as const,
              field: file.path,
              after: file.path,
              description: `文件变更：${file.status} ${file.path}`,
            }))
          : [
              {
                id: 'chg-1',
                kind: 'degraded' as const,
                severity: 'info' as const,
                breaking: false,
                location: 'code' as const,
                description: '未检测到可分析的代码变更',
              },
            ];
    }

    return {
      files,
      baseRoutes: [...baseMap.keys()],
      headRoutes: [...headMap.keys()],
      changes,
      routeChangesFound,
      degraded,
      degradedReason,
      engine: routeChangesFound ? 'git-routes' : 'degraded',
      confidence: routeChangesFound ? 0.85 : 0.4,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
