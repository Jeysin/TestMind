import { describe, expect, it } from 'vitest';
import { compactResultSnapshot } from './result-snapshot';

describe('compactResultSnapshot', () => {
  it('keeps small snapshots untouched', () => {
    const snapshot = { request: { method: 'GET' }, response: { status: 200 } };
    expect(compactResultSnapshot(snapshot, 'key')).toEqual(snapshot);
  });

  it('truncates oversized fields while keeping metadata and artifact reference', () => {
    const snapshot = {
      status: 200,
      body: { data: 'x'.repeat(64 * 1024) },
      headers: { 'content-type': 'application/json' },
    };
    const compacted = compactResultSnapshot(snapshot, 'projects/p/runs/r/results/1.json', {
      maxTotalBytes: 1024,
      maxFieldBytes: 512,
    });
    expect(compacted.status).toBe(200);
    expect(compacted.headers).toEqual({ 'content-type': 'application/json' });
    expect(compacted.__truncated).toBe(true);
    expect(compacted.__artifactKey).toBe('projects/p/runs/r/results/1.json');
    const body = compacted.body as { __truncated: boolean; artifactKey: string; preview: string };
    expect(body.__truncated).toBe(true);
    expect(body.artifactKey).toBe('projects/p/runs/r/results/1.json');
    expect(body.preview.length).toBeLessThanOrEqual(4096);
  });
});
