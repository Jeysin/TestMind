import type { EndpointAnalysis, NormalizedParameter } from '@testmind/core';
import {
  type AnalyzedEndpoint,
  type LanguageAnalyzer,
  normalizeAnalyzedPath,
  pathParameters,
  type RepoFile,
} from './analyzer-types';

type JsonSchema = Record<string, unknown>;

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
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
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

function normalizeCppPath(path: string): string {
  return normalizeAnalyzedPath(
    path.replace(/<([^>]+)>/g, '{$1}').replace(/:([A-Za-z_]\w*)/g, '{$1}'),
  );
}

interface RawRoute {
  method: string;
  path: string;
  body: string;
  sourceFile: string;
}

function collectRoutes(file: RepoFile): RawRoute[] {
  const source = file.content;
  const routes: RawRoute[] = [];
  const isCpp = /\.(?:cpp|cc|cxx|hpp|hh|hxx|h)$/i.test(file.path);
  const isC = /\.c$/i.test(file.path);

  if (isCpp) {
    // cpp-httplib: svr.Get("/x", [](const Request&, Response&) { ... })
    const httplibRegex = /\b([A-Za-z_]\w*)\.(Get|Post|Put|Patch|Delete|Options)\s*\(\s*"([^"]+)"/g;
    for (const match of source.matchAll(httplibRegex)) {
      const method = (match[2] ?? 'GET').toUpperCase();
      const rawPath = match[3] ?? '';
      const callOpen = source.indexOf('(', (match.index ?? 0) + (match[0]?.length ?? 0));
      const brace = source.indexOf('{', (match.index ?? 0) + (match[0]?.length ?? 0));
      let body = '';
      if (brace > 0) {
        const braceClose = findMatching(source, brace, '{', '}');
        if (braceClose > brace && brace - (match.index ?? 0) < 400) {
          body = source.slice(brace, braceClose + 1);
        }
      }
      void callOpen;
      routes.push({ method, path: normalizeCppPath(rawPath), body, sourceFile: file.path });
    }
    // Crow: CROW_ROUTE(app, "/x").methods("POST"_method)([](const request& req) { ... })
    const crowRegex = /CROW_ROUTE\s*\(\s*([A-Za-z_]\w*)\s*,\s*"([^"]+)"\s*\)/g;
    for (const match of source.matchAll(crowRegex)) {
      let cursor = (match.index ?? 0) + match[0].length;
      const tail = source.slice(cursor);
      const methodsMatch = /^\.methods\s*\(([^)]*)\)/.exec(tail);
      let methods = ['GET'];
      if (methodsMatch?.[1]) {
        const parsed = [...methodsMatch[1].matchAll(/["']?(\w+)["']?\s*(?:_method)?/g)]
          .map((m) => (m[1] ?? '').toUpperCase())
          .filter((m) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(m));
        if (parsed.length > 0) methods = parsed;
        cursor += methodsMatch[0].length;
      }
      const braceOffset = source.indexOf('{', cursor);
      let body = '';
      if (braceOffset > 0 && braceOffset - cursor < 500) {
        const braceClose = findMatching(source, braceOffset, '{', '}');
        if (braceClose > braceOffset) body = source.slice(braceOffset, braceClose + 1);
      }
      const path = normalizeCppPath(match[2] ?? '');
      for (const method of methods) routes.push({ method, path, body, sourceFile: file.path });
    }
    // Drogon: METHOD_ADD(Controller::handler, "/x", ...) / ADD_METHOD_TO(..., "/x", "POST") / PATH_ADD
    const drogonRegex = /(?:METHOD_ADD|ADD_METHOD_TO|PATH_ADD)\s*\(([^;]{0,500}?)\)\s*;/g;
    for (const match of source.matchAll(drogonRegex)) {
      const args = match[1] ?? '';
      const pathMatch = /"([^"]+)"/.exec(args);
      if (!pathMatch?.[1]) continue;
      const path = normalizeCppPath(pathMatch[1]);
      const methodStrings = [...args.matchAll(/"([A-Za-z]+)"/g)]
        .map((m) => (m[1] ?? '').toUpperCase())
        .filter((value) =>
          ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value),
        );
      const enumMethods = [...args.matchAll(/\b(?:Get|Post|Put|Patch|Delete|Options)\b/g)].map(
        (m) => (m[0] ?? '').toUpperCase(),
      );
      const methods = [...new Set([...methodStrings, ...enumMethods])];
      if (methods.length === 0) methods.push(...(args.startsWith('PATH_ADD') ? ['GET'] : []));
      for (const method of methods) {
        routes.push({ method, path, body: '', sourceFile: file.path });
      }
    }
    // Pistache: routes->Get("/x", handler)
    const pistacheRegex = /\broutes\s*->\s*(Get|Post|Put|Delete|Patch|Options)\s*\(\s*"([^"]+)"/g;
    for (const match of source.matchAll(pistacheRegex)) {
      const method = (match[1] ?? 'GET').toUpperCase();
      const path = normalizeCppPath(match[2] ?? '');
      const brace = source.indexOf('{', (match.index ?? 0) + match[0].length);
      let body = '';
      if (brace > 0) {
        const close = findMatching(source, brace, '{', '}');
        if (close > brace && brace - (match.index ?? 0) < 500)
          body = source.slice(brace, close + 1);
      }
      routes.push({ method, path, body, sourceFile: file.path });
    }
  }

  if (isC || isCpp) {
    // Framework-agnostic registration for C: ulfius / ESP-IDF / Mongoose / libevent.
    // These frameworks register (method, url) pairs via tables or callbacks; baseline route scanner
    // already identifies the paths. Here we inspect known request-parsing patterns relative to them.
    const urlPatternRegex =
      /(?:httpd_uri_t|mg_set_request_handler|evhttp_set_cb|ulfius_add_endpoint_by_val)/g;
    for (const match of source.matchAll(urlPatternRegex)) {
      const tail = source.slice(match.index ?? 0, (match.index ?? 0) + 3000);
      const pathMatch = /"(\/[^"]*)"/.exec(tail);
      if (!pathMatch?.[1]) continue;
      const methodMatch =
        /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|HTTP_(GET|POST|PUT|PATCH|DELETE)\b|_method\s*=\s*"(\w+)"/.exec(
          tail.slice(tail.indexOf(pathMatch[0])),
        );
      const method = (
        methodMatch?.[1] ??
        methodMatch?.[2] ??
        methodMatch?.[3] ??
        'GET'
      ).toUpperCase();
      routes.push({
        method,
        path: normalizeCppPath(pathMatch[1]),
        body: tail,
        sourceFile: file.path,
      });
    }
  }
  return routes;
}

