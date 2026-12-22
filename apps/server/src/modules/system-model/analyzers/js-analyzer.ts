import type { NormalizedParameter } from '@testmind/core';
import {
  type AnalyzedEndpoint,
  isPlainObject,
  joinRoutePath,
  type LanguageAnalyzer,
  normalizeAnalyzedPath,
  pathParameters,
  type RepoFile,
} from './analyzer-types';

interface TsFieldDef {
  name: string;
  optional: boolean;
  typeText: string;
  description?: string;
  schemaHints?: Record<string, unknown>;
  enumName?: string;
  typeHintClass?: string;
}

interface TsTypeDef {
  name: string;
  file: string;
  kind: 'interface' | 'alias' | 'enum' | 'class';
  fields?: TsFieldDef[];
  extends?: string[];
  aliasText?: string;
  enumValues?: unknown[];
  enumValueType?: 'string' | 'integer';
  description?: string;
}

interface SchemaRegistry {
  types: Map<string, TsTypeDef>;
  zodExprs: Map<string, string>;
  zodCache: Map<string, unknown>;
  zodResolving: Set<string>;
}

const MAX_TYPE_DEPTH = 8;

/* ------------------------------------------------------------------ */
/* Generic JS/TS scanning helpers                                      */
/* ------------------------------------------------------------------ */

function skipLineComment(content: string, index: number): number {
  const end = content.indexOf('\n', index);
  return end < 0 ? content.length : end + 1;
}

function skipBlockComment(content: string, index: number): number {
  const end = content.indexOf('*/', index + 2);
  return end < 0 ? content.length : end + 2;
}

function skipQuotedString(content: string, index: number, quote: string): number {
  let cursor = index + 1;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === '\\') {
      cursor += 2;
      continue;
    }
    if (ch === quote) return cursor + 1;
    cursor += 1;
  }
  return content.length;
}

function skipTemplateLiteral(content: string, index: number): number {
  let cursor = index + 1;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === '\\') {
      cursor += 2;
      continue;
    }
    if (ch === '`') return cursor + 1;
    if (ch === '$' && content[cursor + 1] === '{') {
      let depth = 1;
      cursor += 2;
      while (cursor < content.length && depth > 0) {
        const inner = content[cursor];
        if (inner === '/' && content[cursor + 1] === '/') {
          cursor = skipLineComment(content, cursor);
          continue;
        }
        if (inner === '/' && content[cursor + 1] === '*') {
          cursor = skipBlockComment(content, cursor);
          continue;
        }
        if (inner === '"' || inner === "'") {
          cursor = skipQuotedString(content, cursor, inner);
          continue;
        }
        if (inner === '`') {
          cursor = skipTemplateLiteral(content, cursor);
          continue;
        }
        if (inner === '{') depth += 1;
        else if (inner === '}') depth -= 1;
        cursor += 1;
      }
      continue;
    }
    cursor += 1;
  }
  return content.length;
}

function trySkipRegexLiteral(content: string, index: number): number | null {
  if (content[index] !== '/') return null;
  if (content[index + 1] === '/' || content[index + 1] === '*') return null;
  let lookback = index - 1;
  while (lookback >= 0 && /\s/.test(content[lookback] ?? '')) lookback -= 1;
  const prev = lookback >= 0 ? content[lookback] : '';
  const regexAllowed =
    prev === '' ||
    /[([{=,:;!&|?+\-*%^~<>]/.test(prev) ||
    /\b(?:return|typeof|case|in|of|new|delete|void)\s*$/.test(
      content.slice(Math.max(0, lookback - 8), lookback + 1),
    );
  if (!regexAllowed) return null;
  let cursor = index + 1;
  let inClass = false;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === '\\') {
      cursor += 2;
      continue;
    }
    if (ch === '\n') return null;
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      cursor += 1;
      while (cursor < content.length && /[a-z]/i.test(content[cursor] ?? '')) cursor += 1;
      return cursor;
    }
    cursor += 1;
  }
  return content.length;
}

function skipJsTrivia(content: string, index: number): number {
  let cursor = index;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (/\s/.test(ch ?? '')) {
      cursor += 1;
      continue;
    }
    if (ch === '/' && content[cursor + 1] === '/') {
      cursor = skipLineComment(content, cursor);
      continue;
    }
    if (ch === '/' && content[cursor + 1] === '*') {
      cursor = skipBlockComment(content, cursor);
      continue;
    }
    break;
  }
  return cursor;
}

function findMatchingJs(content: string, openIndex: number): number {
  const open = content[openIndex];
  let close = '';
  if (open === '(') close = ')';
  else if (open === '{') close = '}';
  else if (open === '[') close = ']';
  else return -1;
  let depth = 0;
  let cursor = openIndex;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === '/' && content[cursor + 1] === '/') {
      cursor = skipLineComment(content, cursor);
      continue;
    }
    if (ch === '/' && content[cursor + 1] === '*') {
      cursor = skipBlockComment(content, cursor);
      continue;
    }
    if (ch === '"' || ch === "'") {
      cursor = skipQuotedString(content, cursor, ch);
      continue;
    }
    if (ch === '`') {
      cursor = skipTemplateLiteral(content, cursor);
      continue;
    }
    if (ch === '/') {
      const regexEnd = trySkipRegexLiteral(content, cursor);
      if (regexEnd !== null) {
        cursor = regexEnd;
        continue;
      }
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return cursor;
    }
    cursor += 1;
  }
  return -1;
}

interface JsTextRange {
  text: string;
  start: number;
  end: number;
}

function splitJsTopLevelRanges(
  text: string,
  separator: string,
  options: { angles?: boolean } = {},
): JsTextRange[] {
  const angles = options.angles ?? false;
  const ranges: JsTextRange[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  let cursor = 0;
  const push = (endIndex: number) => {
    let s = start;
    let e = endIndex;
    while (s < e && /\s/.test(text[s] ?? '')) s += 1;
    while (e > s && /\s/.test(text[e - 1] ?? '')) e -= 1;
    if (s < e) ranges.push({ text: text.slice(s, e), start: s, end: e });
    start = endIndex + 1;
  };
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === '/' && text[cursor + 1] === '/') {
      cursor = skipLineComment(text, cursor);
      continue;
    }
    if (ch === '/' && text[cursor + 1] === '*') {
      cursor = skipBlockComment(text, cursor);
      continue;
    }
    if (ch === '"' || ch === "'") {
      cursor = skipQuotedString(text, cursor, ch);
      continue;
    }
    if (ch === '`') {
      cursor = skipTemplateLiteral(text, cursor);
      continue;
    }
    if (angles && ch === '=' && text[cursor + 1] === '>') {
      cursor += 2;
      continue;
    }
    if (ch === '/' && !angles) {
      const regexEnd = trySkipRegexLiteral(text, cursor);
      if (regexEnd !== null) {
        cursor = regexEnd;
        continue;
      }
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = brace > 0 ? brace - 1 : 0;
    else if (angles && ch === '<') angle += 1;
    else if (angles && ch === '>') {
      if (angle > 0) angle -= 1;
    }
    if (ch === separator && paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
      push(cursor);
      cursor += 1;
      continue;
    }
    cursor += 1;
  }
  if (start <= text.length) {
    let s = start;
    let e = text.length;
    while (s < e && /\s/.test(text[s] ?? '')) s += 1;
    while (e > s && /\s/.test(text[e - 1] ?? '')) e -= 1;
    if (s < e) ranges.push({ text: text.slice(s, e), start: s, end: e });
  }
  return ranges;
}

function splitJsTopLevel(
  text: string,
  separator: string,
  options: { angles?: boolean } = {},
): string[] {
  return splitJsTopLevelRanges(text, separator, options).map((range) => range.text);
}

function parseStringLike(text: string): string | null {
  const trimmed = text.trim();
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'" && quote !== '`') return null;
  let value = '';
  let cursor = 1;
  while (cursor < trimmed.length) {
    const ch = trimmed[cursor];
    if (ch === '\\') {
      const next = trimmed[cursor + 1];
      if (next === 'n') value += '\n';
      else if (next === 't') value += '\t';
      else if (next === 'r') value += '\r';
      else if (next) value += next;
      cursor += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && trimmed[cursor + 1] === '{') {
      let depth = 1;
      let end = cursor + 2;
      while (end < trimmed.length && depth > 0) {
        if (trimmed[end] === '{') depth += 1;
        else if (trimmed[end] === '}') depth -= 1;
        end += 1;
      }
      const expr = trimmed.slice(cursor + 2, end - 1).trim();
      const ident = /^[A-Za-z_$][\w$]*$/.exec(expr);
      value += `:${ident ? expr : 'param'}`;
      cursor = end;
      continue;
    }
    if (ch === quote) return value;
    value += ch ?? '';
    cursor += 1;
  }
  return null;
}

function findJsDocBefore(content: string, index: number): string | undefined {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(content[cursor] ?? '')) cursor -= 1;
  if (cursor < 1 || content[cursor] !== '/' || content[cursor - 1] !== '*') return undefined;
  const start = content.lastIndexOf('/*', cursor - 1);
  if (start < 0) return undefined;
  let comment = content.slice(start + 2, cursor - 1);
  comment = comment.replace(/^\s*\*+/, '');
  comment = comment.replace(/^\s*\*/gm, '');
  const lines = comment
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('@'));
  const text = lines.join(' ').trim();
  return text || undefined;
}

function stripLeadingComments(text: string): { rest: string; description?: string } {
  let working = text.trim();
  let description: string | undefined;
  for (let guard = 0; guard < 40; guard += 1) {
    working = working.trim();
    if (!working) break;
    if (working.startsWith('/**')) {
      const end = working.indexOf('*/');
      if (end < 0) break;
      const comment = working
        .slice(3, end)
        .replace(/^\s*\*/gm, '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('@'));
      if (comment.length > 0) description = comment.join(' ');
      working = working.slice(end + 2);
      continue;
    }
    if (working.startsWith('//')) {
      const newline = working.indexOf('\n');
      working = newline < 0 ? '' : working.slice(newline + 1);
      continue;
    }
    if (working.startsWith('/*')) {
      const end = working.indexOf('*/');
      working = end < 0 ? '' : working.slice(end + 2);
      continue;
    }
    break;
  }
  return { rest: working, description };
}

/* ------------------------------------------------------------------ */
/* TypeScript schema registry (interfaces / type aliases / enums)      */
/* ------------------------------------------------------------------ */

function splitTsMembers(body: string): string[] {
  const members: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  let cursor = 0;
  const flush = (endIndex: number) => {
    const text = body.slice(start, endIndex);
    if (text.trim()) members.push(text);
    start = endIndex + 1;
  };
  const shouldFlushAtNewline = (index: number): boolean => {
    const segment = body.slice(start, index).trim();
    if (!segment) return false;
    const last = segment[segment.length - 1] ?? '';
    if (/[:|&<=(,]/.test(last)) return false;
    let next = index + 1;
    while (next < body.length && /[ \t\r]/.test(body[next] ?? '')) next += 1;
    if (next < body.length && body[next] === '\n') {
      // blank line
    }
    while (next < body.length && /\s/.test(body[next] ?? '')) next += 1;
    const nextChar = body[next] ?? '';
    if (nextChar === '|' || nextChar === '&') return false;
    return true;
  };
  while (cursor < body.length) {
    const ch = body[cursor];
    if (ch === '/' && body[cursor + 1] === '/') {
      cursor = skipLineComment(body, cursor);
      continue;
    }
    if (ch === '/' && body[cursor + 1] === '*') {
      cursor = skipBlockComment(body, cursor);
      continue;
    }
    if (ch === '"' || ch === "'") {
      cursor = skipQuotedString(body, cursor, ch);
      continue;
    }
    if (ch === '`') {
      cursor = skipTemplateLiteral(body, cursor);
      continue;
    }
    if (ch === '=' && body[cursor + 1] === '>') {
      cursor += 2;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = brace > 0 ? brace - 1 : 0;
    else if (ch === '<') angle += 1;
    else if (ch === '>') {
      if (angle > 0) angle -= 1;
    }
    const flat = paren === 0 && bracket === 0 && brace === 0 && angle === 0;
    if (flat && (ch === ';' || ch === ',')) {
      flush(cursor);
      cursor += 1;
      continue;
    }
    if (flat && ch === '\n' && shouldFlushAtNewline(cursor)) {
      flush(cursor);
      cursor += 1;
      continue;
    }
    cursor += 1;
  }
  if (start < body.length && body.slice(start).trim()) members.push(body.slice(start));
  return members;
}

