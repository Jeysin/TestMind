import { describe, expect, it } from 'vitest';
import { paginated, parsePagination } from './pagination';

describe('parsePagination', () => {
  it('uses defaults and computes offsets', () => {
    expect(parsePagination({})).toEqual({ page: 1, pageSize: 20, offset: 0 });
    expect(parsePagination({ page: '3', pageSize: '10' })).toEqual({
      page: 3,
      pageSize: 10,
      offset: 20,
    });
  });

  it('caps page size and normalizes invalid input', () => {
    expect(parsePagination({ pageSize: '1000' }).pageSize).toBe(100);
    expect(parsePagination({ page: '-2', pageSize: '0' })).toEqual({
      page: 1,
      pageSize: 20,
      offset: 0,
    });
  });

  it('wraps items in paginated payload', () => {
    expect(paginated([1, 2], 10, 2, 2)).toEqual({
      items: [1, 2],
      total: 10,
      page: 2,
      pageSize: 2,
    });
  });
});
