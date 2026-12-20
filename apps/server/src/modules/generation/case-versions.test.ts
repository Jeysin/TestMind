import { describe, expect, it } from 'vitest';
import {
  buildCaseSnapshot,
  CASE_SNAPSHOT_FIELDS,
  diffSnapshots,
  snapshotValuesEqual,
  summarizeChanges,
} from './case-versions';

describe('case-versions', () => {
  it('builds a snapshot containing only content fields', () => {
    const snapshot = buildCaseSnapshot({
      id: 'case-1',
      projectId: 'project-1',
      name: 'Login success',
      method: 'POST',
      path: '/auth/login',
      assertions: [{ type: 'status', expected: 200 }],
      runCount: 3,
    });
    expect(Object.keys(snapshot).sort()).toEqual([...CASE_SNAPSHOT_FIELDS].sort());
    expect(snapshot.name).toBe('Login success');
    expect(snapshot).not.toHaveProperty('id');
    expect(snapshot).not.toHaveProperty('runCount');
  });

  it('reports no changes for identical snapshots', () => {
    const snapshot = { name: 'a', assertions: [{ type: 'status', expected: 200 }] };
    expect(diffSnapshots(snapshot, snapshot)).toEqual([]);
  });

  it('detects changed, added and removed fields', () => {
    const before = {
      name: 'old',
      assertions: [{ type: 'status', expected: 200 }],
      tags: ['positive'],
      scripts: { pre: 'setVariable("a", 1)' },
    };
    const after = {
      name: 'new',
      assertions: [{ type: 'status', expected: 201 }],
      tags: ['positive', 'smoke'],
      extractions: [{ name: 'id', path: '$.id' }],
    };
    const changes = diffSnapshots(before, after);
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: 'name', kind: 'changed', before: 'old', after: 'new' },
        {
          path: 'assertions[0].expected',
          kind: 'changed',
          before: 200,
          after: 201,
        },
        { path: 'tags[1]', kind: 'added', after: 'smoke' },
        { path: 'scripts', kind: 'removed', before: { pre: 'setVariable("a", 1)' } },
        { path: 'extractions', kind: 'added', after: [{ name: 'id', path: '$.id' }] },
      ]),
    );
    expect(summarizeChanges(changes)).toBe('修改了 name, assertions, tags, scripts, extractions');
  });

  it('treats arrays of different lengths as added/removed entries', () => {
    const changes = diffSnapshots(
      { assertions: [{ type: 'status' }, { type: 'jsonField' }] },
      { assertions: [{ type: 'status' }] },
    );
    expect(changes).toEqual([
      { path: 'assertions[1]', kind: 'removed', before: { type: 'jsonField' } },
    ]);
  });

  it('compares nested objects without losing keys', () => {
    expect(snapshotValuesEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] })).toBe(true);
    expect(snapshotValuesEqual({ a: 1 }, { a: 2 })).toBe(false);
    const changes = diffSnapshots(
      { request: { pathParams: { id: '1' } } },
      { request: { pathParams: { id: '2' }, query: { page: '1' } } },
    );
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: 'request.pathParams.id', kind: 'changed', before: '1', after: '2' },
        { path: 'request.query', kind: 'added', after: { page: '1' } },
      ]),
    );
  });
});
