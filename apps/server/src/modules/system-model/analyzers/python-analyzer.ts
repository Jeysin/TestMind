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

interface PyField {
  name: string;
  alias?: string;
  type: string;
  required: boolean;
  schema: Record<string, unknown>;
  description?: string;
}

interface PyModel {
  name: string;
  fields: PyField[];
  enumValues?: string[];
}

type JsonSchema = Record<string, unknown>;

function findMatching(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let quote: string | null = null;
  let triple = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (triple && text.slice(i, i + 3) === quote.repeat(3)) {
        i += 2;
        quote = null;
        triple = false;
      } else if (!triple && ch === quote) quote = null;
      continue;
    }
    if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (text.slice(i, i + 3) === ch.repeat(3)) {
        quote = ch;
        triple = true;
        i += 2;
      } else {
        quote = ch;
      }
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

function unquote(value: string | undefined): string {
  if (!value) return '';
  return value.trim().replace(/^[rRbBuUfF]*["'](.*)["']$/s, '$1');
}

function paramValue(args: string, key: string): string | undefined {
  const regex = new RegExp(`\\b${key}\\s*=\\s*("(?:\\\\.|[^"])*"|'(?:\\\\.|[^'])*'|[^,)]+)`);
  const match = regex.exec(args);
  return match?.[1] ? unquote(match[1]) : undefined;
}

function mapPyType(
  rawType: string,
  models: Map<string, PyModel>,
  depth = 0,
  seen = new Set<string>(),
): JsonSchema {
  let type = rawType.trim().replace(/^["']|["']$/g, '');
  if (!type || depth > 6) return {};
  if (type.startsWith('Optional[')) type = type.slice(9, -1);
  if (type.startsWith('Annotated[')) type = splitTopLevel(type.slice(10, -1))[0] ?? '';
  const unionParts = splitTopLevel(type.replace(/^Union\[|\]$/g, ''), '|');
  if (unionParts.length > 1) {
    const nonNone = unionParts.filter((part) => !/^(None|NoneType|Optional)$/.test(part.trim()));
    if (nonNone.length === 1) return mapPyType(nonNone[0] ?? '', models, depth, seen);
    return { anyOf: nonNone.map((part) => mapPyType(part, models, depth + 1, seen)) };
  }
  if (type.startsWith('Literal[')) {
    const values = splitTopLevel(type.slice(8, -1)).map((value) => {
      if (/^-?\d+$/.test(value.trim())) return Number(value.trim());
      if (/^(True|False)$/.test(value.trim())) return value.trim() === 'True';
      return unquote(value);
    });
    return { enum: values };
  }
  const generic = /^([\w.]+)\[(.+)]$/.exec(type);
  const outer = (generic?.[1] ?? type).split('.').pop() ?? type;
  const lower = outer.toLowerCase();
  const args = generic ? splitTopLevel(generic[2] ?? '') : [];
  if (['optional'].includes(lower)) return args[0] ? mapPyType(args[0], models, depth, seen) : {};
  if (['list', 'set', 'tuple', 'sequence', 'iterable'].includes(lower)) {
    return { type: 'array', items: args[0] ? mapPyType(args[0], models, depth + 1, seen) : {} };
  }
  if (['dict', 'mapping', 'defaultdict'].includes(lower)) {
    const valueType = args[1] ?? args[0];
    return {
      type: 'object',
      ...(valueType ? { additionalProperties: mapPyType(valueType, models, depth + 1, seen) } : {}),
    };
  }
  if (lower === 'none' || lower === 'nonetype') return {};
  if (lower === 'str' || lower === 'string') return { type: 'string' };
  if (lower === 'int' || lower === 'integer') return { type: 'integer' };
  if (lower === 'float' || lower === 'decimal' || lower === 'number') return { type: 'number' };
  if (lower === 'bool' || lower === 'boolean') return { type: 'boolean' };
  if (lower === 'bytes' || lower === 'bytearray') return { type: 'string', format: 'binary' };
  if (lower === 'datetime' || lower === 'date' || lower === 'time') {
    return {
      type: 'string',
      format: lower === 'date' ? 'date' : lower === 'time' ? 'time' : 'date-time',
    };
  }
  if (lower === 'uuid' || lower === 'uuid4' || lower === 'uuid1')
    return { type: 'string', format: 'uuid' };
  if (lower === 'emailstr') return { type: 'string', format: 'email' };
  if (lower === 'anyurl' || lower === 'url' || lower === 'httpurl')
    return { type: 'string', format: 'uri' };
  if (lower === 'any' || lower === 'object') return {};
  if (lower === 'uploadfile' || lower === 'binaryio') return { type: 'string', format: 'binary' };
  const model = models.get(outer.split('.')[0] ?? outer) ?? models.get(outer);
  if (model) {
    if (model.enumValues) return { type: 'string', enum: model.enumValues };
    if (seen.has(model.name)) return { type: 'object' };
    const nextSeen = new Set(seen);
    nextSeen.add(model.name);
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const field of model.fields) {
      let schema = field.schema;
      if (Object.keys(schema).length === 0)
        schema = mapPyType(field.type, models, depth + 1, nextSeen);
      if (field.description) schema.description = field.description;
      properties[field.alias || field.name] = schema;
      if (field.required) required.push(field.alias || field.name);
    }
    return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
  }
  return {};
}

function collectModels(files: RepoFile[], models: Map<string, PyModel>): void {
  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      const enumMatch = /^class\s+([A-Za-z_]\w*)\s*\(\s*(?:Enum|IntEnum|StrEnum)\s*\)\s*:/.exec(
        line,
      );
      if (enumMatch?.[1]) {
        const values: string[] = [];
        for (let j = i + 1; j < lines.length; j += 1) {
          const child = lines[j] ?? '';
          if (!child.trim()) continue;
          if (!/^\s/.test(child)) break;
          const val = /^\s+([A-Za-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|(.+))/.exec(child);
          if (val) values.push(unquote(val[2] ?? val[3] ?? val[4] ?? val[1]));
        }
        if (values.length > 0)
          models.set(enumMatch[1], { name: enumMatch[1], fields: [], enumValues: values });
        continue;
      }
      const classMatch =
        /^class\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/.exec(line) ??
        /^class\s+([A-Za-z_]\w*)\s*:/.exec(line);
      if (!classMatch?.[1]) continue;
      const bases = classMatch[2] ?? '';
      const isModel =
        /(?:BaseModel|BaseSettings|TypedDict|dataclass|SQLModel|Schema|Serializer)/.test(bases) ||
        (bases === '' && false);
      if (!isModel) continue;
      const fields: PyField[] = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        const child = lines[j] ?? '';
        if (!child.trim()) continue;
        if (!/^\s/.test(child)) break;
        if (/^\s+(?:def|async def|class|@)\b/.test(child)) continue;
        const fieldMatch = /^\s+([A-Za-z_]\w*)\s*:\s*([^=#]+?)(?:\s*=\s*(.+?))?\s*(?:#.*)?$/.exec(
          child,
        );
        if (!fieldMatch?.[1] || !fieldMatch[2]) continue;
        const name = fieldMatch[1];
        const type = fieldMatch[2].trim();
        const defaultExpr = (fieldMatch[3] ?? '').trim();
        if (/^(?:ClassVar|model_config|Config)\b/.test(name)) continue;
        let required = !defaultExpr;
        let alias: string | undefined;
        let description: string | undefined;
        const schema = mapPyType(type, models);
        if (/^Field\s*\(/.test(defaultExpr)) {
          const args = defaultExpr.slice(
            defaultExpr.indexOf('(') + 1,
            defaultExpr.lastIndexOf(')'),
          );
          if (/^\s*\.\.\.\s*(?:,|$)/.test(args)) required = true;
          else if (defaultExpr.includes('default_factory=') || defaultExpr.includes('default='))
            required = false;
          alias = paramValue(args, 'alias');
          description = paramValue(args, 'description');
          for (const key of ['gt', 'ge', 'lt', 'le', 'min_length', 'max_length']) {
            const value = paramValue(args, key);
            if (!value || Number.isNaN(Number(value))) continue;
            if (key === 'min_length' && schema.type === 'string') schema.minLength = Number(value);
            else if (key === 'max_length' && schema.type === 'string')
              schema.maxLength = Number(value);
            else if (key === 'gt') schema.exclusiveMinimum = Number(value);
            else if (key === 'ge') schema.minimum = Number(value);
            else if (key === 'lt') schema.exclusiveMaximum = Number(value);
            else if (key === 'le') schema.maximum = Number(value);
          }
          const pattern = paramValue(args, 'pattern');
          if (pattern) schema.pattern = pattern;
          const example = paramValue(args, 'example');
          if (example) schema.example = example;
        }
        if (/Optional\s*\[/.test(type) || type.endsWith('| None') || type.endsWith('|None'))
          required = false;
        if (schema.type === 'string' && type === 'EmailStr') schema.format = 'email';
        if (description) schema.description = description;
        fields.push({ name, alias, type, required, schema, description });
      }
      models.set(classMatch[1], { name: classMatch[1], fields });
    }
  }
  // Resolve nested model fields after all models are known.
  for (const model of models.values()) {
    for (const field of model.fields) {
      if (Object.keys(field.schema).length === 0) field.schema = mapPyType(field.type, models);
    }
  }
}

const FASTAPI_METHODS: Record<string, string> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  options: 'OPTIONS',
  head: 'HEAD',
};

function parseFastApi(
  file: RepoFile,
  models: Map<string, PyModel>,
  prefixes: Map<string, string>,
): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const source = file.content;
  const routeRegex = /@([A-Za-z_]\w*)\.(get|post|put|patch|delete|options|head|api_route)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = routeRegex.exec(source))) {
    const object = match[1] ?? '';
    const kind = match[2] ?? '';
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = findMatching(source, open, '(', ')');
    if (close < 0) continue;
    const args = source.slice(open + 1, close);
    let cursor = close + 1;
    while (cursor < source.length) {
      const rest = source.slice(cursor);
      const nextDecorator = /^\s*@[\w.]+/.exec(rest);
      if (nextDecorator) {
        const nextAt = cursor + (rest.length - rest.trimStart().length);
        const decoratorOpen = source.indexOf('(', nextAt);
        if (decoratorOpen >= 0) {
          const decoratorClose = findMatching(source, decoratorOpen, '(', ')');
          if (decoratorClose > 0) {
            cursor = decoratorClose + 1;
            continue;
          }
        }
      }
      break;
    }
    const defMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(source.slice(cursor));
    if (!defMatch?.[1]) continue;
    const _fnName = defMatch[1];
    const paramOpen = cursor + defMatch[0].length - 1;
    const paramClose = findMatching(source, paramOpen, '(', ')');
    if (paramClose < 0) continue;
    const paramText = source.slice(paramOpen + 1, paramClose);
    const afterParams = source.slice(paramClose + 1);
    const returnMatch = /^\s*->\s*([^:\n]+?)\s*:/.exec(afterParams);
    const returnType = returnMatch?.[1]?.trim() ?? '';

    const rawPath = paramValue(args, 'path') ?? unquote(splitTopLevel(args)[0] ?? '');
    if (!rawPath) continue;
    const fullPath = normalizeAnalyzedPath(joinRoutePath(prefixes.get(object) ?? '', rawPath));
    const methods: string[] = [];
    if (kind === 'api_route') {
      const listMatch = /methods\s*=\s*\[([^\]]*)\]/.exec(args);
      for (const item of (listMatch?.[1] ?? '').matchAll(/["'](\w+)["']/g)) {
        if (item[1]) methods.push(item[1].toUpperCase());
      }
      if (methods.length === 0) methods.push('GET');
    } else {
      methods.push(FASTAPI_METHODS[kind] ?? 'GET');
    }
    const responseModel = paramValue(args, 'response_model');
    const statusArg = paramValue(args, 'status_code');
    const successCode = statusArg && /^\d{3}$/.test(statusArg) ? Number(statusArg) : 200;
    const requiresAuth =
      /\b(?:Depends|Security)\s*\(\s*(?:[A-Za-z_]\w*\.)?(?:get_current|current_user|verify_|require_|oauth|auth|jwt|permission|get_login|get_user)/i.test(
        args,
      );
    const summary = paramValue(args, 'summary') ?? undefined;
    const operationId = paramValue(args, 'operation_id') ?? paramValue(args, 'name') ?? undefined;
    const tagsMatch = /tags\s*=\s*\[([^\]]*)\]/.exec(args);
    const tags = [...(tagsMatch?.[1] ?? '').matchAll(/["']([^"']+)["']/g)]
      .map((item) => item[1])
      .filter((item): item is string => Boolean(item));
    const pathParamNames = new Set(pathParameters(fullPath).map((param) => param.name));
    const parameters = new Map<string, NormalizedParameter>(
      pathParameters(fullPath).map((param) => [`path:${param.name}`, param]),
    );
    let requestSchema: JsonSchema | undefined;
    let requestContentType: string | undefined;
    let annotationsUsed = Boolean(
      responseModel || paramValue(args, 'response_model') || returnType,
    );
    let resolvedSchema = Boolean(responseModel || returnType);

    for (const rawParam of splitTopLevel(paramText)) {
      const trimmed = rawParam.trim().replace(/^[*]+/, '');
      if (!trimmed || trimmed === 'self' || trimmed === 'cls' || trimmed === '/') continue;
      const colon = trimmed.indexOf(':');
      let name = trimmed;
      let type = '';
      let defaultExpr = '';
      if (colon >= 0) {
        name = trimmed.slice(0, colon).trim();
        const rest = trimmed.slice(colon + 1);
        const eq = splitTopLevel(rest, '=');
        type = (eq[0] ?? '').trim();
        defaultExpr = eq.slice(1).join('=').trim();
      } else if (trimmed.includes('=')) {
        const eq = trimmed.indexOf('=');
        name = trimmed.slice(0, eq).trim();
        defaultExpr = trimmed.slice(eq + 1).trim();
      }
      if (!name) continue;
      if (/\bDepends\s*\(/.test(defaultExpr)) {
        if (
          /\bDepends\s*\([^)]*(?:auth|current_user|login|token|permission|security)/i.test(
            defaultExpr,
          )
        ) {
          annotationsUsed = true;
        }
        continue;
      }
      const locationCall = /^(Query|Path|Header|Cookie|Body|Form|File)\s*\(([\s\S]*)\)$/.exec(
        defaultExpr,
      );
      const callName = locationCall?.[1];
      const callArgs = locationCall?.[2] ?? '';
      const isBodyModel = models.has((type.split('[')[0] ?? type).split('.').pop() ?? '');
      if (callName === 'Body' || callName === 'Form' || (isBodyModel && !callName)) {
        if (callName === 'Form') requestContentType = 'multipart/form-data';
        else if (callName === 'Body') {
          const mediaType = paramValue(callArgs, 'media_type');
          requestContentType = mediaType ?? 'application/json';
        } else {
          requestContentType = 'application/json';
        }
        const schema = mapPyType(type || 'dict', models);
        if (isPlainObject(schema) && Object.keys(schema).length > 0) {
          requestSchema = schema;
          annotationsUsed = true;
          resolvedSchema = true;
        }
        continue;
      }
      if (callName === 'File') {
        requestContentType = 'multipart/form-data';
        requestSchema = isPlainObject(requestSchema)
          ? requestSchema
          : { type: 'object', properties: {} };
        const props = requestSchema.properties as Record<string, JsonSchema>;
        props[name] = { type: 'string', format: 'binary' };
        annotationsUsed = true;
        resolvedSchema = true;
        continue;
      }
      let location: NormalizedParameter['in'] = 'query';
      if (callName === 'Path' || pathParamNames.has(name)) location = 'path';
      else if (callName === 'Header') location = 'header';
      else if (callName === 'Cookie') location = 'cookie';
      let required =
        !defaultExpr || /^\s*\.\.\.\s*$/.test(defaultExpr) || /required\s*=\s*True/.test(callArgs);
      if (/required\s*=\s*False/.test(callArgs)) required = false;
      if (location === 'path') required = true;
      let paramName = name;
      if (callName) {
        const alias = paramValue(callArgs, 'alias');
        if (alias) paramName = alias;
        annotationsUsed = true;
      }
      const schema = mapPyType(type || 'str', models);
      if (callName && callArgs) {
        for (const key of ['gt', 'ge', 'lt', 'le', 'min_length', 'max_length']) {
          const value = paramValue(callArgs, key);
          if (!value || Number.isNaN(Number(value))) continue;
          if (key === 'min_length' && schema.type === 'string') schema.minLength = Number(value);
          else if (key === 'max_length' && schema.type === 'string')
            schema.maxLength = Number(value);
          else if (key === 'gt') schema.exclusiveMinimum = Number(value);
          else if (key === 'ge') schema.minimum = Number(value);
          else if (key === 'lt') schema.exclusiveMaximum = Number(value);
          else if (key === 'le') schema.maximum = Number(value);
        }
        const description = paramValue(callArgs, 'description');
        if (description) schema.description = description;
        const pattern = paramValue(callArgs, 'pattern');
        if (pattern) schema.pattern = pattern;
      }
      parameters.set(`${location}:${paramName}`, {
        name: paramName,
        in: location,
        required,
        ...(schema.description ? { description: String(schema.description) } : {}),
        schema,
      });
    }
    let responseSchema: JsonSchema | undefined;
    const responseType = responseModel || returnType;
    if (responseType) {
      const mapped = mapPyType(responseType, models);
      if (Object.keys(mapped).length > 0) {
        responseSchema = mapped;
        annotationsUsed = true;
        resolvedSchema = true;
      }
    }
    const analysis: EndpointAnalysis = {
      source: 'annotation',
      confidence: resolvedSchema || parameters.size > 0 ? 'declared' : 'inferred',
      analyzer: 'python-fastapi',
      sourceFile: file.path,
      ...(annotationsUsed ? {} : { notes: ['仅识别到路由，未解析出参数类型'] }),
    };
    for (const method of methods) {
      endpoints.push({
        method,
        path: fullPath,
        parameters: [...parameters.values()],
        ...(requestSchema
          ? { requestSchema, requestContentType: requestContentType ?? 'application/json' }
          : {}),
        ...(responseSchema ? { responseSchema } : {}),
        successCode,
        requiresAuth,
        ...(summary ? { summary } : {}),
        ...(operationId ? { operationId } : {}),
        tags: tags.length > 0 ? tags : ['default'],
        analysis,
      });
    }
  }
  return endpoints;
}

function sanitizeFlaskPath(path: string): string {
  return path.replace(/<(?:(?:int|float|path|uuid|string):)?(\w+)>/g, '{$1}');
}

function analyzeFlask(file: RepoFile, blueprints: Map<string, string>): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const source = file.content;
  const regex = /@([A-Za-z_]\w*)\.route\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source))) {
    const object = match[1] ?? '';
    const open = (match.index ?? 0) + match[0].length - 1;
    const close = findMatching(source, open, '(', ')');
    if (close < 0) continue;
    const args = source.slice(open + 1, close);
    const rawPath = unquote(/(?:^|,)\s*(?:rule\s*=\s*)?["']([^"']+)["']/.exec(args)?.[1]);
    if (!rawPath) continue;
    const methodsArg = /methods\s*=\s*\[([^\]]*)\]/.exec(args)?.[1] ?? '';
    const methods = [...methodsArg.matchAll(/["'](\w+)["']/g)].map((m) =>
      (m[1] ?? 'GET').toUpperCase(),
    );
    if (methods.length === 0) methods.push('GET');
    const defMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(source.slice(close + 1));
    if (!defMatch) continue;
    const bodyStart = close + 1 + defMatch.index + defMatch[0].length;
    const bodyEnd = findMatching(source, bodyStart - 1, '(', ')');
    // Find function body by indentation.
    const rest = source.slice(bodyEnd + 1);
    const fnLines = rest.split(/\r?\n/);
    const bodyLines: string[] = [];
    for (let i = 1; i < fnLines.length; i += 1) {
      const line = fnLines[i] ?? '';
      if (line.trim() && !/^\s/.test(line)) break;
      bodyLines.push(line);
    }
    const body = bodyLines.join('\n');
    const fullPath = normalizeAnalyzedPath(
      joinRoutePath(blueprints.get(object) ?? '', sanitizeFlaskPath(rawPath)),
    );
    const parameters = new Map<string, NormalizedParameter>(
      pathParameters(fullPath).map((param) => [`path:${param.name}`, param]),
    );
    for (const m of body.matchAll(/request\.args\.get\(\s*["']([^"']+)["']/g)) {
      const name = m[1] ?? '';
      parameters.set(`query:${name}`, {
        name,
        in: 'query',
        required: false,
        schema: { type: 'string' },
      });
    }
    for (const m of body.matchAll(/request\.headers\.get\(\s*["']([^"']+)["']/g)) {
      const name = m[1] ?? '';
      parameters.set(`header:${name}`, {
        name,
        in: 'header',
        required: false,
        schema: { type: 'string' },
      });
    }
    const bodyProps: Record<string, JsonSchema> = {};
    for (const m of body.matchAll(
      /(?:request\.json|request\.get_json\(\))(?:\.get\(\s*["']([^"']+)["']|\[\s*["']([^"']+)["']\s*\]|\[(?:\s*["']([^"']+)["']\s*)\])/g,
    )) {
      const key = m[1] ?? m[2] ?? m[3];
      if (key) bodyProps[key] = {};
    }
    const formProps: Record<string, JsonSchema> = {};
    for (const m of body.matchAll(
      /request\.form(?:\.get\(\s*["']([^"']+)["']|\[\s*["']([^"']+)["']\s*\])/g,
    )) {
      const key = m[1] ?? m[2];
      if (key) formProps[key] = { type: 'string' };
    }
    const hasBody = Object.keys(bodyProps).length > 0;
    const hasForm = Object.keys(formProps).length > 0;
    const requiresAuth = /@(?:login_required|jwt_required|auth_required)\b/.test(
      source.slice(Math.max(0, (match.index ?? 0) - 200), match.index ?? 0),
    );
    for (const method of methods) {
      endpoints.push({
        method,
        path: fullPath,
        parameters: [...parameters.values()],
        ...(hasBody
          ? {
              requestSchema: { type: 'object', properties: bodyProps },
              requestContentType: 'application/json',
            }
          : {}),
        ...(hasForm
          ? {
              requestSchema: { type: 'object', properties: formProps },
              requestContentType: 'application/x-www-form-urlencoded',
            }
          : {}),
        successCode: 200,
        requiresAuth,
        tags: [object],
        analysis: {
          source: 'ast',
          confidence: parameters.size > 0 || hasBody || hasForm ? 'inferred' : 'unknown',
          analyzer: 'python-flask',
          sourceFile: file.path,
          notes: ['Flask 无强类型声明，参数来自 request.args / request.json 等访问模式'],
        },
      });
    }
  }
  return endpoints;
}

function analyzeDjangoUrl(files: RepoFile[]): AnalyzedEndpoint[] {
  const endpoints: AnalyzedEndpoint[] = [];
  const converters: Record<string, JsonSchema> = {
    int: { type: 'integer' },
    uuid: { type: 'string', format: 'uuid' },
    slug: { type: 'string' },
    path: { type: 'string' },
    str: { type: 'string' },
  };
  for (const file of files) {
    if (!/\.py$/i.test(file.path)) continue;
    const source = file.content;
    if (!/\b(?:path|re_path)\s*\(/.test(source) || /fastapi|flask/i.test(source)) continue;
    const regex = /\b(?:re_)?path\s*\(\s*r?["']([^"']+)["']/g;
    for (const match of source.matchAll(regex)) {
      const rawPath = match[1] ?? '';
      if (!rawPath.startsWith('/')) continue;
      const params: NormalizedParameter[] = [];
      const path = normalizeAnalyzedPath(
        rawPath.replace(
          /<(?:(\w+):)?(\w+)>/g,
          (_whole, converter: string | undefined, name: string) => {
            if (name) {
              params.push({
                name,
                in: 'path',
                required: true,
                schema: converters[converter ?? 'str'] ?? { type: 'string' },
              });
            }
            return `{${name}}`;
          },
        ),
      );
      const before = source.slice(Math.max(0, (match.index ?? 0) - 300), match.index ?? 0);
      const requiresAuth = /login_required|permission_required|IsAuthenticated|JWTRequired/.test(
        before + source.slice(match.index ?? 0, (match.index ?? 0) + 400),
      );
      endpoints.push({
        method: 'GET',
        path,
        parameters: params,
        successCode: 200,
        requiresAuth,
        tags: ['django'],
        analysis: {
          source: 'ast',
          confidence: params.length > 0 ? 'inferred' : 'unknown',
          analyzer: 'python-django',
          sourceFile: file.path,
          notes: ['Django URL 规则仅能推断路径参数，请求体/响应模型需 OpenAPI 或 AI 补全'],
        },
      });
    }
  }
  return endpoints;
}

export const pythonAnalyzer: LanguageAnalyzer = {
  name: 'python',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const pyFiles = files.filter((file) => /\.py$/i.test(file.path));
    const models = new Map<string, PyModel>();
    collectModels(pyFiles, models);
    const prefixes = new Map<string, string>();
    for (const file of pyFiles) {
      for (const match of file.content.matchAll(/([A-Za-z_]\w*)\s*=\s*APIRouter\s*\(([^)]*)\)/g)) {
        const name = match[1];
        const args = match[2] ?? '';
        const prefix = paramValue(args, 'prefix') ?? '';
        if (name)
          prefixes.set(
            name,
            normalizeAnalyzedPath(prefix) === '/' ? '' : normalizeAnalyzedPath(prefix),
          );
      }
      for (const match of file.content.matchAll(
        /([A-Za-z_]\w*)\s*=\s*(?:FastAPI|Flask|Blueprint)\s*\(([^)]*)\)/g,
      )) {
        const name = match[1];
        if (!name) continue;
        prefixes.set(name, '');
        const urlPrefix = paramValue(match[2] ?? '', 'url_prefix');
        if (urlPrefix)
          prefixes.set(
            name,
            normalizeAnalyzedPath(urlPrefix) === '/' ? '' : normalizeAnalyzedPath(urlPrefix),
          );
      }
      for (const match of file.content.matchAll(
        /([A-Za-z_]\w*)\.include_router\s*\(\s*([A-Za-z_]\w*)([^)]*)\)/g,
      )) {
        const target = match[2];
        if (!target) continue;
        const includePrefix = paramValue(match[3] ?? '', 'prefix') ?? '';
        if (includePrefix) {
          prefixes.set(
            target,
            normalizeAnalyzedPath(joinRoutePath(includePrefix, prefixes.get(target) ?? '')),
          );
        }
      }
    }
    const endpoints: AnalyzedEndpoint[] = [];
    const blueprints = new Map<string, string>();
    for (const file of pyFiles) {
      if (/FastAPI|APIRouter/.test(file.content)) {
        endpoints.push(...parseFastApi(file, models, prefixes));
      }
      if (/Flask|\.route\s*\(/.test(file.content)) {
        for (const match of file.content.matchAll(
          /([A-Za-z_]\w*)\s*=\s*Blueprint\s*\(([^)]*)\)/g,
        )) {
          const name = match[1];
          const prefix = paramValue(match[2] ?? '', 'url_prefix') ?? '';
          if (name) blueprints.set(name, prefix ? normalizeAnalyzedPath(prefix) : '');
        }
        endpoints.push(...analyzeFlask(file, blueprints));
      }
    }
    endpoints.push(...analyzeDjangoUrl(pyFiles));
    const seen = new Set<string>();
    return endpoints.filter((endpoint) => {
      const key = `${endpoint.method} ${endpoint.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },
};
