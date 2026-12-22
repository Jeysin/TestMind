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

interface RustFieldDef {
  name: string;
  jsonName: string;
  type: string;
  optional: boolean;
  skip: boolean;
  flatten: boolean;
}

interface RustStructDef {
  name: string;
  kind: 'struct' | 'enum';
  fields: RustFieldDef[];
  enumValues?: string[];
  renameAll?: string;
  file: string;
}

interface RustParamInfo {
  name: string;
  type: string;
}

interface UtoipaInfo {
  operationId?: string;
  summary?: string;
  tags?: string[];
  requestBodyType?: string;
  responseBodyType?: string;
  successCode?: number;
  security?: boolean;
}

interface RouteAttrDef {
  method: string;
  path: string;
  dataParam?: string;
  auth: boolean;
}

interface RustFnInfo {
  name: string;
  file: string;
  params: RustParamInfo[];
  returnType: string;
  body: string;
  auth: boolean;
  utoipa?: UtoipaInfo;
  routeAttrs: RouteAttrDef[];
}

interface TextRange {
  text: string;
  start: number;
  end: number;
}

interface SchemaResult {
  schema: unknown;
  foundNamed: boolean;
  known: boolean;
}

const EMPTY_SCHEMA: Record<string, unknown> = {};
const MAX_SCHEMA_DEPTH = 6;

function isIdentChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_]/.test(ch));
}

function skipLineComment(content: string, index: number): number {
  const end = content.indexOf('\n', index);
  return end < 0 ? content.length : end + 1;
}

function skipBlockComment(content: string, index: number): number {
  let depth = 0;
  let cursor = index;
  while (cursor < content.length) {
    if (content.startsWith('/*', cursor)) {
      depth += 1;
      cursor += 2;
      continue;
    }
    if (content.startsWith('*/', cursor)) {
      depth -= 1;
      cursor += 2;
      if (depth === 0) return cursor;
      continue;
    }
    cursor += 1;
  }
  return content.length;
}

