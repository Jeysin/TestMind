import { describe, expect, it } from 'vitest';
import { assertReadOnlySelect, bindNamedParams, validateSeedStatements } from './sql-guard';

describe('sql-guard read-only validation', () => {
  it('accepts simple read-only selects and CTE selects', () => {
    expect(
      assertReadOnlySelect('SELECT id FROM member WHERE status = :status;', {
        dialect: 'postgres',
      }),
    ).toBe('SELECT id FROM member WHERE status = :status');
    expect(
      assertReadOnlySelect('WITH active AS (SELECT id FROM member) SELECT * FROM active', {
        dialect: 'mysql',
      }),
    ).toContain('WITH active');
  });

  it('rejects mutations, multiple statements and dangerous constructs', () => {
    const rejected = [
      'UPDATE member SET name = 1',
      'DELETE FROM member',
      'DROP TABLE member',
      'SELECT * FROM member; DELETE FROM member',
      'SELECT * FROM member FOR UPDATE',
      'SELECT * INTO new_table FROM member',
      "SELECT * FROM member INTO OUTFILE '/tmp/x'",
      "SELECT pg_read_file('/etc/passwd')",
      'WITH x AS (DELETE FROM member RETURNING *) SELECT * FROM x',
      'SELECT 1 /* unclosed',
      "SELECT 'unclosed",
    ];
    for (const sql of rejected) {
      expect(() => assertReadOnlySelect(sql, { dialect: 'postgres' })).toThrow();
    }
  });

  it('ignores keywords inside string literals and comments', () => {
    expect(
      assertReadOnlySelect(
        "SELECT id FROM member WHERE note = 'delete from member' -- drop table",
        { dialect: 'postgres' },
      ),
    ).toContain('SELECT');
  });

  it('enforces the table allowlist', () => {
    expect(() =>
      assertReadOnlySelect('SELECT id FROM member JOIN secret_table ON 1 = 1', {
        dialect: 'postgres',
        allowTables: ['member'],
      }),
    ).toThrow(/secret_table|不允许/);
    expect(
      assertReadOnlySelect('SELECT id FROM public.member', {
        dialect: 'postgres',
        allowTables: ['member'],
      }),
    ).toContain('member');
  });

  it('binds named parameters safely for postgres and mysql', () => {
    const pg = bindNamedParams(
      'SELECT id FROM member WHERE id = :memberId AND tenant = :tenantId AND x::text = :memberId',
      { memberId: '10', tenantId: '20' },
      'postgres',
    );
    expect(pg.sql).toBe('SELECT id FROM member WHERE id = $1 AND tenant = $2 AND x::text = $1');
    expect(pg.values).toEqual(['10', '20']);
    const mysql = bindNamedParams(
      'SELECT id FROM member WHERE id = :memberId AND tenant = :tenantId',
      { memberId: '10', tenantId: '20' },
      'mysql',
    );
    expect(mysql.sql).toBe('SELECT id FROM member WHERE id = ? AND tenant = ?');
    expect(() => bindNamedParams('SELECT :missing', {}, 'postgres')).toThrow(/missing/);
  });
});

describe('seed SQL validation', () => {
  it('allows DML and rejects DDL/transaction statements', () => {
    expect(
      validateSeedStatements(
        "INSERT INTO member (id, name) VALUES (1, 'a'); UPDATE member SET name='b' WHERE id=1",
        'postgres',
      ),
    ).toHaveLength(2);
    for (const sql of [
      'DROP TABLE member',
      'TRUNCATE member',
      'BEGIN; INSERT INTO member VALUES (1)',
      'CREATE TABLE x (id int)',
    ]) {
      expect(() => validateSeedStatements(sql, 'postgres')).toThrow();
    }
  });
});