function extractCalibration(body: string): {
  parameters: NormalizedParameter[];
  requestSchema?: JsonSchema;
  requestContentType?: string;
} {
  const queryMap = new Map<string, NormalizedParameter>();
  const bodyProps: Record<string, JsonSchema> = {};
  const formProps: Record<string, JsonSchema> = {};
  let contentType: string | undefined;

  const addQuery = (name: string, schema: JsonSchema = { type: 'string' }) => {
    if (!name) return;
    queryMap.set(`query:${name}`, { name, in: 'query', required: false, schema });
  };

  for (const match of body.matchAll(
    /(?:get_param_value|has_param|get_query_param|get_arg)\s*\(\s*"([^"]+)"\s*\)/g,
  )) {
    addQuery(match[1] ?? '');
  }
  for (const match of body.matchAll(
    /(?:get_header_value|Header\.Get|getHeader)\s*\(\s*"([^"]+)"\s*\)/g,
  )) {
    const name = match[1] ?? '';
    if (name) {
      queryMap.set(`header:${name}`, {
        name,
        in: 'header',
        required: false,
        schema: { type: 'string' },
      });
    }
  }
  // Pistache request.query().get("x") / hasQuery
  for (const match of body.matchAll(/\.query\(\)\.get\s*\(\s*"([^"]+)"\s*\)/g)) {
    addQuery(match[1] ?? '');
  }
  // C: ulfius map_url / map_post_body
  for (const match of body.matchAll(
    /u_map_get\s*\(\s*([A-Za-z_]\w*->map_\w+)\s*,\s*"([^"]+)"\s*\)/g,
  )) {
    const mapName = match[1] ?? '';
    const name = match[2] ?? '';
    if (!name) continue;
    if (/map_post_body|map_body/.test(mapName)) {
      formProps[name] = { type: 'string' };
      contentType = 'application/x-www-form-urlencoded';
    } else {
      addQuery(name);
    }
  }
  // C: ESP-IDF query helper / Mongoose mg_get_var / generic query_key_value
  for (const match of body.matchAll(
    /(?:httpd_query_key_value|mg_get_var|mg_get_http_var|evhttp_parse_query_str)\s*\([^;]*?"([A-Za-z_][\w-]*)"\s*,\s*"([^"]+)"/g,
  )) {
    const name = match[2] ?? '';
    if (name) addQuery(name);
  }
  for (const match of body.matchAll(/mg_get_var\s*\([^,]+,\s*[^,]+,\s*"([^"]+)"/g)) {
    addQuery(match[1] ?? '');
  }
  // JSON body keys, e.g. body["name"], j["items"], cJSON_GetObjectItem(body, "email")
  const jsonBody =
    /(?:json[:\s]*:?parse\s*\(|get_json|nlohmann::json|Json::Value|cJSON_Parse|json::parse)/i.test(
      body,
    );
  for (const match of body.matchAll(
    /\b(?:body|json|payload|data|j|reqJson)\s*\[\s*"([^"]+)"\s*\]/g,
  )) {
    const name = match[1] ?? '';
    if (!name) continue;
    bodyProps[name] = {};
    contentType = 'application/json';
  }
  for (const match of body.matchAll(
    /cJSON_GetObjectItem(?:CaseSensitive)?\s*\([^,]+,\s*"([^"]+)"\s*\)/g,
  )) {
    const name = match[1] ?? '';
    if (!name) continue;
    bodyProps[name] = {};
    contentType = 'application/json';
  }
  if (Object.keys(bodyProps).length > 0 && !jsonBody) {
    // Still accept explicit index access as best-effort body fields.
    contentType = contentType ?? 'application/json';
  }

  let requestSchema: JsonSchema | undefined;
  if (Object.keys(formProps).length > 0) {
    requestSchema = { type: 'object', properties: formProps };
    contentType = 'application/x-www-form-urlencoded';
  } else if (Object.keys(bodyProps).length > 0) {
    requestSchema = { type: 'object', properties: bodyProps };
    contentType = contentType ?? 'application/json';
  }
  return { parameters: [...queryMap.values()], requestSchema, requestContentType: contentType };
}