function skipQuoted(content: string, index: number, quote: string): number {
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

function trySkipRawString(content: string, index: number): number | null {
  if (content[index] !== 'r') return null;
  if (index > 0 && isIdentChar(content[index - 1])) return null;
  let cursor = index + 1;
  let hashes = 0;
  while (content[cursor] === '#') {
    hashes += 1;
    cursor += 1;
  }
  if (content[cursor] !== '"') return null;
  cursor += 1;
  const terminator = `"${'#'.repeat(hashes)}`;
  const end = content.indexOf(terminator, cursor);
  return end < 0 ? content.length : end + terminator.length;
}

function trySkipCharLiteral(content: string, index: number): number | null {
  if (content[index] !== "'") return null;
  if (content[index + 1] === '\\') {
    const rest = content.slice(index);
    const match = /^'(?:\\u\{[0-9A-Fa-f]+\}|\\x[0-9A-Fa-f]{2}|\\.)'/.exec(rest);
    if (match) return index + match[0].length;
    return null;
  }
  if (content[index + 2] === "'") return index + 3;
  return null;
}

function findMatching(content: string, openIndex: number): number {
  const open = content[openIndex];
  let close = '';
  if (open === '(') close = ')';
  else if (open === '{') close = '}';
  else if (open === '[') close = ']';
  else if (open === '<') close = '>';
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
    if (ch === '"') {
      cursor = skipQuoted(content, cursor, '"');
      continue;
    }
    if (ch === 'r') {
      const rawEnd = trySkipRawString(content, cursor);
      if (rawEnd !== null) {
        cursor = rawEnd;
        continue;
      }
    }
    if (ch === "'") {
      const charEnd = trySkipCharLiteral(content, cursor);
      if (charEnd !== null) {
        cursor = charEnd;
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

function findMatchingBackward(content: string, closeIndex: number): number {
  let depth = 0;
  let cursor = closeIndex;
  while (cursor >= 0) {
    if (content[cursor] === ']') depth += 1;
    else if (content[cursor] === '[') {
      depth -= 1;
      if (depth === 0) return cursor;
    }
    cursor -= 1;
  }
  return -1;
}

function splitTopLevelRanges(text: string, separator: string, angles: boolean): TextRange[] {
  const ranges: TextRange[] = [];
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
    ranges.push({ text: text.slice(s, e), start: s, end: e });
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
    if (ch === '"') {
      cursor = skipQuoted(text, cursor, '"');
      continue;
    }
    if (ch === 'r') {
      const rawEnd = trySkipRawString(text, cursor);
      if (rawEnd !== null) {
        cursor = rawEnd;
        continue;
      }
    }
    if (ch === "'") {
      const charEnd = trySkipCharLiteral(text, cursor);
      if (charEnd !== null) {
        cursor = charEnd;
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
      if (text[cursor - 1] === '-') {
        // `->` is not an angle bracket
      } else if (angle > 0) angle -= 1;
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

function splitTopLevel(text: string, separator: string, angles = true): string[] {
  return splitTopLevelRanges(text, separator, angles).map((range) => range.text);
}

function parseQuotedString(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed[0] !== '"') return null;
  let value = '';
  let cursor = 1;
  while (cursor < trimmed.length) {
    const ch = trimmed[cursor];
    if (ch === '\\') {
      const next = trimmed[cursor + 1];
      if (next === 'n') value += '\n';
      else if (next === 't') value += '\t';
      else if (next === 'r') value += '\r';
      else if (next === '"' || next === '\\' || next === "'") value += next;
      else if (next) value += next;
      cursor += 2;
      continue;
    }
    if (ch === '"') return value;
    value += ch ?? '';
    cursor += 1;
  }
  return null;
}

function collectPrecedingAttrs(content: string, index: number): string {
  const parts: string[] = [];
  let cursor = index;
  for (let guard = 0; guard < 200; guard += 1) {
    let ws = cursor;
    while (ws > 0 && /\s/.test(content[ws - 1] ?? '')) ws -= 1;
    if (ws === 0) break;

    // Skip trailing line comment (e.g. `/// doc` between attr and item).
    const lastNewline = content.lastIndexOf('\n', ws - 1);
    const lineText = content.slice(lastNewline + 1, ws);
    if (lineText.trimStart().startsWith('//')) {
      cursor = Math.max(lastNewline, 0);
      continue;
    }
    if (lineText.trim() === '' && lastNewline >= 0) {
      // blank line; continue upwards
      cursor = lastNewline;
      continue;
    }

    const prev = content[ws - 1];
    if (prev === ']') {
      const open = findMatchingBackward(content, ws - 1);
      if (open > 0 && content[open - 1] === '#') {
        parts.unshift(content.slice(open - 1, ws));
        cursor = open - 1;
        continue;
      }
      break;
    }
    if (prev === '/') {
      const blockEnd = content.lastIndexOf('*/', ws);
      if (blockEnd >= 0 && blockEnd + 2 === ws) {
        const blockStart = content.lastIndexOf('/*', blockEnd);
        if (blockStart >= 0) {
          cursor = blockStart;
          continue;
        }
      }
      break;
    }
    break;
  }
  return parts.join('\n');
}

function extractAttrList(attrs: string): string[] {
  const result: string[] = [];
  let cursor = 0;
  while (cursor < attrs.length) {
    const start = attrs.indexOf('#[', cursor);
    if (start < 0) break;
    const open = start + 1;
    const close = findMatching(attrs, open);
    if (close < 0) break;
    result.push(attrs.slice(open + 1, close));
    cursor = close + 1;
  }
  return result;
}

function applyRenameAll(name: string, style: string | undefined): string {
  if (!style) return name;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .split(/[_\-\s]+/)
    .filter(Boolean);
  if (words.length === 0) return name;
  const lower = words.map((word) => word.toLowerCase());
  const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  switch (style) {
    case 'camelCase':
      return lower.map((word, idx) => (idx === 0 ? word : capitalize(word))).join('');
    case 'PascalCase':
      return lower.map(capitalize).join('');
    case 'snake_case':
      return lower.join('_');
    case 'kebab-case':
      return lower.join('-');
    case 'SCREAMING_SNAKE_CASE':
      return lower.join('_').toUpperCase();
    case 'SCREAMING-KEBAB-CASE':
      return lower.join('-').toUpperCase();
    case 'lowercase':
      return lower.join('');
    case 'UPPERCASE':
      return lower.join('').toUpperCase();
    default:
      return name;
  }
}

function parseGenericType(typeText: string): { base: string; args: string[] } | null {
  const match = /^(?:[A-Za-z_]\w*\s*::\s*)*([A-Za-z_]\w*)\s*</.exec(typeText);
  if (!match) return null;
  const open = match[0].length - 1;
  const close = findMatching(typeText, open);
  if (close < 0) return null;
  const inner = typeText.slice(open + 1, close);
  return { base: match[1] ?? '', args: splitTopLevel(inner, ',').map((arg) => arg.trim()) };
}

function cleanTypeName(typeText: string): string {
  const trimmed = typeText.trim().replace(/^&(?:'[A-Za-z_]\w*\s*)?(?:mut\s+)?/, '');
  const cleaned = trimmed.replace(/\s+/g, ' ').trim();
  const head = parseGenericType(cleaned);
  if (head) return head.base;
  const last = cleaned.split('::').pop() ?? cleaned;
  return last.replace(/[<>{}[\]()]/g, '').trim();
}

function isIntegerType(name: string): boolean {
  return /^(?:i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize)$/.test(name);
}

const PRIMITIVE_TYPES = new Set([
  'String',
  'str',
  'char',
  'OsString',
  'bool',
  'i8',
  'i16',
  'i32',
  'i64',
  'i128',
  'isize',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'usize',
  'f32',
  'f64',
  'Uuid',
  'NaiveDate',
  'NaiveDateTime',
  'DateTime',
  'SystemTime',
  'Decimal',
  'Value',
  'JsonValue',
]);

function primitiveSchema(name: string): unknown {
  if (name === 'bool') return { type: 'boolean' };
  if (isIntegerType(name)) {
    if (/^(?:i64|u64|i128|u128|isize|usize)$/.test(name)) {
      return { type: 'integer', format: 'int64' };
    }
    return { type: 'integer', format: 'int32' };
  }
  if (name === 'f32' || name === 'f64') return { type: 'number' };
  if (name === 'Uuid') return { type: 'string', format: 'uuid' };
  if (name === 'DateTime' || name === 'NaiveDateTime' || name === 'SystemTime') {
    return { type: 'string', format: 'date-time' };
  }
  if (name === 'NaiveDate') return { type: 'string', format: 'date' };
  if (name === 'Decimal') return { type: 'number' };
  if (name === 'Value' || name === 'JsonValue') return EMPTY_SCHEMA;
  if (name === 'String' || name === 'str' || name === 'char' || name === 'OsString') {
    return { type: 'string' };
  }
  return EMPTY_SCHEMA;
}

function unwrapTypeName(typeText: string): string {
  let cleaned = typeText.trim();
  cleaned = cleaned.replace(/^&(?:'[A-Za-z_]\w*\s*)?(?:mut\s+)?/, '');
  cleaned = cleaned.replace(/^(?:mut\s+)/, '').trim();
  return cleaned;
}

function buildStructSchema(
  def: RustStructDef,
  structs: Map<string, RustStructDef>,
  depth: number,
  visited: Set<string>,
): unknown {
  if (depth > MAX_SCHEMA_DEPTH) return { type: 'object' };
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of def.fields) {
    if (field.skip) continue;
    const resolved = rustTypeToSchema(field.type, structs, depth + 1, visited);
    if (field.flatten) {
      if (isPlainObject(resolved.schema)) {
        const flatProps = resolved.schema.properties;
        if (isPlainObject(flatProps)) {
          for (const [key, value] of Object.entries(flatProps)) properties[key] = value;
          const flatRequired = resolved.schema.required;
          if (Array.isArray(flatRequired)) {
            for (const item of flatRequired) {
              if (typeof item === 'string' && !required.includes(item)) required.push(item);
            }
          }
          continue;
        }
      }
    }
    properties[field.jsonName] = resolved.schema;
    if (!field.optional && !required.includes(field.jsonName)) required.push(field.jsonName);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function rustTypeToSchema(
  typeText: string,
  structs: Map<string, RustStructDef>,
  depth: number,
  visited: Set<string>,
): SchemaResult {
  if (depth > MAX_SCHEMA_DEPTH) {
    return { schema: EMPTY_SCHEMA, foundNamed: false, known: false };
  }
  let cleaned = unwrapTypeName(typeText);
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return { schema: EMPTY_SCHEMA, foundNamed: false, known: false };

  // Strip surrounding parentheses when they wrap the whole type (tuple handled below).
  while (cleaned.startsWith('(') && findMatching(cleaned, 0) === cleaned.length - 1) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  // Slice types: [T] / [T; N]
  const arrayMatch = /^\[([\s\S]+?)(?:;\s*\d+)?\]$/.exec(cleaned);
  if (arrayMatch) {
    const inner = rustTypeToSchema(arrayMatch[1] ?? '', structs, depth + 1, visited);
    return {
      schema: { type: 'array', items: inner.schema },
      foundNamed: inner.foundNamed,
      known: inner.known,
    };
  }

  const generic = parseGenericType(cleaned);
  if (generic) {
    const base = generic.base;
    const args = generic.args;
    const valueArgs = args.filter((arg) => !arg.trim().startsWith("'"));
    switch (base) {
      case 'Option': {
        const inner = rustTypeToSchema(valueArgs[0] ?? '', structs, depth + 1, visited);
        return inner;
      }
      case 'Vec':
      case 'VecDeque':
      case 'LinkedList':
      case 'HashSet':
      case 'BTreeSet': {
        const inner = rustTypeToSchema(valueArgs[0] ?? '', structs, depth + 1, visited);
        return {
          schema: { type: 'array', items: inner.schema },
          foundNamed: inner.foundNamed,
          known: inner.known,
        };
      }
      case 'HashMap':
      case 'BTreeMap':
      case 'IndexMap': {
        const valueType = valueArgs.length > 1 ? valueArgs[1] : valueArgs[0];
        const inner = rustTypeToSchema(valueType ?? '', structs, depth + 1, visited);
        return {
          schema: { type: 'object', additionalProperties: inner.schema },
          foundNamed: inner.foundNamed,
          known: inner.known,
        };
      }
      case 'Box':
      case 'Arc':
      case 'Rc':
      case 'RefCell':
      case 'Mutex': {
        const inner = rustTypeToSchema(valueArgs[0] ?? '', structs, depth + 1, visited);
        return inner;
      }
      case 'Cow': {
        const inner = rustTypeToSchema(
          valueArgs[valueArgs.length - 1] ?? '',
          structs,
          depth + 1,
          visited,
        );
        return inner;
      }
      case 'Result': {
        const inner = rustTypeToSchema(valueArgs[0] ?? '', structs, depth + 1, visited);
        return inner;
      }
      case 'Json': {
        const inner = rustTypeToSchema(valueArgs[0] ?? '', structs, depth + 1, visited);
        return inner;
      }
      case 'DateTime':
      case 'NaiveDateTime':
      case 'SystemTime':
        return { schema: { type: 'string', format: 'date-time' }, foundNamed: false, known: true };
      case 'Decimal':
        return { schema: { type: 'number' }, foundNamed: false, known: true };
      default:
        break;
    }
  }

  const baseName = cleanTypeName(cleaned);
  if (isIntegerType(baseName)) {
    return { schema: primitiveSchema(baseName), foundNamed: false, known: true };
  }
  if (PRIMITIVE_TYPES.has(baseName)) {
    return { schema: primitiveSchema(baseName), foundNamed: false, known: true };
  }

  const def = structs.get(baseName);
  if (def) {
    if (def.kind === 'enum') {
      if (def.enumValues && def.enumValues.length > 0) {
        return {
          schema: { type: 'string', enum: def.enumValues },
          foundNamed: true,
          known: true,
        };
      }
      return { schema: EMPTY_SCHEMA, foundNamed: true, known: true };
    }
    if (visited.has(baseName) || depth >= MAX_SCHEMA_DEPTH) {
      return { schema: { type: 'object' }, foundNamed: true, known: true };
    }
    const nextVisited = new Set(visited);
    nextVisited.add(baseName);
    return {
      schema: buildStructSchema(def, structs, depth + 1, nextVisited),
      foundNamed: true,
      known: true,
    };
  }

  return { schema: EMPTY_SCHEMA, foundNamed: false, known: false };
}

function parseStructFields(body: string, renameAll: string | undefined): RustFieldDef[] {
  const fields: RustFieldDef[] = [];
  for (const segment of splitTopLevel(body, ',')) {
    let working = segment.trim();
    if (!working) continue;
    const attrs: string[] = [];
    let doc: string | undefined;
    for (let guard = 0; guard < 50; guard += 1) {
      working = working.trim();
      if (!working) break;
      if (working.startsWith('///') || working.startsWith('//!')) {
        const newline = working.indexOf('\n');
        const line = newline < 0 ? working : working.slice(0, newline);
        const text = line.replace(/^\/\/[/!]\s?/, '').trim();
        doc = doc ? `${doc} ${text}` : text;
        working = newline < 0 ? '' : working.slice(newline + 1);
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
      if (working.startsWith('#[')) {
        const close = findMatching(working, 1);
        if (close < 0) break;
        attrs.push(working.slice(2, close));
        working = working.slice(close + 1);
        continue;
      }
      break;
    }
    if (!working) continue;
    const match = /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:mut\s+)?([A-Za-z_]\w*)\s*:\s*([\s\S]+)$/.exec(
      working,
    );
    if (!match) continue;
    const name = match[1] ?? '';
    if (!name) continue;
    const type = (match[2] ?? '').trim().replace(/,$/, '').trim();
    const attrText = attrs.join(' ');
    const renameMatch = /\brename\s*=\s*"([^"]+)"/.exec(attrText);
    const hasDefault = /(?:^|[\s,(])default(?=[\s,)]|$)/.test(attrText);
    const hasSkip = /(?:^|[\s,(])skip(?=[\s,)]|$)/.test(attrText);
    const hasSkipIf = /\bskip_serializing_if\s*=/.test(attrText);
    const flatten = /(?:^|[\s,(])flatten(?=[\s,)]|$)/.test(attrText);
    const isOption = /^(?:std\s*::\s*option\s*::\s*)?Option\s*</.test(unwrapTypeName(type));
    const optional = isOption || hasDefault || hasSkipIf;
    const jsonName = renameMatch ? (renameMatch[1] ?? name) : applyRenameAll(name, renameAll);
    fields.push({
      name,
      jsonName,
      type,
      optional,
      skip: hasSkip,
      flatten,
    });
    if (doc) {
      // Descriptions are intentionally not propagated into runtime schema to keep fields minimal.
    }
  }
  return fields;
}

function parseEnumVariants(body: string, renameAll: string | undefined): { values?: string[] } {
  const values: string[] = [];
  let unitOnly = true;
  for (const segment of splitTopLevel(body, ',')) {
    let working = segment.trim();
    if (!working) continue;
    const attrs: string[] = [];
    for (let guard = 0; guard < 50; guard += 1) {
      working = working.trim();
      if (!working) break;
      if (working.startsWith('///') || working.startsWith('//')) {
        const newline = working.indexOf('\n');
        working = newline < 0 ? '' : working.slice(newline + 1);
        continue;
      }
      if (working.startsWith('/*')) {
        const end = working.indexOf('*/');
        working = end < 0 ? '' : working.slice(end + 2);
        continue;
      }
      if (working.startsWith('#[')) {
        const close = findMatching(working, 1);
        if (close < 0) break;
        attrs.push(working.slice(2, close));
        working = working.slice(close + 1);
        continue;
      }
      break;
    }
    if (!working) continue;
    const match = /^([A-Za-z_]\w*)\s*([\s\S]*)$/.exec(working);
    if (!match) continue;
    const variant = match[1] ?? '';
    const rest = (match[2] ?? '').trim();
    if (rest.startsWith('(') || rest.startsWith('{') || rest.startsWith('=')) {
      unitOnly = false;
    }
    const attrText = attrs.join(' ');
    const renameMatch = /\brename\s*=\s*"([^"]+)"/.exec(attrText);
    const value = renameMatch ? (renameMatch[1] ?? variant) : applyRenameAll(variant, renameAll);
    values.push(value);
  }
  return unitOnly && values.length > 0 ? { values } : {};
}

function collectRustTypes(files: RepoFile[]): Map<string, RustStructDef> {
  const types = new Map<string, RustStructDef>();
  const typeRe = /\b(?:pub(?:\s*\([^)]*\))?\s+)?(struct|enum)\s+([A-Za-z_]\w*)/g;
  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.rs')) continue;
    const content = file.content;
    typeRe.lastIndex = 0;
    let match = typeRe.exec(content);
    while (match) {
      const kind = match[1] === 'enum' ? 'enum' : 'struct';
      const name = match[2] ?? '';
      let cursor = match.index + match[0].length;
      let ok = true;
      // Skip generic parameters.
      let probe = cursor;
      while (probe < content.length && /\s/.test(content[probe] ?? '')) probe += 1;
      if (content[probe] === '<') {
        const close = findMatching(content, probe);
        if (close < 0) {
          match = typeRe.exec(content);
          continue;
        }
        probe = close + 1;
      }
      while (probe < content.length && /\s/.test(content[probe] ?? '')) probe += 1;
      if (content[probe] === '(' || content[probe] === ';') {
        ok = false;
      } else if (content.startsWith('where', probe)) {
        const semicolon = content.indexOf(';', probe);
        const brace = content.indexOf('{', probe);
        if (brace < 0 || (semicolon >= 0 && semicolon < brace)) {
          ok = false;
        } else {
          probe = brace;
        }
      } else if (content[probe] !== '{') {
        // Search a nearby opening brace; skip macros / tuple definitions.
        const brace = content.indexOf('{', probe);
        const semicolon = content.indexOf(';', probe);
        if (brace < 0 || (semicolon >= 0 && semicolon < brace) || brace - probe > 400) {
          ok = false;
        } else {
          probe = brace;
        }
      }
      if (ok && content[probe] === '{') {
        const close = findMatching(content, probe);
        if (close > probe) {
          const body = content.slice(probe + 1, close);
          const attrs = collectPrecedingAttrs(content, match.index);
          const renameMatch = /\brename_all\s*=\s*"([^"]+)"/.exec(attrs);
          const renameAll = renameMatch?.[1];
          if (kind === 'struct') {
            const fields = parseStructFields(body, renameAll);
            if (!types.has(name)) {
              types.set(name, { name, kind: 'struct', fields, renameAll, file: file.path });
            }
          } else {
            const variants = parseEnumVariants(body, renameAll);
            if (!types.has(name)) {
              types.set(name, {
                name,
                kind: 'enum',
                fields: [],
                enumValues: variants.values,
                renameAll,
                file: file.path,
              });
            }
          }
          cursor = close + 1;
        }
      }
      typeRe.lastIndex = cursor > match.index ? cursor : match.index + match[0].length;
      match = typeRe.exec(content);
    }
  }
  return types;
}

function parseUtoipaAttr(inner: string): UtoipaInfo | null {
  const head = /^utoipa\s*::\s*path\b/.exec(inner.trim());
  if (!head) return null;
  const startAfter = inner.trim().slice(head[0].length);
  const openRel = startAfter.indexOf('(');
  const bodyText = openRel >= 0 ? startAfter.slice(openRel) : inner;
  const open = bodyText.indexOf('(');
  const close = open >= 0 ? findMatching(bodyText, open) : -1;
  const body = close > open ? bodyText.slice(open + 1, close) : bodyText;
  const info: UtoipaInfo = {
    security: /\bsecurity\s*\(/.test(body),
  };
  const operationId = /\boperation_id\s*=\s*"([^"]+)"/.exec(body);
  if (operationId?.[1]) info.operationId = operationId[1];
  const summary = /\bsummary\s*=\s*"([^"]+)"/.exec(body);
  if (summary?.[1]) info.summary = summary[1];
  const tags: string[] = [];
  const tagRe = /\btag\s*=\s*"([^"]+)"/g;
  let tagMatch = tagRe.exec(body);
  while (tagMatch) {
    if (tagMatch[1]) tags.push(tagMatch[1]);
    tagMatch = tagRe.exec(body);
  }
  const tagsList = /\btags\s*=\s*\(([^)]*)\)/.exec(body);
  if (tagsList?.[1]) {
    for (const item of tagsList[1].matchAll(/"([^"]+)"/g)) {
      if (item[1] && !tags.includes(item[1])) tags.push(item[1]);
    }
  }
  if (tags.length > 0) info.tags = tags;
  const requestBody = /\brequest_body\s*=\s*([A-Za-z_][\w:]*(?:\s*<[^>]*>)?)/.exec(body);
  if (requestBody?.[1]) {
    info.requestBodyType = requestBody[1].replace(/\s+/g, '');
  }
  const responsesIndex = body.search(/\bresponses\s*\(/);
  if (responsesIndex >= 0) {
    const openParen = body.indexOf('(', responsesIndex);
    const closeParen = findMatching(body, openParen);
    const responsesText = closeParen > openParen ? body.slice(openParen + 1, closeParen) : '';
    let chosenStatus: number | undefined;
    let chosenBody: string | undefined;
    const statusMatches = [...responsesText.matchAll(/status\s*=\s*(\d{3})/g)];
    for (const statusMatch of statusMatches) {
      const status = Number(statusMatch[1]);
      if (status >= 200 && status < 300) {
        chosenStatus = status;
        break;
      }
    }
    if (chosenStatus === undefined && statusMatches[0]?.[1]) {
      chosenStatus = Number(statusMatches[0][1]);
    }
    const bodyMatch = /\bbody\s*=\s*([A-Za-z_][\w:]*(?:\s*<[^>]*>)?)/.exec(responsesText);
    if (bodyMatch?.[1]) chosenBody = bodyMatch[1].replace(/\s+/g, '');
    if (chosenStatus !== undefined) info.successCode = chosenStatus;
    if (chosenBody) info.responseBodyType = chosenBody;
  }
  return info;
}

