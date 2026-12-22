// biome-ignore-all lint/suspicious/noAssignInExpressions: regex executor loops
import type {
  EndpointAnalysis,
  EndpointGap,
  NormalizedParameter,
  RequestBodyKind,
  ResponseBodyKind,
} from '@testmind/core';
import {
  type AnalyzedEndpoint,
  isPlainObject,
  joinRoutePath,
  type LanguageAnalyzer,
  normalizeAnalyzedPath,
  pathParameters,
  type RepoFile,
} from './analyzer-types';

interface FieldDef {
  name: string;
  jsonName: string;
  type: string;
  required: boolean;
  schema: Record<string, unknown>;
  description?: string;
  flatten?: boolean;
}

interface DtoDef {
  name: string;
  fields: FieldDef[];
  enumValues?: string[];
  typeParams?: string[];
  extends?: string[];
}

type JsonSchema = Record<string, unknown>;

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      out += c;
      i += 1;
      while (i < source.length) {
        const ch = source[i];
        out += ch;
        if (ch === '\\') {
          i += 1;
          if (i < source.length) out += source[i];
          i += 1;
          continue;
        }
        i += 1;
        if (ch === quote) break;
      }
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function findMatching(text: string, openIndex: number, open = '{', close = '}'): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(text: string, separator = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\') {
        i += 1;
        current += text[i] ?? '';
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '<' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === '>' || ch === ']' || ch === '}') depth -= 1;
    if (ch === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findAnnotationStrings(args: string, keys: string[]): string[] {
  const values: string[] = [];
  for (const key of keys) {
    const regex = new RegExp(`\\b${key}\\s*=\\s*(?:\\{([^}]*)\\}|"([^"]*)"|'([^']*)')`);
    const match = regex.exec(args);
    if (match) {
      const raw = match[1] ?? match[2] ?? match[3] ?? '';
      for (const item of raw.matchAll(/["']([^"']*)["']/g)) {
        if (item[1]) values.push(item[1]);
      }
      if (values.length === 0 && raw.trim()) values.push(raw.trim());
    }
  }
  if (values.length === 0) {
    const bare = /^\s*\{?\s*(?:["']([^"']+)["'])/.exec(args);
    if (bare?.[1]) values.push(bare[1]);
  }
  return values;
}

function annotationArg(annotations: string, name: string): string {
  const regex = new RegExp(`@${name}\\b(?:\\s*\\(([^)]*)\\))?`);
  const match = regex.exec(annotations);
  return match?.[1] ?? '';
}

function hasAnnotation(annotations: string, name: string): boolean {
  return new RegExp(`@${name}\\b`).test(annotations);
}

function parseAnnotations(raw: string): Array<{ name: string; args: string }> {
  const result: Array<{ name: string; args: string }> = [];
  const regex = /@([A-Za-z_][\w.]*)\s*(?:\(([^)]*)\))?/g;
  for (const match of raw.matchAll(regex)) {
    result.push({ name: match[1] ?? '', args: match[2] ?? '' });
  }
  return result;
}

function unquote(value: string | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  const match = /^["'](.*)["']$/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

const PAGE_WRAPPERS = new Set(['pageresult', 'pageinfo', 'ipage']);

const KNOWN_WRAPPERS = new Set([
  'result',
  'ajaxresult',
  'apiresponse',
  'apiresult',
  'responseentity',
  'commonresult',
  'commonresponse',
  'baseresult',
  'baseresponse',
  'r',
  'response',
  'responseresult',
  'jsonresult',
  'serviceresult',
  'pageresult',
  'pageinfo',
  'ipage',
  'mono',
  'flux',
  'optional',
]);

function normalizeJavaType(rawType: string): string {
  let type = rawType
    .replace(/@[\w.]+(?:\s*\([^)]*\))?\s*/g, '')
    .replace(/\b(?:final|var)\b/g, '')
    .trim();
  if (type.length > 1 && type.endsWith('?')) type = type.slice(0, -1).trim();
  return type;
}

function substituteType(type: string, env: Map<string, string>): string {
  let result = type;
  for (const [key, value] of env) {
    if (!key || key === value) continue;
    result = result.replace(new RegExp(`\\b${key}\\b`, 'g'), value);
  }
  return result.trim();
}

function parseGenericType(type: string): { outer: string; args: string[] } {
  const genericMatch = /^([\w.$]+)\s*<\s*([\s\S]+)\s*>$/.exec(type);
  if (!genericMatch) {
    return { outer: (type.split('.').pop() ?? type).trim(), args: [] };
  }
  const rawOuter = (genericMatch[1] ?? '').split('.').pop() ?? '';
  return { outer: rawOuter.trim(), args: splitTopLevel(genericMatch[2] ?? '') };
}

function dtoSchema(
  dto: DtoDef,
  registry: Map<string, DtoDef>,
  depth: number,
  seen: Set<string>,
  typeEnv: Map<string, string>,
  genericArgs: string[],
): JsonSchema {
  if (dto.enumValues && dto.enumValues.length > 0) {
    return { type: 'string', enum: dto.enumValues };
  }
  if (seen.has(dto.name)) return { type: 'object' };
  const nextSeen = new Set(seen);
  nextSeen.add(dto.name);
  const env = new Map<string, string>();
  for (let i = 0; i < (dto.typeParams?.length ?? 0); i += 1) {
    const paramName = dto.typeParams?.[i] ?? '';
    const argRaw = genericArgs[i] ?? '';
    if (paramName) env.set(paramName, resolveTypeArg(argRaw, typeEnv));
  }
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  const addFieldsOf = (
    current: DtoDef,
    currentEnv: Map<string, string>,
    inherited: Set<string>,
  ) => {
    for (const parentType of current.extends ?? []) {
      const normalizedParent = normalizeJavaType(parentType);
      const { outer: parentName, args: parentArgs } = parseGenericType(normalizedParent);
      const parentDto = registry.get(parentName);
      if (!parentDto || inherited.has(parentDto.name)) continue;
      inherited.add(parentDto.name);
      const parentEnv = new Map<string, string>();
      for (let i = 0; i < (parentDto.typeParams?.length ?? 0); i += 1) {
        const paramName = parentDto.typeParams?.[i] ?? '';
        const argRaw = parentArgs[i] ?? '';
        if (paramName) parentEnv.set(paramName, resolveTypeArg(argRaw, currentEnv));
      }
      addFieldsOf(parentDto, parentEnv, inherited);
    }
    for (const field of current.fields) {
      const fieldType = normalizeJavaType(field.type);
      let schema = field.schema;
      const fieldBase = parseGenericType(fieldType).outer;
      const needsResolve =
        currentEnv.has(fieldBase) ||
        currentEnv.has(fieldType) ||
        Object.keys(schema).length === 0 ||
        /<[^>]*[A-Z][^>]*>/.test(fieldType);
      if (needsResolve) {
        schema = mapJavaType(field.type, registry, depth + 1, nextSeen, currentEnv);
      }
      if (field.flatten && isPlainObject(schema.properties)) {
        Object.assign(properties, schema.properties as Record<string, JsonSchema>);
        if (Array.isArray(schema.required)) {
          for (const req of schema.required) {
            if (typeof req === 'string' && !required.includes(req)) required.push(req);
          }
        }
        continue;
      }
      if (Object.keys(schema).length === 0) continue;
      properties[field.jsonName] = schema;
      if (field.required) required.push(field.jsonName);
    }
  };
  addFieldsOf(dto, env, new Set([dto.name]));
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function resolveTypeArg(argRaw: string, env: Map<string, string>): string {
  const trimmed = argRaw.trim();
  if (env.has(trimmed)) return env.get(trimmed) ?? trimmed;
  return substituteType(trimmed, env);
}

function mapJavaType(
  rawType: string,
  registry: Map<string, DtoDef>,
  depth = 0,
  seen: Set<string> = new Set(),
  typeEnv: Map<string, string> = new Map(),
): JsonSchema {
  const type = normalizeJavaType(rawType);
  if (!type || depth > 8) return {};
  if (typeEnv.has(type))
    return mapJavaType(typeEnv.get(type) ?? '', registry, depth, seen, new Map());
  if (type.startsWith('?')) {
    if (/\bextends\s+/.test(type)) {
      return mapJavaType(type.replace(/^\?\s*extends\s+/, ''), registry, depth, seen, typeEnv);
    }
    return {};
  }
  if (type.endsWith('[]')) {
    const item = type.slice(0, -2).trim();
    if (item === 'byte') return { type: 'string', format: 'binary' };
    return { type: 'array', items: mapJavaType(item, registry, depth + 1, seen, typeEnv) };
  }
  const { outer, args: genericArgs } = parseGenericType(type);
  const lower = outer.toLowerCase();
  if (typeEnv.has(outer) && genericArgs.length === 0) {
    return mapJavaType(typeEnv.get(outer) ?? '', registry, depth, seen, new Map());
  }
  if (['optional', 'mono', 'flux'].includes(lower)) {
    return genericArgs[0] ? mapJavaType(genericArgs[0], registry, depth, seen, typeEnv) : {};
  }
  if (
    ['list', 'arraylist', 'set', 'hashset', 'collection', 'iterable', 'page', 'slice'].includes(
      lower,
    )
  ) {
    return {
      type: 'array',
      items: genericArgs[0] ? mapJavaType(genericArgs[0], registry, depth + 1, seen, typeEnv) : {},
    };
  }
  if (['map', 'hashmap', 'linkedhashmap', 'json', 'jsonnode', 'jsonobject'].includes(lower)) {
    const valueType = genericArgs[1] ?? genericArgs[0];
    return {
      type: 'object',
      ...(valueType
        ? { additionalProperties: mapJavaType(valueType, registry, depth + 1, seen, typeEnv) }
        : { additionalProperties: true }),
    };
  }
  if (['string', 'charsequence', 'char', 'character'].includes(lower)) return { type: 'string' };
  if (lower === 'uuid') return { type: 'string', format: 'uuid' };
  if (['date', 'localdate'].includes(lower)) return { type: 'string', format: 'date' };
  if (
    [
      'localdatetime',
      'offsetdatetime',
      'instant',
      'timestamp',
      'datetime',
      'zoneddatetime',
    ].includes(lower)
  ) {
    return { type: 'string', format: 'date-time' };
  }
  if (['byte', 'bytes'].includes(lower)) return { type: 'string', format: 'byte' };
  if (
    ['int', 'integer', 'long', 'short', 'biginteger', 'uint', 'ulong', 'number'].includes(lower)
  ) {
    return lower === 'int' || lower === 'integer'
      ? { type: 'integer', format: 'int32' }
      : { type: 'integer' };
  }
  if (['float', 'double', 'bigdecimal', 'real'].includes(lower)) return { type: 'number' };
  if (['boolean', 'bool'].includes(lower)) return { type: 'boolean' };
  if (['void', 'unit', 'nothing'].includes(lower)) return {};
  if (lower === 'object' || lower === 'any') return {};
  const dto = registry.get(outer);
  if (dto) {
    return dtoSchema(dto, registry, depth, seen, typeEnv, genericArgs);
  }
  if (PAGE_WRAPPERS.has(lower) && genericArgs.length === 1) {
    return {
      type: 'object',
      properties: {
        list: {
          type: 'array',
          items: mapJavaType(genericArgs[0] ?? '', registry, depth + 1, seen, typeEnv),
        },
        total: { type: 'integer' },
      },
    };
  }
  if (KNOWN_WRAPPERS.has(lower)) {
    if (genericArgs.length === 1) {
      return mapJavaType(genericArgs[0] ?? '', registry, depth, seen, typeEnv);
    }
    if (genericArgs.length > 1) {
      return {
        type: 'object',
        properties: {
          data: mapJavaType(genericArgs[1] ?? '', registry, depth + 1, seen, typeEnv),
          list: mapJavaType(genericArgs[0] ?? '', registry, depth + 1, seen, typeEnv),
        },
      };
    }
    return {};
  }
  // Unknown external generic wrapper: best-effort use its single type argument.
  if (genericArgs.length === 1) {
    return mapJavaType(genericArgs[0] ?? '', registry, depth, seen, typeEnv);
  }
  return {};
}

interface TypeGap {
  code: string;
  message: string;
}

interface JavaTypeResolution {
  schema: JsonSchema;
  kind: 'none' | 'json' | 'unknown';
  gaps: TypeGap[];
}

const COLLECTION_TYPES = new Set([
  'list',
  'arraylist',
  'linkedlist',
  'set',
  'hashset',
  'linkedhashset',
  'treeset',
  'collection',
  'iterable',
  'sequence',
]);

const MAP_TYPES = new Set([
  'map',
  'hashmap',
  'linkedhashmap',
  'treemap',
  'concurrenthashmap',
  'multivaluemap',
]);

const DYNAMIC_TYPES = new Set([
  'object',
  'any',
  'jsonnode',
  'jsonobject',
  'jsonarray',
  'objectnode',
  'arraynode',
  'json',
]);

const PRIMITIVE_TYPES = new Set([
  'string',
  'charsequence',
  'char',
  'character',
  'uuid',
  'date',
  'localdate',
  'localdatetime',
  'offsetdatetime',
  'instant',
  'timestamp',
  'datetime',
  'zoneddatetime',
  'byte',
  'bytes',
  'int',
  'integer',
  'long',
  'short',
  'biginteger',
  'uint',
  'ulong',
  'number',
  'float',
  'double',
  'bigdecimal',
  'real',
  'boolean',
  'bool',
]);

function rawGenericGap(outer: string): TypeGap {
  return {
    code: 'raw-generic',
    message: `泛型类型 ${outer} 缺少类型参数，无法确定内部结构`,
  };
}

function resolveJavaType(
  rawType: string,
  registry: Map<string, DtoDef>,
  depth = 0,
  typeEnv: Map<string, string> = new Map(),
): JavaTypeResolution {
  const type = normalizeJavaType(rawType);
  if (!type || depth > 8) {
    return {
      schema: {},
      kind: 'unknown',
      gaps: [{ code: 'response-unresolved', message: '未能解析类型结构' }],
    };
  }
  if (type === '?') {
    return {
      schema: {},
      kind: 'unknown',
      gaps: [{ code: 'raw-generic', message: '类型使用通配符 ?，无法确定具体结构' }],
    };
  }
  if (typeEnv.size > 0) {
    const substituted = substituteType(type, typeEnv);
    if (substituted !== type) {
      return resolveJavaType(substituted, registry, depth, new Map());
    }
  }
  if (type.startsWith('?')) {
    if (/\bextends\s+/.test(type)) {
      return resolveJavaType(type.replace(/^\?\s*extends\s+/, ''), registry, depth);
    }
    return {
      schema: {},
      kind: 'unknown',
      gaps: [{ code: 'raw-generic', message: '类型使用通配符，无法确定具体结构' }],
    };
  }
  if (type.endsWith('[]')) {
    const itemType = type.slice(0, -2).trim();
    if (itemType === 'byte')
      return { schema: { type: 'string', format: 'binary' }, kind: 'json', gaps: [] };
    const item = resolveJavaType(itemType, registry, depth + 1, typeEnv);
    const schema: JsonSchema = { type: 'array', items: item.schema };
    if (item.kind === 'none') return { schema, kind: 'json', gaps: [] };
    return { schema, kind: item.kind === 'unknown' ? 'unknown' : 'json', gaps: item.gaps };
  }
  const { outer, args: genericArgs } = parseGenericType(type);
  const lower = outer.toLowerCase();
  const rawNoArgs = genericArgs.length === 0;
  if (['void', 'unit', 'nothing', 'never'].includes(lower)) {
    return { schema: {}, kind: 'none', gaps: [] };
  }
  if (
    ['optional', 'mono', 'completablefuture', 'future', 'deferredresult', 'callable'].includes(
      lower,
    )
  ) {
    if (rawNoArgs) return { schema: {}, kind: 'unknown', gaps: [rawGenericGap(outer)] };
    return resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
  }
  if (lower === 'flux') {
    if (rawNoArgs) return { schema: {}, kind: 'unknown', gaps: [rawGenericGap(outer)] };
    const inner = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
    if (inner.kind === 'none') return { schema: {}, kind: 'none', gaps: [] };
    const schema: JsonSchema = { type: 'array', items: inner.schema };
    return { schema, kind: inner.kind === 'unknown' ? 'unknown' : 'json', gaps: inner.gaps };
  }
  if (COLLECTION_TYPES.has(lower) || ['page', 'slice'].includes(lower)) {
    if (rawNoArgs) {
      return {
        schema: { type: 'array', items: {} },
        kind: 'unknown',
        gaps: [rawGenericGap(outer)],
      };
    }
    const item = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
    if (item.kind === 'none') {
      return { schema: { type: 'array', items: {} }, kind: 'json', gaps: [] };
    }
    const schema: JsonSchema = { type: 'array', items: item.schema };
    return { schema, kind: item.kind === 'unknown' ? 'unknown' : 'json', gaps: item.gaps };
  }
  if (MAP_TYPES.has(lower)) {
    if (rawNoArgs) {
      return {
        schema: { type: 'object', additionalProperties: true },
        kind: 'unknown',
        gaps: [rawGenericGap(outer)],
      };
    }
    const valueType = genericArgs[1] ?? genericArgs[0] ?? '';
    const value = resolveJavaType(valueType, registry, depth + 1, typeEnv);
    if (value.kind === 'none') {
      return { schema: { type: 'object' }, kind: 'json', gaps: [] };
    }
    const schema: JsonSchema = {
      type: 'object',
      ...(Object.keys(value.schema).length > 0
        ? { additionalProperties: value.schema }
        : { additionalProperties: true }),
    };
    return { schema, kind: value.kind === 'unknown' ? 'unknown' : 'json', gaps: value.gaps };
  }
  if (DYNAMIC_TYPES.has(lower)) {
    return {
      schema:
        lower === 'object' || lower === 'any' ? {} : { type: 'object', additionalProperties: true },
      kind: 'unknown',
      gaps: [
        { code: 'dynamic-type', message: `类型 ${outer} 为动态 JSON/通用结构，无法确定具体字段` },
      ],
    };
  }
  if (PRIMITIVE_TYPES.has(lower)) {
    return {
      schema: mapJavaType(outer, registry, depth),
      kind: 'json',
      gaps: [],
    };
  }
  const dto = registry.get(outer);
  if (dto) {
    if ((dto.typeParams?.length ?? 0) > 0 && genericArgs.length === 0) {
      return { schema: {}, kind: 'unknown', gaps: [rawGenericGap(outer)] };
    }
    return {
      schema: dtoSchema(dto, registry, depth, new Set(), typeEnv, genericArgs),
      kind: 'json',
      gaps: [],
    };
  }
  if (PAGE_WRAPPERS.has(lower)) {
    if (rawNoArgs) return { schema: {}, kind: 'unknown', gaps: [rawGenericGap(outer)] };
    const inner = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        list: { type: 'array', items: inner.schema },
        total: { type: 'integer' },
      },
    };
    if (inner.kind === 'none') return { schema: { type: 'object' }, kind: 'json', gaps: [] };
    return { schema, kind: inner.kind === 'unknown' ? 'unknown' : 'json', gaps: inner.gaps };
  }
  if (KNOWN_WRAPPERS.has(lower)) {
    if (rawNoArgs) return { schema: {}, kind: 'unknown', gaps: [rawGenericGap(outer)] };
    if (genericArgs.length === 1) {
      const inner = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
      if (inner.kind === 'none') return { schema: {}, kind: 'none', gaps: [] };
      return inner;
    }
    const first = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
    const second = resolveJavaType(genericArgs[1] ?? '', registry, depth + 1, typeEnv);
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        data: second.schema,
        list: first.schema,
      },
    };
    const gaps = [...first.gaps, ...second.gaps];
    if (first.kind === 'unknown' || second.kind === 'unknown') {
      return { schema, kind: 'unknown', gaps };
    }
    return { schema, kind: 'json', gaps };
  }
  if (genericArgs.length === 1) {
    const inner = resolveJavaType(genericArgs[0] ?? '', registry, depth + 1, typeEnv);
    const gaps: TypeGap[] = [
      {
        code: 'external-wrapper',
        message: `外部包装类 ${outer} 未在仓库中定义，已按泛型参数 ${genericArgs[0]} 近似展开`,
      },
      ...inner.gaps,
    ];
    if (inner.kind === 'none') return { schema: {}, kind: 'none', gaps };
    return { schema: inner.schema, kind: inner.kind === 'unknown' ? 'unknown' : 'json', gaps };
  }
  if (genericArgs.length > 1) {
    return {
      schema: {},
      kind: 'unknown',
      gaps: [
        {
          code: 'external-wrapper',
          message: `外部包装类 ${outer} 未在仓库中定义，且包含多个泛型参数，无法解析其结构`,
        },
      ],
    };
  }
  return {
    schema: {},
    kind: 'unknown',
    gaps: [
      {
        code: 'external-type',
        message: `类型 ${outer} 未在仓库中找到定义（可能来自外部依赖），无法解析字段`,
      },
    ],
  };
}

