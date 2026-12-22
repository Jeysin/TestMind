// biome-ignore-all lint/suspicious/noAssignInExpressions: regex executor loops
import type { EndpointAnalysis, NormalizedParameter } from '@testmind/core';
import {
  type AnalyzedEndpoint,
  isPlainObject,
  joinRoutePath,
  type LanguageAnalyzer,
  normalizeAnalyzedPath,
  pathParameters,
  type RepoFile,
} from './analyzer-types';

type JsonSchema = Record<string, unknown>;

interface GoField {
  name: string;
  jsonName: string;
  type: string;
  required: boolean;
  schema: JsonSchema;
}

interface GoStruct {
  name: string;
  fields: GoField[];
  jsonTags: boolean;
  formTags: boolean;
}

interface GoHandler {
  name: string;
  params: string;
  returns: string;
  body: string;
  file: string;
}

function findMatching(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === '`' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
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
      if (ch === '\\' && quote !== '`') {
        i += 1;
        current += text[i] ?? '';
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === '`' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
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

function mapGoType(
  rawType: string,
  structs: Map<string, GoStruct>,
  depth = 0,
  seen = new Set<string>(),
): JsonSchema {
  const type = rawType.trim().replace(/^[*]+/, '');
  if (!type || depth > 6) return {};
  if (type === 'byte' || type === 'rune') return { type: 'string' };
  if (type === 'string') return { type: 'string' };
  if (type === 'bool') return { type: 'boolean' };
  if (type === 'interface{}' || type === 'any' || type === 'error') return {};
  if (/^(?:u?int(?:8|16|32|64)?|int|rune|byte|uintptr)$/.test(type)) {
    return type === 'uint8' || type === 'byte' ? { type: 'integer' } : { type: 'integer' };
  }
  if (/^(?:float32|float64)$/.test(type)) return { type: 'number' };
  if (type === 'time.Time') return { type: 'string', format: 'date-time' };
  if (type === 'time.Duration') return { type: 'string' };
  if (type === 'uuid.UUID' || type === 'uuid.NullUUID') return { type: 'string', format: 'uuid' };
  if (
    type === 'json.RawMessage' ||
    type === 'map[string]interface{}' ||
    type === 'map[string]any'
  ) {
    return { type: 'object', additionalProperties: true };
  }
  const slice = /^\[\](.+)$/.exec(type);
  if (slice?.[1]) return { type: 'array', items: mapGoType(slice[1], structs, depth + 1, seen) };
  const array = /^\[\d+\](.+)$/.exec(type);
  if (array?.[1]) return { type: 'array', items: mapGoType(array[1], structs, depth + 1, seen) };
  if (type.startsWith('map[')) {
    const inner = /^map\[[^\]]+\](.+)$/.exec(type)?.[1];
    return {
      type: 'object',
      ...(inner ? { additionalProperties: mapGoType(inner, structs, depth + 1, seen) } : {}),
    };
  }
  if (
    /^(?:gorm\.|sql\.|datatypes\.)?(?:DeletedAt|NullInt|NullFloat|NullString|JSON|RawMessage)/.test(
      type,
    )
  ) {
    return {};
  }
  const base = type.split('[')[0]?.split('.')[1] ?? type.split('.')[0] ?? type;
  const struct = structs.get(type) ?? structs.get(base);
  if (struct) {
    if (seen.has(struct.name)) return { type: 'object' };
    const nextSeen = new Set(seen);
    nextSeen.add(struct.name);
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const field of struct.fields) {
      let schema = field.schema;
      if (Object.keys(schema).length === 0)
        schema = mapGoType(field.type, structs, depth + 1, nextSeen);
      properties[field.jsonName] = schema;
      if (field.required) required.push(field.jsonName);
    }
    return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
  }
  return {};
}

function parseTag(tagLine: string, key: string): string | undefined {
  const match = new RegExp(`\\b${key}:"([^"]*)"`).exec(tagLine);
  return match?.[1];
}