function analyzeRoute(route: RawRoute): AnalyzedEndpoint {
  const pathParametersList = pathParameters(route.path);
  const parameters = new Map<string, NormalizedParameter>(
    pathParametersList.map((param) => [`path:${param.name}`, param]),
  );
  const extracted = extractCalibration(route.body);
  for (const param of extracted.parameters) {
    parameters.set(`${param.in}:${param.name}`, param);
  }
  const hasSchema = Boolean(extracted.requestSchema);
  const hasParams = parameters.size > 0;
  const analysis: EndpointAnalysis = {
    source: 'ast',
    confidence: hasSchema || hasParams ? 'inferred' : 'unknown',
    analyzer: 'cpp-c',
    sourceFile: route.sourceFile,
    notes: ['C/C++ 无统一反射/类型声明，参数与请求体为模式匹配的 best-effort 推断'],
  };
  return {
    method: route.method,
    path: route.path,
    parameters: [...parameters.values()],
    ...(extracted.requestSchema
      ? {
          requestSchema: extracted.requestSchema,
          requestContentType: extracted.requestContentType ?? 'application/json',
        }
      : {}),
    successCode: 200,
    requiresAuth: false,
    tags: ['default'],
    analysis,
  };
}

export const cppAnalyzer: LanguageAnalyzer = {
  name: 'cpp',
  analyze(files: RepoFile[]): AnalyzedEndpoint[] {
    const sourceFiles = files.filter((file) => /\.(?:cpp|cc|cxx|hpp|hh|hxx|h|c)$/i.test(file.path));
    const seen = new Map<string, AnalyzedEndpoint>();
    for (const file of sourceFiles) {
      for (const route of collectRoutes(file)) {
        const endpoint = analyzeRoute(route);
        const key = `${endpoint.method} ${endpoint.path}`;
        const existing = seen.get(key);
        if (!existing) {
          seen.set(key, endpoint);
          continue;
        }
        const existingScore = (existing.parameters?.length ?? 0) + (existing.requestSchema ? 5 : 0);
        const nextScore = (endpoint.parameters?.length ?? 0) + (endpoint.requestSchema ? 5 : 0);
        if (nextScore > existingScore) seen.set(key, endpoint);
      }
    }
    return [...seen.values()];
  },
};
