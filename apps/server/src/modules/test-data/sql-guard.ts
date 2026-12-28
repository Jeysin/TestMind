import { ERROR_CODES } from '@testmind/shared';
import { AppError } from '../../common/errors';

export type SqlDialect = 'postgres' | 'mysql';

export interface SqlScanResult {
  /** Statement text with string literals and comments blanked out (for keyword checks). */
  cleaned: string;
  /** SQL text with comments removed but literals preserved (for execution). */
  stripped: string;
  statements: string[];
}

function isIdentChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/**
 * Scans SQL while respecting quoted literals/identifiers and comments.
 * Returns a cleaned copy where literals/comments are replaced with spaces, and the
 * statement list split on top-level semicolons.
 */
export function scanSql(sql: string, dialect: SqlDialect): SqlScanResult {
  const cleaned: string[] = [];
  const stripped: string[] = [];
  const statements: string[] = [];
  let current = '';
  let i = 0;
  const length = sql.length;

  const pushChar = (char: string, keepInStripped = true) => {
    cleaned.push(char);
    if (keepInStripped) {
      current += char;
      stripped.push(char);
    }
  };
  const maskChar = (char: string) => {
    cleaned.push(char === '\n' ? '\n' : ' ');
  };

  while (i < length) {
    const char = sql[i];
    const next = sql[i + 1];

    // line comments
    if ((char === '-' && next === '-') || (dialect === 'mysql' && char === '#')) {
      maskChar(' ');
      i += 1;
      while (i < length && sql[i] !== '\n') {
        maskChar(' ');
        i += 1;
      }
      continue;
    }
    // block comments
    if (char === '/' && next === '*') {
      maskChar(' ');
      maskChar(' ');
      i += 2;
      let closed = false;
      while (i < length) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          maskChar(' ');
          maskChar(' ');
          i += 2;
          closed = true;
          break;
        }
        maskChar(sql[i]);
        i += 1;
      }
      if (!closed) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, 'SQL 注释未闭合', 400);
      }
      continue;
    }
    // quoted literals / identifiers
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      pushChar(char);
      maskChar(' ');
      i += 1;
      let closed = false;
      while (i < length) {
        const currentChar = sql[i];
        if (currentChar === '\\' && dialect === 'mysql' && i + 1 < length) {
          pushChar(currentChar);
          pushChar(sql[i + 1]);
          maskChar(' ');
          maskChar(' ');
          i += 2;
          continue;
        }
        if (currentChar === quote) {
          if (sql[i + 1] === quote) {
            pushChar(currentChar);
            pushChar(quote);
            maskChar(' ');
            maskChar(' ');
            i += 2;
            continue;
          }
          pushChar(currentChar);
          maskChar(' ');
          i += 1;
          closed = true;
          break;
        }
        pushChar(currentChar);
        maskChar(' ');
        i += 1;
      }
      if (!closed) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, 'SQL 字符串未闭合', 400);
      }
      continue;
    }
    // reject PostgreSQL dollar-quoted strings
    if (char === '$' && dialect === 'postgres') {
      const rest = sql.slice(i);
      if (/^\$[A-Za-z0-9_]*\$/.test(rest)) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, '禁止使用美元引号字符串', 400);
      }
    }
    if (char === ';') {
      cleaned.push(';');
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = '';
      i += 1;
      continue;
    }
    pushChar(char);
    i += 1;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return { cleaned: cleaned.join(''), stripped: stripped.join(''), statements };
}

const FORBIDDEN_KEYWORDS = [
  'insert',
  'update',
  'delete',
  'drop',
  'alter',
  'create',
  'truncate',
  'grant',
  'revoke',
  'copy',
  'call',
  'execute',
  'merge',
  'replace',
  'vacuum',
  'analyze',
  'set',
  'reset',
  'do',
  'begin',
  'commit',
  'rollback',
  'savepoint',
  'release',
  'lock',
  'unlock',
  'attach',
  'detach',
  'pragma',
  'use',
  'into',
  'outfile',
  'dumpfile',
  'handler',
  'load',
  'prepare',
  'deallocate',
  'listen',
  'notify',
  'unlisten',
  'discard',
  'refresh',
  'reindex',
  'cluster',
];

const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bfor\s+(?:update|share|no\s+key\s+update|key\s+share)\b/i, reason: '禁止加锁查询' },
  { pattern: /\binto\s+(?:outfile|dumpfile)\b/i, reason: '禁止文件写入' },
  {
    pattern:
      /\b(?:pg_read_file|pg_read_binary_file|pg_write_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|dblink|dblink_exec|load_file|pg_sleep|sleep|benchmark)\s*\(/i,
    reason: '禁止调用高风险函数',
  },
  { pattern: /\bselect\s+[^;]*\binto\b/i, reason: '禁止 SELECT INTO' },
];