const SKIPPED_NEW_TYPES = new Set([
  'responseentity',
  'result',
  'commonresult',
  'apiresult',
  'apiresponse',
  'ajaxresult',
  'r',
  'arraylist',
  'linkedlist',
  'hashmap',
  'hashset',
  'linkedhashmap',
  'string',
  'stringbuilder',
  'object',
  'exception',
  'runtimeexception',
  'illegalargumentexception',
  'date',
  'localdate',
  'localdatetime',
  'bigdecimal',
  'optional',
  'mono',
  'flux',
  'page',
  'list',
  'set',
  'map',
]);

function inferReturnTypeFromBody(
  bodyText: string,
  registry: Map<string, DtoDef>,
  returnOuter: string,
): { name: string; resolution: JavaTypeResolution } | null {
  if (!bodyText) return null;
  const cleaned = bodyText.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  const returnStatements = [...cleaned.matchAll(/\breturn\b([^;]*);/g)].map(
    (match) => match[1] ?? '',
  );
  const tryName = (rawName: string): { name: string; resolution: JavaTypeResolution } | null => {
    const name = rawName.split('.').pop() ?? '';
    if (!name || name === returnOuter || SKIPPED_NEW_TYPES.has(name.toLowerCase())) return null;
    if (!registry.has(name)) return null;
    const resolution = resolveJavaType(name, registry);
    if (resolution.kind !== 'json' || Object.keys(resolution.schema).length === 0) return null;
    return { name, resolution };
  };
  for (const statement of returnStatements) {
    for (const match of statement.matchAll(/\bnew\s+([A-Z][\w.$]*)/g)) {
      const found = tryName(match[1] ?? '');
      if (found) return found;
    }
  }
  for (const statement of returnStatements) {
    const identifiers = [...statement.matchAll(/\b([a-z_][A-Za-z0-9_]*)\b/g)].map(
      (match) => match[1] ?? '',
    );
    for (const identifier of identifiers) {
      const declaration = new RegExp(`\\b([A-Z][\\w.$]*)\\s*(?:<[^>]*>)?\\s+${identifier}\\b`).exec(
        cleaned,
      );
      const found = tryName(declaration?.[1] ?? '');
      if (found) return found;
    }
  }
  for (const match of cleaned.matchAll(/\bnew\s+([A-Z][\w.$]*)/g)) {
    const found = tryName(match[1] ?? '');
    if (found) return found;
  }
  return null;
}