function parseTsMembers(body: string): TsFieldDef[] {
  const fields: TsFieldDef[] = [];
  for (const rawMember of splitTsMembers(body)) {
    const { rest, description } = stripLeadingComments(rawMember);
    let working = rest.trim();
    if (!working) continue;
    // Remove line comments inside member.
    working = working.replace(/\/\/[^\n]*/g, '').trim();
    if (!working) continue;
    if (working.startsWith('[')) continue; // index signature
    if (/^(\(|new\s*\()/.test(working)) continue; // call signature
    working = working.replace(/^readonly\s+/, '');
    const methodMatch = /^([A-Za-z_$][\w$]*)\s*\??\s*\(/.exec(working);
    if (methodMatch) continue; // method signature
    const match = /^(?:([A-Za-z_$][\w$]*)|(['"])([^'"]+)\2)\s*(\?)?\s*:\s*([\s\S]+)$/.exec(working);
    if (!match) continue;
    const name = match[1] ?? match[3] ?? '';
    if (!name) continue;
    const optional = Boolean(match[4]);
    const typeText = (match[5] ?? '').trim();
    fields.push({
      name,
      optional,
      typeText,
      ...(description ? { description } : {}),
    });
  }
  return fields;
}

function parseEnumBody(body: string): { values: unknown[]; valueType: 'string' | 'integer' } {
  const values: unknown[] = [];
  let allNumeric = true;
  for (const rawMember of splitTsMembers(body)) {
    const { rest } = stripLeadingComments(rawMember);
    const working = rest.trim();
    if (!working) continue;
    const match = /^([A-Za-z_$][\w$]*|['"][^'"]+['"])\s*(?:=\s*([\s\S]+))?$/.exec(working);
    if (!match) continue;
    const rawName = match[1] ?? '';
    const name = rawName.replace(/^['"]|['"]$/g, '');
    const init = (match[2] ?? '').trim();
    if (!init) {
      allNumeric = false;
      values.push(name);
      continue;
    }
    const stringVal = parseStringLike(init);
    if (stringVal !== null) {
      allNumeric = false;
      values.push(stringVal);
      continue;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(init)) {
      values.push(Number(init));
      continue;
    }
    allNumeric = false;
    values.push(name);
  }
  return { values, valueType: allNumeric && values.length > 0 ? 'integer' : 'string' };
}

function scanTypeExpressionEnd(content: string, from: number): number {
  let cursor = from;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  while (cursor < content.length) {
    const ch = content[cursor];
    if (ch === '/' && content[cursor + 1] === '/') {
      cursor = skipLineComment(content, cursor);
      continue;
    }
    if (ch === '/' && content[cursor + 1] === '*') {
      cursor = skipBlockComment(content, cursor);
      continue;
    }
    if (ch === '"' || ch === "'") {
      cursor = skipQuotedString(content, cursor, ch);
      continue;
    }
    if (ch === '`') {
      cursor = skipTemplateLiteral(content, cursor);
      continue;
    }
    if (ch === '=' && content[cursor + 1] === '>') {
      cursor += 2;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
    else if (ch === '{') brace += 1;
    else if (ch === '}') {
      if (brace === 0) return cursor;
      brace -= 1;
    } else if (ch === '<') angle += 1;
    else if (ch === '>' && angle > 0) angle -= 1;
    if (paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
      if (ch === ';') return cursor;
      if (ch === '\n') {
        const segment = content.slice(from, cursor).trimEnd();
        const last = segment[segment.length - 1] ?? '';
        if (!/[:|&<=(,]/.test(last)) {
          let next = cursor + 1;
          while (next < content.length && /\s/.test(content[next] ?? '')) next += 1;
          const nextChar = content[next] ?? '';
          if (nextChar !== '|' && nextChar !== '&') return cursor;
        }
      }
    }
    cursor += 1;
  }
  return content.length;
}

function collectTsRegistry(files: RepoFile[]): SchemaRegistry {
  const registry: SchemaRegistry = {
    types: new Map(),
    zodExprs: new Map(),
    zodCache: new Map(),
    zodResolving: new Set(),
  };

  for (const file of files) {
    const content = file.content;

    // Interfaces
    const interfaceRe =
      /\b(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)(?:\s*<[^>{]*>)?(?:\s+extends\s+([^{]+))?\s*\{/g;
    let match = interfaceRe.exec(content);
    while (match) {
      const name = match[1] ?? '';
      const open = match.index + match[0].length - 1;
      const close = findMatchingJs(content, open);
      if (close < 0) break;
      const body = content.slice(open + 1, close);
      const fields = parseTsMembers(body);
      const extendsRaw = match[2] ?? '';
      const extendsList = extendsRaw
        ? splitJsTopLevel(extendsRaw, ',', { angles: true })
            .map(
              (item) =>
                item
                  .trim()
                  .replace(/<[\s\S]*>$/, '')
                  .split('.')
                  .pop() ?? '',
            )
            .filter(Boolean)
        : [];
      if (name && !registry.types.has(name)) {
        const description = findJsDocBefore(content, match.index);
        registry.types.set(name, {
          name,
          file: file.path,
          kind: 'interface',
          fields,
          ...(extendsList.length > 0 ? { extends: extendsList } : {}),
          ...(description ? { description } : {}),
        });
      }
      interfaceRe.lastIndex = close + 1;
      match = interfaceRe.exec(content);
    }

    // Type aliases
    const typeRe =
      /\b(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)(?:\s*<[^>{]*>)?\s*=\s*/g;
    match = typeRe.exec(content);
    while (match) {
      const name = match[1] ?? '';
      const from = match.index + match[0].length;
      const end = scanTypeExpressionEnd(content, from);
      const aliasText = content.slice(from, end).trim();
      if (name && aliasText && !registry.types.has(name)) {
        const description = findJsDocBefore(content, match.index);
        const descriptionSuffix = description ? { description } : {};
        if (/^\{/.test(aliasText)) {
          const open = content.indexOf('{', from);
          const close = open >= 0 ? findMatchingJs(content, open) : -1;
          if (close > open) {
            const fields = parseTsMembers(content.slice(open + 1, close));
            registry.types.set(name, {
              name,
              file: file.path,
              kind: 'interface',
              fields,
              ...descriptionSuffix,
            });
            typeRe.lastIndex = close + 1;
            match = typeRe.exec(content);
            continue;
          }
        }
        registry.types.set(name, {
          name,
          file: file.path,
          kind: 'alias',
          aliasText,
          ...descriptionSuffix,
        });
      }
      typeRe.lastIndex = end + 1;
      match = typeRe.exec(content);
    }

    // Enums
    const enumRe = /\b(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)\s*\{/g;
    match = enumRe.exec(content);
    while (match) {
      const name = match[1] ?? '';
      const open = match.index + match[0].length - 1;
      const close = findMatchingJs(content, open);
      if (close < 0) break;
      const { values, valueType } = parseEnumBody(content.slice(open + 1, close));
      if (name && !registry.types.has(name)) {
        const description = findJsDocBefore(content, match.index);
        registry.types.set(name, {
          name,
          file: file.path,
          kind: 'enum',
          enumValues: values,
          enumValueType: valueType,
          ...(description ? { description } : {}),
        });
      }
      enumRe.lastIndex = close + 1;
      match = enumRe.exec(content);
    }
  }
  return registry;
}

function mergeObjectSchema(base: unknown, extra: Record<string, unknown>): unknown {
  if (isPlainObject(base)) return { ...base, ...extra };
  return { ...extra };
}

function tsTypeToSchema(
  typeText: string,
  registry: SchemaRegistry,
  depth = 0,
  visiting: Set<string> = new Set(),
): unknown {
  if (depth > MAX_TYPE_DEPTH) return {};
  let text = typeText.trim();
  if (!text) return {};
  // Drop trailing comments.
  text = text.replace(/\/\/[^\n]*/g, '').trim();
  while (text.startsWith('(') && findMatchingJs(text, 0) === text.length - 1) {
    text = text.slice(1, -1).trim();
  }

  // Union types.
  const unionParts = splitJsTopLevel(text, '|', { angles: true });
  if (unionParts.length > 1) {
    const meaningful = unionParts.filter((part) => !/^(?:null|undefined|void)$/.test(part.trim()));
    const nullable = meaningful.length !== unionParts.length;
    const literals: unknown[] = [];
    let allLiterals = true;
    for (const part of meaningful) {
      const trimmed = part.trim();
      const literal = /^['"]([^'"]*)['"]$/.exec(trimmed);
      if (literal) literals.push(literal[1] ?? '');
      else allLiterals = false;
    }
    if (allLiterals && literals.length > 0) {
      const schema: Record<string, unknown> = { type: 'string', enum: literals };
      if (nullable) schema.nullable = true;
      return schema;
    }
    const booleanParts = meaningful.filter(
      (part) => part.trim() === 'true' || part.trim() === 'false',
    );
    if (meaningful.length === 2 && booleanParts.length === 2) {
      return nullable ? { type: 'boolean', nullable: true } : { type: 'boolean' };
    }
    const schemas = meaningful.map((part) => tsTypeToSchema(part, registry, depth + 1, visiting));
    if (schemas.length === 1) {
      return nullable ? mergeObjectSchema(schemas[0], { nullable: true }) : schemas[0];
    }
    const schema: Record<string, unknown> = { oneOf: schemas };
    if (nullable) schema.nullable = true;
    return schema;
  }

  // Intersection types.
  const intersectionParts = splitJsTopLevel(text, '&', { angles: true });
  if (intersectionParts.length > 1) {
    const schemas = intersectionParts.map((part) =>
      tsTypeToSchema(part, registry, depth + 1, visiting),
    );
    if (schemas.every((schema) => isPlainObject(schema) && isPlainObject(schema.properties))) {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const schema of schemas) {
        if (!isPlainObject(schema)) continue;
        const props = schema.properties;
        if (isPlainObject(props))
          for (const [key, value] of Object.entries(props)) properties[key] = value;
        if (Array.isArray(schema.required)) {
          for (const item of schema.required) {
            if (typeof item === 'string' && !required.includes(item)) required.push(item);
          }
        }
      }
      return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
    }
    return { allOf: schemas };
  }

  const literal = /^['"]([^'"]*)['"]$/.exec(text);
  if (literal) return { type: 'string', enum: [literal[1] ?? ''] };
  if (text.startsWith('`')) return { type: 'string' };

  const arraySuffix = /^([\s\S]+)\[\]$/.exec(text);
  if (arraySuffix?.[1]) {
    return {
      type: 'array',
      items: tsTypeToSchema(arraySuffix[1], registry, depth + 1, visiting),
    };
  }
  const readonlyArray = /^readonly\s+([\s\S]+)$/.exec(text);
  if (readonlyArray?.[1]) {
    return tsTypeToSchema(`${readonlyArray[1]}[]`, registry, depth + 1, visiting);
  }

  const generic = /^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)\s*<([\s\S]*)>$/.exec(text);
  if (generic) {
    const base = generic[1] ?? '';
    const inner = generic[2] ?? '';
    const args = splitJsTopLevel(inner, ',', { angles: true });
    if (base === 'Array' || base === 'ReadonlyArray') {
      return { type: 'array', items: tsTypeToSchema(args[0] ?? '', registry, depth + 1, visiting) };
    }
    if (base === 'Set' || base === 'ReadonlySet') {
      return {
        type: 'array',
        uniqueItems: true,
        items: tsTypeToSchema(args[0] ?? '', registry, depth + 1, visiting),
      };
    }
    if (base === 'Record' || base === 'Map' || base === 'ReadonlyMap') {
      const valueType = args.length > 1 ? args[1] : args[0];
      return {
        type: 'object',
        additionalProperties: tsTypeToSchema(valueType ?? '', registry, depth + 1, visiting),
      };
    }
    if (base === 'Promise' || base === 'Partial' || base === 'Required' || base === 'Readonly') {
      return tsTypeToSchema(args[0] ?? '', registry, depth + 1, visiting);
    }
    if (base === 'Pick' || base === 'Omit') {
      return tsTypeToSchema(args[0] ?? '', registry, depth + 1, visiting);
    }
    if (base === 'Date') return { type: 'string', format: 'date-time' };
    // Fallback: resolve base named type ignoring generic substitution.
    return resolveNamedTypeSchema(base, registry, depth + 1, visiting);
  }

  const inferZod = /^z\.infer\s*<\s*typeof\s+([A-Za-z_$][\w$]*)\s*>$/.exec(text);
  if (inferZod?.[1]) {
    const zodSchema = resolveZodByName(inferZod[1], registry);
    if (zodSchema !== undefined) return zodSchema;
    return resolveNamedTypeSchema(inferZod[1], registry, depth + 1, visiting);
  }

  switch (text) {
    case 'string':
      return { type: 'string' };
    case 'number':
      return { type: 'number' };
    case 'bigint':
      return { type: 'integer' };
    case 'boolean':
      return { type: 'boolean' };
    case 'Date':
      return { type: 'string', format: 'date-time' };
    case 'any':
    case 'unknown':
    case 'object':
    case 'null':
    case 'undefined':
    case 'void':
    case 'never':
      return {};
    case 'File':
    case 'Blob':
    case 'Buffer':
      return { type: 'string', format: 'binary' };
    default:
      break;
  }

  const name = text.split('.').pop() ?? text;
  return resolveNamedTypeSchema(name, registry, depth + 1, visiting);
}

function buildObjectSchemaFromFields(
  def: TsTypeDef,
  registry: SchemaRegistry,
  depth: number,
  visiting: Set<string>,
): unknown {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const baseNames = def.extends ?? [];
  for (const baseName of baseNames) {
    const baseDef = registry.types.get(baseName);
    if (!baseDef || baseDef.kind === 'enum' || baseDef.kind === 'alias') continue;
    if (visiting.has(baseName)) continue;
    const nextVisiting = new Set(visiting);
    nextVisiting.add(baseName);
    const baseSchema = buildObjectSchemaFromFields(baseDef, registry, depth + 1, nextVisiting);
    if (isPlainObject(baseSchema) && isPlainObject(baseSchema.properties)) {
      for (const [key, value] of Object.entries(baseSchema.properties)) properties[key] = value;
      if (Array.isArray(baseSchema.required)) {
        for (const item of baseSchema.required) {
          if (typeof item === 'string' && !required.includes(item)) required.push(item);
        }
      }
    }
  }
  for (const field of def.fields ?? []) {
    let schema: unknown;
    if (field.enumName) {
      const enumDef = registry.types.get(field.enumName);
      if (enumDef?.kind === 'enum') {
        schema = enumDefSchema(enumDef);
      }
    }
    if (schema === undefined) {
      if (field.typeText) {
        schema = tsTypeToSchema(field.typeText, registry, depth + 1, visiting);
      } else if (field.typeHintClass) {
        schema =
          field.schemaHints?.type === 'array'
            ? {
                type: 'array',
                items: resolveNamedTypeSchema(field.typeHintClass, registry, depth + 1, visiting),
              }
            : resolveNamedTypeSchema(field.typeHintClass, registry, depth + 1, visiting);
      } else {
        schema = {};
      }
    }
    if (field.schemaHints) {
      const hints = { ...field.schemaHints };
      if (Array.isArray(hints.enum)) {
        schema = { ...(isPlainObject(schema) ? schema : {}), variants: undefined };
        const objectSchema = isPlainObject(schema) ? schema : {};
        delete objectSchema.variants;
        schema = { ...objectSchema, ...hints };
      } else {
        schema = mergeObjectSchema(schema, hints);
      }
    }
    if (field.description && isPlainObject(schema) && !schema.description) {
      schema = { ...schema, description: field.description };
    }
    properties[field.name] = schema;
    if (!field.optional && !required.includes(field.name)) required.push(field.name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    ...(def.description ? { description: def.description } : {}),
  };
}

function enumDefSchema(def: TsTypeDef): unknown {
  const values = def.enumValues ?? [];
  if (values.length === 0) return {};
  const schema: Record<string, unknown> = {
    type: def.enumValueType ?? 'string',
    enum: values,
  };
  if (def.description) schema.description = def.description;
  return schema;
}

function resolveNamedTypeSchema(
  name: string,
  registry: SchemaRegistry,
  depth: number,
  visiting: Set<string>,
): unknown {
  if (!name || depth > MAX_TYPE_DEPTH) return {};
  const def = registry.types.get(name);
  if (!def) {
    const zod = resolveZodByName(name, registry);
    return zod ?? {};
  }
  if (visiting.has(name)) {
    return def.kind === 'enum' ? {} : { type: 'object' };
  }
  const nextVisiting = new Set(visiting);
  nextVisiting.add(name);
  if (def.kind === 'enum') return enumDefSchema(def);
  if (def.kind === 'alias') {
    return tsTypeToSchema(def.aliasText ?? '', registry, depth, nextVisiting);
  }
  return buildObjectSchemaFromFields(def, registry, depth, nextVisiting);
}

function parseClassDecorators(
  body: string,
  start: number,
): { decorators: Array<{ name: string; args: string }>; next: number } {
  const decorators: Array<{ name: string; args: string }> = [];
  let cursor = start;
  for (let guard = 0; guard < 100; guard += 1) {
    cursor = skipJsTrivia(body, cursor);
    if (body[cursor] !== '@') break;
    const nameMatch = /^@([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.exec(body.slice(cursor));
    if (!nameMatch) break;
    cursor += nameMatch[0].length;
    const nextPos = skipJsTrivia(body, cursor);
    let args = '';
    if (body[nextPos] === '(') {
      const close = findMatchingJs(body, nextPos);
      if (close < 0) break;
      args = body.slice(nextPos + 1, close);
      cursor = close + 1;
    }
    decorators.push({ name: nameMatch[1] ?? '', args });
  }
  return { decorators, next: cursor };
}

function parseNumberValue(text: string): number | undefined {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  return match?.[1] !== undefined ? Number(match[1]) : undefined;
}

function parseClassFields(body: string): {
  fields: TsFieldDef[];
  decorators: Array<{ name: string; args: string }>;
} {
  const fields: TsFieldDef[] = [];
  const classDecorators: Array<{ name: string; args: string }> = [];
  let cursor = 0;
  while (cursor < body.length) {
    cursor = skipJsTrivia(body, cursor);
    if (cursor >= body.length) break;
    const parsed = parseClassDecorators(body, cursor);
    cursor = skipJsTrivia(body, parsed.next);
    if (parsed.decorators.length > 0 && fields.length === 0 && cursor >= body.length) {
      classDecorators.push(...parsed.decorators);
    }
    if (cursor >= body.length) break;
    if (body[cursor] === ';' || body[cursor] === '}') {
      cursor += 1;
      continue;
    }
    // Skip modifiers.
    let modMatch: RegExpExecArray | null = null;
    const modRe = /^(?:public|private|protected|readonly|static|declare|override|abstract)\s+/;
    for (let guard = 0; guard < 5; guard += 1) {
      modMatch = modRe.exec(body.slice(cursor));
      if (!modMatch) break;
      cursor += modMatch[0].length;
    }
    cursor = skipJsTrivia(body, cursor);
    const nameMatch = /^([A-Za-z_$][\w$]*|#[\w$]+)/.exec(body.slice(cursor));
    if (!nameMatch) {
      // Skip unknown token / block to avoid infinite loops.
      if (body[cursor] === '{') {
        const close = findMatchingJs(body, cursor);
        cursor = close < 0 ? body.length : close + 1;
      } else {
        cursor += 1;
      }
      continue;
    }
    const fieldName = nameMatch[1] ?? '';
    cursor += nameMatch[0].length;
    cursor = skipJsTrivia(body, cursor);
    if (body[cursor] === '?' || body[cursor] === '!') {
      cursor += 1;
      cursor = skipJsTrivia(body, cursor);
    }
    if (body[cursor] === '(') {
      // Method: skip params, return type and body.
      const paramsClose = findMatchingJs(body, cursor);
      cursor = paramsClose < 0 ? body.length : paramsClose + 1;
      cursor = skipJsTrivia(body, cursor);
      if (body[cursor] === ':') {
        cursor += 1;
        const end = scanTypeExpressionEnd(body, cursor);
        cursor = end;
      }
      cursor = skipJsTrivia(body, cursor);
      if (body[cursor] === '{') {
        const close = findMatchingJs(body, cursor);
        cursor = close < 0 ? body.length : close + 1;
      } else if (body[cursor] === ';') {
        cursor += 1;
      }
      continue;
    }
    let typeText = '';
    const optional = false;
    if (body[cursor] === ':') {
      cursor += 1;
      cursor = skipJsTrivia(body, cursor);
      const end = scanTypeExpressionEnd(body, cursor);
      typeText = body.slice(cursor, end).trim();
      cursor = end;
      cursor = skipJsTrivia(body, cursor);
    }
    // Skip initializer if present.
    if (body[cursor] === '=') {
      let depth = 0;
      cursor += 1;
      while (cursor < body.length) {
        const ch = body[cursor];
        if (ch === '"' || ch === "'") {
          cursor = skipQuotedString(body, cursor, ch);
          continue;
        }
        if (ch === '`') {
          cursor = skipTemplateLiteral(body, cursor);
          continue;
        }
        if (ch === '(' || ch === '{' || ch === '[') depth += 1;
        else if (ch === ')' || ch === '}' || ch === ']') depth = depth > 0 ? depth - 1 : 0;
        if (depth === 0 && (ch === ';' || ch === '\n')) break;
        cursor += 1;
      }
    }
    if (body[cursor] === ';') cursor += 1;
    if (!fieldName || fieldName.startsWith('#')) continue;

    const decorators = parsed.decorators;
    let hintOptional = optional;
    const hints: Record<string, unknown> = {};
    let enumName: string | undefined;
    let typeHintClass: string | undefined;
    let description: string | undefined;
    for (const decorator of decorators) {
      const deco = decorator.name.split('.').pop() ?? decorator.name;
      const args = decorator.args;
      switch (deco) {
        case 'IsString':
          hints.type = hints.type ?? 'string';
          break;
        case 'IsInt':
          hints.type = 'integer';
          break;
        case 'IsNumber':
          hints.type = 'number';
          break;
        case 'IsBoolean':
          hints.type = 'boolean';
          break;
        case 'IsArray':
          hints.type = 'array';
          break;
        case 'IsOptional':
          hintOptional = true;
          break;
        case 'IsNotEmpty':
          if (hints.minLength === undefined) hints.minLength = 1;
          break;
        case 'IsUUID':
          hints.type = 'string';
          hints.format = 'uuid';
          break;
        case 'IsEmail':
          hints.type = 'string';
          hints.format = 'email';
          break;
        case 'IsDateString':
        case 'IsDate':
          hints.type = 'string';
          hints.format = 'date-time';
          break;
        case 'IsEnum': {
          const enumMatch = /^\s*([A-Za-z_$][\w$]*)/.exec(args);
          if (enumMatch?.[1]) enumName = enumMatch[1];
          break;
        }
        case 'Type': {
          const typeMatch = /=>\s*([A-Za-z_$][\w$]*)/.exec(args);
          if (typeMatch?.[1]) typeHintClass = typeMatch[1];
          break;
        }
        case 'Min': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.minimum = num;
          break;
        }
        case 'Max': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.maximum = num;
          break;
        }
        case 'MinLength': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.minLength = num;
          break;
        }
        case 'MaxLength': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.maxLength = num;
          break;
        }
        case 'Length': {
          const parts = splitJsTopLevel(args, ',');
          const min = parseNumberValue(parts[0] ?? '');
          const max = parseNumberValue(parts[1] ?? '');
          if (min !== undefined) hints.minLength = min;
          if (max !== undefined) hints.maxLength = max;
          break;
        }
        case 'ArrayMinSize': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.minItems = num;
          break;
        }
        case 'ArrayMaxSize': {
          const num = parseNumberValue(args);
          if (num !== undefined) hints.maxItems = num;
          break;
        }
        case 'ApiProperty':
        case 'ApiPropertyOptional': {
          if (deco === 'ApiPropertyOptional') hintOptional = true;
          const descMatch = /\bdescription\s*:\s*['"`]([^'"`]*)['"`]/.exec(args);
          if (descMatch?.[1]) description = descMatch[1];
          const exampleMatch =
            /\bexample\s*:\s*(['"`][^'"`]*['"`]|-?\d+(?:\.\d+)?|true|false)/.exec(args);
          if (exampleMatch?.[1]) {
            const raw = exampleMatch[1];
            const parsedExample = parseStringLike(raw);
            hints.example =
              parsedExample !== null
                ? parsedExample
                : raw === 'true'
                  ? true
                  : raw === 'false'
                    ? false
                    : Number(raw);
          }
          const typeMatch = /\btype\s*:\s*(String|Number|Boolean|Date)\b/.exec(args);
          if (typeMatch?.[1]) {
            if (typeMatch[1] === 'String') hints.type = hints.type ?? 'string';
            else if (typeMatch[1] === 'Number') hints.type = hints.type ?? 'number';
            else if (typeMatch[1] === 'Boolean') hints.type = hints.type ?? 'boolean';
            else hints.type = hints.type ?? 'string';
          }
          break;
        }
        default:
          break;
      }
    }
    if (!typeText && !hints.type) continue;
    fields.push({
      name: fieldName,
      optional: hintOptional,
      typeText,
      ...(description ? { description } : {}),
      ...(Object.keys(hints).length > 0 ? { schemaHints: hints } : {}),
      ...(enumName ? { enumName } : {}),
      ...(typeHintClass ? { typeHintClass } : {}),
    });
  }
  return { fields, decorators: classDecorators };
}

function collectClassDefs(files: RepoFile[], registry: SchemaRegistry): void {
  for (const file of files) {
    const content = file.content;
    const classRe =
      /\b(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(?:\s*<[^>{]*>)?(?:\s+extends\s+([A-Za-z_$][\w$]*))?[^{]*\{/g;
    let match = classRe.exec(content);
    while (match) {
      const name = match[1] ?? '';
      const open = match.index + match[0].length - 1;
      const close = findMatchingJs(content, open);
      if (close < 0) break;
      const body = content.slice(open + 1, close);
      const parsed = parseClassFields(body);
      if (name && parsed.fields.length > 0 && !registry.types.has(name)) {
        const description = findJsDocBefore(content, match.index);
        registry.types.set(name, {
          name,
          file: file.path,
          kind: 'class',
          fields: parsed.fields,
          ...(match[2] ? { extends: [match[2]] } : {}),
          ...(description ? { description } : {}),
        });
      }
      classRe.lastIndex = close + 1;
      match = classRe.exec(content);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Zod schema parser                                                   */
/* ------------------------------------------------------------------ */

function collectZodExprs(files: RepoFile[], registry: SchemaRegistry): void {
  for (const file of files) {
    const content = file.content;
    const zodRe = /\b(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*/g;
    let match = zodRe.exec(content);
    while (match) {
      const name = match[1] ?? '';
      const from = match.index + match[0].length;
      const startChar = content.slice(from, from + 12);
      if (/^\s*z\./.test(startChar) || /^\s*z\b/.test(startChar)) {
        const end = scanTypeExpressionEnd(content, from);
        const expr = content.slice(from, end).trim();
        if (name && expr && !registry.zodExprs.has(name)) registry.zodExprs.set(name, expr);
        zodRe.lastIndex = end + 1;
        match = zodRe.exec(content);
        continue;
      }
      zodRe.lastIndex = from;
      match = zodRe.exec(content);
    }
  }
}

function resolveZodByName(name: string, registry: SchemaRegistry): unknown | undefined {
  const expr = registry.zodExprs.get(name);
  if (!expr) return undefined;
  if (registry.zodCache.has(name)) return registry.zodCache.get(name);
  if (registry.zodResolving.has(name)) return {};
  registry.zodResolving.add(name);
  let schema: unknown;
  try {
    schema = zodExprToSchema(expr, registry, 0);
  } finally {
    registry.zodResolving.delete(name);
  }
  registry.zodCache.set(name, schema);
  return schema;
}

function parseZodObjectFields(
  args: string,
  registry: SchemaRegistry | null,
): { properties: Record<string, unknown>; required: string[] } {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const ranges = splitJsTopLevelRanges(args, ',');
  for (const range of ranges) {
    const member = stripLeadingComments(range.text).rest.trim();
    if (!member) continue;
    if (member.startsWith('...')) continue;
    const colonIndex = findTopLevelColon(member);
    if (colonIndex < 0) continue;
    const rawKey = member
      .slice(0, colonIndex)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    const valueExpr = member.slice(colonIndex + 1).trim();
    if (!rawKey || !valueExpr) continue;
    const isOptional =
      /\.optional\s*\(|\.default\s*\(/.test(valueExpr) || /\.nullish\s*\(/.test(valueExpr);
    const schema = zodExprToSchema(valueExpr, registry, 0);
    properties[rawKey] = schema;
    if (!isOptional) required.push(rawKey);
  }
  return { properties, required };
}

function findTopLevelColon(text: string): number {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedString(text, i, ch) - 1;
      continue;
    }
    if (ch === '`') {
      i = skipTemplateLiteral(text, i) - 1;
      continue;
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = brace > 0 ? brace - 1 : 0;
    else if (ch === '<') angle += 1;
    else if (ch === '>' && angle > 0) angle -= 1;
    else if (ch === ':' && paren === 0 && bracket === 0 && brace === 0 && angle === 0) return i;
  }
  return -1;
}

function findZodModifierIndex(expr: string): number {
  let depth = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '"' || ch === "'") {
      i = skipQuotedString(expr, i, ch) - 1;
      continue;
    }
    if (ch === '`') {
      i = skipTemplateLiteral(expr, i) - 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth = depth > 0 ? depth - 1 : 0;
    if (depth === 0 && ch === '.') {
      const rest = expr.slice(i);
      if (
        /^\.(?:optional|nullable|nullable\(|default|describe|min|max|length|email|url|uuid|datetime|date|int|regex|refine|transform|trim|toLowerCase|toUpperCase|positive|negative|nonnegative|nonpositive|multipleOf|minLength|maxLength|catch|pipe|brand|readonly)\b/.test(
          rest,
        )
      ) {
        const prev = expr[i - 1];
        if (prev !== undefined && /[\w)\]>]/.test(prev)) return i;
      }
    }
  }
  return -1;
}

function parseZodModifiers(modText: string): {
  optional: boolean;
  nullable: boolean;
  schema: Record<string, unknown>;
} {
  const result: { optional: boolean; nullable: boolean; schema: Record<string, unknown> } = {
    optional: false,
    nullable: false,
    schema: {},
  };
  const modRe = /\.([A-Za-z_$][\w$]*)\s*(?:\(([^\n]*?)\))?/g;
  let match = modRe.exec(modText);
  while (match) {
    const name = match[1] ?? '';
    const args = match[2] ?? '';
    if (name === 'optional' || name === 'default' || name === 'nullish' || name === 'catch') {
      result.optional = true;
    } else if (name === 'nullable' || name === 'nullish') {
      result.nullable = true;
    } else if (name === 'describe') {
      const desc = parseStringLike(args);
      if (desc !== null) result.schema.description = desc;
    } else if (name === 'email') result.schema.format = 'email';
    else if (name === 'url') result.schema.format = 'uri';
    else if (name === 'uuid') result.schema.format = 'uuid';
    else if (name === 'datetime') result.schema.format = 'date-time';
    else if (name === 'date') result.schema.format = 'date';
    else if (name === 'int') result.schema.type = 'integer';
    else if (name === 'positive') result.schema.exclusiveMinimum = 0;
    else if (name === 'nonnegative') result.schema.minimum = 0;
    else if (name === 'negative') result.schema.exclusiveMaximum = 0;
    else if (name === 'nonpositive') result.schema.maximum = 0;
    else if (name === 'min' || name === 'gte' || name === 'minLength') {
      const num = parseNumberValue(args);
      if (num !== undefined) {
        if (result.schema.type === 'array') result.schema.minItems = num;
        else if (result.schema.type === 'string') result.schema.minLength = num;
        else result.schema.minimum = num;
      }
    } else if (name === 'max' || name === 'lte' || name === 'maxLength') {
      const num = parseNumberValue(args);
      if (num !== undefined) {
        if (result.schema.type === 'array') result.schema.maxItems = num;
        else if (result.schema.type === 'string') result.schema.maxLength = num;
        else result.schema.maximum = num;
      }
    } else if (name === 'length') {
      const num = parseNumberValue(args);
      if (num !== undefined) {
        if (result.schema.type === 'array') {
          result.schema.minItems = num;
          result.schema.maxItems = num;
        } else {
          result.schema.minLength = num;
          result.schema.maxLength = num;
        }
      }
    } else if (name === 'multipleOf') {
      const num = parseNumberValue(args);
      if (num !== undefined) result.schema.multipleOf = num;
    }
    match = modRe.exec(modText);
  }
  return result;
}

function zodExprToSchema(expr: string, registry: SchemaRegistry | null, depth: number): unknown {
  if (depth > MAX_TYPE_DEPTH) return {};
  let text = expr
    .trim()
    .replace(/\/\/[^\n]*/g, '')
    .trim();
  if (!text) return {};
  while (text.startsWith('(') && findMatchingJs(text, 0) === text.length - 1) {
    text = text.slice(1, -1).trim();
  }
  const modifierIndex = findZodModifierIndex(text);
  const baseText = (modifierIndex >= 0 ? text.slice(0, modifierIndex) : text).trim();
  const modText = modifierIndex >= 0 ? text.slice(modifierIndex) : '';
  const modifiers = parseZodModifiers(modText);

  let schema: unknown;
  const objectMatch = /^z\s*\.\s*object\s*\(\s*\{/.exec(baseText);
  if (objectMatch) {
    const openRel = baseText.indexOf('{', objectMatch[0].length - 1);
    const close = findMatchingJs(baseText, openRel);
    const args = close > openRel ? baseText.slice(openRel + 1, close) : '';
    const { properties, required } = parseZodObjectFields(args, registry);
    schema = { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
    return applyZodModifiers(schema, modifiers);
  }

  const enumMatch = /^z\s*\.\s*enum\s*\(\s*\[([\s\S]*)\]\s*\)$/.exec(baseText);
  if (enumMatch) {
    const values = splitJsTopLevel(enumMatch[1] ?? '', ',').map((item) => {
      const str = parseStringLike(item);
      return str !== null ? str : Number(item);
    });
    schema = {
      type: values.every((value) => typeof value === 'number') ? 'number' : 'string',
      enum: values,
    };
    return applyZodModifiers(schema, modifiers);
  }
  const nativeEnumMatch = /^z\s*\.\s*nativeEnum\s*\(\s*([A-Za-z_$][\w$]*)\s*\)$/.exec(baseText);
  if (nativeEnumMatch?.[1] && registry) {
    schema = resolveNamedTypeSchema(nativeEnumMatch[1], registry, depth + 1, new Set()) ?? {};
    return applyZodModifiers(schema, modifiers);
  }
  const literalMatch = /^z\s*\.\s*literal\s*\(([\s\S]+)\)$/.exec(baseText);
  if (literalMatch?.[1]) {
    const str = parseStringLike(literalMatch[1]);
    schema = str !== null ? { type: 'string', enum: [str] } : { enum: [literalMatch[1].trim()] };
    return applyZodModifiers(schema, modifiers);
  }
  const arrayMatch = /^z\s*\.\s*array\s*\(\s*([\s\S]+)\)\s*$/.exec(baseText);
  if (arrayMatch?.[1]) {
    const innerExpr = extractZodCallArgs(baseText, 'array');
    schema = {
      type: 'array',
      items: zodExprToSchema(innerExpr, registry, depth + 1),
    };
    return applyZodModifiers(schema, modifiers);
  }
  const recordMatch = /^z\s*\.\s*record\s*\(/.exec(baseText);
  if (recordMatch) {
    const args = splitJsTopLevel(extractParenArgs(baseText), ',');
    const valueExpr = args.length > 1 ? args[1] : args[0];
    schema = {
      type: 'object',
      additionalProperties: zodExprToSchema(valueExpr ?? 'z.any()', registry, depth + 1),
    };
    return applyZodModifiers(schema, modifiers);
  }
  const unionMatch = /^z\s*\.\s*(?:union|discriminatedUnion)\s*\(/.exec(baseText);
  if (unionMatch) {
    if (baseText.includes('discriminatedUnion')) {
      schema = {};
      return applyZodModifiers(schema, modifiers);
    }
    const inner = extractParenArgs(baseText);
    const arrayMatchInner = /^\[([\s\S]*)\]$/.exec(inner.trim());
    const parts = arrayMatchInner
      ? splitJsTopLevel(arrayMatchInner[1] ?? '', ',')
      : splitJsTopLevel(inner, ',');
    const schemas = parts.map((part) => zodExprToSchema(part, registry, depth + 1));
    schema = schemas.length === 1 ? schemas[0] : { oneOf: schemas };
    return applyZodModifiers(schema, modifiers);
  }
  const primitiveMatch = /^z\s*\.\s*(?:coerce\s*\.\s*)?([A-Za-z_$][\w$]*)\s*\(/.exec(baseText);
  if (primitiveMatch?.[1]) {
    const kind = primitiveMatch[1];
    if (kind === 'string') schema = { type: 'string' };
    else if (kind === 'number') schema = { type: 'number' };
    else if (kind === 'int' || kind === 'bigint') schema = { type: 'integer' };
    else if (kind === 'boolean') schema = { type: 'boolean' };
    else if (kind === 'date') schema = { type: 'string', format: 'date-time' };
    else if (kind === 'any' || kind === 'unknown') schema = {};
    else schema = {};
    return applyZodModifiers(schema, modifiers);
  }
  // Identifier referencing another zod schema variable.
  if (/^[A-Za-z_$][\w$]*$/.test(baseText) && registry) {
    const referenced = resolveZodByName(baseText, registry);
    schema = referenced ?? {};
    return applyZodModifiers(schema, modifiers);
  }
  schema = {};
  return applyZodModifiers(schema, modifiers);
}

function applyZodModifiers(
  schema: unknown,
  modifiers: { optional: boolean; nullable: boolean; schema: Record<string, unknown> },
): unknown {
  const result: Record<string, unknown> = isPlainObject(schema) ? { ...schema } : {};
  if (modifiers.schema.type && !result.type) result.type = modifiers.schema.type;
  for (const [key, value] of Object.entries(modifiers.schema)) {
    if (key === 'type' && result.type) continue;
    result[key] = value;
  }
  if (modifiers.nullable) result.nullable = true;
  return result;
}

function extractParenArgs(text: string): string {
  const open = text.indexOf('(');
  if (open < 0) return '';
  const close = findMatchingJs(text, open);
  return close > open ? text.slice(open + 1, close) : '';
}

function extractZodCallArgs(text: string, name: string): string {
  const match = new RegExp(`^z\\s*\\.\\s*${name}\\s*\\(`).exec(text);
  if (!match) return '';
  const open = match[0].length - 1;
  const close = findMatchingJs(text, open);
  return close > open ? text.slice(open + 1, close) : '';
}

/* ------------------------------------------------------------------ */
/* Plain JS object literal parser (no eval)                            */
/* ------------------------------------------------------------------ */

interface ObjParseResult {
  value: unknown;
  next: number;
}

function parseJsStringAt(text: string, index: number): ObjParseResult | null {
  const quote = text[index];
  if (quote !== '"' && quote !== "'" && quote !== '`') return null;
  let cursor = index + 1;
  let value = '';
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === '\\') {
      const next = text[cursor + 1];
      if (next === 'n') value += '\n';
      else if (next === 't') value += '\t';
      else if (next === 'r') value += '\r';
      else if (next) value += next;
      cursor += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && text[cursor + 1] === '{') {
      return null;
    }
    if (ch === quote) return { value, next: cursor + 1 };
    value += ch ?? '';
    cursor += 1;
  }
  return null;
}

function parseJsValueAt(text: string, start: number): ObjParseResult | null {
  const cursor = skipJsTrivia(text, start);
  if (cursor >= text.length) return null;
  const ch = text[cursor] ?? '';
  if (ch === '{') return parseJsObjectAt(text, cursor);
  if (ch === '[') return parseJsArrayAt(text, cursor);
  if (ch === '"' || ch === "'" || ch === '`') return parseJsStringAt(text, cursor);
  if (ch === '-' || ch === '.' || /\d/.test(ch)) {
    const match = /^-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(cursor));
    if (match) return { value: Number(match[0]), next: cursor + match[0].length };
  }
  const ident = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(text.slice(cursor));
  if (ident) {
    const word = ident[0];
    if (word === 'true') return { value: true, next: cursor + word.length };
    if (word === 'false') return { value: false, next: cursor + word.length };
    if (word === 'null' || word === 'undefined') {
      return { value: undefined, next: cursor + word.length };
    }
    // Unknown identifier (function/class reference): skip it.
    return { value: undefined, next: cursor + word.length };
  }
  return null;
}

function parseJsObjectAt(text: string, openIndex: number): ObjParseResult {
  const result: Record<string, unknown> = {};
  let cursor = openIndex + 1;
  while (cursor < text.length) {
    cursor = skipJsTrivia(text, cursor);
    if (cursor >= text.length) break;
    if (text[cursor] === '}') {
      cursor += 1;
      break;
    }
    if (text[cursor] === ',') {
      cursor += 1;
      continue;
    }
    if (text.slice(cursor, cursor + 3) === '...') {
      cursor += 3;
      const spread = parseJsValueAt(text, cursor);
      if (!spread) break;
      cursor = spread.next;
      continue;
    }
    let key = '';
    if (text[cursor] === '"' || text[cursor] === "'") {
      const keyParse = parseJsStringAt(text, cursor);
      if (!keyParse) break;
      key = String(keyParse.value);
      cursor = keyParse.next;
    } else {
      const keyMatch = /^[A-Za-z_$0-9][\w$-]*/.exec(text.slice(cursor));
      if (!keyMatch) {
        cursor += 1;
        continue;
      }
      key = keyMatch[0];
      cursor += keyMatch[0].length;
    }
    cursor = skipJsTrivia(text, cursor);
    if (text[cursor] !== ':') {
      // Shorthand or invalid: skip to next separator.
      while (cursor < text.length && text[cursor] !== ',' && text[cursor] !== '}') cursor += 1;
      continue;
    }
    cursor += 1;
    const value = parseJsValueAt(text, cursor);
    if (!value) {
      while (cursor < text.length && text[cursor] !== ',' && text[cursor] !== '}') cursor += 1;
      continue;
    }
    if (value.value !== undefined) result[key] = value.value;
    cursor = value.next;
  }
  return { value: result, next: cursor };
}

function parseJsArrayAt(text: string, openIndex: number): ObjParseResult {
  const items: unknown[] = [];
  let cursor = openIndex + 1;
  while (cursor < text.length) {
    cursor = skipJsTrivia(text, cursor);
    if (cursor >= text.length) break;
    if (text[cursor] === ']') {
      cursor += 1;
      break;
    }
    if (text[cursor] === ',') {
      cursor += 1;
      continue;
    }
    const value = parseJsValueAt(text, cursor);
    if (!value) break;
    if (value.value !== undefined) items.push(value.value);
    cursor = value.next;
  }
  return { value: items, next: cursor };
}

function parseJsObjectLiteral(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return undefined;
  const parsed = parseJsObjectAt(trimmed, 0);
  return isPlainObject(parsed.value) ? parsed.value : undefined;
}

/* ------------------------------------------------------------------ */
/* Schema helpers                                                      */
/* ------------------------------------------------------------------ */

function schemaHasContent(schema: unknown): boolean {
  if (!isPlainObject(schema)) return false;
  return Object.keys(schema).some(
    (key) => key !== 'nullable' && key !== 'description' && key !== 'example' && key !== 'default',
  );
}

function resolveTsTypeForRoute(
  typeText: string,
  registry: SchemaRegistry,
): { schema?: unknown; declared: boolean } {
  const cleaned = typeText.trim();
  if (!cleaned || /^(?:any|unknown|void|object|never)$/.test(cleaned)) return { declared: false };
  const schema = tsTypeToSchema(cleaned, registry);
  if (!schemaHasContent(schema)) return { declared: false };
  const identifiers = [...cleaned.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)]
    .map((match) => match[1])
    .filter((name): name is string => Boolean(name));
  const declared = identifiers.some((id) => registry.types.has(id) || registry.zodExprs.has(id));
  return { schema, declared };
}

function resolveZodOrType(
  nameOrExpr: string,
  registry: SchemaRegistry,
): { schema?: unknown; declared: boolean } {
  const trimmed = nameOrExpr.trim();
  if (!trimmed) return { declared: false };
  if (/^z\s*\./.test(trimmed)) {
    const schema = zodExprToSchema(trimmed, registry, 0);
    return schemaHasContent(schema) ? { schema, declared: true } : { declared: false };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    const zod = resolveZodByName(trimmed, registry);
    if (zod !== undefined && schemaHasContent(zod)) return { schema: zod, declared: true };
    const ts = resolveTsTypeForRoute(trimmed, registry);
    if (ts.schema !== undefined) return ts;
  }
  return { declared: false };
}

function collectSchemaProperties(
  schema: unknown,
  target: { properties: Record<string, unknown>; required: string[] },
): void {
  if (!isPlainObject(schema)) return;
  if (isPlainObject(schema.properties)) {
    for (const [key, value] of Object.entries(schema.properties)) {
      target.properties[key] = value;
    }
  }
  if (Array.isArray(schema.required)) {
    for (const item of schema.required) {
      if (typeof item === 'string' && !target.required.includes(item)) target.required.push(item);
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const part of schema.allOf) collectSchemaProperties(part, target);
  }
}

function schemaToParameters(
  schema: unknown,
  location: 'query' | 'path' | 'header',
): NormalizedParameter[] {
  if (!isPlainObject(schema)) return [];
  const collected = { properties: {} as Record<string, unknown>, required: [] as string[] };
  collectSchemaProperties(schema, collected);
  const params: NormalizedParameter[] = [];
  for (const [name, propSchema] of Object.entries(collected.properties)) {
    params.push({
      name,
      in: location,
      required: location === 'path' ? true : collected.required.includes(name),
      schema: propSchema,
    });
  }
  return params;
}

function setParam(params: Map<string, NormalizedParameter>, param: NormalizedParameter): void {
  params.set(`${param.in}:${param.name}`, {
    ...(params.get(`${param.in}:${param.name}`) ?? {}),
    ...param,
  });
}

function addQueryParamsFromSchema(
  schema: unknown,
  params: Map<string, NormalizedParameter>,
  location: 'query' | 'header' = 'query',
): boolean {
  const list = schemaToParameters(schema, location);
  for (const param of list) setParam(params, param);
  return list.length > 0;
}

function extractAuthHint(text: string): boolean {
  return /(?:\b(?:auth|authMiddleware|requireAuth|require_auth|authGuard|authenticate|isAuthenticated|ensureLoggedIn|verifyToken|verifyJwt|jwtMiddleware|bearerAuth|jwtAuth)\b|passport\.authenticate|AuthGuard|JwtAuthGuard|UseGuards)/i.test(
    text,
  );
}

function applyBodyFields(fields: string[], requestSchema: unknown): unknown {
  if (fields.length === 0) return requestSchema;
  if (isPlainObject(requestSchema) && isPlainObject(requestSchema.properties)) {
    const properties = { ...requestSchema.properties };
    for (const field of fields) {
      if (!(field in properties)) properties[field] = {};
    }
    return { ...requestSchema, properties };
  }
  const properties: Record<string, unknown> = {};
  for (const field of fields) properties[field] = {};
  return { type: 'object', properties };
}

function normalizeFullPath(prefix: string, rawPath: string): string {
  return normalizeAnalyzedPath(joinRoutePath(prefix, rawPath));
}

function buildEndpoint(options: {
  method: string;
  fullPath: string;
  prefixParams?: Map<string, NormalizedParameter>;
  requestSchema?: unknown;
  responseSchema?: unknown;
  requestContentType?: string;
  successCode?: number;
  requiresAuth?: boolean;
  summary?: string;
  operationId?: string;
  tags?: string[];
  declared: boolean;
  inferred: boolean;
  notes?: string[];
  file: string;
}): AnalyzedEndpoint {
  const params = new Map<string, NormalizedParameter>();
  for (const param of pathParameters(options.fullPath)) {
    params.set(`path:${param.name}`, param);
  }
  if (options.prefixParams) {
    for (const [key, param] of options.prefixParams) {
      const existing = params.get(key);
      params.set(
        key,
        existing ? { ...existing, ...param, schema: param.schema ?? existing.schema } : param,
      );
    }
  }
  const method = options.method.toUpperCase();
  const fallbackCode = method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200;
  const confidence: 'declared' | 'inferred' | 'unknown' = options.declared
    ? 'declared'
    : options.inferred || params.size > 0 || options.summary || options.operationId
      ? 'inferred'
      : 'unknown';
  const hasSchema = Boolean(options.requestSchema || options.responseSchema);
  const analysisNotes = options.notes ?? [];
  return {
    method,
    path: options.fullPath,
    parameters: [...params.values()],
    ...(options.requestSchema !== undefined ? { requestSchema: options.requestSchema } : {}),
    ...(options.responseSchema !== undefined ? { responseSchema: options.responseSchema } : {}),
    ...(options.requestContentType ? { requestContentType: options.requestContentType } : {}),
    successCode: options.successCode ?? fallbackCode,
    requiresAuth: options.requiresAuth ?? false,
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.operationId ? { operationId: options.operationId } : {}),
    ...(options.tags && options.tags.length > 0 ? { tags: options.tags } : {}),
    analysis: {
      source: options.declared ? 'annotation' : 'ast',
      confidence,
      analyzer: 'js',
      sourceFile: options.file,
      ...(analysisNotes.length > 0
        ? { notes: analysisNotes }
        : hasSchema
          ? { notes: ['基于 JS/TS 源码静态解析'] }
          : {}),
    },
  };
}

/* ------------------------------------------------------------------ */
/* NestJS controller analyzer                                          */
/* ------------------------------------------------------------------ */

interface JsDecorator {
  name: string;
  args: string;
}

function readDecorators(text: string, start: number): { decorators: JsDecorator[]; next: number } {
  const decorators: JsDecorator[] = [];
  let cursor = start;
  for (let guard = 0; guard < 100; guard += 1) {
    cursor = skipJsTrivia(text, cursor);
    if (text[cursor] !== '@') break;
    const nameMatch = /^@([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/.exec(text.slice(cursor));
    if (!nameMatch) break;
    cursor += nameMatch[0].length;
    const nextPos = skipJsTrivia(text, cursor);
    let args = '';
    if (text[nextPos] === '(') {
      const close = findMatchingJs(text, nextPos);
      if (close < 0) break;
      args = text.slice(nextPos + 1, close);
      cursor = close + 1;
    }
    decorators.push({ name: nameMatch[1] ?? '', args });
  }
  return { decorators, next: cursor };
}

interface NestParamInfo {
  name: string;
  optional: boolean;
  typeText: string;
  decorators: JsDecorator[];
}

function parseNestParams(paramsText: string): NestParamInfo[] {
  const params: NestParamInfo[] = [];
  for (const range of splitJsTopLevelRanges(paramsText, ',')) {
    let working = range.text.trim();
    if (!working) continue;
    const parsed = readDecorators(working, 0);
    working = working.slice(parsed.next).trim();
    working = working.replace(/^(?:public|private|protected|readonly)\s+/, '');
    const match = /^([A-Za-z_$][\w$]*)\s*(\?)?\s*(?::\s*([\s\S]+))?$/.exec(working);
    if (!match) continue;
    params.push({
      name: match[1] ?? '',
      optional: Boolean(match[2]),
      typeText: (match[3] ?? '').trim(),
      decorators: parsed.decorators,
    });
  }
  return params;
}

function parseNestResponseDecorators(decorators: JsDecorator[]): {
  responseSchema?: unknown;
  successCode?: number;
  declared: boolean;
} {
  let responseSchema: unknown;
  let successCode: number | undefined;
  let declared = false;
  for (const decorator of decorators) {
    const name = decorator.name.split('.').pop() ?? decorator.name;
    const args = decorator.args;
    let status: number | undefined;
    if (name === 'ApiResponse') {
      const statusMatch = /\bstatus\s*:\s*(\d{3})/.exec(args);
      if (statusMatch?.[1]) status = Number(statusMatch[1]);
    } else if (name === 'ApiCreatedResponse') status = 201;
    else if (name === 'ApiOkResponse') status = 200;
    else if (name === 'ApiNoContentResponse') status = 204;
    else if (name === 'ApiAcceptedResponse') status = 202;
    else if (name === 'ApiDefaultResponse') status = 200;
    else continue;
    const typeMatch = /\btype\s*:\s*([A-Za-z_$][\w$]*)/.exec(args);
    if (status !== undefined && successCode === undefined && status >= 200 && status < 300) {
      successCode = status;
    }
    if (typeMatch?.[1] && responseSchema === undefined) {
      const resolved = resolveTsTypeForRoute(typeMatch[1], registryRef);
      if (resolved.schema !== undefined) {
        responseSchema = resolved.schema;
        if (resolved.declared) declared = true;
      }
    }
  }
  return { responseSchema, successCode, declared };
}

// Filled while running analyzers (Nest response decorators need registry access).
let registryRef: SchemaRegistry = {
  types: new Map(),
  zodExprs: new Map(),
  zodCache: new Map(),
  zodResolving: new Set(),
};

function analyzeNestFile(file: RepoFile, registry: SchemaRegistry): AnalyzedEndpoint[] {
  registryRef = registry;
  const endpoints: AnalyzedEndpoint[] = [];
  const content = file.content;
  const controllerRe = /@Controller\s*\(/g;
  let controllerMatch = controllerRe.exec(content);
  while (controllerMatch) {
    const open = content.indexOf('(', controllerMatch.index);
    const close = open >= 0 ? findMatchingJs(content, open) : -1;
    if (close < 0) break;
    const argsText = content.slice(open + 1, close);
    let prefix = '';
    const firstString = /^\s*['"`]([^'"`]*)['"`]/.exec(argsText);
    if (firstString) prefix = firstString[1] ?? '';
    else {
      const pathMatch = /\bpath\s*:\s*['"`]([^'"`]*)['"`]/.exec(argsText);
      if (pathMatch) prefix = pathMatch[1] ?? '';
    }
    const classRe = /\bclass\s+([A-Za-z_$][\w$]*)[^{]*\{/g;
    classRe.lastIndex = close + 1;
    const classMatch = classRe.exec(content);
    if (!classMatch) {
      controllerMatch = controllerRe.exec(content);
      continue;
    }
    const classOpen = classMatch.index + classMatch[0].length - 1;
    const classClose = findMatchingJs(content, classOpen);
    if (classClose < 0) break;
    const classBody = content.slice(classOpen + 1, classClose);
    const controllerHeader = `${content.slice(Math.max(0, controllerMatch.index - 300), controllerMatch.index)}${content.slice(close + 1, classMatch.index)}`;
    const controllerAuth = /@(?:UseGuards|ApiBearerAuth|ApiCookieAuth)\b/.test(controllerHeader);
    const controllerTags: string[] = [];
    const tagMatch = /@ApiTags\s*\(([^)]*)\)/.exec(controllerHeader);
    if (tagMatch?.[1]) {
      for (const tag of tagMatch[1].matchAll(/['"`]([^'"`]+)['"`]/g)) {
        if (tag[1]) controllerTags.push(tag[1]);
      }
    }

    const methodRe = /@(Get|Post|Put|Patch|Delete|Head|Options|All)\s*\(/g;
    let methodMatch = methodRe.exec(classBody);
    while (methodMatch) {
      const httpMethod = (methodMatch[1] ?? 'Get').toUpperCase();
      const decoOpen = methodMatch.index + methodMatch[0].length - 1;
      const decoClose = findMatchingJs(classBody, decoOpen);
      if (decoClose < 0) break;
      const routeArgs = classBody.slice(decoOpen + 1, decoClose);
      let subPath = '';
      const routeString = /^\s*['"`]([^'"`]*)['"`]/.exec(routeArgs);
      if (routeString) subPath = routeString[1] ?? '';
      else {
        const objectPath = /\bpath\s*:\s*['"`]([^'"`]*)['"`]/.exec(routeArgs);
        if (objectPath) subPath = objectPath[1] ?? '';
      }
      const extra = readDecorators(classBody, decoClose + 1);
      let cursor = skipJsTrivia(classBody, extra.next);
      const modifierRe = /^(?:public|private|protected|static|async)\s+/;
      for (let guard = 0; guard < 5; guard += 1) {
        const modifierMatch = modifierRe.exec(classBody.slice(cursor));
        if (!modifierMatch) break;
        cursor += modifierMatch[0].length;
      }
      const methodNameMatch = /^([A-Za-z_$][\w$]*)\s*/.exec(classBody.slice(cursor));
      if (!methodNameMatch) {
        methodRe.lastIndex = decoClose + 1;
        methodMatch = methodRe.exec(classBody);
        continue;
      }
      cursor += methodNameMatch[0].length;
      if (classBody[cursor] === '<') {
        const closeAngle = classBody.indexOf('>', cursor);
        if (closeAngle > cursor) cursor = closeAngle + 1;
      }
      cursor = skipJsTrivia(classBody, cursor);
      let paramsText = '';
      if (classBody[cursor] === '(') {
        const paramsClose = findMatchingJs(classBody, cursor);
        if (paramsClose < 0) break;
        paramsText = classBody.slice(cursor + 1, paramsClose);
        cursor = paramsClose + 1;
      }
      cursor = skipJsTrivia(classBody, cursor);
      let returnType = '';
      if (classBody[cursor] === ':') {
        const typeStart = cursor + 1;
        let angle = 0;
        let paren = 0;
        let bracket = 0;
        let brace = 0;
        cursor = typeStart;
        while (cursor < classBody.length) {
          const ch = classBody[cursor];
          if (ch === '"' || ch === "'") {
            cursor = skipQuotedString(classBody, cursor, ch);
            continue;
          }
          if (ch === '(') paren += 1;
          else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
          else if (ch === '[') bracket += 1;
          else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
          else if (ch === '<') angle += 1;
          else if (ch === '>' && angle > 0) angle -= 1;
          else if (ch === '{') brace += 1;
          else if (ch === '}') brace = brace > 0 ? brace - 1 : 0;
          if (angle === 0 && paren === 0 && bracket === 0 && brace === 0) {
            if (ch === '{' || ch === ';') break;
          }
          cursor += 1;
        }
        returnType = classBody.slice(typeStart, cursor).trim();
      }
      cursor = skipJsTrivia(classBody, cursor);
      if (classBody[cursor] === '{') {
        const bodyClose = findMatchingJs(classBody, cursor);
        cursor = bodyClose < 0 ? classBody.length : bodyClose + 1;
      } else if (classBody[cursor] === ';') {
        cursor += 1;
      }

      const fullPath = normalizeFullPath(prefix, subPath);
      const params = new Map<string, NormalizedParameter>();
      let requestSchema: unknown;
      let responseSchema: unknown;
      let requestContentType: string | undefined;
      let requiresAuth = controllerAuth;
      let declared = false;
      let inferred = false;
      let successCode: number | undefined;
      let summary: string | undefined;
      let operationId: string | undefined;
      const tags = [...controllerTags];
      const notes: string[] = [];

      for (const param of parseNestParams(paramsText)) {
        const types = param.decorators.map((deco) => deco.name.split('.').pop() ?? deco.name);
        const decoratorByName = (name: string) =>
          param.decorators.find((deco) => (deco.name.split('.').pop() ?? deco.name) === name);
        if (types.includes('Body')) {
          const bodyDeco = decoratorByName('Body');
          const fieldName = bodyDeco?.args ? parseStringLike(bodyDeco.args) : null;
          if (param.typeText) {
            const resolved = resolveTsTypeForRoute(param.typeText, registry);
            if (resolved.schema !== undefined) {
              requestSchema = resolved.schema;
              requestContentType = 'application/json';
              if (resolved.declared) declared = true;
              else inferred = true;
            }
          }
          if (fieldName) {
            requestSchema = applyBodyFields([fieldName], requestSchema);
            if (!requestContentType) requestContentType = 'application/json';
            inferred = true;
          }
        } else if (types.includes('Query')) {
          const queryDeco = decoratorByName('Query');
          const queryField = queryDeco?.args ? parseStringLike(queryDeco.args) : null;
          if (queryField) {
            const paramSchema = param.typeText
              ? (resolveTsTypeForRoute(param.typeText, registry).schema ?? { type: 'string' })
              : { type: 'string' };
            setParam(params, {
              name: queryField,
              in: 'query',
              required: !param.optional,
              schema: paramSchema,
            });
            inferred = true;
          } else if (param.typeText) {
            const resolved = resolveTsTypeForRoute(param.typeText, registry);
            if (resolved.schema !== undefined && isPlainObject(resolved.schema)) {
              if (addQueryParamsFromSchema(resolved.schema, params)) inferred = true;
              if (resolved.declared && schemaToParameters(resolved.schema, 'query').length > 0) {
                declared = true;
              }
            }
          }
        } else if (types.includes('Param')) {
          const paramDeco = decoratorByName('Param');
          const paramField = paramDeco?.args ? parseStringLike(paramDeco.args) : null;
          if (paramField) {
            const schema = param.typeText
              ? (resolveTsTypeForRoute(param.typeText, registry).schema ?? { type: 'string' })
              : { type: 'string' };
            setParam(params, { name: paramField, in: 'path', required: true, schema });
            inferred = true;
          } else if (param.typeText) {
            const resolved = resolveTsTypeForRoute(param.typeText, registry);
            if (resolved.schema !== undefined) {
              const list = schemaToParameters(resolved.schema, 'path');
              for (const item of list) {
                setParam(params, { ...item, in: 'path', required: true });
              }
              if (list.length > 0) {
                inferred = true;
                if (resolved.declared) declared = true;
              }
            }
          }
        } else if (types.includes('Headers')) {
          const headerDeco = decoratorByName('Headers');
          const headerField = headerDeco?.args ? parseStringLike(headerDeco.args) : null;
          if (headerField) {
            const schema = param.typeText
              ? (resolveTsTypeForRoute(param.typeText, registry).schema ?? { type: 'string' })
              : { type: 'string' };
            setParam(params, { name: headerField, in: 'header', required: false, schema });
            inferred = true;
          } else if (param.typeText) {
            const resolved = resolveTsTypeForRoute(param.typeText, registry);
            if (resolved.schema !== undefined) {
              for (const item of schemaToParameters(resolved.schema, 'header')) {
                setParam(params, { ...item, in: 'header' });
              }
              inferred = true;
            }
          }
        }
      }

      const methodDecorators = [...extra.decorators];
      for (const decorator of methodDecorators) {
        const deco = decorator.name.split('.').pop() ?? decorator.name;
        if (deco === 'HttpCode') {
          const code = parseNumberValue(decorator.args);
          if (code !== undefined) successCode = code;
        } else if (deco === 'UseGuards' || deco === 'ApiBearerAuth' || deco === 'ApiCookieAuth') {
          requiresAuth = true;
        } else if (deco === 'ApiOperation') {
          const sum = /\bsummary\s*:\s*['"`]([^'"`]*)['"`]/.exec(decorator.args);
          if (sum?.[1]) summary = sum[1];
          const op = /\boperationId\s*:\s*['"`]([^'"`]*)['"`]/.exec(decorator.args);
          if (op?.[1]) operationId = op[1];
        } else if (deco === 'ApiTags') {
          for (const tag of decorator.args.matchAll(/['"`]([^'"`]+)['"`]/g)) {
            if (tag[1] && !tags.includes(tag[1])) tags.push(tag[1]);
          }
        }
      }
      const apiResponse = parseNestResponseDecorators(methodDecorators);
      if (apiResponse.responseSchema !== undefined) {
        responseSchema = apiResponse.responseSchema;
        if (apiResponse.declared) declared = true;
      }
      if (apiResponse.successCode !== undefined && successCode === undefined) {
        successCode = apiResponse.successCode;
      }
      if (responseSchema === undefined && returnType) {
        let unwrapped = returnType;
        const wrapper = /^(?:Promise|Observable)\s*<([\s\S]*)>$/.exec(unwrapped);
        if (wrapper?.[1]) unwrapped = wrapper[1].trim();
        if (!/^(?:void|any|unknown|Response|HttpResponse)$/.test(unwrapped)) {
          const resolved = resolveTsTypeForRoute(unwrapped, registry);
          if (resolved.schema !== undefined && resolved.declared) {
            responseSchema = resolved.schema;
            declared = true;
          }
        }
      }

      for (const method of httpMethod === 'ALL'
        ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
        : [httpMethod]) {
        endpoints.push(
          buildEndpoint({
            method,
            fullPath,
            prefixParams: params,
            requestSchema,
            responseSchema,
            requestContentType,
            successCode,
            requiresAuth,
            summary,
            operationId,
            tags,
            declared,
            inferred: inferred || Boolean(summary) || Boolean(operationId),
            notes,
            file: file.path,
          }),
        );
      }
      methodRe.lastIndex = cursor;
      methodMatch = methodRe.exec(classBody);
    }
    controllerRe.lastIndex = classClose + 1;
    controllerMatch = controllerRe.exec(content);
  }
  return endpoints;
}

/* ------------------------------------------------------------------ */
/* Express / Fastify / Hono / Koa route analyzers                      */
/* ------------------------------------------------------------------ */

interface JsPrefixResolver {
  prefixOf: (name: string) => string;
}

function buildPrefixResolver(content: string): JsPrefixResolver {
  const routerVars = new Set<string>();
  const varDefRe =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[\s\S]{0,120}?\b(?:Router|Hono|Fastify)\s*\(/g;
  let match = varDefRe.exec(content);
  while (match) {
    if (match[1]) routerVars.add(match[1]);
    match = varDefRe.exec(content);
  }
  const directPrefixes = new Map<string, string>();
  const basePathRe =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[\s\S]{0,300}?\.basePath\s*\(\s*(['"`])([^'"`]+)\2/g;
  match = basePathRe.exec(content);
  while (match) {
    if (match[1] && match[3] !== undefined) directPrefixes.set(match[1], match[3]);
    match = basePathRe.exec(content);
  }
  const prefixCallRe = /([A-Za-z_$][\w$]*)\s*\.\s*prefix\s*\(\s*(['"`])([^'"`]+)\2/g;
  match = prefixCallRe.exec(content);
  while (match) {
    if (match[1] && match[3] !== undefined && !directPrefixes.has(match[1])) {
      directPrefixes.set(match[1], match[3]);
    }
    match = prefixCallRe.exec(content);
  }
  const routerOptionRe =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:express\s*\.\s*)?(?:Router|Hono)\s*\(\s*\{[\s\S]{0,200}?\bprefix\s*:\s*(['"`])([^'"`]+)\2/g;
  match = routerOptionRe.exec(content);
  while (match) {
    if (match[1] && match[3] !== undefined && !directPrefixes.has(match[1])) {
      directPrefixes.set(match[1], match[3]);
    }
    match = routerOptionRe.exec(content);
  }
  const edges = new Map<string, { parent: string; prefix: string }>();
  const mountRe =
    /([A-Za-z_$][\w$]*)\s*\.\s*(?:use|route)\s*\(\s*(['"`])([^'"`]+)\2\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g;
  match = mountRe.exec(content);
  while (match) {
    const parent = match[1] ?? '';
    const prefix = match[3] ?? '';
    const child = match[4] ?? '';
    if (
      child &&
      !edges.has(child) &&
      (routerVars.has(child) || /(?:Router|Routes|router|routes|App|SubRouter)$/.test(child))
    ) {
      edges.set(child, { parent, prefix });
    }
    match = mountRe.exec(content);
  }
  const resolve = (name: string, seen: Set<string>): string => {
    if (!name || seen.has(name)) return '';
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    let prefix = '';
    const edge = edges.get(name);
    if (edge) {
      prefix = joinRoutePath(resolve(edge.parent, nextSeen), edge.prefix);
    }
    const direct = directPrefixes.get(name);
    if (direct) prefix = joinRoutePath(prefix, direct);
    return prefix;
  };
  return {
    prefixOf: (name: string) => resolve(name, new Set()),
  };
}

function collectDestructuredFields(clause: string): string[] {
  const fields: string[] = [];
  for (const part of splitJsTopLevel(clause, ',')) {
    let working = part.trim();
    if (!working || working.startsWith('...')) continue;
    const colon = findTopLevelColon(working);
    if (colon >= 0) working = working.slice(0, colon);
    working = working.split('=')[0] ?? working;
    working = working.trim().replace(/^['"]|['"]$/g, '');
    if (/^[A-Za-z_$][\w$]*$/.test(working) && !fields.includes(working)) fields.push(working);
  }
  return fields;
}

function extractBodyFieldAccesses(callText: string): string[] {
  const fields: string[] = [];
  const add = (name: string | undefined) => {
    if (name && /^[A-Za-z_$][\w$]*$/.test(name) && !fields.includes(name)) fields.push(name);
  };
  const destructureRe =
    /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*body\b/g;
  let match = destructureRe.exec(callText);
  while (match) {
    for (const field of collectDestructuredFields(match[1] ?? '')) add(field);
    match = destructureRe.exec(callText);
  }
  const directRe =
    /(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*body\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
  match = directRe.exec(callText);
  while (match) {
    add(match[1] ?? match[2]);
    match = directRe.exec(callText);
  }
  const aliasRe =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*body\b/g;
  match = aliasRe.exec(callText);
  while (match) {
    const alias = match[1] ?? '';
    if (!alias) continue;
    const accessRe = new RegExp(
      `\\b${alias}\\s*\\.\\s*([A-Za-z_$][\\w$]*)|\\b${alias}\\s*\\[\\s*['"]([^'"]+)['"]\\s*\\]`,
      'g',
    );
    let access = accessRe.exec(callText);
    while (access) {
      add(access[1] ?? access[2]);
      access = accessRe.exec(callText);
    }
    match = aliasRe.exec(callText);
  }
  // Hono: const body = await c.req.json()
  const honoAliasRe =
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?c\s*\.\s*req\s*\.\s*json\s*\(\s*\)/g;
  match = honoAliasRe.exec(callText);
  while (match) {
    const alias = match[1] ?? '';
    if (!alias) continue;
    const accessRe = new RegExp(`\\b${alias}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`, 'g');
    let access = accessRe.exec(callText);
    while (access) {
      add(access[1]);
      access = accessRe.exec(callText);
    }
    match = honoAliasRe.exec(callText);
  }
  return fields;
}

function extractQueryAndHeaderParams(
  callText: string,
  params: Map<string, NormalizedParameter>,
): boolean {
  let found = false;
  const addQuery = (name: string | undefined) => {
    if (!name || !/^[A-Za-z_$][\w$-]*$/.test(name)) return;
    setParam(params, { name, in: 'query', required: false, schema: { type: 'string' } });
    found = true;
  };
  const queryAccessRe =
    /(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*query\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
  let match = queryAccessRe.exec(callText);
  while (match) {
    addQuery(match[1] ?? match[2]);
    match = queryAccessRe.exec(callText);
  }
  const honoQueryRe = /c\s*\.\s*req\s*\.\s*query\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  match = honoQueryRe.exec(callText);
  while (match) {
    addQuery(match[1]);
    match = honoQueryRe.exec(callText);
  }
  const queryDestructureRe =
    /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*query\b/g;
  match = queryDestructureRe.exec(callText);
  while (match) {
    for (const field of collectDestructuredFields(match[1] ?? '')) addQuery(field);
    match = queryDestructureRe.exec(callText);
  }

  const addHeader = (name: string | undefined) => {
    if (!name) return;
    const headerName = name.trim().toLowerCase();
    if (!headerName) return;
    setParam(params, {
      name: headerName,
      in: 'header',
      required: false,
      schema: { type: 'string' },
    });
    found = true;
  };
  const headerAccessRe =
    /(?:req|request|ctx(?:\s*\.\s*request)?)\s*\.\s*headers\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*['"]([^'"]+)['"]\s*\])/g;
  match = headerAccessRe.exec(callText);
  while (match) {
    addHeader(match[1] ?? match[2]);
    match = headerAccessRe.exec(callText);
  }
  const headerGetterRe = /(?:req|request|ctx)\s*\.\s*(?:get|header)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  match = headerGetterRe.exec(callText);
  while (match) {
    addHeader(match[1]);
    match = headerGetterRe.exec(callText);
  }
  const honoHeaderRe = /c\s*\.\s*req\s*\.\s*header\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  match = honoHeaderRe.exec(callText);
  while (match) {
    addHeader(match[1]);
    match = honoHeaderRe.exec(callText);
  }
  return found;
}

function extractZodValidators(callText: string): Array<{ kind: string; schemaExpr: string }> {
  const validators: Array<{ kind: string; schemaExpr: string }> = [];
  const re = /\bzValidator\s*\(/g;
  let match = re.exec(callText);
  while (match) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingJs(callText, open);
    if (close < 0) break;
    const args = splitJsTopLevelRanges(callText.slice(open + 1, close), ',');
    const kind = args[0] ? parseStringLike(args[0].text) : null;
    const schemaExpr = args[1]?.text ?? '';
    if (kind) validators.push({ kind, schemaExpr });
    re.lastIndex = close + 1;
    match = re.exec(callText);
  }
  return validators;
}

function parseFastifySchema(
  schema: unknown,
  params: Map<string, NormalizedParameter>,
): {
  requestSchema?: unknown;
  responseSchema?: unknown;
  successCode?: number;
  hasBody: boolean;
} {
  const result: {
    requestSchema?: unknown;
    responseSchema?: unknown;
    successCode?: number;
    hasBody: boolean;
  } = { hasBody: false };
  if (!isPlainObject(schema)) return result;
  if (schema.body !== undefined) {
    result.requestSchema = schema.body;
    result.hasBody = true;
  }
  const querySchema = schema.querystring ?? schema.query;
  if (querySchema !== undefined) addQueryParamsFromSchema(querySchema, params, 'query');
  if (schema.params !== undefined) {
    for (const item of schemaToParameters(schema.params, 'path')) {
      setParam(params, { ...item, in: 'path', required: true });
    }
  }
  if (schema.headers !== undefined) addQueryParamsFromSchema(schema.headers, params, 'header');
  if (isPlainObject(schema.response)) {
    const keys = Object.keys(schema.response)
      .filter((key) => /^2\d\d$/.test(key))
      .sort();
    const chosen =
      keys[0] ?? Object.keys(schema.response).find((key) => key === '2xx') ?? undefined;
    if (chosen) {
      result.responseSchema = schema.response[chosen];
      if (/^2\d\d$/.test(chosen)) result.successCode = Number(chosen);
    }
  }
  return result;
}

function fastifyAuthFromRaw(rawOptions: string): boolean {
  const match = /\b(?:preHandler|onRequest|preValidation|preParsing)\s*:\s*([^,}]+)/.exec(
    rawOptions,
  );
  if (match?.[1] && extractAuthHint(match[1])) return true;
  return false;
}

function analyzeJsRoutes(file: RepoFile, registry: SchemaRegistry): AnalyzedEndpoint[] {
  const content = file.content;
  const endpoints: AnalyzedEndpoint[] = [];
  const prefixResolver = buildPrefixResolver(content);
  const globalAuth =
    /\.\s*use\s*\(\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)?(?:requireAuth|authMiddleware|authenticate|isAuthenticated|verifyToken|jwtMiddleware|passport\s*\.\s*authenticate)\b/.test(
      content,
    );

  const methodRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*(get|post|put|patch|delete|head|options)\s*\(/g;
  let match = methodRe.exec(content);
  while (match) {
    const receiver = match[1] ?? '';
    const method = (match[2] ?? 'get').toUpperCase();
    const open = match.index + match[0].length - 1;
    const close = findMatchingJs(content, open);
    if (close < 0) break;
    const inner = content.slice(open + 1, close);
    const args = splitJsTopLevelRanges(inner, ',');
    methodRe.lastIndex = close + 1;
    if (args.length < 2) {
      match = methodRe.exec(content);
      continue;
    }
    const rawPath = args[0] ? parseStringLike(args[0].text) : null;
    if (rawPath === null || !rawPath.startsWith('/')) {
      match = methodRe.exec(content);
      continue;
    }
    const restArgs = args.slice(1);
    const prefix = prefixResolver.prefixOf(receiver);
    const fullPath = normalizeFullPath(prefix, rawPath);
    const params = new Map<string, NormalizedParameter>();
    let requestSchema: unknown;
    let responseSchema: unknown;
    let requestContentType: string | undefined;
    let successCode: number | undefined;
    let requiresAuth = globalAuth;
    let declared = false;
    let inferred = false;
    const notes: string[] = [];

    const firstRestText = restArgs[0]?.text ?? '';
    const firstRestObj = firstRestText.trim().startsWith('{')
      ? parseJsObjectLiteral(firstRestText)
      : undefined;
    const isFastifyOptions = Boolean(
      firstRestObj &&
        (firstRestObj.schema !== undefined ||
          firstRestObj.preHandler !== undefined ||
          firstRestObj.onRequest !== undefined ||
          firstRestObj.preValidation !== undefined ||
          firstRestObj.handler !== undefined ||
          firstRestObj.config !== undefined),
    );
    if (isFastifyOptions && firstRestObj) {
      const schemaResult = parseFastifySchema(firstRestObj.schema, params);
      if (schemaResult.requestSchema !== undefined) {
        requestSchema = schemaResult.requestSchema;
        requestContentType = 'application/json';
        declared = true;
      }
      if (schemaResult.responseSchema !== undefined) {
        responseSchema = schemaResult.responseSchema;
        declared = true;
      }
      if (schemaResult.successCode !== undefined) successCode = schemaResult.successCode;
      if (fastifyAuthFromRaw(firstRestText)) requiresAuth = true;
    }

    // Hono zValidator middleware.
    for (const validator of extractZodValidators(inner)) {
      const resolved = resolveZodOrType(validator.schemaExpr, registry);
      if (resolved.schema === undefined) continue;
      if (validator.kind === 'json') {
        requestSchema = resolved.schema;
        requestContentType = 'application/json';
        declared = true;
      } else if (validator.kind === 'form') {
        requestSchema = resolved.schema;
        requestContentType = 'application/x-www-form-urlencoded';
        declared = true;
      } else if (validator.kind === 'query') {
        if (addQueryParamsFromSchema(resolved.schema, params, 'query')) declared = true;
      } else if (validator.kind === 'param') {
        for (const item of schemaToParameters(resolved.schema, 'path')) {
          setParam(params, { ...item, in: 'path', required: true });
        }
        declared = true;
      } else if (validator.kind === 'header') {
        if (addQueryParamsFromSchema(resolved.schema, params, 'header')) declared = true;
      }
    }

    // Zod parse on request body.
    if (requestSchema === undefined) {
      const zodParseRe =
        /([A-Za-z_$][\w$]*)\s*\.\s*(?:parse|safeParse|parseAsync|spa)\s*\(\s*(?:await\s+)?(?:req|request|c\s*\.\s*req)\s*\.\s*body/g;
      let parseMatch = zodParseRe.exec(inner);
      while (parseMatch) {
        const schemaName = parseMatch[1] ?? '';
        const resolved = resolveZodOrType(schemaName, registry);
        if (resolved.schema !== undefined) {
          requestSchema = resolved.schema;
          requestContentType = 'application/json';
          if (resolved.declared) declared = true;
          else inferred = true;
          break;
        }
        parseMatch = zodParseRe.exec(inner);
      }
    }

    if (!isFastifyOptions) {
      const bodyFields = extractBodyFieldAccesses(inner);
      if (bodyFields.length > 0) {
        requestSchema = applyBodyFields(bodyFields, requestSchema);
        requestContentType = requestContentType ?? 'application/json';
        inferred = true;
        if (notes.length === 0 && Array.isArray(bodyFields)) {
          notes.push('请求体字段由 req.body 访问/解构推断');
        }
      }
      if (requestSchema === undefined && /(?:req|request|ctx)\s*\.\s*body\b/.test(inner)) {
        requestSchema = { type: 'object' };
        requestContentType = requestContentType ?? 'application/json';
        inferred = true;
      }
      if (extractQueryAndHeaderParams(inner, params)) inferred = true;

      // Auth middleware arguments (excluding final handler).
      for (let i = 0; i < restArgs.length - 1; i += 1) {
        const argText = restArgs[i]?.text ?? '';
        if (/^[A-Za-z_$][\w$.\s]*$/.test(argText) && extractAuthHint(argText)) {
          requiresAuth = true;
        }
        if (/passport\s*\.\s*authenticate|bearerAuth|basicAuth|jwt\s*\(/.test(argText)) {
          requiresAuth = true;
        }
      }
    } else {
      // Fastify options route may still access body fields inside handler.
      const bodyFields = extractBodyFieldAccesses(inner);
      if (bodyFields.length > 0 && requestSchema === undefined) {
        requestSchema = applyBodyFields(bodyFields, undefined);
        requestContentType = requestContentType ?? 'application/json';
        inferred = true;
      }
      if (extractQueryAndHeaderParams(inner, params)) inferred = true;
    }

    endpoints.push(
      buildEndpoint({
        method,
        fullPath,
        prefixParams: params,
        requestSchema,
        responseSchema,
        requestContentType,
        successCode,
        requiresAuth,
        declared,
        inferred,
        notes,
        file: file.path,
      }),
    );
    match = methodRe.exec(content);
  }

  // Fastify route objects: fastify.route({ method, url, schema, ... })
  const routeObjectRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*route\s*\(\s*\{/g;
  let routeMatch = routeObjectRe.exec(content);
  while (routeMatch) {
    const receiver = routeMatch[1] ?? '';
    const open = content.indexOf('(', routeMatch.index);
    const close = open >= 0 ? findMatchingJs(content, open) : -1;
    if (close < 0) break;
    const rawArgs = content.slice(open + 1, close);
    const argsRanges = splitJsTopLevelRanges(rawArgs, ',');
    const objText = argsRanges[0]?.text ?? '';
    const options = parseJsObjectLiteral(objText);
    if (options) {
      const methodsRaw = options.method;
      const methods: string[] = Array.isArray(methodsRaw)
        ? methodsRaw
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.toUpperCase())
        : typeof methodsRaw === 'string'
          ? [methodsRaw.toUpperCase()]
          : [];
      const rawPath =
        typeof options.url === 'string'
          ? options.url
          : typeof options.path === 'string'
            ? options.path
            : null;
      if (methods.length > 0 && rawPath) {
        const prefix = prefixResolver.prefixOf(receiver);
        const fullPath = normalizeFullPath(prefix, rawPath);
        const params = new Map<string, NormalizedParameter>();
        const schemaResult = parseFastifySchema(options.schema, params);
        endpoints.push(
          buildEndpoint({
            method: methods[0] ?? 'GET',
            fullPath,
            prefixParams: params,
            requestSchema: schemaResult.requestSchema,
            responseSchema: schemaResult.responseSchema,
            requestContentType: schemaResult.hasBody ? 'application/json' : undefined,
            successCode: schemaResult.successCode,
            requiresAuth: fastifyAuthFromRaw(objText) || globalAuth,
            declared: Boolean(
              schemaResult.requestSchema ||
                schemaResult.responseSchema ||
                schemaResult.hasBody ||
                params.size > 0,
            ),
            inferred: false,
            file: file.path,
          }),
        );
        // Additional methods on the same route object.
        for (const extraMethod of methods.slice(1)) {
          endpoints.push(
            buildEndpoint({
              method: extraMethod,
              fullPath,
              prefixParams: params,
              requestSchema: schemaResult.requestSchema,
              responseSchema: schemaResult.responseSchema,
              requestContentType: schemaResult.hasBody ? 'application/json' : undefined,
              successCode: schemaResult.successCode,
              requiresAuth: fastifyAuthFromRaw(objText) || globalAuth,
              declared: Boolean(
                schemaResult.requestSchema ||
                  schemaResult.responseSchema ||
                  schemaResult.hasBody ||
                  params.size > 0,
              ),
              inferred: false,
              file: file.path,
            }),
          );
        }
      }
    }
    routeObjectRe.lastIndex = close + 1;
    routeMatch = routeObjectRe.exec(content);
  }

  return endpoints;
}

function analyzeJsFile(file: RepoFile, registry: SchemaRegistry): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  if (/@Controller\s*\(/.test(file.content)) {
    endpoints.push(...analyzeNestFile(file, registry));
  }
  endpoints.push(...analyzeJsRoutes(file, registry));
  return endpoints;
}

function isJsAnalyzerFile(file: RepoFile): boolean {
  const lower = file.path.toLowerCase();
  return /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(lower) && !lower.endsWith('.d.ts');
}

export const jsAnalyzer: LanguageAnalyzer = {
  name: 'js',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const targets = files.filter(isJsAnalyzerFile);
    if (targets.length === 0) return [];
    const registry = collectTsRegistry(targets);
    collectClassDefs(targets, registry);
    collectZodExprs(targets, registry);
    const endpoints: AnalyzedEndpoint[] = [];
    for (const file of targets) {
      endpoints.push(...analyzeJsFile(file, registry));
    }
    return endpoints;
  },
};
