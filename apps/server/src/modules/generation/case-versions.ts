export const CASE_SNAPSHOT_FIELDS = [
  'name',
  'description',
  'method',
  'path',
  'scenario',
  'request',
  'assertions',
  'variables',
  'dataRequirements',
  'fixtureIds',
  'tags',
  'scripts',
  'extractions',
  'steps',
  'platform',
  'source',
  'confidence',
  'assertionStrength',
  'validationReport',
] as const;

export type CaseSnapshot = Record<string, unknown>;

export interface SnapshotDiffEntry {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function buildCaseSnapshot(row: Record<string, unknown>): CaseSnapshot {
  const snapshot: CaseSnapshot = {};
  for (const field of CASE_SNAPSHOT_FIELDS) {
    snapshot[field] = row[field] ?? null;
  }
  return snapshot;
}

export function snapshotValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffValues(
  before: unknown,
  after: unknown,
  path: string,
  entries: SnapshotDiffEntry[],
): void {
  if (snapshotValuesEqual(before, after)) return;
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key;
      const inBefore = key in before;
      const inAfter = key in after;
      if (!inBefore) {
        entries.push({ path: childPath, kind: 'added', after: after[key] });
      } else if (!inAfter) {
        entries.push({ path: childPath, kind: 'removed', before: before[key] });
      } else {
        diffValues(before[key], after[key], childPath, entries);
      }
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const maxLength = Math.max(before.length, after.length);
    let indexChanged = false;
    for (let index = 0; index < maxLength; index += 1) {
      const childPath = `${path}[${index}]`;
      if (index >= before.length) {
        entries.push({ path: childPath, kind: 'added', after: after[index] });
        indexChanged = true;
      } else if (index >= after.length) {
        entries.push({ path: childPath, kind: 'removed', before: before[index] });
        indexChanged = true;
      } else if (!snapshotValuesEqual(before[index], after[index])) {
        diffValues(before[index], after[index], childPath, entries);
        indexChanged = true;
      }
    }
    if (!indexChanged && before.length !== after.length) {
      entries.push({ path, kind: 'changed', before, after });
    }
    return;
  }
  entries.push({ path: path || '$', kind: 'changed', before, after });
}

export function diffSnapshots(before: CaseSnapshot, after: CaseSnapshot): SnapshotDiffEntry[] {
  const entries: SnapshotDiffEntry[] = [];
  diffValues(before, after, '', entries);
  return entries;
}

export function summarizeChanges(changes: SnapshotDiffEntry[]): string {
  if (changes.length === 0) return '无变更';
  const topLevel = new Set<string>();
  for (const change of changes) {
    const head = change.path.split(/[.[]/)[0];
    if (head) topLevel.add(head);
  }
  return `修改了 ${[...topLevel].join(', ')}`;
}