function parseDtoFields(body: string, registry: Map<string, DtoDef>, kotlin: boolean): FieldDef[] {
  const fields: FieldDef[] = [];
  const fieldRegex =
    /((?:@[\w.]+(?:\s*\([^)]*\))?\s*)*)(?:(?:private|protected|public|static|final|transient|volatile|readonly|lateinit|override)\s+)*(?:val\s+|var\s+)?([A-Za-z_][\w.$<>?,|&[\]\s]*?)\s+([A-Za-z_]\w*)\s*(?::\s*([\w.$<>?,|\s]+?))?\s*(?:=\s*[^;\n]+)?[;,\n]/g;
  let match: RegExpExecArray | null;
  while ((match = fieldRegex.exec(body))) {
    const annotations = match[1] ?? '';
    let type = (kotlin ? match[4] : match[2]) ?? '';
    const name = match[3] ?? '';
    if (!name || !type) continue;
    if (
      /^(return|throw|new|package|import|class|interface|enum|fun|function|if|for|while|when|else)\b/.test(
        name,
      )
    )
      continue;
    if (type.includes('(') || type.includes(')')) continue;
    type = type.trim();
    if (!/^[A-Za-z_$][\w.$<>?,|&[\]\s]*$/.test(type)) continue;
    const beforeType = (kotlin ? match[2] : '').trim();
    if (!kotlin && beforeType && /^(public|private|protected)$/.test(beforeType)) continue;
    const optional =
      type.endsWith('?') ||
      /\bOptional</.test(type) ||
      /=\s*/.test(match[0]) ||
      hasAnnotation(annotations, 'Nullable');
    let required =
      /@(?:NotNull|NotBlank|NotEmpty|Required|Min|Max|Size|Pattern|Email|DecimalMin|DecimalMax|Positive|Negative|JsonProperty\s*\([^)]*required\s*=\s*true)\b/.test(
        annotations,
      );
    if (/@(?:Nullable)\b/.test(annotations)) required = false;
    if (optional && !/@(?:NotNull|NotBlank|NotEmpty|Required)\b/.test(annotations)) {
      required = false;
    }
    const schema: JsonSchema = mapJavaType(type, registry);
    const jsonProp = unquote(annotationArg(annotations, 'JsonProperty'));
    const apiModel = unquote(annotationArg(annotations, 'ApiModelProperty'));
    const schemaAnn = annotationArg(annotations, 'Schema');
    const description =
      apiModel || unquote(/description\s*=\s*("([^"]*)")/.exec(schemaAnn)?.[1]) || undefined;
    if (description) schema.description = description;
    const sizeArgs = annotationArg(annotations, 'Size');
    if (sizeArgs) {
      const min = /min\s*=\s*(\d+)/.exec(sizeArgs)?.[1];
      const max = /max\s*=\s*(\d+)/.exec(sizeArgs)?.[1];
      if (schema.type === 'string') {
        if (min) schema.minLength = Number(min);
        if (max) schema.maxLength = Number(max);
      } else if (schema.type === 'array') {
        if (min) schema.minItems = Number(min);
        if (max) schema.maxItems = Number(max);
      }
    }
    const min = /@Min\s*\(\s*(\d+)/.exec(annotations)?.[1];
    const max = /@Max\s*\(\s*(\d+)/.exec(annotations)?.[1];
    if (schema.type === 'integer' || schema.type === 'number') {
      if (min) schema.minimum = Number(min);
      if (max) schema.maximum = Number(max);
    }
    const pattern = /@Pattern\s*\([^)]*regexp\s*=\s*"([^"]*)"/.exec(annotations)?.[1];
    if (pattern && schema.type === 'string') schema.pattern = pattern;
    if (/@Email\b/.test(annotations)) schema.format = 'email';
    if (hasAnnotation(annotations, 'JsonIgnore')) continue;
    const flatten = /@JsonUnwrapped\b/.test(annotations);
    fields.push({
      name,
      jsonName: jsonProp || name,
      type,
      required,
      schema,
      description,
      flatten,
    });
  }
  return fields;
}