function parseRouteAttr(inner: string): RouteAttrDef[] | null {
  const trimmed = inner.trim();
  const methodAttr = /^(get|post|put|patch|delete|head|options)\s*\(([\s\S]*)\)$/.exec(trimmed);
  if (methodAttr) {
    const method = (methodAttr[1] ?? 'get').toUpperCase();
    const args = methodAttr[2] ?? '';
    const pathMatch = /^\s*"([^"]+)"/.exec(args);
    const path = pathMatch?.[1];
    if (path === undefined) return null;
    const dataMatch = /\bdata\s*=\s*"<([A-Za-z_]\w*)>"/.exec(args);
    return [
      {
        method,
        path,
        dataParam: dataMatch?.[1],
        auth: false,
      },
    ];
  }
  const routeAttr = /^route\s*\(([\s\S]*)\)$/.exec(trimmed);
  if (routeAttr) {
    const args = routeAttr[1] ?? '';
    const namedPath = /\b(?:uri|path)\s*=\s*"([^"]+)"/.exec(args);
    const firstPath = namedPath?.[1] ?? /"([^"]*)"/.exec(args)?.[1];
    if (firstPath === undefined) return null;
    const methods = [...args.matchAll(/\bmethod\s*=\s*"([A-Za-z]+)"/g)].map((item) =>
      (item[1] ?? 'GET').toUpperCase(),
    );
    if (methods.length === 0) {
      for (const item of args.matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
        if (item[1] && !methods.includes(item[1])) methods.push(item[1]);
      }
    }
    const dataMatch = /\bdata\s*=\s*"<([A-Za-z_]\w*)>"/.exec(args);
    const finalMethods = methods.length > 0 ? methods : ['GET'];
    return finalMethods.map((method) => ({
      method,
      path: firstPath,
      dataParam: dataMatch?.[1],
      auth: false,
    }));
  }
  return null;
}

