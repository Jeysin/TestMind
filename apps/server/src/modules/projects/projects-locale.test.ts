import { describe, expect, it } from 'vitest';
import type { DbService } from '../../db/db.service';
import { ProjectsService } from './projects.service';

function createService() {
  return new ProjectsService({} as DbService, {} as never, {} as never);
}

describe('project content locale resolution', () => {
  it('uses the project content locale when set', () => {
    const service = createService();
    expect(service.resolveContentLocale('en-US')).toBe('en-US');
    expect(service.resolveContentLocale('zh-CN')).toBe('zh-CN');
  });

  it('falls back to the instance default when unset or invalid', () => {
    const service = createService();
    expect(service.resolveContentLocale(null)).toBe('zh-CN');
    expect(service.resolveContentLocale(undefined)).toBe('zh-CN');
    expect(service.resolveContentLocale('fr-FR')).toBe('zh-CN');
  });
});