function parseTypeParams(rawHeader: string): string[] {
  const match = /^\s*<([^>]*)>/.exec(rawHeader);
  if (!match?.[1]) return [];
  return splitTopLevel(match[1])
    .map((part) => (part.trim().split(/\s+/)[0] ?? '').trim())
    .filter((name) => /^[A-Z]\w*$/.test(name));
}

function parseExtends(rawHeader: string, kotlin: boolean): string[] {
  let rest = rawHeader.replace(/^\s*<[^>]*>/, '').trim();
  if (kotlin) {
    if (rest.startsWith('(')) {
      const close = findMatching(rest, 0, '(', ')');
      rest = close >= 0 ? rest.slice(close + 1).trim() : rest;
    }
    const colonIndex = rest.indexOf(':');
    if (colonIndex < 0) return [];
    const clause = rest.slice(colonIndex + 1).split(/\bwhere\b/)[0] ?? '';
    const parents = splitTopLevel(clause)
      .map((part) =>
        part
          .trim()
          .replace(/\([\s\S]*$/, '')
          .trim(),
      )
      .filter((part) => /^[A-Z][\w.$]*(?:\s*<[\s\S]*>)?$/.test(part));
    return parents.slice(0, 1);
  }
  const extendsMatch = /\bextends\s+([\s\S]+?)(?:\bimplements\b|$)/.exec(rest);
  if (!extendsMatch?.[1]) return [];
  return splitTopLevel(extendsMatch[1])
    .map((part) => part.trim())
    .filter((part) => /^[A-Z][\w.$]*(?:\s*<[\s\S]*>)?$/.test(part))
    .slice(0, 1);
}

function collectDtos(files: RepoFile[], registry: Map<string, DtoDef>): void {
  const javaOrKt = files.filter((file) => /\.(java|kt|kts)$/i.test(file.path));
  for (const file of javaOrKt) {
    const source = stripComments(file.content);
    const kotlin = /\.kts?$/i.test(file.path);
    const enumRegex = /\benum\s+(?:class\s+)?([A-Z]\w*)[^{]*\{([^}]*)\}/g;
    for (const match of source.matchAll(enumRegex)) {
      const name = match[1];
      const values = splitTopLevel(match[2] ?? '')
        .map((item) => item.trim().split(/[\s(=]/)[0] ?? '')
        .filter((item) => /^[A-Za-z_]\w*$/.test(item));
      if (name) registry.set(name, { name, fields: [], enumValues: values });
    }
    const recordRegex = /\brecord\s+([A-Z]\w*)\s*(<[^>]*>)?\s*\(/g;
    for (const match of source.matchAll(recordRegex)) {
      const name = match[1];
      if (!name) continue;
      const openIndex = (match.index ?? 0) + match[0].length - 1;
      const closeIndex = findMatching(source, openIndex, '(', ')');
      if (closeIndex < 0) continue;
      const params = splitTopLevel(source.slice(openIndex + 1, closeIndex));
      const fields: FieldDef[] = [];
      for (const param of params) {
        const annotations = [...param.matchAll(/@[\w.]+(?:\s*\([^)]*\))?/g)]
          .map((m) => m[0])
          .join(' ');
        const cleaned = param.replace(/@[\w.]+(?:\s*\([^)]*\))?/g, '').trim();
        const matchField = /^(?:final\s+)?([\w.$<>?,|&[\]\s]+?)\s+([A-Za-z_]\w*)$/.exec(cleaned);
        if (!matchField) continue;
        const type = matchField[1]?.trim() ?? '';
        const fieldName = matchField[2] ?? '';
        const optional = type.endsWith('?') || hasAnnotation(annotations, 'Nullable');
        const schema = mapJavaType(type, registry);
        const jsonProp = unquote(annotationArg(annotations, 'JsonProperty'));
        const required =
          !optional &&
          /@(?:NotNull|NotBlank|NotEmpty|Required|Min|Max|Size|Pattern|Email|DecimalMin|DecimalMax|Positive|Negative)\b/.test(
            annotations,
          );
        fields.push({
          name: fieldName,
          jsonName: jsonProp || fieldName,
          type,
          required,
          schema,
        });
      }
      const typeParams = parseTypeParams(match[2] ?? '');
      registry.set(name, { name, fields, ...(typeParams.length > 0 ? { typeParams } : {}) });
    }
    const classRegex = /(?:data\s+)?class\s+([A-Z]\w*)\b([^{]*)\{/g;
    for (const match of source.matchAll(classRegex)) {
      const name = match[1];
      if (!name) continue;
      const openIndex = (match.index ?? 0) + match[0].length - 1;
      const closeIndex = findMatching(source, openIndex);
      if (closeIndex < 0) continue;
      const body = source.slice(openIndex + 1, closeIndex);
      const header = match[2] ?? '';
      const typeParams = parseTypeParams(header);
      const extendsTypes = parseExtends(header, kotlin);
      let fields: FieldDef[] = [];
      const ctorOpen = header.indexOf('(');
      const ctorClose = ctorOpen >= 0 ? findMatching(header, ctorOpen, '(', ')') : -1;
      const primaryCtor =
        ctorOpen >= 0 && ctorClose > ctorOpen ? header.slice(ctorOpen + 1, ctorClose) : '';
      if (kotlin && primaryCtor) {
        for (const param of splitTopLevel(primaryCtor)) {
          const annotations = [...param.matchAll(/@[\w.]+(?:\s*\([^)]*\))?/g)]
            .map((m) => m[0])
            .join(' ');
          const cleaned = param.replace(/@[\w.]+(?:\s*\([^)]*\))?/g, '').trim();
          const m =
            /^(?:(?:private|public|protected|val|var)\s+)*([A-Za-z_][\w.$<>?,|&[\]\s]*?)\s*:\s*([\w.$<>?,|&[\]\s]+?)(?:\s*=\s*(.+))?$/.exec(
              cleaned,
            );
          if (!m) continue;
          const fieldName = m[1] ?? '';
          const type = (m[2] ?? '').trim();
          const optional =
            type.endsWith('?') || Boolean(m[3]) || hasAnnotation(annotations, 'Nullable');
          const schema = mapJavaType(type, registry);
          const jsonProp = unquote(annotationArg(annotations, 'JsonProperty'));
          fields.push({
            name: fieldName,
            jsonName: jsonProp || fieldName,
            type,
            required: !optional,
            schema,
          });
        }
      }
      if (fields.length === 0) {
        fields = parseDtoFields(body, registry, kotlin);
      }
      if (
        fields.length > 0 ||
        extendsTypes.length > 0 ||
        /(?:BaseModel|DTO|Dto|Request|Response|VO|Entity|Model)/.test(name)
      ) {
        registry.set(name, {
          name,
          fields,
          ...(typeParams.length > 0 ? { typeParams } : {}),
          ...(extendsTypes.length > 0 ? { extends: extendsTypes } : {}),
        });
      }
    }
  }
}

function paramFromAnnotation(
  annotations: string,
  type: string,
  name: string,
  location: 'path' | 'query' | 'header' | 'cookie',
  registry: Map<string, DtoDef>,
  defaultRequired: boolean,
): NormalizedParameter {
  const annName =
    location === 'path'
      ? 'PathVariable'
      : location === 'query'
        ? 'RequestParam'
        : location === 'header'
          ? 'RequestHeader'
          : 'CookieValue';
  const args = annotationArg(annotations, annName);
  const explicitName = unquote(/^\s*(?:value\s*=\s*)?["']([^"']+)["']/.exec(args)?.[1]);
  const alias = unquote(/alias\s*=\s*["']([^"']+)["']/.exec(args)?.[1]);
  const finalName = explicitName || alias || name;
  const required =
    location === 'path'
      ? true
      : /required\s*=\s*false/.test(args)
        ? false
        : /required\s*=\s*true/.test(args)
          ? true
          : /defaultValue\s*=/.test(args)
            ? false
            : defaultRequired;
  const schema = mapJavaType(type, registry);
  const description = unquote(/description\s*=\s*"([^"]*)"/.exec(args)?.[1]);
  return {
    name: finalName,
    in: location,
    required,
    ...(description ? { description } : {}),
    schema,
  };
}