function parseStructs(files: RepoFile[]): Map<string, GoStruct> {
  const structs = new Map<string, GoStruct>();
  for (const file of files) {
    if (!file.path.endsWith('.go')) continue;
    const source = file.content;
    const regex = /\btype\s+([A-Za-z_]\w*)\s+struct\s*\{/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(source))) {
      const name = match[1];
      if (!name) continue;
      const open = (match.index ?? 0) + match[0].length - 1;
      const close = findMatching(source, open, '{', '}');
      if (close < 0) continue;
      const body = source.slice(open + 1, close);
      const fields: GoField[] = [];
      let hasJsonTags = false;
      let hasFormTags = false;
      for (const rawLine of body.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('//')) continue;
        // Skip inline anonymous struct blocks (handle as generic object).
        const taggedMatch =
          /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+([^\s`]+(?:\s+[^`\s]+)*?)?\s*(?:`([^`]*)`)?$/.exec(
            line,
          );
        if (!taggedMatch?.[1]) continue;
        let names = (taggedMatch[1] ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        let type = (taggedMatch[2] ?? '').trim();
        if (!type) {
          // Embedded struct field.
          names = [taggedMatch[1] ?? ''];
          type = names[0] ?? '';
        }
        const tags = taggedMatch[3] ?? '';
        const jsonTag = parseTag(tags, 'json');
        const formTag = parseTag(tags, 'form');
        const validateTag = parseTag(tags, 'validate') ?? '';
        if (jsonTag !== undefined) hasJsonTags = true;
        if (formTag !== undefined) hasFormTags = true;
        for (const fieldName of names) {
          if (!fieldName?.[0] || fieldName[0] !== fieldName[0].toUpperCase()) continue;
          let jsonName = fieldName;
          if (jsonTag !== undefined) {
            const parts = jsonTag.split(',');
            if (parts[0] === '-') continue;
            if (parts[0]) jsonName = parts[0];
          }
          const required =
            /(?:^|,)(?:required|min=1|gt=0)(?:,|$)|required(?:\b|,)/.test(validateTag) ||
            /required\b/.test(validateTag);
          fields.push({
            name: fieldName,
            jsonName,
            type,
            required,
            schema: {},
          });
        }
      }
      structs.set(name, { name, fields, jsonTags: hasJsonTags, formTags: hasFormTags });
    }
  }
  for (const struct of structs.values()) {
    for (const field of struct.fields) {
      field.schema = mapGoType(field.type, structs);
    }
  }
  return structs;
}

function parseHandlers(files: RepoFile[]): Map<string, GoHandler> {
  const handlers = new Map<string, GoHandler>();
  for (const file of files) {
    if (!file.path.endsWith('.go')) continue;
    const source = file.content;
    const regex = /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(source))) {
      const name = match[1];
      if (!name || name === 'init' || name === 'main') continue;
      const paramOpen = (match.index ?? 0) + match[0].length - 1;
      const paramClose = findMatching(source, paramOpen, '(', ')');
      if (paramClose < 0) continue;
      let cursor = paramClose + 1;
      let returns = '';
      const rest = source.slice(cursor);
      if (/^\s*\(/.test(rest)) {
        const retOpen = cursor + (rest.length - rest.trimStart().length);
        const retClose = findMatching(source, retOpen, '(', ')');
        if (retClose > 0) {
          returns = source.slice(retOpen + 1, retClose).trim();
          cursor = retClose + 1;
        }
      } else {
        const single = /^\s*([\w.*[\]]+)\s*\{/.exec(rest);
        if (single?.[1]) {
          returns = single[1];
          cursor += rest.indexOf('{');
        }
      }
      const braceIndex = source.indexOf('{', cursor);
      if (braceIndex < 0) continue;
      if (braceIndex - cursor > 120) continue;
      const braceClose = findMatching(source, braceIndex, '{', '}');
      if (braceClose < 0) continue;
      const body = source.slice(braceIndex + 1, braceClose);
      const paramsText = source.slice(paramOpen + 1, paramClose);
      if (!handlers.has(name)) {
        handlers.set(name, { name, params: paramsText, returns, body, file: file.path });
      }
    }
  }
  return handlers;
}

function statusCodeFromExpr(expr: string): number | undefined {
  const trimmed = expr.trim();
  if (/^\d{3}$/.test(trimmed)) return Number(trimmed);
  const httpStatus: Record<string, number> = {
    StatusOK: 200,
    StatusCreated: 201,
    StatusAccepted: 202,
    StatusNoContent: 204,
    StatusBadRequest: 400,
    StatusUnauthorized: 401,
    StatusForbidden: 403,
    StatusNotFound: 404,
  };
  const name = trimmed.split('.').pop() ?? '';
  if (name in httpStatus) return httpStatus[name];
  return undefined;
}

function _inferStatus(firstArg: string): number {
  const code = statusCodeFromExpr(firstArg);
  return code ?? 200;
}

function findVariableType(body: string, varName: string): string | undefined {
  const patterns = [
    new RegExp(`\\bvar\\s+${varName}\\s+\\*?([A-Za-z_][\\w.]*)`),
    new RegExp(`\\b${varName}\\s*:=\\s*\\*?&?([A-Za-z_][\\w.]*)\\s*\\{`),
    new RegExp(`\\b${varName}\\s*:=\\s*new\\(\\s*\\*?([A-Za-z_][\\w.]*)\\s*\\)`),
    new RegExp(`\\b${varName}\\s*=\\s*\\*?&?([A-Za-z_][\\w.]*)\\s*\\{`),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(body);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function parseGinLikeObjectLiteral(
  expr: string,
  structs: Map<string, GoStruct>,
): JsonSchema | undefined {
  const trimmed = expr.trim().replace(/^&/, '');
  const literal = /^([A-Za-z_][\w.]*)\s*\{/.exec(trimmed);
  if (literal?.[1]) {
    const type = literal[1];
    if (structs.has(type)) return mapGoType(type, structs);
    const open = trimmed.indexOf('{');
    const close = findMatching(trimmed, open, '{', '}');
    if (close > 0) return parseFieldAssignments(trimmed.slice(open + 1, close), structs);
  }
  if (/^gin\.H\s*\{/.test(trimmed) || /^map\[string\](?:interface\{\}|any)\s*\{/.test(trimmed)) {
    const open = trimmed.indexOf('{');
    const close = findMatching(trimmed, open, '{', '}');
    if (close > 0) return parseFieldAssignments(trimmed.slice(open + 1, close), structs);
  }
  return undefined;
}

function parseFieldAssignments(body: string, structs: Map<string, GoStruct>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const raw of splitTopLevel(body)) {
    const entry = /^["']?([A-Za-z_][\w-]*)["']?\s*:\s*([\s\S]+)$/.exec(raw.trim());
    if (!entry?.[1]) continue;
    const value = (entry[2] ?? '').trim();
    let schema: JsonSchema;
    if (/^".*"$/.test(value) || /^`.*`$/s.test(value)) schema = { type: 'string' };
    else if (/^(?:true|false)$/.test(value)) schema = { type: 'boolean' };
    else if (/^-?\d+(?:\.\d+)?$/.test(value))
      schema = value.includes('.') ? { type: 'number' } : { type: 'integer' };
    else if (value.startsWith('[]')) schema = { type: 'array' };
    else schema = {};
    properties[entry[1]] = schema;
  }
  return { type: 'object', properties };
}

function inferResponseFromJSONCall(
  body: string,
  structs: Map<string, GoStruct>,
): { schema?: JsonSchema; statusCode?: number } {
  const regex = /\.(?:JSON|IndentedJSON|SecureJSON|JSONP|PureJSON)\s*\(/g;
  let fallback: { schema?: JsonSchema; statusCode?: number } = {};
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body))) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = findMatching(body, open, '(', ')');
    if (close < 0) continue;
    const args = splitTopLevel(body.slice(open + 1, close));
    if (args.length === 0) continue;
    let statusCode: number | undefined;
    let valueExpr = args[0] ?? '';
    if (args.length >= 2) {
      statusCode = statusCodeFromExpr(args[0] ?? '');
      valueExpr = args[1] ?? '';
    } else if (statusCodeFromExpr(args[0] ?? '') !== undefined) {
      statusCode = statusCodeFromExpr(args[0] ?? '');
      valueExpr = '';
    }
    if (!valueExpr) continue;
    const trimmed = valueExpr.trim().replace(/^&/, '');
    let schema: JsonSchema | undefined;
    const literal = parseGinLikeObjectLiteral(trimmed, structs);
    if (literal) schema = literal;
    const varMatch = /^([A-Za-z_]\w*)$/.exec(trimmed);
    if (!schema && varMatch?.[1]) {
      const varType = findVariableType(body, varMatch[1]);
      if (varType) {
        const mapped = mapGoType(varType, structs);
        if (Object.keys(mapped).length > 0) schema = mapped;
      }
    }
    if (!schema) {
      const ctor = /^(\w+)\.(?:New|OK|Success)\s*\(/.exec(trimmed);
      if (ctor?.[1] && structs.has(ctor[1])) schema = mapGoType(ctor[1], structs);
    }
    if (!schema && /^gin\.H\s*\{/.test(trimmed)) {
      schema = parseGinLikeObjectLiteral(trimmed, structs);
    }
    if (!schema) continue;
    if (statusCode === undefined || (statusCode >= 200 && statusCode < 300)) {
      return { schema, statusCode };
    }
    if (!fallback.schema) fallback = { schema, statusCode };
  }
  if (fallback.schema) return fallback;
  // Support echo/fiber single-argument c.JSON(resp)
  const singleRegex = /\.(?:JSON)\s*\(/g;
  while ((match = singleRegex.exec(body))) {
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = findMatching(body, open, '(', ')');
    if (close < 0) continue;
    const args = splitTopLevel(body.slice(open + 1, close));
    if (args.length !== 1) continue;
    const trimmed = (args[0] ?? '').trim().replace(/^&/, '');
    const literal = parseGinLikeObjectLiteral(trimmed, structs);
    if (literal) {
      return { schema: literal, statusCode: 200 };
    }
    const varMatch = /^([A-Za-z_]\w*)$/.exec(trimmed);
    if (varMatch?.[1]) {
      const varType = findVariableType(body, varMatch[1]);
      if (varType) {
        const schema = mapGoType(varType, structs);
        if (Object.keys(schema).length > 0) return { schema, statusCode: 200 };
      }
    }
  }
  return {};
}

function parseSwaggo(file: RepoFile, structs: Map<string, GoStruct>): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const lines = file.content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*\/\/\s*@Router\s+/.test(lines[i] ?? '')) continue;
    const block: string[] = [];
    let start = i;
    while (start > 0 && /^\s*\/\//.test(lines[start - 1] ?? '')) start -= 1;
    let end = i;
    while (end + 1 < lines.length && /^\s*\/\//.test(lines[end + 1] ?? '')) end += 1;
    for (let j = start; j <= end; j += 1)
      block.push((lines[j] ?? '').trim().replace(/^\/\/\s*/, ''));
    const router = /@Router\s+(\S+)\s+\[(\w+)]/.exec(
      block.find((line) => line.startsWith('@Router')) ?? '',
    );
    if (!router?.[1] || !router[2]) continue;
    const fullPath = normalizeAnalyzedPath(router[1]);
    const method = router[2].toUpperCase();
    const parameters = new Map<string, NormalizedParameter>(
      pathParameters(fullPath).map((param) => [`path:${param.name}`, param]),
    );
    let requestSchema: JsonSchema | undefined;
    let responseSchema: JsonSchema | undefined;
    let successCode = 200;
    let requiresAuth = false;
    let summary: string | undefined;
    let description: string | undefined;
    const tags: string[] = [];
    let bodyContentType = 'application/json';
    for (const line of block) {
      const summaryMatch = /^@Summary\s+(.+)$/.exec(line);
      if (summaryMatch?.[1]) summary = summaryMatch[1].trim();
      const descMatch = /^@Description\s+(.+)$/.exec(line);
      if (descMatch?.[1]) description = descMatch[1].trim();
      const tagsMatch = /^@Tags\s+(.+)$/.exec(line);
      if (tagsMatch?.[1])
        tags.push(
          ...tagsMatch[1]
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        );
      if (/^@Security\b/.test(line)) requiresAuth = true;
      const paramMatch = /^@Param\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+.*?)?(?:\s+"([^"]*)")?/.exec(
        line,
      );
      if (paramMatch?.[1] && paramMatch[2] && paramMatch[3]) {
        const [name, location, rawType, required] = [
          paramMatch[1],
          paramMatch[2],
          paramMatch[3],
          paramMatch[4],
        ];
        const isRequired = required?.toLowerCase() === 'true';
        if (location === 'body') {
          const typeName = rawType.replace(/^\{|\}$/g, '');
          if (structs.has(typeName)) requestSchema = mapGoType(typeName, structs);
          else requestSchema = { type: 'object' };
        } else if (location === 'formData') {
          bodyContentType = 'multipart/form-data';
          requestSchema =
            requestSchema && isPlainObject(requestSchema.properties)
              ? requestSchema
              : { type: 'object', properties: {} };
          const props = requestSchema.properties as Record<string, JsonSchema>;
          props[name] = goParamType(rawType);
        } else if (
          location === 'query' ||
          location === 'path' ||
          location === 'header' ||
          location === 'cookie'
        ) {
          const schema = goParamType(rawType);
          parameters.set(`${location}:${name}`, {
            name,
            in: location as NormalizedParameter['in'],
            required: isRequired || location === 'path',
            schema,
          });
        }
      }
      const successMatch = /^@Success\s+(\d{3})\s+\{([\w]+)\}\s+(\S+)/.exec(line);
      if (successMatch?.[1] && successMatch[3]) {
        const code = Number(successMatch[1]);
        if (code >= 200 && code < 300) successCode = code;
        const typeName = successMatch[3];
        if (successMatch[2] === 'array') {
          const items = structs.has(typeName)
            ? mapGoType(typeName, structs)
            : goParamType(typeName);
          responseSchema = { type: 'array', items };
        } else if (structs.has(typeName)) {
          responseSchema = mapGoType(typeName, structs);
        } else {
          responseSchema = goParamType(typeName);
        }
      }
    }
    endpoints.push({
      method,
      path: fullPath,
      parameters: [...parameters.values()],
      ...(requestSchema ? { requestSchema, requestContentType: bodyContentType } : {}),
      ...(responseSchema ? { responseSchema } : {}),
      successCode,
      requiresAuth,
      ...(summary ? { summary } : {}),
      tags: tags.length > 0 ? tags : ['default'],
      analysis: {
        source: 'annotation',
        confidence: 'declared',
        analyzer: 'go-swaggo',
        sourceFile: file.path,
        ...(description ? { notes: [description] } : {}),
      },
    });
  }
  return endpoints;
}

function goParamType(raw: string): JsonSchema {
  const type = raw.replace(/^\{|\}$/g, '').toLowerCase();
  if (['integer', 'int', 'int32', 'int64', 'uint'].includes(type)) return { type: 'integer' };
  if (['number', 'float', 'float32', 'float64'].includes(type)) return { type: 'number' };
  if (['boolean', 'bool'].includes(type)) return { type: 'boolean' };
  if (['file'].includes(type)) return { type: 'string', format: 'binary' };
  if (['array'].includes(type)) return { type: 'array', items: { type: 'string' } };
  return { type: 'string' };
}

interface GoRouteDef {
  method: string;
  path: string;
  handler: string;
  object?: string;
  extraArgs?: string;
}

function collectRoutes(source: string): {
  prefixes: Map<string, string>;
  authGroups: Set<string>;
  routes: GoRouteDef[];
} {
  const prefixes = new Map<string, string>();
  const authGroups = new Set<string>();
  // Group declarations, in order to resolve nested prefixes.
  const groupRegex = /([A-Za-z_]\w*)\s*(?::=|=)\s*(\w+)\.(?:Group|GroupFunc)\s*\(\s*"([^"]*)"/g;
  for (const match of source.matchAll(groupRegex)) {
    const name = match[1] ?? '';
    const parent = match[2] ?? '';
    const sub = match[3] ?? '';
    if (name) prefixes.set(name, joinRoutePath(prefixes.get(parent) ?? '', sub));
  }
  const useRegex = /([A-Za-z_]\w*)\.Use\s*\(([^)]*)\)/g;
  for (const match of source.matchAll(useRegex)) {
    const name = match[1] ?? '';
    const args = match[2] ?? '';
    if (name && /auth|jwt|login|permission|token/i.test(args)) authGroups.add(name);
  }
  const routes: GoRouteDef[] = [];
  const ginRegex =
    /([A-Za-z_]\w*)\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Get|Post|Put|Patch|Delete|Head|Options|Handle|Any|All)\s*\(\s*"([^"]+)"\s*,\s*([^)]*)\)/g;
  for (const match of source.matchAll(ginRegex)) {
    const object = match[1] ?? '';
    const verb = (match[2] ?? '').toUpperCase();
    const rawPath = match[3] ?? '';
    const handlers = match[4] ?? '';
    const handlerMatch = /^\s*([A-Za-z_][\w.]*)/.exec(handlers);
    const handlerName = handlerMatch?.[1]?.split('.').pop() ?? '';
    if (!handlerName || handlerName === 'func') continue;
    const fullPath = normalizeAnalyzedPath(
      joinRoutePath(prefixes.get(object) ?? '', rawPath.replace(/:([A-Za-z_]\w*)/g, '{$1}')),
    );
    const methods =
      verb === 'ANY' || verb === 'ALL' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [verb];
    for (const method of methods) {
      routes.push({ method, path: fullPath, handler: handlerName, object, extraArgs: handlers });
    }
  }
  const chiRouteRegex = /([A-Za-z_]\w*)\.Route\s*\(\s*"([^"]+)"\s*,\s*func\s*\(\s*([A-Za-z_]\w*)/g;
  let chiMatch: RegExpExecArray | null;
  while ((chiMatch = chiRouteRegex.exec(source))) {
    const parentVar = chiMatch[1] ?? '';
    const sub = chiMatch[2] ?? '';
    const innerVar = chiMatch[3] ?? '';
    const open = (chiMatch.index ?? 0) + chiMatch[0].length;
    const brace = source.indexOf('{', open);
    if (brace < 0) continue;
    const close = findMatching(source, brace, '{', '}');
    if (close < 0) continue;
    const inner = source.slice(brace + 1, close);
    const innerPrefix = joinRoutePath(prefixes.get(parentVar) ?? '', sub);
    const innerRoutes = collectRoutes(inner).routes;
    for (const route of innerRoutes) {
      const objPrefix =
        route.object === innerVar ? innerPrefix : (prefixes.get(route.object ?? '') ?? '');
      const path = normalizeAnalyzedPath(
        joinRoutePath(objPrefix, route.path.startsWith('/') ? route.path : `/${route.path}`),
      );
      routes.push({ ...route, path });
    }
  }
  const muxRegex =
    /([A-Za-z_]\w*)\.HandleFunc\s*\(\s*"([^"]+)"\s*,\s*([A-Za-z_][\w.]*)\s*\)(\s*\.Methods\s*\(([^)]*)\))?/g;
  for (const match of source.matchAll(muxRegex)) {
    const object = match[1] ?? '';
    const rawPath = match[2] ?? '';
    const handlerName = (match[3] ?? '').split('.').pop() ?? '';
    if (!handlerName) continue;
    const methodsRaw = match[5] ?? '';
    const methods = [...methodsRaw.matchAll(/"(\w+)"/g)].map((m) => (m[1] ?? 'GET').toUpperCase());
    if (methods.length === 0) methods.push('GET');
    const fullPath = normalizeAnalyzedPath(
      joinRoutePath(prefixes.get(object) ?? '', rawPath.replace(/:([A-Za-z_]\w*)/g, '{$1}')),
    );
    for (const method of methods) {
      routes.push({ method, path: fullPath, handler: handlerName, object, extraArgs: match[0] });
    }
  }
  const httpRegex = /http\.HandleFunc\s*\(\s*"([^"]+)"\s*,\s*([A-Za-z_][\w.]*)/g;
  for (const match of source.matchAll(httpRegex)) {
    let rawPath = match[1] ?? '';
    let method = 'GET';
    const methodPrefixed = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/.*)$/.exec(rawPath);
    if (methodPrefixed?.[1] && methodPrefixed[2]) {
      method = methodPrefixed[1];
      rawPath = methodPrefixed[2];
    }
    const handlerName = (match[2] ?? '').split('.').pop() ?? '';
    if (!handlerName) continue;
    routes.push({
      method,
      path: normalizeAnalyzedPath(rawPath.replace(/:([A-Za-z_]\w*)/g, '{$1}')),
      handler: handlerName,
    });
  }
  return { prefixes, authGroups, routes };
}

function analyzeGoFile(
  file: RepoFile,
  handlers: Map<string, GoHandler>,
  structs: Map<string, GoStruct>,
): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const { authGroups, routes } = collectRoutes(file.content);
  for (const route of routes) {
    const handler = handlers.get(route.handler);
    const parameters = new Map<string, NormalizedParameter>(
      pathParameters(route.path).map((param) => [`path:${param.name}`, param]),
    );
    if (handler) {
      for (const param of pathParameters(route.path)) {
        const name = param.name;
        const typedInt = new RegExp(
          `(?:Atoi|ParseInt|ParseUint|strconv\\.Atoi)\\s*\\([^)]*(?:Param|Query)\\s*\\(\\s*"${name}"`,
        ).test(handler.body);
        if (typedInt) {
          parameters.set(`path:${name}`, {
            name,
            in: 'path',
            required: true,
            schema: { type: 'integer' },
          });
        }
      }
      const queryRegex =
        /(?:[A-Za-z_]\w*\.(?:Query|QueryParam|DefaultQuery|GetQuery)|URL\.Query\(\)\.Get)\s*\(\s*"([^"]+)"/g;
      for (const match of handler.body.matchAll(queryRegex)) {
        const name = match[1] ?? '';
        if (!name || parameters.has(`path:${name}`)) continue;
        const intCast = new RegExp(
          `(?:Atoi|ParseInt|ParseUint)\\s*\\([^)]*(?:Query|QueryParam|Get)\\s*\\(\\s*"${name}"`,
        ).test(handler.body);
        parameters.set(`query:${name}`, {
          name,
          in: 'query',
          required: false,
          schema: intCast ? { type: 'integer' } : { type: 'string' },
        });
      }
      const headerRegex = /(?:GetHeader|Header\.Get)\s*\(\s*"([^"]+)"/g;
      for (const match of handler.body.matchAll(headerRegex)) {
        const name = match[1] ?? '';
        if (!name) continue;
        parameters.set(`header:${name}`, {
          name,
          in: 'header',
          required: false,
          schema: { type: 'string' },
        });
      }
    }
    let requestSchema: JsonSchema | undefined;
    let requestContentType: string | undefined;
    let bodyResolved = false;
    if (handler) {
      const bindRegex =
        /(?:ShouldBindJSON|BindJSON|ShouldBindForm|ShouldBind|Bind|BodyParser|Decode)\s*\(\s*&?([A-Za-z_]\w*)(?:\s*,\s*[^)]*)?\)/g;
      for (const match of handler.body.matchAll(bindRegex)) {
        const varName = match[1] ?? '';
        if (!varName) continue;
        const varType = findVariableType(handler.body, varName);
        if (!varType) continue;
        const schema = mapGoType(varType, structs);
        if (isPlainObject(schema) && Object.keys(schema).length > 0) {
          requestSchema = schema;
          const call = match[0] ?? '';
          requestContentType =
            /BodyParser|ShouldBindForm/.test(call) && structs.get(varType)?.formTags
              ? 'application/x-www-form-urlencoded'
              : 'application/json';
          bodyResolved = true;
          break;
        }
      }
    }
    let responseSchema: JsonSchema | undefined;
    let successCode = 200;
    if (handler) {
      const responseInfo = inferResponseFromJSONCall(handler.body, structs);
      responseSchema = responseInfo.schema;
      if (responseInfo.statusCode) successCode = responseInfo.statusCode;
      if (!responseSchema) {
        const returnParts = splitTopLevel(handler.returns).filter(
          (part) => !/^(?:error|\*error)$/.test(part.trim()),
        );
        if (returnParts.length === 1) {
          const mapped = mapGoType(returnParts[0] ?? '', structs);
          if (isPlainObject(mapped) && Object.keys(mapped).length > 0) responseSchema = mapped;
        }
      }
    }
    const requiresAuth =
      Boolean(route.object && authGroups.has(route.object)) ||
      /auth|jwt|requirelogin|requireauth|authentication|permission/i.test(route.extraArgs ?? '');
    const hasSchema = Boolean(requestSchema || responseSchema);
    const paramCount = parameters.size;
    const analysis: EndpointAnalysis = {
      source: 'ast',
      confidence: hasSchema || paramCount > 0 ? (hasSchema ? 'declared' : 'inferred') : 'unknown',
      analyzer: 'go',
      ...(handler ? { sourceFile: handler.file } : {}),
      ...(!hasSchema && paramCount === 0
        ? { notes: ['仅识别到路由，未能解析参数与数据模型'] }
        : {}),
    };
    endpoints.push({
      method: route.method,
      path: route.path,
      parameters: [...parameters.values()],
      ...(requestSchema
        ? { requestSchema, requestContentType: requestContentType ?? 'application/json' }
        : {}),
      ...(responseSchema ? { responseSchema } : {}),
      successCode,
      requiresAuth,
      tags: ['default'],
      analysis,
    });
    void bodyResolved;
  }
  return endpoints;
}

export const goAnalyzer: LanguageAnalyzer = {
  name: 'go',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const goFiles = files.filter((file) => file.path.endsWith('.go'));
    const structs = parseStructs(goFiles);
    const handlers = parseHandlers(goFiles);
    const endpoints: AnalyzedEndpoint[] = [];
    for (const file of goFiles) {
      endpoints.push(...parseSwaggo(file, structs));
      endpoints.push(...analyzeGoFile(file, handlers, structs));
    }
    const seen = new Map<string, AnalyzedEndpoint>();
    for (const endpoint of endpoints) {
      const key = `${endpoint.method} ${endpoint.path}`;
      const existing = seen.get(key);
      if (existing?.analysis?.source !== 'annotation') {
        if (endpoint.analysis?.source === 'annotation' || !existing) seen.set(key, endpoint);
        else if (existing) seen.set(key, endpoint);
      }
    }
    return [...seen.values()];
  },
};