function normalizeTableName(raw: string): string {
  return raw.replace(/["`]/g, '').trim().toLowerCase();
}

function extractTableNames(cleaned: string): string[] {
  const names = new Set<string>();
  const pattern = /\b(?:from|join)\s+([A-Za-z_][A-Za-z0-9_$."`]*)/gi;
  let match = pattern.exec(cleaned);
  while (match) {
    const token = normalizeTableName(match[1]);
    if (token && !token.startsWith('(')) {
      // strip trailing alias punctuation captured by the identifier regex
      const table = token.replace(/[.,;]+$/, '');
      if (table) names.add(table);
    }
    match = pattern.exec(cleaned);
  }
  return [...names];
}

function tableAllowed(table: string, allowTables: string[]): boolean {
  const normalized = table.toLowerCase();
  for (const raw of allowTables) {
    const allowed = raw.trim().toLowerCase();
    if (!allowed) continue;
    if (normalized === allowed || normalized.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

/**
 * Validates that the SQL is a single read-only SELECT/WITH statement and
 * returns the normalized statement without trailing semicolons/comments.
 */
export function assertReadOnlySelect(
  sql: string,
  options: { dialect: SqlDialect; allowTables?: string[] },
): string {
  const input = sql.trim();
  if (!input) {
    throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, 'SQL 不能为空', 400);
  }
  const scanned = scanSql(input, options.dialect);
  if (scanned.statements.length !== 1) {
    throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, '仅允许执行单条只读查询', 400);
  }
  const statement = scanned.statements[0];
  const cleaned = scanned.cleaned.replace(/;/g, ' ').trim();
  if (!/^(select|with)\b/i.test(cleaned)) {
    throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, '仅允许 SELECT / WITH 只读查询', 400);
  }
  for (const keyword of FORBIDDEN_KEYWORDS) {
    const pattern = new RegExp(`\\b${keyword}\\b`, 'i');
    if (pattern.test(cleaned)) {
      throw new AppError(
        ERROR_CODES.DATA_QUERY_REJECTED,
        `SQL 包含禁止的关键字：${keyword.toUpperCase()}`,
        400,
      );
    }
  }
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(cleaned)) {
      throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, rule.reason, 400);
    }
  }
  if (options.allowTables && options.allowTables.length > 0) {
    for (const table of extractTableNames(cleaned)) {
      if (!tableAllowed(table, options.allowTables)) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, `不允许查询数据表：${table}`, 400);
      }
    }
  }
  return statement.trim();
}

function isParamStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

/**
 * Converts named placeholders (:name, ignoring :: casts and quoted literals)
 * into positional placeholders suitable for the target driver.
 */
export function bindNamedParams(
  sql: string,
  params: Record<string, string>,
  dialect: SqlDialect,
): { sql: string; values: string[] } {
  const values: string[] = [];
  const indexes = new Map<string, number>();
  let output = '';
  let i = 0;
  const length = sql.length;
  while (i < length) {
    const char = sql[i];
    const next = sql[i + 1];
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      output += char;
      i += 1;
      let closed = false;
      while (i < length) {
        const currentChar = sql[i];
        output += currentChar;
        if (currentChar === '\\' && dialect === 'mysql' && i + 1 < length) {
          output += sql[i + 1];
          i += 2;
          continue;
        }
        if (currentChar === quote) {
          if (sql[i + 1] === quote) {
            output += quote;
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, 'SQL 字符串未闭合', 400);
      }
      continue;
    }
    if (char === '-' && next === '-') {
      while (i < length && sql[i] !== '\n') {
        output += sql[i];
        i += 1;
      }
      continue;
    }
    if (char === '/' && next === '*') {
      output += '/*';
      i += 2;
      while (i < length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        output += sql[i];
        i += 1;
      }
      if (i < length) {
        output += '*/';
        i += 2;
      }
      continue;
    }
    if (char === ':' && next === ':') {
      output += '::';
      i += 2;
      continue;
    }
    if (char === ':' && next && isParamStart(next)) {
      let end = i + 1;
      while (end < length && isIdentChar(sql[end])) end += 1;
      const name = sql.slice(i + 1, end);
      if (!(name in params)) {
        throw new AppError(ERROR_CODES.DATA_QUERY_REJECTED, `SQL 参数缺少值：${name}`, 400);
      }
      let index = indexes.get(name);
      if (index === undefined) {
        values.push(params[name]);
        index = values.length;
        indexes.set(name, index);
      }
      output += dialect === 'postgres' ? `$${index}` : '?';
      i = end;
      continue;
    }
    output += char;
    i += 1;
  }
  return { sql: output, values };
}

/**
 * Validates and splits a controlled seed/cleanup script into DML statements.
 * Only INSERT / UPDATE / DELETE (optionally via WITH ... SELECT) statements are allowed.
 */
export function validateSeedStatements(sql: string, dialect: SqlDialect): string[] {
  const input = sql.trim();
  if (!input) return [];
  const scanned = scanSql(input, dialect);
  const forbidden = [
    'drop',
    'alter',
    'create',
    'truncate',
    'grant',
    'revoke',
    'copy',
    'call',
    'execute',
    'vacuum',
    'analyze',
    'reset',
    'begin',
    'commit',
    'rollback',
    'savepoint',
    'release',
    'lock',
    'unlock',
    'attach',
    'detach',
    'pragma',
    'use',
    'outfile',
    'dumpfile',
    'load',
    'prepare',
    'deallocate',
  ];
  const result: string[] = [];
  for (const statement of scanned.statements) {
    if (!statement) continue;
    const cleaned = statement
      .replace(/--[^\n]*/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .trim();
    if (!/^(insert|update|delete|with)\b/i.test(cleaned)) {
      throw new AppError(
        ERROR_CODES.DATA_QUERY_REJECTED,
        '数据准备脚本仅允许 INSERT / UPDATE / DELETE 语句',
        400,
      );
    }
    for (const keyword of forbidden) {
      if (new RegExp(`\\b${keyword}\\b`, 'i').test(cleaned)) {
        throw new AppError(
          ERROR_CODES.DATA_QUERY_REJECTED,
          `数据准备脚本包含禁止的关键字：${keyword.toUpperCase()}`,
          400,
        );
      }
    }
    result.push(statement.trim());
  }
  return result;
}