function isAuthAttr(inner: string): boolean {
  return /^(?:[A-Za-z_]\w*\s*::\s*)*(authorize|auth|login_required|require_auth|require_login|authenticated|jwt_required|pre_authorize)\b/i.test(
    inner.trim(),
  );
}

function parseFnAttrs(attrsText: string): {
  auth: boolean;
  utoipa?: UtoipaInfo;
  routes: RouteAttrDef[];
} {
  const attrs = extractAttrList(attrsText);
  let auth = false;
  let utoipa: UtoipaInfo | undefined;
  const routes: RouteAttrDef[] = [];
  for (const raw of attrs) {
    const inner = raw.trim();
    if (isAuthAttr(inner)) {
      auth = true;
      continue;
    }
    const utoipaInfo = parseUtoipaAttr(inner);
    if (utoipaInfo) {
      utoipa = utoipaInfo;
      if (utoipaInfo.security) auth = true;
      continue;
    }
    const parsed = parseRouteAttr(inner);
    if (parsed) {
      for (const route of parsed) routes.push({ ...route, auth });
    }
  }
  return { auth, utoipa, routes };
}

function parseFnParams(paramsText: string): RustParamInfo[] {
  const params: RustParamInfo[] = [];
  for (const segment of splitTopLevel(paramsText, ',')) {
    let working = segment.trim();
    if (!working) continue;
    // Strip parameter attributes and doc comments.
    for (let guard = 0; guard < 20; guard += 1) {
      working = working.trim();
      if (working.startsWith('#[')) {
        const close = findMatching(working, 1);
        if (close < 0) break;
        working = working.slice(close + 1);
        continue;
      }
      if (working.startsWith('//')) {
        const newline = working.indexOf('\n');
        working = newline < 0 ? '' : working.slice(newline + 1);
        continue;
      }
      break;
    }
    if (!working) continue;
    if (/^(?:&(?:'[A-Za-z_]\w*\s*)?(?:mut\s+)?)?self\b/.test(working)) continue;
    // Split at the top-level colon so destructuring patterns like
    // `Json(payload): Json<CreateUser>` are supported.
    let colonIndex = -1;
    let paren = 0;
    let bracket = 0;
    let angle = 0;
    for (let i = 0; i < working.length; i += 1) {
      const ch = working[i];
      if (ch === '(') paren += 1;
      else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
      else if (ch === '[') bracket += 1;
      else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
      else if (ch === '<') angle += 1;
      else if (ch === '>' && angle > 0) angle -= 1;
      else if (ch === ':' && paren === 0 && bracket === 0 && angle === 0) {
        if (working[i + 1] === ':') {
          i += 1;
          continue;
        }
        colonIndex = i;
        break;
      }
    }
    if (colonIndex <= 0) continue;
    const pattern = working.slice(0, colonIndex).trim();
    const type = working.slice(colonIndex + 1).trim();
    if (!type) continue;
    let name = '_';
    const simple = /^(?:mut\s+)?(?:ref\s+)?([A-Za-z_]\w*)$/.exec(pattern);
    if (simple?.[1]) {
      name = simple[1];
    } else {
      const innerName = /\b([A-Za-z_]\w*)\s*$/.exec(pattern);
      if (innerName?.[1]) name = innerName[1];
    }
    params.push({ name, type });
  }
  return params;
}

function parseFnBodyAndReturn(
  content: string,
  afterParams: number,
): { returnType: string; body?: string } {
  let cursor = afterParams;
  while (cursor < content.length && /\s/.test(content[cursor] ?? '')) cursor += 1;
  let returnType = '';
  if (content.startsWith('->', cursor)) {
    const start = cursor + 2;
    cursor = start;
    let angle = 0;
    let paren = 0;
    let bracket = 0;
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
      if (ch === '"') {
        cursor = skipQuoted(content, cursor, '"');
        continue;
      }
      if (ch === "'") {
        const charEnd = trySkipCharLiteral(content, cursor);
        if (charEnd !== null) {
          cursor = charEnd;
          continue;
        }
      }
      if (ch === '<') angle += 1;
      else if (ch === '>' && angle > 0) angle -= 1;
      else if (ch === '(') paren += 1;
      else if (ch === ')' && paren > 0) paren -= 1;
      else if (ch === '[') bracket += 1;
      else if (ch === ']' && bracket > 0) bracket -= 1;
      if (angle === 0 && paren === 0 && bracket === 0) {
        if (ch === '{' || ch === ';') break;
        if (
          ch === 'w' &&
          /^where\b/.test(content.slice(cursor, cursor + 6)) &&
          (cursor === start || /\s/.test(content[cursor - 1] ?? ''))
        ) {
          break;
        }
      }
      cursor += 1;
    }
    returnType = content.slice(start, cursor).trim();
  }
  // Locate the body opening brace or a semicolon (trait declaration).
  let bodyOpen = -1;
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
    if (ch === '"') {
      cursor = skipQuoted(content, cursor, '"');
      continue;
    }
    if (ch === '{') {
      bodyOpen = cursor;
      break;
    }
    if (ch === ';') break;
    cursor += 1;
  }
  if (bodyOpen < 0) return { returnType };
  const close = findMatching(content, bodyOpen);
  if (close < 0) return { returnType };
  return { returnType, body: content.slice(bodyOpen + 1, close) };
}

function parseRustFunctions(file: RepoFile): RustFnInfo[] {
  const content = file.content;
  const result: RustFnInfo[] = [];
  const fnRe =
    /\b(?:(?:pub(?:\s*\([^)]*\))?|async|unsafe|const|extern(?:\s*"[^"]*")?|default)\s+)*fn\s+([A-Za-z_]\w*)/g;
  let match = fnRe.exec(content);
  while (match) {
    const name = match[1] ?? '';
    if (!name) {
      match = fnRe.exec(content);
      continue;
    }
    let cursor = match.index + match[0].length;
    while (cursor < content.length && /\s/.test(content[cursor] ?? '')) cursor += 1;
    if (content[cursor] === '<') {
      const close = findMatching(content, cursor);
      if (close < 0) {
        match = fnRe.exec(content);
        continue;
      }
      cursor = close + 1;
      while (cursor < content.length && /\s/.test(content[cursor] ?? '')) cursor += 1;
    }
    if (content[cursor] !== '(') {
      match = fnRe.exec(content);
      continue;
    }
    const paramsClose = findMatching(content, cursor);
    if (paramsClose < 0) {
      match = fnRe.exec(content);
      continue;
    }
    const paramsText = content.slice(cursor + 1, paramsClose);
    const signature = parseFnBodyAndReturn(content, paramsClose + 1);
    const attrs = collectPrecedingAttrs(content, match.index);
    const meta = parseFnAttrs(attrs);
    result.push({
      name,
      file: file.path,
      params: parseFnParams(paramsText),
      returnType: signature.returnType,
      body: signature.body ?? '',
      auth: meta.auth,
      utoipa: meta.utoipa,
      routeAttrs: meta.routes.map((route) => ({ ...route, auth: meta.auth || route.auth })),
    });
    fnRe.lastIndex = paramsClose + 1;
    match = fnRe.exec(content);
  }
  return result;
}

function textHasAuth(content: string): boolean {
  if (!content) return false;
  const layerRe = /\.(?:layer|route_layer|wrap|use)\s*\(/g;
  let match = layerRe.exec(content);
  while (match) {
    const open = match.index + match[0].length - 1;
    const close = findMatching(content, open);
    const inner = close > open ? content.slice(open + 1, close) : '';
    if (
      /middleware::from_fn|require_auth|authenticate|is_authenticated|jwt|bearer|token|guard|permission|session|login|\bauth\b|auth_/i.test(
        inner,
      )
    ) {
      return true;
    }
    match = layerRe.exec(content);
  }
  return false;
}

function findStatementEnd(content: string, from: number): number {
  let cursor = from;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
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
    if (ch === '"') {
      cursor = skipQuoted(content, cursor, '"');
      continue;
    }
    if (ch === 'r') {
      const rawEnd = trySkipRawString(content, cursor);
      if (rawEnd !== null) {
        cursor = rawEnd;
        continue;
      }
    }
    if (ch === "'") {
      const charEnd = trySkipCharLiteral(content, cursor);
      if (charEnd !== null) {
        cursor = charEnd;
        continue;
      }
    }
    if (ch === '(') paren += 1;
    else if (ch === ')') paren = paren > 0 ? paren - 1 : 0;
    else if (ch === '[') bracket += 1;
    else if (ch === ']') bracket = bracket > 0 ? bracket - 1 : 0;
    else if (ch === '{') brace += 1;
    else if (ch === '}') brace = brace > 0 ? brace - 1 : 0;
    else if (ch === ';' && paren === 0 && bracket === 0 && brace === 0) return cursor;
    cursor += 1;
  }
  return content.length;
}

function chainEnd(content: string, from: number): number {
  let cursor = from;
  for (let guard = 0; guard < 100; guard += 1) {
    while (cursor < content.length && /\s/.test(content[cursor] ?? '')) cursor += 1;
    if (content[cursor] !== '.') break;
    cursor += 1;
    const nameMatch = /^[A-Za-z_]\w*/.exec(content.slice(cursor, cursor + 120));
    if (!nameMatch) break;
    cursor += nameMatch[0].length;
    while (cursor < content.length && /\s/.test(content[cursor] ?? '')) cursor += 1;
    if (content[cursor] === '!') cursor += 1;
    if (content[cursor] === '(') {
      const close = findMatching(content, cursor);
      if (close < 0) break;
      cursor = close + 1;
      continue;
    }
    if (content[cursor] === '[') {
      const close = findMatching(content, cursor);
      if (close < 0) break;
      cursor = close + 1;
      continue;
    }
    if (content[cursor] === '<') {
      const close = findMatching(content, cursor);
      if (close < 0) break;
      cursor = close + 1;
      continue;
    }
    break;
  }
  return cursor;
}

interface AssignmentRange {
  name: string;
  start: number;
  end: number;
}

interface ScopeRange {
  start: number;
  end: number;
  prefix: string;
  auth: boolean;
}

interface NestEdge {
  parent?: string;
  child: string;
  prefix: string;
}

interface InlineNest {
  start: number;
  end: number;
  prefix: string;
}

interface RawRustRoute {
  method: string;
  rawPath: string;
  prefix: string;
  handlerName?: string;
  auth: boolean;
  origin: 'axum' | 'actix' | 'rocket' | 'route';
  dataParam?: string;
}

function findOwner(assignments: AssignmentRange[], position: number): string | undefined {
  let best: AssignmentRange | undefined;
  for (const range of assignments) {
    if (position >= range.start && position <= range.end) {
      if (!best || range.start > best.start) best = range;
    }
  }
  return best?.name;
}

function extractHandlerName(handlerExpr: string): string | undefined {
  const cleaned = handlerExpr.trim();
  if (!cleaned || cleaned.includes('|') || cleaned.includes('(')) return undefined;
  const match = /^[A-Za-z_][\w]*(?:\s*::\s*[A-Za-z_]\w*)*$/.exec(cleaned);
  if (!match) return undefined;
  const parts = cleaned.split('::');
  return parts[parts.length - 1]?.trim();
}

function normalizeInnerType(inner: string): string {
  let cleaned = inner.trim();
  while (cleaned.startsWith('(') && findMatching(cleaned, 0) === cleaned.length - 1) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function extractExtractor(typeText: string): { kind: string; inner?: string } {
  const type = unwrapTypeName(typeText);
  const match = /^((?:[A-Za-z_]\w*\s*::\s*)*)([A-Za-z_]\w*)\s*/.exec(type);
  if (!match) return { kind: '' };
  const kind = match[2] ?? '';
  const rest = type.slice(match[0].length);
  let inner: string | undefined;
  if (rest.startsWith('<')) {
    const close = findMatching(rest, 0);
    if (close > 0) inner = rest.slice(1, close).trim();
  }
  return { kind, inner };
}

function setParam(params: Map<string, NormalizedParameter>, param: NormalizedParameter): void {
  params.set(`${param.in}:${param.name}`, param);
}

function updatePathParamSchema(
  params: Map<string, NormalizedParameter>,
  order: string[],
  name: string | undefined,
  index: number,
  schema: unknown,
): void {
  let targetName: string | undefined;
  if (name) {
    const direct = params.get(`path:${name}`);
    if (direct) targetName = name;
  }
  if (!targetName) {
    const candidate = order[index];
    if (candidate && params.has(`path:${candidate}`)) targetName = candidate;
  }
  if (!targetName) return;
  const existing = params.get(`path:${targetName}`);
  if (!existing) return;
  params.set(`path:${targetName}`, {
    ...existing,
    schema,
    required: true,
  });
}

function inferExprSchema(
  expr: string,
  fn: RustFnInfo,
  handlers: Map<string, RustFnInfo>,
  structs: Map<string, RustStructDef>,
  depth: number,
): SchemaResult | null {
  if (depth > 3) return null;
  let cleaned = expr.trim();
  while (cleaned.startsWith('(') && findMatching(cleaned, 0) === cleaned.length - 1) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/^&\s*/, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('serde_json::json!') || cleaned.startsWith('json!')) return null;

  if (/^[A-Za-z_]\w*$/.test(cleaned)) {
    const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const typedLet = new RegExp(`\\blet\\s+(?:mut\\s+)?${escaped}\\s*:\\s*([^=;]+)=`).exec(fn.body);
    if (typedLet?.[1]) {
      const res = rustTypeToSchema(typedLet[1].trim(), structs, 0, new Set());
      if (res.known) return res;
    }
    const literalLet = new RegExp(
      `\\blet\\s+(?:mut\\s+)?${escaped}\\s*=\\s*(?:[A-Za-z_]\\w*\\s*::\\s*)*([A-Za-z_]\\w*)\\s*\\{`,
    ).exec(fn.body);
    if (literalLet?.[1]) {
      const res = rustTypeToSchema(literalLet[1], structs, 0, new Set());
      if (res.known) return res;
    }
    return null;
  }

  const structLiteral = /^(?:[A-Za-z_]\w*\s*::\s*)*([A-Za-z_]\w*)\s*\{/.exec(cleaned);
  if (structLiteral?.[1]) {
    const res = rustTypeToSchema(structLiteral[1], structs, 0, new Set());
    if (res.known) return res;
  }

  const constructorMatch =
    /^(?:[A-Za-z_]\w*\s*::\s*)*([A-Za-z_]\w*)\s*::\s*(?:new|from|default)\s*\(/.exec(cleaned);
  if (constructorMatch?.[1]) {
    const res = rustTypeToSchema(constructorMatch[1], structs, 0, new Set());
    if (res.known) return res;
  }

  const call = /^(?:[A-Za-z_]\w*\s*::\s*)*([A-Za-z_]\w*)\s*\(/.exec(cleaned);
  if (call?.[1]) {
    const helper = handlers.get(call[1]);
    if (helper?.returnType) {
      const unwrapped = unwrapResultType(helper.returnType);
      const jsonInner = firstJsonInner(unwrapped);
      const target = jsonInner ?? unwrapped;
      const res = rustTypeToSchema(target, structs, depth + 1, new Set());
      if (res.known) return res;
    }
  }
  return null;
}

function firstJsonInner(typeText: string): string | undefined {
  const match = /\bJson\s*</.exec(typeText);
  if (!match) return undefined;
  const open = match.index + match[0].length - 1;
  const close = findMatching(typeText, open);
  if (close < 0) return undefined;
  return typeText.slice(open + 1, close).trim();
}

function unwrapResultType(typeText: string): string {
  const cleaned = typeText.trim();
  const generic = parseGenericType(cleaned);
  if (!generic) return cleaned;
  if (generic.base === 'Result' || generic.base === 'std::result::Result') {
    return (generic.args[0] ?? cleaned).trim();
  }
  return cleaned;
}

const STATUS_NAME_CODES: Record<string, number> = {
  OK: 200,
  Ok: 200,
  CREATED: 201,
  Created: 201,
  ACCEPTED: 202,
  Accepted: 202,
  NO_CONTENT: 204,
  NoContent: 204,
  PARTIAL_CONTENT: 206,
  PartialContent: 206,
  RESET_CONTENT: 205,
  ResetContent: 205,
};

interface ResponseAnalysis {
  responseSchema?: unknown;
  successCode?: number;
  foundNamed: boolean;
  foundInferred: boolean;
}

function analyzeRustResponse(
  fn: RustFnInfo,
  handlers: Map<string, RustFnInfo>,
  structs: Map<string, RustStructDef>,
): ResponseAnalysis {
  const result: ResponseAnalysis = { foundNamed: false, foundInferred: false };
  const rawReturn = fn.returnType.trim();
  let explicitStatus: number | undefined;

  // Rocket status wrappers: status::Created<Json<T>>
  const statusWrapper = /status::(Created|Accepted|NoContent)\b/.exec(rawReturn);
  if (statusWrapper?.[1]) {
    explicitStatus = STATUS_NAME_CODES[statusWrapper[1]];
  }
  if (rawReturn) {
    const unwrapped = unwrapResultType(rawReturn);
    const jsonInner = firstJsonInner(unwrapped);
    if (jsonInner) {
      const resolved = rustTypeToSchema(jsonInner, structs, 0, new Set());
      if (resolved.known) {
        result.responseSchema = resolved.schema;
        if (resolved.foundNamed) result.foundNamed = true;
        else result.foundInferred = true;
      }
    } else if (unwrapResultType(rawReturn) !== rawReturn) {
      const inner = unwrapResultType(rawReturn);
      const resolved = rustTypeToSchema(inner, structs, 0, new Set());
      if (resolved.known && resolved.foundNamed) {
        result.responseSchema = resolved.schema;
        result.foundNamed = true;
      }
    }
    const statusTypeMatch = /StatusCode::(OK|CREATED|ACCEPTED|NO_CONTENT)\b/.exec(rawReturn);
    if (statusTypeMatch?.[1] && explicitStatus === undefined) {
      explicitStatus = STATUS_NAME_CODES[statusTypeMatch[1]];
    }
  }

  const body = fn.body;

  // Explicit statuses in body.
  const httpStatusRe =
    /HttpResponse::(Ok|Created|Accepted|NoContent|PartialContent|ResetContent)\b/g;
  let httpStatus = httpStatusRe.exec(body);
  while (httpStatus) {
    if (httpStatus[1] && explicitStatus === undefined) {
      explicitStatus = STATUS_NAME_CODES[httpStatus[1]];
    }
    httpStatus = httpStatusRe.exec(body);
  }
  const statusCodeRe =
    /StatusCode::(OK|CREATED|ACCEPTED|NO_CONTENT|PARTIAL_CONTENT|RESET_CONTENT)\b/g;
  let statusCodeMatch = statusCodeRe.exec(body);
  while (statusCodeMatch) {
    if (statusCodeMatch[1] && explicitStatus === undefined) {
      explicitStatus = STATUS_NAME_CODES[statusCodeMatch[1]];
    }
    statusCodeMatch = statusCodeRe.exec(body);
  }
  const rocketStatusRe = /\bstatus::(Created|Accepted|NoContent)\b/g;
  let rocketStatus = rocketStatusRe.exec(body);
  while (rocketStatus) {
    if (rocketStatus[1] && explicitStatus === undefined) {
      explicitStatus = STATUS_NAME_CODES[rocketStatus[1]];
    }
    rocketStatus = rocketStatusRe.exec(body);
  }

  if (result.responseSchema === undefined) {
    // Axum / Rocket: Json(expr)
    const jsonCallRe = /\bJson\s*\(/g;
    let jsonCall = jsonCallRe.exec(body);
    while (jsonCall) {
      const open = jsonCall.index + jsonCall[0].length - 1;
      const close = findMatching(body, open);
      if (close > open) {
        const inner = body.slice(open + 1, close);
        const firstArg = splitTopLevelRanges(inner, ',', false)[0]?.text ?? '';
        const inferred = inferExprSchema(firstArg, fn, handlers, structs, 0);
        if (inferred) {
          result.responseSchema = inferred.schema;
          if (inferred.foundNamed) result.foundNamed = true;
          else result.foundInferred = true;
          break;
        }
      }
      jsonCall = jsonCallRe.exec(body);
    }
  }

  if (result.responseSchema === undefined) {
    // Actix: HttpResponse::Ok().json(expr)
    const jsonMethodRe = /\.json\s*\(/g;
    let jsonMethod = jsonMethodRe.exec(body);
    while (jsonMethod) {
      const open = jsonMethod.index + jsonMethod[0].length - 1;
      const close = findMatching(body, open);
      if (close > open) {
        const inner = body.slice(open + 1, close);
        const firstArg = splitTopLevelRanges(inner, ',', false)[0]?.text ?? '';
        const inferred = inferExprSchema(firstArg, fn, handlers, structs, 0);
        if (inferred) {
          result.responseSchema = inferred.schema;
          if (inferred.foundNamed) result.foundNamed = true;
          else result.foundInferred = true;
          break;
        }
      }
      jsonMethod = jsonMethodRe.exec(body);
    }
  }

  if (explicitStatus !== undefined) result.successCode = explicitStatus;
  return result;
}

function buildRustEndpoint(
  raw: RawRustRoute,
  handlers: Map<string, RustFnInfo>,
  structs: Map<string, RustStructDef>,
  sourceFile: string,
): AnalyzedEndpoint {
  const fullPath = normalizeAnalyzedPath(joinRoutePath(raw.prefix, raw.rawPath));
  const params = new Map<string, NormalizedParameter>();
  for (const param of pathParameters(fullPath)) {
    setParam(params, param);
  }
  const pathOrder = [...params.values()]
    .filter((param) => param.in === 'path')
    .map((param) => param.name);

  const fn = raw.handlerName ? handlers.get(raw.handlerName) : undefined;
  const notes: string[] = [];
  let declared = false;
  let inferred = false;
  let requestSchema: unknown;
  let responseSchema: unknown;
  let requestContentType: string | undefined;
  let requiresAuth = raw.auth;
  let successCode: number | undefined;
  let summary: string | undefined;
  let operationId: string | undefined;
  let tags: string[] | undefined;

  if (fn) {
    if (fn.auth) requiresAuth = true;
    if (fn.utoipa) {
      summary = fn.utoipa.summary;
      operationId = fn.utoipa.operationId;
      tags = fn.utoipa.tags;
      if (fn.utoipa.security) requiresAuth = true;
    }

    for (const param of fn.params) {
      const extractor = extractExtractor(param.type);
      if (
        extractor.kind === 'State' ||
        extractor.kind === 'Extension' ||
        extractor.kind === 'Data' ||
        extractor.kind === 'HeaderMap' ||
        extractor.kind === 'HttpRequest' ||
        extractor.kind === 'Bytes'
      ) {
        continue;
      }
      if (extractor.kind === 'Json' || extractor.kind === 'Form') {
        const inner = extractor.inner;
        if (!inner) continue;
        const resolved = rustTypeToSchema(inner, structs, 0, new Set());
        if (resolved.known) {
          requestSchema = resolved.schema;
          requestContentType =
            extractor.kind === 'Json' ? 'application/json' : 'application/x-www-form-urlencoded';
          if (resolved.foundNamed) declared = true;
          else inferred = true;
        } else {
          notes.push(`请求体类型 ${inner} 未解析`);
        }
        continue;
      }
      if (extractor.kind === 'Query') {
        const inner = extractor.inner;
        if (!inner) continue;
        const name = cleanTypeName(inner);
        const def = structs.get(name);
        if (def && def.kind === 'struct') {
          declared = true;
          for (const field of def.fields) {
            if (field.skip) continue;
            const resolved = rustTypeToSchema(field.type, structs, 0, new Set());
            setParam(params, {
              name: field.jsonName,
              in: 'query',
              required: !field.optional,
              schema: resolved.schema,
            });
          }
        } else {
          inferred = true;
        }
        continue;
      }
      if (extractor.kind === 'Path') {
        const inner = extractor.inner;
        if (!inner) continue;
        const normalized = normalizeInnerType(inner);
        const tupleParts =
          normalized.startsWith('(') && normalized.endsWith(')')
            ? splitTopLevel(normalized.slice(1, -1), ',')
            : null;
        if (tupleParts) {
          tupleParts.forEach((part, index) => {
            const resolved = rustTypeToSchema(part, structs, 0, new Set());
            updatePathParamSchema(params, pathOrder, undefined, index, resolved.schema);
            if (resolved.foundNamed) declared = true;
            else inferred = true;
          });
          continue;
        }
        const name = cleanTypeName(normalized);
        const def = structs.get(name);
        if (def && def.kind === 'struct') {
          declared = true;
          def.fields.forEach((field, index) => {
            if (field.skip) return;
            const resolved = rustTypeToSchema(field.type, structs, 0, new Set());
            const matchedName =
              pathOrder.find(
                (placeholder) => placeholder === field.jsonName || placeholder === field.name,
              ) ?? pathOrder[index];
            if (matchedName) {
              const existing = params.get(`path:${matchedName}`);
              if (existing) {
                params.set(`path:${matchedName}`, {
                  ...existing,
                  schema: resolved.schema,
                  required: true,
                });
              }
            }
          });
        } else {
          const resolved = rustTypeToSchema(normalized, structs, 0, new Set());
          if (resolved.known) inferred = true;
          updatePathParamSchema(params, pathOrder, undefined, 0, resolved.schema);
        }
        continue;
      }
      if (extractor.kind === 'TypedHeader') {
        const inner = extractor.inner;
        if (!inner) continue;
        const headerBase = cleanTypeName(inner);
        const headerName = headerBase.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
        if (headerName) {
          setParam(params, {
            name: headerName,
            in: 'header',
            required: true,
            schema: { type: 'string' },
          });
          inferred = true;
        }
        continue;
      }

      // Rocket / plain parameters: path placeholder or data payload.
      if (raw.dataParam && param.name === raw.dataParam) {
        const resolved = rustTypeToSchema(param.type, structs, 0, new Set());
        if (resolved.known) {
          requestSchema = resolved.schema;
          requestContentType = requestContentType ?? 'application/json';
          if (resolved.foundNamed) declared = true;
          else inferred = true;
        } else {
          notes.push(`请求体类型 ${param.type} 未解析`);
        }
        continue;
      }
      if (pathOrder.includes(param.name)) {
        const resolved = rustTypeToSchema(param.type, structs, 0, new Set());
        if (resolved.known) {
          const existing = params.get(`path:${param.name}`);
          if (existing) {
            params.set(`path:${param.name}`, {
              ...existing,
              schema: resolved.schema,
              required: true,
            });
          }
          if (resolved.foundNamed) declared = true;
          else inferred = true;
        }
      }
    }

    const response = analyzeRustResponse(fn, handlers, structs);
    if (response.responseSchema !== undefined) {
      responseSchema = response.responseSchema;
      if (response.foundNamed) declared = true;
      if (response.foundInferred) inferred = true;
    }
    if (response.successCode !== undefined) successCode = response.successCode;

    if (fn.utoipa) {
      if (fn.utoipa.requestBodyType && requestSchema === undefined) {
        const resolved = rustTypeToSchema(fn.utoipa.requestBodyType, structs, 0, new Set());
        if (resolved.known) {
          requestSchema = resolved.schema;
          requestContentType = requestContentType ?? 'application/json';
          if (resolved.foundNamed) declared = true;
          else inferred = true;
        } else {
          notes.push(`utoipa 请求体类型 ${fn.utoipa.requestBodyType} 未解析`);
        }
      }
      if (fn.utoipa.responseBodyType && responseSchema === undefined) {
        const resolved = rustTypeToSchema(fn.utoipa.responseBodyType, structs, 0, new Set());
        if (resolved.known) {
          responseSchema = resolved.schema;
          if (resolved.foundNamed) declared = true;
          else inferred = true;
        }
      }
      if (fn.utoipa.successCode !== undefined && successCode === undefined) {
        successCode = fn.utoipa.successCode;
      }
    }
  } else if (raw.handlerName) {
    notes.push(`未找到处理函数 ${raw.handlerName} 的定义`);
  }

  if (params.size > 0) inferred = inferred || !declared;
  if (successCode === undefined) successCode = 200;

  let confidence: 'declared' | 'inferred' | 'unknown';
  if (declared) confidence = 'declared';
  else if (inferred || fn) confidence = 'inferred';
  else confidence = 'unknown';

  const endpointNotes =
    confidence === 'declared'
      ? ['基于 Rust serde 结构体 / 路由宏解析', ...notes]
      : notes.length > 0
        ? notes
        : ['基于 Rust 路由与处理函数签名推断'];

  return {
    method: raw.method.toUpperCase(),
    path: fullPath,
    parameters: [...params.values()],
    ...(requestSchema !== undefined ? { requestSchema } : {}),
    ...(responseSchema !== undefined ? { responseSchema } : {}),
    ...(requestContentType ? { requestContentType } : {}),
    successCode,
    requiresAuth,
    ...(summary ? { summary } : {}),
    ...(operationId ? { operationId } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    analysis: {
      source: declared ? 'annotation' : 'ast',
      confidence,
      analyzer: 'rust',
      sourceFile,
      ...(endpointNotes.length > 0 ? { notes: endpointNotes } : {}),
    },
  };
}

function parseMountMap(content: string): Map<string, string> {
  const mounts = new Map<string, string>();
  const mountRe = /\.mount\s*\(/g;
  let match = mountRe.exec(content);
  while (match) {
    const open = match.index + match[0].length - 1;
    const close = findMatching(content, open);
    if (close < 0) break;
    const args = splitTopLevelRanges(content.slice(open + 1, close), ',', false);
    const prefix = args[0] ? parseQuotedString(args[0].text) : null;
    const second = args[1]?.text ?? '';
    if (prefix !== null) {
      const routesMatch = /routes!\s*\[([\s\S]*?)\]/.exec(second);
      if (routesMatch?.[1]) {
        for (const item of splitTopLevel(routesMatch[1], ',', false)) {
          const clean = item.trim();
          const parts = clean.split('::');
          const name = parts[parts.length - 1]?.trim() ?? '';
          if (name && /^[A-Za-z_]\w*$/.test(name) && !mounts.has(name)) {
            mounts.set(name, prefix);
          }
        }
      }
    }
    mountRe.lastIndex = close + 1;
    match = mountRe.exec(content);
  }
  return mounts;
}

function analyzeRustFile(
  file: RepoFile,
  localFns: RustFnInfo[],
  handlers: Map<string, RustFnInfo>,
  structs: Map<string, RustStructDef>,
): AnalyzedEndpoint[] {
  const content = file.content;
  const endpoints: AnalyzedEndpoint[] = [];

  // Variable assignments that own a router (used for `let router = Router::new()...`).
  const assignments: AssignmentRange[] = [];
  const assignRe = /\blet\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::[^=;]+)?=\s*/g;
  let assignMatch = assignRe.exec(content);
  while (assignMatch) {
    const name = assignMatch[1] ?? '';
    if (name) {
      const start = assignMatch.index;
      const end = findStatementEnd(content, assignMatch.index + assignMatch[0].length);
      assignments.push({ name, start, end });
    }
    assignMatch = assignRe.exec(content);
  }

  // Actix `web::scope("/prefix")` prefixes.
  const scopes: ScopeRange[] = [];
  const scopeRe = /web::scope\s*\(/g;
  let scopeMatch = scopeRe.exec(content);
  while (scopeMatch) {
    const open = scopeMatch.index + scopeMatch[0].length - 1;
    const close = findMatching(content, open);
    if (close < 0) break;
    const args = splitTopLevelRanges(content.slice(open + 1, close), ',', false);
    const prefix = args[0] ? parseQuotedString(args[0].text) : null;
    if (prefix !== null) {
      const end = chainEnd(content, close + 1);
      scopes.push({
        start: scopeMatch.index,
        end,
        prefix,
        auth: textHasAuth(content.slice(scopeMatch.index, end)),
      });
    }
    scopeRe.lastIndex = close + 1;
    scopeMatch = scopeRe.exec(content);
  }

  // Axum `.nest("/api", router_var)` and inline `.nest("/api", Router::new()...)`.
  const edges: NestEdge[] = [];
  const inlineNests: InlineNest[] = [];
  const nestRe = /\.nest\s*\(/g;
  let nestMatch = nestRe.exec(content);
  while (nestMatch) {
    const open = nestMatch.index + nestMatch[0].length - 1;
    const close = findMatching(content, open);
    if (close < 0) break;
    const args = splitTopLevelRanges(content.slice(open + 1, close), ',', false);
    if (args.length >= 2) {
      const prefix = parseQuotedString(args[1]?.text ?? '');
      const second = args[1];
      if (prefix !== null && second) {
        const secondText = second.text.trim();
        const parent = findOwner(assignments, nestMatch.index);
        if (/^[A-Za-z_]\w*$/.test(secondText)) {
          edges.push({ parent, child: secondText, prefix });
        } else if (secondText.includes('Router::new') || secondText.includes('.route(')) {
          inlineNests.push({
            start: open + 1 + second.start,
            end: open + 1 + second.end,
            prefix,
          });
        }
      }
    }
    nestRe.lastIndex = close + 1;
    nestMatch = nestRe.exec(content);
  }

  const incoming = new Map<string, NestEdge>();
  for (const edge of edges) {
    if (!incoming.has(edge.child)) incoming.set(edge.child, edge);
  }
  const resolveVarPrefix = (name: string, seen: Set<string>): string => {
    if (!name || seen.has(name)) return '';
    const edge = incoming.get(name);
    if (!edge) return '';
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    const parentPrefix = edge.parent ? resolveVarPrefix(edge.parent, nextSeen) : '';
    return joinRoutePath(parentPrefix, edge.prefix);
  };
  const pending = new Set<string>(edges.map((edge) => edge.child));
  for (const edge of edges) {
    if (edge.parent && !pending.has(edge.parent)) pending.add(edge.parent);
  }
  const varPrefixes = new Map<string, string>();
  for (const name of pending) {
    varPrefixes.set(name, resolveVarPrefix(name, new Set()));
  }

  const scopePrefixFor = (position: number): { prefix: string; auth: boolean } => {
    const matched = scopes
      .filter((scope) => position >= scope.start && position <= scope.end)
      .sort((a, b) => a.start - b.start);
    let prefix = '';
    let auth = false;
    for (const scope of matched) {
      prefix = joinRoutePath(prefix, scope.prefix);
      auth = auth || scope.auth;
    }
    return { prefix, auth };
  };
  const inlinePrefixFor = (position: number): string => {
    const matched = inlineNests
      .filter((nested) => position >= nested.start && position <= nested.end)
      .sort((a, b) => a.start - b.start);
    let prefix = '';
    for (const nested of matched) prefix = joinRoutePath(prefix, nested.prefix);
    return prefix;
  };
  const ownerPrefixFor = (position: number): { prefix: string; owner?: AssignmentRange } => {
    const ownerName = findOwner(assignments, position);
    if (!ownerName) return { prefix: '' };
    const owner = assignments.find(
      (range) => range.name === ownerName && position >= range.start && position <= range.end,
    );
    return { prefix: varPrefixes.get(ownerName) ?? '', owner };
  };

  const rawRoutes: RawRustRoute[] = [];

  // `.route("/path", get(handler).post(create))` (Axum) and
  // `.route("/path", web::get().to(handler))` (Actix App).
  const routeRe = /\.route\s*\(/g;
  let routeMatch = routeRe.exec(content);
  while (routeMatch) {
    const open = routeMatch.index + routeMatch[0].length - 1;
    const close = findMatching(content, open);
    if (close < 0) break;
    const args = splitTopLevelRanges(content.slice(open + 1, close), ',', false);
    const rawPath = args[0] ? parseQuotedString(args[0].text) : null;
    const secondArg = args[1]?.text ?? '';
    if (rawPath !== null && secondArg) {
      const owner = ownerPrefixFor(routeMatch.index);
      const scope = scopePrefixFor(routeMatch.index);
      const inline = inlinePrefixFor(routeMatch.index);
      let prefix = joinRoutePath(owner.prefix, scope.prefix);
      prefix = joinRoutePath(prefix, inline);
      const ownerAuth = owner.owner
        ? textHasAuth(content.slice(owner.owner.start, owner.owner.end))
        : false;
      const routeAuth = ownerAuth || scope.auth || textHasAuth(secondArg);

      const pairs: Array<{ method: string; handler?: string }> = [];
      const actixRe =
        /web::(get|post|put|patch|delete|head|options)\s*\(\s*\)\s*\.to\s*\(\s*([A-Za-z_][\w:\s]*)\s*\)/g;
      let actixMatch = actixRe.exec(secondArg);
      while (actixMatch) {
        const handlerName = extractHandlerName(actixMatch[2] ?? '');
        pairs.push({ method: (actixMatch[1] ?? 'get').toUpperCase(), handler: handlerName });
        actixMatch = actixRe.exec(secondArg);
      }
      const axumRe =
        /(?:^|[.\s(:])(get|post|put|patch|delete|head|options)\s*\(\s*([A-Za-z_][\w:\s]*)\s*\)/g;
      let axumMatch = axumRe.exec(secondArg);
      while (axumMatch) {
        const handlerExpr = (axumMatch[2] ?? '').trim();
        if (handlerExpr && !handlerExpr.includes('(')) {
          pairs.push({
            method: (axumMatch[1] ?? 'get').toUpperCase(),
            handler: extractHandlerName(handlerExpr),
          });
        }
        axumMatch = axumRe.exec(secondArg);
      }
      const seenPairs = new Set<string>();
      for (const pair of pairs) {
        const key = `${pair.method}:${pair.handler ?? ''}`;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        rawRoutes.push({
          method: pair.method,
          rawPath,
          prefix,
          handlerName: pair.handler,
          auth: routeAuth,
          origin: 'route',
        });
      }
    }
    routeRe.lastIndex = close + 1;
    routeMatch = routeRe.exec(content);
  }

  // Actix `web::resource("/path").route(web::post().to(handler))`.
  const resourceRe = /web::resource\s*\(/g;
  let resourceMatch = resourceRe.exec(content);
  while (resourceMatch) {
    const open = resourceMatch.index + resourceMatch[0].length - 1;
    const close = findMatching(content, open);
    if (close < 0) break;
    const argText = content.slice(open + 1, close);
    const rawPath = parseQuotedString(argText);
    if (rawPath !== null) {
      const spanEnd = chainEnd(content, close + 1);
      const spanText = content.slice(close + 1, spanEnd);
      const owner = ownerPrefixFor(resourceMatch.index);
      const scope = scopePrefixFor(resourceMatch.index);
      const inline = inlinePrefixFor(resourceMatch.index);
      let prefix = joinRoutePath(owner.prefix, scope.prefix);
      prefix = joinRoutePath(prefix, inline);
      const auth = scope.auth || textHasAuth(spanText);
      const methodRe =
        /web::(get|post|put|patch|delete|head|options)\s*\(\s*\)\s*\.to\s*\(\s*([A-Za-z_][\w:\s]*)\s*\)/g;
      let methodMatch = methodRe.exec(spanText);
      let count = 0;
      while (methodMatch) {
        rawRoutes.push({
          method: (methodMatch[1] ?? 'get').toUpperCase(),
          rawPath,
          prefix,
          handlerName: extractHandlerName(methodMatch[2] ?? ''),
          auth,
          origin: 'actix',
        });
        count += 1;
        methodMatch = methodRe.exec(spanText);
      }
      if (count === 0) {
        const plainTo = /\.to\s*\(\s*([A-Za-z_][\w:\s]*)\s*\)/.exec(spanText);
        if (plainTo) {
          rawRoutes.push({
            method: 'GET',
            rawPath,
            prefix,
            handlerName: extractHandlerName(plainTo[1] ?? ''),
            auth,
            origin: 'actix',
          });
        }
      }
    }
    resourceRe.lastIndex = close + 1;
    resourceMatch = resourceRe.exec(content);
  }

  // Attribute-declared routes (Actix `#[get]` / Rocket `#[get]`, `#[route]`).
  const mounts = parseMountMap(content);
  for (const fn of localFns) {
    for (const routeAttr of fn.routeAttrs) {
      const mountPrefix = mounts.get(fn.name) ?? '';
      rawRoutes.push({
        method: routeAttr.method,
        rawPath: routeAttr.path,
        prefix: mountPrefix,
        handlerName: fn.name,
        auth: fn.auth || routeAttr.auth,
        origin: 'rocket',
        dataParam: routeAttr.dataParam,
      });
    }
  }

  for (const raw of rawRoutes) {
    endpoints.push(buildRustEndpoint(raw, handlers, structs, file.path));
  }
  return endpoints;
}

export const rustAnalyzer: LanguageAnalyzer = {
  name: 'rust',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const rustFiles = files.filter((file) => file.path.toLowerCase().endsWith('.rs'));
    if (rustFiles.length === 0) return [];
    const structs = collectRustTypes(rustFiles);
    const handlers = new Map<string, RustFnInfo>();
    const localFnsByFile = new Map<string, RustFnInfo[]>();
    for (const file of rustFiles) {
      const localFns = parseRustFunctions(file);
      localFnsByFile.set(file.path, localFns);
      for (const fn of localFns) {
        if (!handlers.has(fn.name)) handlers.set(fn.name, fn);
      }
    }
    const endpoints: AnalyzedEndpoint[] = [];
    for (const file of rustFiles) {
      const localFns = localFnsByFile.get(file.path) ?? [];
      endpoints.push(...analyzeRustFile(file, localFns, handlers, structs));
    }
    return endpoints;
  },
};