function mappingMethods(annotationName: string, args: string): string[] {
  const lower = annotationName.toLowerCase();
  if (lower === 'getmapping' || lower === 'get') return ['GET'];
  if (lower === 'postmapping' || lower === 'post') return ['POST'];
  if (lower === 'putmapping' || lower === 'put') return ['PUT'];
  if (lower === 'patchmapping' || lower === 'patch') return ['PATCH'];
  if (lower === 'deletemapping' || lower === 'delete') return ['DELETE'];
  if (lower === 'requestmapping' || lower === 'route') {
    const methods = [...args.matchAll(/RequestMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/g)]
      .map((m) => m[1] ?? '')
      .filter(Boolean);
    if (methods.length > 0) return [...new Set(methods)];
    return ['GET'];
  }
  return [];
}

interface ControllerInfo {
  file: RepoFile;
  source: string;
  className: string;
  prefix: string;
  body: string;
  classAnnotations: string;
  classBodyStart: number;
}

function parseController(file: RepoFile, source: string): ControllerInfo | null {
  const classRegex =
    /((?:@[\w.]+(?:\s*\([^)]*\))?\s*)*)(?:public\s+|abstract\s+|final\s+|open\s+|data\s+)*(?:class|interface)\s+([A-Z]\w*)\b[^{]*\{/g;
  for (const match of source.matchAll(classRegex)) {
    const classAnnotations = match[1] ?? '';
    const className = match[2] ?? '';
    if (!/(?:RestController|Controller|RequestMapping|Path)\b/.test(classAnnotations)) continue;
    const openIndex = (match.index ?? 0) + match[0].length - 1;
    const closeIndex = findMatching(source, openIndex);
    if (closeIndex < 0) continue;
    const body = source.slice(openIndex + 1, closeIndex);
    const requestMapping = annotationArg(classAnnotations, 'RequestMapping');
    const jaxPath = unquote(annotationArg(classAnnotations, 'Path'));
    const mapped = findAnnotationStrings(requestMapping, ['value', 'path'])[0] ?? jaxPath;
    return {
      file,
      source,
      className,
      prefix: mapped ? normalizeAnalyzedPath(mapped.startsWith('/') ? mapped : `/${mapped}`) : '',
      body,
      classAnnotations,
      classBodyStart: openIndex + 1,
    };
  }
  return null;
}

function toEndpointGaps(target: EndpointGap['target'], gaps: TypeGap[]): EndpointGap[] {
  const seen = new Set<string>();
  const result: EndpointGap[] = [];
  for (const gap of gaps) {
    const code =
      target === 'request' && gap.code === 'dynamic-type' ? 'dynamic-request-body' : gap.code;
    const key = `${target}:${code}:${gap.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ target, code, message: gap.message });
  }
  return result;
}

function detectDynamicBodyRead(paramText: string, methodBody: string): boolean {
  if (
    /\b(?:HttpServletRequest|ServerHttpRequest|ServerWebExchange|InputStream|Reader)\b/.test(
      paramText,
    )
  ) {
    return true;
  }
  return /\b(?:getInputStream|getReader|readTree|parseObject|parseArray)\s*\(/.test(methodBody);
}

function analyzeController(
  controller: ControllerInfo,
  registry: Map<string, DtoDef>,
): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const { body, source, file, classAnnotations, classBodyStart } = controller;
  const annToken = String.raw`@[\w.]+(?:\s*\((?:[^()"']|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\([^()]*\))*\))?`;
  const methodRegex = new RegExp(
    `((?:${annToken}\\s*)+)(?:(?:public|protected|private|static|final|synchronized|abstract|override|open|suspend)\\s+)*(?:fun\\s+)?(?:<[^>]+>\\s+)?([A-Za-z_][\\w.$<>?,|&\\[\\]\\s]*?)\\s+([A-Za-z_]\\w*)\\s*\\(`,
    'g',
  );
  for (const match of body.matchAll(methodRegex)) {
    const annotations = match[1] ?? '';
    const returnType = (match[2] ?? '').trim();
    const _methodName = match[3] ?? '';
    const annotationList = parseAnnotations(annotations);
    const mapping = annotationList.find((ann) =>
      /^(?:Get|Post|Put|Patch|Delete|Request)Mapping$|^(?:GET|POST|PUT|PATCH|DELETE)$|^Path$/i.test(
        ann.name,
      ),
    );
    if (!mapping) continue;
    const paramOpen = (match.index ?? 0) + match[0].length - 1;
    const paramClose = findMatching(body, paramOpen, '(', ')');
    if (paramClose < 0) continue;
    const paramText = body.slice(paramOpen + 1, paramClose);
    const methodTail = body.slice(paramClose + 1);
    const braceRel = methodTail.indexOf('{');
    const semiRel = methodTail.indexOf(';');
    let methodBody = '';
    if (braceRel >= 0 && (semiRel < 0 || braceRel < semiRel)) {
      const open = paramClose + 1 + braceRel;
      const close = findMatching(body, open, '{', '}');
      if (close > open) methodBody = body.slice(open + 1, close);
    }
    const mappingArgs = mapping.args;
    const paths = findAnnotationStrings(mappingArgs, ['value', 'path']);
    const subPaths = paths.length > 0 ? paths : mapping.name.toLowerCase() === 'path' ? [''] : [''];
    let methods = mappingMethods(mapping.name, mappingArgs);
    // JAX-RS @Path on method is combined with the HTTP-method annotation.
    const httpMethodAnn = annotationList.find((ann) =>
      /^(?:GET|POST|PUT|PATCH|DELETE)$/i.test(ann.name),
    );
    if (httpMethodAnn) methods = [httpMethodAnn.name.toUpperCase()];
    if (methods.length === 0) methods = ['GET'];

    const summary =
      unquote(/@Operation\b[^)]*summary\s*=\s*"([^"]*)"/.exec(annotations)?.[1] ?? '') ||
      unquote(/@ApiOperation\s*\(\s*(?:value\s*=\s*)?"([^"]*)"/.exec(annotations)?.[1] ?? '') ||
      undefined;
    const operationId =
      unquote(/@Operation\b[^)]*operationId\s*=\s*"([^"]*)"/.exec(annotations)?.[1] ?? '') ||
      undefined;
    const tagMatch = /@Tag\s*\([^)]*name\s*=\s*"([^"]*)"/.exec(annotations)?.[1];
    const consumesArgs =
      annotationArg(annotations, 'PostMapping') +
      annotationArg(annotations, 'PutMapping') +
      annotationArg(annotations, 'PatchMapping') +
      annotationArg(annotations, 'RequestMapping');
    const consumes =
      /MediaType\.MULTIPART_FORM_DATA_VALUE/.test(consumesArgs) ||
      /multipart\/form-data/.test(consumesArgs)
        ? 'multipart/form-data'
        : /application\/x-www-form-urlencoded/.test(consumesArgs)
          ? 'application/x-www-form-urlencoded'
          : undefined;
    const requiresAuth =
      /@(?:PreAuthorize|Secured|RequiresPermissions|RequiresRoles|SaCheckLogin|SaCheckPermission|Authenticated|RolesAllowed|PermissionsAllowed|SecurityRequirement)\b/.test(
        annotations,
      ) ||
      /@(?:PreAuthorize|Secured|RequiresPermissions|SaCheckLogin|Authenticated|SecurityRequirement)\b/.test(
        classAnnotations,
      );
    const responseStatus =
      /@ResponseStatus\s*\([^)]*?(?:value\s*=\s*)?(?:HttpStatus\.)?(CREATED|ACCEPTED|NO_CONTENT|OK)/.exec(
        annotations,
      );
    const explicitCode = responseStatus?.[1]
      ? { CREATED: 201, ACCEPTED: 202, NO_CONTENT: 204, OK: 200 }[responseStatus[1]]
      : undefined;

    for (const rawSubPath of subPaths.length > 0 ? subPaths : ['']) {
      const fullPath = normalizeAnalyzedPath(joinRoutePath(controller.prefix, rawSubPath));
      const existingPathParams = pathParameters(fullPath);
      const pathNames = new Set(existingPathParams.map((param) => param.name));
      for (const method of methods) {
        const parameters = new Map<string, NormalizedParameter>(
          existingPathParams.map((param) => [`${param.in}:${param.name}`, param]),
        );
        let requestSchema: JsonSchema | undefined;
        let requestContentType: string | undefined;
        let annotationsUsed = false;
        let multipart = consumes === 'multipart/form-data';
        const formUrlEncoded = consumes === 'application/x-www-form-urlencoded';
        let requestUnknown = false;
        let requestUnresolved = false;
        const requestGaps: EndpointGap[] = [];
        const multipartProps: Record<string, JsonSchema> = {};
        const multipartRequired = new Set<string>();
        const formProps: Record<string, JsonSchema> = {};
        const formRequired = new Set<string>();
        const params = splitTopLevel(paramText);
        for (const rawParam of params) {
          const raw = rawParam.trim();
          if (!raw) continue;
          const anns = [...raw.matchAll(/@[\w.]+(?:\s*\([^)]*\))?/g)].map((m) => m[0]).join(' ');
          const cleaned = raw
            .replace(/@[\w.]+(?:\s*\([^)]*\))?/g, '')
            .replace(/\bfinal\b/g, '')
            .trim();
          const destructured =
            /^(?:(?:private|public|protected)\s+)?([\w.$<>?,|&[\]\s]+?)\s+([A-Za-z_]\w*)(?:\s*=\s*.+)?$/.exec(
              cleaned,
            );
          if (!destructured) continue;
          let type = (destructured[1] ?? '').trim();
          let name = destructured[2] ?? '';
          // Kotlin style: name: Type
          if (cleaned.includes(':') && !cleaned.includes(' ')) {
            const parts = cleaned.split(':');
            name = (parts[0] ?? '').trim();
            type = (parts[1] ?? '').trim();
          } else if (/^[A-Za-z_]\w*\s*:\s*[\w.$<>?,|\s]+$/.test(cleaned)) {
            const parts = cleaned.split(':');
            name = (parts[0] ?? '').trim();
            type = (parts[1] ?? '').trim();
          }
          if (!name || !type) continue;
          const requestParamArgs =
            annotationArg(anns, 'RequestParam') + annotationArg(anns, 'RequestPart');
          const annotationRequired =
            !/required\s*=\s*false/.test(requestParamArgs) &&
            !/defaultValue\s*=/.test(requestParamArgs);
          const explicitParamName =
            unquote(
              /^\s*(?:value\s*=\s*)?["']([^"']+)["']/.exec(
                annotationArg(anns, 'RequestParam'),
              )?.[1],
            ) ||
            unquote(
              /^\s*(?:value\s*=\s*)?["']([^"']+)["']/.exec(annotationArg(anns, 'RequestPart'))?.[1],
            );
          const isFileType = /MultipartFile|CommonsMultipartFile|UploadedFile|\bPart\b/.test(type);
          if (isFileType) {
            multipart = true;
            const fieldName = explicitParamName || name;
            const isFileList = /^(?:List|Collection|Set|Array)\s*</.test(type.replace(/\s+/g, ' '));
            multipartProps[fieldName] = isFileList
              ? { type: 'array', items: { type: 'string', format: 'binary' } }
              : { type: 'string', format: 'binary' };
            if (annotationRequired) multipartRequired.add(fieldName);
            annotationsUsed = true;
            continue;
          }
          if (/RequestPart\b/.test(anns)) {
            multipart = true;
            const fieldName = explicitParamName || name;
            const resolved = resolveJavaType(type, registry);
            if (resolved.kind === 'unknown') {
              requestUnknown = true;
              requestGaps.push(...toEndpointGaps('request', resolved.gaps));
            }
            const schema =
              Object.keys(resolved.schema).length > 0
                ? resolved.schema
                : mapJavaType(type, registry);
            if (Object.keys(schema).length > 0) {
              multipartProps[fieldName] = schema;
              if (annotationRequired) multipartRequired.add(fieldName);
            } else if (resolved.kind !== 'none') {
              requestUnresolved = true;
            }
            annotationsUsed = true;
            continue;
          }
          if (/RequestBody\b/.test(anns)) {
            annotationsUsed = true;
            const resolved = resolveJavaType(type, registry);
            if (resolved.kind === 'none') continue;
            if (resolved.kind === 'json' && Object.keys(resolved.schema).length > 0) {
              requestSchema = resolved.schema;
              requestContentType = consumes ?? 'application/json';
              requestGaps.push(...toEndpointGaps('request', resolved.gaps));
            } else if (resolved.kind === 'unknown') {
              requestUnknown = true;
              requestContentType = consumes ?? 'application/json';
              requestGaps.push(...toEndpointGaps('request', resolved.gaps));
            } else {
              requestUnresolved = true;
              requestContentType = consumes ?? 'application/json';
            }
            continue;
          }
          if (multipart && /RequestParam\b/.test(anns)) {
            const fieldName = explicitParamName || name;
            const schema = mapJavaType(type, registry);
            if (Object.keys(schema).length > 0) {
              multipartProps[fieldName] = schema;
              if (annotationRequired) multipartRequired.add(fieldName);
            } else {
              requestUnresolved = true;
            }
            annotationsUsed = true;
            continue;
          }
          if (formUrlEncoded && /RequestParam\b/.test(anns)) {
            const fieldName = explicitParamName || name;
            const schema = mapJavaType(type, registry);
            if (Object.keys(schema).length > 0) {
              formProps[fieldName] = schema;
              if (annotationRequired) formRequired.add(fieldName);
            } else {
              requestUnresolved = true;
            }
            annotationsUsed = true;
            continue;
          }
          if (/ModelAttribute\b/.test(anns)) {
            const model = mapJavaType(type, registry);
            const props = isPlainObject(model.properties) ? model.properties : {};
            const requiredNames = new Set(Array.isArray(model.required) ? model.required : []);
            if (multipart || formUrlEncoded) {
              const targetProps = multipart ? multipartProps : formProps;
              const targetRequired = multipart ? multipartRequired : formRequired;
              for (const [propName, propSchema] of Object.entries(props)) {
                targetProps[propName] = isPlainObject(propSchema) ? propSchema : {};
                if (requiredNames.has(propName)) targetRequired.add(propName);
              }
            } else {
              for (const [propName, propSchema] of Object.entries(props)) {
                parameters.set(`query:${propName}`, {
                  name: propName,
                  in: 'query',
                  required: requiredNames.has(propName),
                  schema: isPlainObject(propSchema) ? propSchema : {},
                });
              }
            }
            annotationsUsed = true;
            continue;
          }
          if (/PathVariable\b/.test(anns)) {
            const param = paramFromAnnotation(anns, type, name, 'path', registry, true);
            parameters.set(`${param.in}:${param.name}`, param);
            pathNames.add(param.name);
            annotationsUsed = true;
            continue;
          }
          if (/RequestParam\b|RequestHeader\b|CookieValue\b/.test(anns)) {
            const location = /RequestHeader\b/.test(anns)
              ? 'header'
              : /CookieValue\b/.test(anns)
                ? 'cookie'
                : 'query';
            const param = paramFromAnnotation(
              anns,
              type,
              name,
              location,
              registry,
              location === 'query',
            );
            if (
              location === 'query' &&
              param.schema &&
              isPlainObject(param.schema) &&
              param.schema.type === 'object'
            ) {
              const props = isPlainObject(param.schema.properties) ? param.schema.properties : {};
              for (const [propName, propSchema] of Object.entries(props)) {
                parameters.set(`query:${propName}`, {
                  name: propName,
                  in: 'query',
                  required: false,
                  schema: isPlainObject(propSchema) ? propSchema : {},
                });
              }
            } else {
              parameters.set(`${param.in}:${param.name}`, param);
            }
            annotationsUsed = true;
            continue;
          }
          if (multipart) {
            const schema = mapJavaType(type, registry);
            if (isPlainObject(schema.properties)) {
              for (const [propName, propSchema] of Object.entries(schema.properties)) {
                multipartProps[propName] = isPlainObject(propSchema) ? propSchema : {};
              }
              annotationsUsed = true;
              continue;
            }
          }
          if (pathNames.has(name)) {
            parameters.set(`path:${name}`, {
              name,
              in: 'path',
              required: true,
              schema: mapJavaType(type, registry),
            });
            continue;
          }
          if (['GET', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)) {
            const schema = mapJavaType(type, registry);
            if (isPlainObject(schema.properties)) {
              for (const [propName, propSchema] of Object.entries(schema.properties)) {
                parameters.set(`query:${propName}`, {
                  name: propName,
                  in: 'query',
                  required: false,
                  schema: isPlainObject(propSchema) ? propSchema : {},
                });
              }
            } else {
              parameters.set(`query:${name}`, {
                name,
                in: 'query',
                required: false,
                schema,
              });
            }
          } else {
            const resolved = resolveJavaType(type, registry);
            if (resolved.kind === 'json' && Object.keys(resolved.schema).length > 0) {
              requestSchema = resolved.schema;
              requestContentType = consumes ?? 'application/json';
              requestGaps.push(...toEndpointGaps('request', resolved.gaps));
            } else if (resolved.kind === 'unknown') {
              requestUnknown = true;
              requestGaps.push(...toEndpointGaps('request', resolved.gaps));
            } else if (resolved.kind === 'json') {
              requestUnresolved = true;
            }
          }
        }

        if (multipart) {
          if (Object.keys(multipartProps).length > 0) {
            requestSchema = {
              type: 'object',
              properties: multipartProps,
              ...(multipartRequired.size > 0 ? { required: [...multipartRequired] } : {}),
            };
          }
          requestContentType = 'multipart/form-data';
        } else if (formUrlEncoded && Object.keys(formProps).length > 0) {
          requestSchema = {
            type: 'object',
            properties: formProps,
            ...(formRequired.size > 0 ? { required: [...formRequired] } : {}),
          };
          requestContentType = 'application/x-www-form-urlencoded';
        }

        let requestBodyKind: RequestBodyKind;
        if (multipart) {
          requestBodyKind = requestSchema ? 'multipart' : 'unknown';
        } else if (formUrlEncoded && requestSchema) {
          requestBodyKind = 'form';
        } else if (requestSchema) {
          requestBodyKind = requestUnknown ? 'unknown' : 'json';
        } else if (requestUnknown || requestUnresolved) {
          requestBodyKind = 'unknown';
        } else if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(method)) {
          requestBodyKind = 'none';
        } else if (detectDynamicBodyRead(paramText, methodBody)) {
          requestBodyKind = 'unknown';
          requestGaps.push({
            target: 'request',
            code: 'dynamic-request-body',
            message: '方法可能直接读取请求流或动态解析请求体，无法静态推断字段结构',
          });
        } else {
          requestBodyKind = 'none';
        }
        if (requestBodyKind === 'unknown') requestSchema = undefined;
        if (requestBodyKind === 'unknown' && !requestGaps.some((gap) => gap.target === 'request')) {
          requestGaps.push({
            target: 'request',
            code: 'request-body-unresolved',
            message: '检测到请求体但未能解析其数据结构',
          });
        }

        const responseResolution = resolveJavaType(returnType, registry);
        const responseGaps: EndpointGap[] = [];
        const notes: string[] = [];
        let responseBodyKind: ResponseBodyKind;
        let responseSchema: JsonSchema | undefined;
        let responseInferred = false;
        if (responseResolution.kind === 'none') {
          responseBodyKind = 'none';
        } else if (
          responseResolution.kind === 'json' &&
          Object.keys(responseResolution.schema).length > 0
        ) {
          responseBodyKind = 'json';
          responseSchema = responseResolution.schema;
          responseGaps.push(...toEndpointGaps('response', responseResolution.gaps));
        } else {
          const returnOuter = parseGenericType(normalizeJavaType(returnType)).outer;
          const inferred = inferReturnTypeFromBody(methodBody, registry, returnOuter);
          if (inferred) {
            responseBodyKind = 'json';
            responseSchema = inferred.resolution.schema;
            responseGaps.push(...toEndpointGaps('response', inferred.resolution.gaps));
            responseInferred = true;
            notes.push(`根据方法体返回推断响应类型 ${inferred.name}`);
          } else {
            responseBodyKind = 'unknown';
            responseGaps.push(...toEndpointGaps('response', responseResolution.gaps));
          }
        }
        if (
          responseBodyKind === 'unknown' &&
          !responseGaps.some((gap) => gap.target === 'response')
        ) {
          responseGaps.push({
            target: 'response',
            code: 'response-unresolved',
            message: '未能解析响应数据结构',
          });
        }

        const gaps = [...requestGaps, ...responseGaps];
        const hasStructured = Boolean(requestSchema || responseSchema || parameters.size > 0);
        const recognized =
          hasStructured || requestBodyKind !== 'unknown' || responseBodyKind !== 'unknown';
        const confidence: EndpointAnalysis['confidence'] = responseInferred
          ? 'inferred'
          : hasStructured || recognized
            ? 'declared'
            : 'unknown';
        if (!recognized) notes.push('仅识别到路由，未能解析参数与数据模型');
        const analysis: EndpointAnalysis = {
          source:
            annotationsUsed || responseSchema || responseBodyKind === 'none' ? 'annotation' : 'ast',
          confidence,
          analyzer: 'java',
          sourceFile: file.path,
          requestBodyKind,
          responseBodyKind,
          ...(gaps.length > 0 ? { gaps } : {}),
          ...(notes.length > 0 ? { notes } : {}),
        };
        endpoints.push({
          method,
          path: fullPath,
          parameters: [...parameters.values()],
          ...(requestSchema ? { requestSchema, requestContentType } : {}),
          ...(responseSchema ? { responseSchema } : {}),
          requestBodyKind,
          responseBodyKind,
          ...(gaps.length > 0 ? { gaps } : {}),
          successCode:
            explicitCode ?? (responseBodyKind === 'none' && method === 'DELETE' ? 204 : 200),
          requiresAuth,
          ...(summary ? { summary } : {}),
          ...(operationId ? { operationId } : {}),
          tags: [tagMatch || controller.className],
          analysis,
        });
        // Keep planted source location irrelevant for multiple methods.
        void classBodyStart;
        void source;
      }
    }
  }
  return endpoints;
}

export const javaAnalyzer: LanguageAnalyzer = {
  name: 'java',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const registry = new Map<string, DtoDef>();
    const javaFiles = files.filter((file) => /\.(java|kt|kts)$/i.test(file.path));
    collectDtos(javaFiles, registry);
    // Second pass so nested DTO fields referencing later-declared DTOs resolve.
    const resolved = new Map<string, DtoDef>();
    for (const [name, dto] of registry) {
      resolved.set(name, dto);
    }
    for (const [name, dto] of resolved) {
      for (const field of dto.fields) {
        if (field.schema && Object.keys(field.schema).length === 0) {
          field.schema = mapJavaType(field.type, resolved);
        }
      }
      registry.set(name, dto);
    }
    const endpoints: AnalyzedEndpoint[] = [];
    for (const file of javaFiles) {
      const source = stripComments(file.content);
      const controller = parseController(file, source);
      if (!controller) continue;
      endpoints.push(...analyzeController(controller, registry));
    }
    return endpoints;
  },
};
