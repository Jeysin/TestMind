import { extname } from 'node:path';
import {
  classifyRisk,
  type NormalizedEndpoint,
  type NormalizedFlow,
  type RiskLevel,
} from '@testmind/core';
import { normalizeLocale } from '@testmind/shared';

export interface RepoFile {
  path: string;
  content: string;
}

export const ROUTE_SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.java',
  '.kt',
  '.kts',
  '.go',
  '.rs',
  '.cpp',
  '.cc',
  '.cxx',
  '.hpp',
  '.hh',
  '.hxx',
  '.h',
  '.c',
]);

export function isRouteSourceFile(filePath: string): boolean {
  return ROUTE_SOURCE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

/**
 * Project/deployment config files useful for environment planning (Docker, build manifests,
 * application config and env examples). They do not define API routes but provide tech-stack hints.
 */
const ENVIRONMENT_CONFIG_FILE_RE =
  /(^|\/)(dockerfile(?:\.[^/]+)?|docker-compose[^/]*\.ya?ml|compose[^/]*\.ya?ml|package\.json|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|gradle\.properties|go\.mod|requirements[^/]*\.txt|pyproject\.toml|pipfile|cargo\.toml|[^/]+\.csproj|[^/]+\.sln|application[^/]*\.(?:ya?ml|properties)|bootstrap[^/]*\.(?:ya?ml|properties)|\.env\.(?:example|sample|template)|readme\.md)$/i;

export function isEnvironmentConfigFile(filePath: string): boolean {
  return ENVIRONMENT_CONFIG_FILE_RE.test(filePath.replace(/\\/g, '/'));
}

const ROUTE_HINT_RE =
  /@(?:Get|Post|Put|Patch|Delete|Request)Mapping|@(?:app|router|bp|blueprint|api)\.|@Path\b|#\[(?:get|post|put|patch|delete|route|head|options)|\.(?:GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(|\.HandleFunc\(|\.Handle\(|\.route\(|CROW_ROUTE|ADD_METHOD_TO|METHOD_ADD|Routes::|mg_set_request_handler|ulfius_add_endpoint_by_val|httpd_uri_t|evhttp_set_cb/i;

/**
 * Picks route-related source files as compact context for AI business-flow analysis.
 */
export function selectSourceContextFiles(
  files: RepoFile[],
  maxFiles = 20,
  maxChars = 80_000,
): RepoFile[] {
  const selected: RepoFile[] = [];
  let total = 0;
  for (const file of files) {
    if (selected.length >= maxFiles || total >= maxChars) break;
    if (!ROUTE_HINT_RE.test(file.content)) continue;
    const remaining = maxChars - total;
    const content =
      file.content.length > remaining ? file.content.slice(0, remaining) : file.content;
    if (!content) continue;
    selected.push({ path: file.path, content });
    total += content.length;
  }
  return selected;
}

const SCHEMA_HINT_RE =
  /\b(?:class|interface|type|struct|enum|record)\s+[A-Z]\w*|BaseModel|@Schema|@ApiModelProperty|@JsonProperty|@NotNull|@RequestBody|extends BaseModel|z\.object|defineProps|interface\s+\w+/;

/**
 * Selects route handlers plus DTO/model definition files as compact context for
 * AI schema completion and business-flow generation.
 */
export function selectAnalysisContextFiles(
  files: RepoFile[],
  maxFiles = 60,
  maxChars = 240_000,
): RepoFile[] {
  const selected: RepoFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  const add = (file: RepoFile) => {
    if (selected.length >= maxFiles || total >= maxChars || seen.has(file.path)) return;
    const remaining = maxChars - total;
    const content =
      file.content.length > remaining ? file.content.slice(0, remaining) : file.content;
    if (!content) return;
    seen.add(file.path);
    selected.push({ path: file.path, content });
    total += content.length;
  };
  const supportFiles = files.filter((file) => isEnvironmentConfigFile(file.path));
  for (const file of supportFiles.slice(0, 8)) add(file);
  const routeFiles = files.filter((file) => ROUTE_HINT_RE.test(file.content));
  const schemaFiles = files.filter(
    (file) => !ROUTE_HINT_RE.test(file.content) && SCHEMA_HINT_RE.test(file.content),
  );
  const otherFiles = files.filter(
    (file) => !ROUTE_HINT_RE.test(file.content) && !SCHEMA_HINT_RE.test(file.content),
  );
  let routeIndex = 0;
  let schemaIndex = 0;
  while (
    selected.length < maxFiles &&
    (routeIndex < routeFiles.length || schemaIndex < schemaFiles.length)
  ) {
    const route = routeFiles[routeIndex];
    if (route) {
      add(route);
      routeIndex += 1;
    }
    const schema = schemaFiles[schemaIndex];
    if (schema) {
      add(schema);
      schemaIndex += 1;
    }
  }
  for (const file of routeFiles.slice(routeIndex)) add(file);
  for (const file of otherFiles) add(file);
  return selected;
}

const METHOD_VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

function normalizePath(rawPath: string): string {
  let path = rawPath
    .trim()
    .replace(/<(?:\w+:)?(\w+)>/g, '{$1}')
    .replace(/\(\?P<(\w+)>[^)]+\)/g, '{$1}')
    .replace(/\[([^\]]+)\]/g, '{$1}');
  if (!path) return '/';
  const queryIndex = path.indexOf('?');
  if (queryIndex >= 0) path = path.slice(0, queryIndex);
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
  path = path.replace(/\/+/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return path;
}

function combinePath(prefix: string, subPath: string): string {
  const cleanPrefix = prefix.trim().replace(/\/+$/, '');
  const cleanSub = subPath.trim();
  if (!cleanSub || cleanSub === '/') return cleanPrefix || '/';
  const normalizedSub = cleanSub.startsWith('/') ? cleanSub : `/${cleanSub}`;
  return `${cleanPrefix}${normalizedSub}` || '/';
}

function pathParamNames(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
}

function toEndpoint(method: string, rawPath: string, operationId?: string): NormalizedEndpoint {
  const path = normalizePath(rawPath);
  const normalizedMethod = method.toUpperCase();
  const tags = path.split('/').filter(Boolean).slice(0, 1);
  const successCode = normalizedMethod === 'POST' ? 201 : normalizedMethod === 'DELETE' ? 204 : 200;
  return {
    method: normalizedMethod as NormalizedEndpoint['method'],
    path,
    operationId,
    summary: operationId
      ? `${normalizedMethod} ${path} (${operationId})`
      : `${normalizedMethod} ${path}`,
    tags: tags.length > 0 ? tags : ['default'],
    parameters: pathParamNames(path).map((name) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    analysis: {
      source: 'none',
      confidence: 'unknown',
      analyzer: 'route-scan',
    },
    successCode,
    requiresAuth: false,
    source: 'git',
    riskLevel: classifyRisk(normalizedMethod, path),
  };
}

type AddRoute = (method: string, path: string, operationId?: string) => void;

function parseJsFile(content: string, fileLabel: string, add: AddRoute) {
  // Express / Fastify style: app.get('/path', handler) or router.post(...)
  const expressRegex =
    /\b(?:app|router|server|fastify)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  let match = expressRegex.exec(content);
  while (match) {
    add(match[1].toUpperCase(), match[2], fileLabel);
    match = expressRegex.exec(content);
  }

  // Object-literal route tables: { method: 'GET', path: '/todos', handler: ... }
  const objectRouteRegex =
    /\{\s*method:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]\s*,\s*path:\s*['"]([^'"]+)['"]/g;
  match = objectRouteRegex.exec(content);
  while (match) {
    add(match[1], match[2], fileLabel);
    match = objectRouteRegex.exec(content);
  }

  // NestJS decorators: @Controller('todos') + @Get(':id')
  const controllerMatch = /@Controller\(\s*['"]([^'"]*)['"]\s*\)/.exec(content);
  if (controllerMatch) {
    const prefix = controllerMatch[1] ?? '';
    const nestRegex = /@(Get|Post|Put|Patch|Delete)\(\s*(?:['"]([^'"]*)['"])?\s*\)/g;
    match = nestRegex.exec(content);
    while (match) {
      add(match[1].toUpperCase(), combinePath(prefix, match[2] ?? ''), fileLabel);
      match = nestRegex.exec(content);
    }
  }
}

function parsePythonFile(content: string, fileLabel: string, add: AddRoute) {
  let prefix = '';
  const routerPrefix =
    /(?:APIRouter|Blueprint)\([^)]*?(?:prefix|url_prefix)\s*=\s*['"]([^'"]*)['"]/s.exec(content);
  if (routerPrefix) prefix = routerPrefix[1] ?? '';
  if (!prefix) {
    const fastApiPrefix = /FastAPI\([^)]*root_path\s*=\s*['"]([^'"]*)['"]/s.exec(content);
    if (fastApiPrefix) prefix = fastApiPrefix[1] ?? '';
  }

  // FastAPI / Flask method decorators: @app.get("/path") / @router.post("/path")
  const methodDecoratorRe = /@\w+\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]([^)]*)\)?/g;
  let match = methodDecoratorRe.exec(content);
  while (match) {
    add(match[1].toUpperCase(), combinePath(prefix, match[2]), fileLabel);
    match = methodDecoratorRe.exec(content);
  }

  // @app.route("/path", methods=["GET", "POST"]) and @app.api_route(...)
  const routeDecoratorRe = /@\w+\.(?:route|api_route)\(\s*['"]([^'"]+)['"]([^)]*)\)/g;
  match = routeDecoratorRe.exec(content);
  while (match) {
    const path = match[1];
    const args = match[2] ?? '';
    const methodsBlock = /methods\s*=\s*\[([^\]]*)\]/s.exec(args);
    const methods = methodsBlock
      ? [...methodsBlock[1].matchAll(/['"]([A-Za-z]+)['"]/g)].map((item) => item[1].toUpperCase())
      : ['GET'];
    for (const method of methods.length > 0 ? methods : ['GET']) {
      add(method, combinePath(prefix, path), fileLabel);
    }
    match = routeDecoratorRe.exec(content);
  }

  // Django urlpatterns: path("users/<int:id>/", view)
  const djangoRe = /(?:^|[^\w.])(?:re_)?path\(\s*r?['"]([^'"]*)['"]/g;
  match = djangoRe.exec(content);
  while (match) {
    add('GET', combinePath(prefix, match[1]), fileLabel);
    match = djangoRe.exec(content);
  }
}

function extractAnnotationPath(args: string): string | null {
  const named = /(?:value|path)\s*=\s*(?:\{\s*)?["']([^"']+)["']/.exec(args);
  if (named) return named[1];
  const positional = /^\s*(?:\{\s*)?["']([^"']+)["']/.exec(args);
  return positional?.[1] ?? null;
}

function parseJavaFile(content: string, fileLabel: string, add: AddRoute) {
  const classMatch = /\b(?:class|interface)\s+\w+/.exec(content);
  const classIndex = classMatch?.index ?? content.length;
  let prefix = '';
  const classMappingRe = /@RequestMapping\s*\(([^)]*)\)/g;
  let classMatchResult = classMappingRe.exec(content);
  while (classMatchResult) {
    if (classMatchResult.index >= classIndex) break;
    const extracted = extractAnnotationPath(classMatchResult[1] ?? '');
    if (extracted !== null) {
      prefix = extracted;
      break;
    }
    classMatchResult = classMappingRe.exec(content);
  }

  // Spring MVC / Spring WebFlux annotations (Java & Kotlin)
  const mappingRe = /@(Get|Post|Put|Patch|Delete|Request)Mapping\b(?:\s*\(([^)]*)\))?/g;
  let match = mappingRe.exec(content);
  while (match) {
    if (match.index < classIndex) {
      match = mappingRe.exec(content);
      continue;
    }
    const annotation = match[1];
    const args = match[2] ?? '';
    let methods: string[] = [];
    if (annotation === 'Request') {
      methods = [...args.matchAll(/RequestMethod\.([A-Z]+)/g)].map((item) => item[1]);
      if (methods.length === 0) {
        if (extractAnnotationPath(args) === null) {
          match = mappingRe.exec(content);
          continue;
        }
        methods = ['GET'];
      }
    } else {
      methods = [annotation.toUpperCase()];
    }
    const subPath = extractAnnotationPath(args) ?? '';
    for (const method of methods) {
      add(method, combinePath(prefix, subPath), fileLabel);
    }
    match = mappingRe.exec(content);
  }

  // JAX-RS: @Path("/users") + @GET / @Path("/{id}")
  const jaxPrefixMatch = /@Path\(\s*["']([^"']*)["']\s*\)/.exec(content.slice(0, classIndex));
  const jaxPrefix = jaxPrefixMatch?.[1] ?? '';
  const jaxMethodRe = /@(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
  match = jaxMethodRe.exec(content);
  while (match) {
    if (match.index >= classIndex) {
      const window = content.slice(match.index, match.index + 400);
      const pathMatch = /@Path\(\s*["']([^"']*)["']\s*\)/.exec(window);
      add(match[1], combinePath(jaxPrefix, pathMatch?.[1] ?? ''), fileLabel);
    }
    match = jaxMethodRe.exec(content);
  }
}

function parseGoFile(content: string, fileLabel: string, add: AddRoute) {
  const rawGroups: Array<{ name: string; parent: string; prefix: string }> = [];
  const groupRe = /(\w+)\s*:=\s*(\w+)\.Group\(\s*"([^"]*)"/g;
  let match = groupRe.exec(content);
  while (match) {
    rawGroups.push({ name: match[1], parent: match[2], prefix: match[3] });
    match = groupRe.exec(content);
  }
  const resolveGroup = (name: string, depth = 0): string => {
    if (depth > 8) return '';
    const group = rawGroups.find((item) => item.name === name);
    if (!group) return '';
    const parentPrefix = resolveGroup(group.parent, depth + 1);
    return combinePath(parentPrefix, group.prefix);
  };
  const groupPrefix = (receiver: string) => {
    const direct = rawGroups.find((item) => item.name === receiver);
    return direct ? resolveGroup(receiver) : '';
  };

  // Gin / Echo / Fiber / Chi style: r.GET("/users", h), e.POST(...)
  const routeRe =
    /\b(\w+)\.(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete|Any|HandleFunc|Handle)\(\s*"([^"]+)"/g;
  match = routeRe.exec(content);
  while (match) {
    const receiver = match[1];
    const verb = match[2];
    const rawPath = match[3];
    const prefix = groupPrefix(receiver);
    if (verb === 'HandleFunc' || verb === 'Handle') {
      const rest = content.slice(
        match.index + match[0].length,
        match.index + match[0].length + 200,
      );
      const methods: string[] = [];
      const methodsRe = /\.Methods\(([^)]*)\)/g;
      let methodMatch = methodsRe.exec(rest);
      while (methodMatch) {
        const quoted = [...methodMatch[1].matchAll(/"([A-Za-z]+)"/g)].map((item) =>
          item[1].toUpperCase(),
        );
        if (quoted.length > 0) methods.push(...quoted);
        methodMatch = methodsRe.exec(rest);
      }
      const methodPattern = /^([A-Z]+)\s+(\/\S*)$/.exec(rawPath);
      if (methodPattern) {
        add(methodPattern[1], combinePath(prefix, methodPattern[2]), fileLabel);
      } else {
        for (const method of methods.length > 0 ? methods : ['GET']) {
          add(method, combinePath(prefix, rawPath), fileLabel);
        }
      }
    } else if (verb === 'Any') {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        add(method, combinePath(prefix, rawPath), fileLabel);
      }
    } else {
      add(verb.toUpperCase(), combinePath(prefix, rawPath), fileLabel);
    }
    match = routeRe.exec(content);
  }
}

function parseRustFile(content: string, fileLabel: string, add: AddRoute) {
  // Actix / Rocket attribute macros: #[get("/users")]
  const attrRe = /#\[(get|post|put|patch|delete|head|options)\(\s*"([^"]+)"/g;
  let match = attrRe.exec(content);
  while (match) {
    add(match[1].toUpperCase(), match[2], fileLabel);
    match = attrRe.exec(content);
  }

  // Actix #[route("/users", method = "GET", method = "POST")]
  const routeAttrRe = /#\[route\(\s*"([^"]+)"([^\]]*)\]/g;
  match = routeAttrRe.exec(content);
  while (match) {
    const methods = [...match[2].matchAll(/method\s*=\s*"([A-Za-z]+)"/g)].map((item) =>
      item[1].toUpperCase(),
    );
    for (const method of methods.length > 0 ? methods : ['GET']) {
      add(method, match[1], fileLabel);
    }
    match = routeAttrRe.exec(content);
  }

  // Actix web::resource("/users").route(web::get().to(h))
  const resourceRe = /web::resource\(\s*"([^"]+)"\s*\)/g;
  match = resourceRe.exec(content);
  while (match) {
    const end = content.indexOf(';', match.index);
    const block = content.slice(
      match.index,
      end > 0 ? Math.min(end, match.index + 1200) : match.index + 600,
    );
    const methodRe = /web::(get|post|put|patch|delete)\(\)/g;
    let methodMatch = methodRe.exec(block);
    let count = 0;
    while (methodMatch) {
      add(methodMatch[1].toUpperCase(), match[1], fileLabel);
      count += 1;
      methodMatch = methodRe.exec(block);
    }
    if (count === 0) add('GET', match[1], fileLabel);
    match = resourceRe.exec(content);
  }

  // Axum: .route("/users", get(list).post(create))
  const axumRe = /\.route\(\s*"([^"]+)"\s*,\s*((?:(?!\.route\()[\s\S]){1,300})/g;
  match = axumRe.exec(content);
  while (match) {
    const secondArg = match[2];
    const methodRe = /(?:^|[.\s(])(get|post|put|patch|delete|head|options)\(/g;
    let methodMatch = methodRe.exec(secondArg);
    let count = 0;
    while (methodMatch) {
      add(methodMatch[1].toUpperCase(), match[1], fileLabel);
      count += 1;
      methodMatch = methodRe.exec(secondArg);
    }
    if (count === 0) add('GET', match[1], fileLabel);
    match = axumRe.exec(content);
  }
}

function parseCppFile(content: string, fileLabel: string, add: AddRoute) {
  // cpp-httplib: svr.Get("/users", handler)
  const httplibRe = /\b\w+\.(Get|Post|Put|Patch|Delete|Options)\(\s*"([^"]+)"\s*,/g;
  let match = httplibRe.exec(content);
  while (match) {
    add(match[1].toUpperCase(), match[2], fileLabel);
    match = httplibRe.exec(content);
  }

  // Pistache: Routes::Get(router, "/users")
  const pistacheRe = /Routes::(Get|Post|Put|Patch|Delete|Options)\(\s*[^,]+,\s*"([^"]+)"/g;
  match = pistacheRe.exec(content);
  while (match) {
    add(match[1].toUpperCase(), match[2], fileLabel);
    match = pistacheRe.exec(content);
  }

  // Crow: CROW_ROUTE(app, "/users").methods("GET"_method)
  const crowRe = /CROW_ROUTE\(\s*\w+\s*,\s*"([^"]+)"\s*\)((?:\s*\.\w+\([^;]*?\))*)/g;
  match = crowRe.exec(content);
  while (match) {
    const methods = [
      ...match[2].matchAll(/["']?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["']?_method/gi),
    ].map((item) => item[1].toUpperCase());
    for (const method of methods.length > 0 ? methods : ['GET']) {
      add(method, match[1], fileLabel);
    }
    match = crowRe.exec(content);
  }

  // Drogon: METHOD_ADD(Class::handler, "/users", "GET", "POST") / ADD_METHOD_TO(...)
  const drogonRe =
    /(?:ADD_METHOD_TO|METHOD_ADD|ADD_METHOD)\(\s*[^,]+,\s*"([^"]+)"\s*,\s*([^)]*)\)/g;
  match = drogonRe.exec(content);
  while (match) {
    const methods = [
      ...match[2].matchAll(
        /["']?(Get|Post|Put|Patch|Delete|HEAD|OPTIONS|GET|POST|PUT|PATCH|DELETE)["']?/gi,
      ),
    ]
      .map((item) => item[1].toUpperCase())
      .filter((value) => (METHOD_VERBS as readonly string[]).includes(value));
    for (const method of new Set(methods.length > 0 ? methods : ['GET'])) {
      add(method, match[1], fileLabel);
    }
    match = drogonRe.exec(content);
  }
}

function parseCFile(content: string, fileLabel: string, add: AddRoute) {
  // ulfius: ulfius_add_endpoint_by_val(&instance, "GET", "/users", NULL, 0, &cb, NULL)
  const ulfiusRe =
    /ulfius_add_endpoint_by_val\(\s*[^,]+,\s*"([A-Za-z]+)"\s*,\s*[^,]+,\s*"([^"]+)"/g;
  let match = ulfiusRe.exec(content);
  while (match) {
    add(match[1].toUpperCase(), match[2], fileLabel);
    match = ulfiusRe.exec(content);
  }

  // ESP-IDF httpd_uri_t { .uri = "/users", .method = HTTP_GET }
  const espUriFirst =
    /\.uri\s*=\s*"([^"]+)"[^}]{0,300}?\.method\s*=\s*HTTP_(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/gs;
  match = espUriFirst.exec(content);
  while (match) {
    add(match[2], match[1], fileLabel);
    match = espUriFirst.exec(content);
  }
  const espMethodFirst =
    /\.method\s*=\s*HTTP_(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)[^}]{0,300}?\.uri\s*=\s*"([^"]+)"/gs;
  match = espMethodFirst.exec(content);
  while (match) {
    add(match[1], match[2], fileLabel);
    match = espMethodFirst.exec(content);
  }

  // Mongoose / CivetWeb: mg_set_request_handler(ctx, "/users", handler, ...)
  const mgRe = /mg_set_request_handler\(\s*[^,]+,\s*"([^"]+)"\s*,([^;]*?)\)/gs;
  match = mgRe.exec(content);
  while (match) {
    const methodMatch = /MG_(GET|POST|PUT|PATCH|DELETE)/i.exec(match[2]);
    add((methodMatch?.[1] ?? 'GET').toUpperCase(), match[1], fileLabel);
    match = mgRe.exec(content);
  }

  // libevent: evhttp_set_cb(handle, "/users", handler, arg)
  const evhttpRe = /evhttp_set_cb\(\s*[^,]+,\s*"([^"]+)"/g;
  match = evhttpRe.exec(content);
  while (match) {
    add('GET', match[1], fileLabel);
    match = evhttpRe.exec(content);
  }
}

/**
 * Lightweight multi-language route extractor (regex/heuristic based).
 * Supports JS/TS (Express/Fastify/NestJS), Python (FastAPI/Flask/Django),
 * Java/Kotlin (Spring MVC/WebFlux, JAX-RS), Go (Gin/Echo/Fiber/Chi/net/http),
 * Rust (Actix/Axum/Rocket), C++ (cpp-httplib/Pistache/Crow/Drogon) and
 * C (ulfius/ESP-IDF/Mongoose/CivetWeb/libevent).
 */
export function parseRoutesFromFiles(files: RepoFile[]): NormalizedEndpoint[] {
  const found = new Map<string, NormalizedEndpoint>();

  const add: AddRoute = (method, path, operationId) => {
    if (!method || !path) return;
    const endpoint = toEndpoint(method, path, operationId);
    const key = `${endpoint.method} ${endpoint.path}`;
    if (!found.has(key)) {
      found.set(key, endpoint);
    }
  };

  for (const file of files) {
    const ext = extname(file.path).toLowerCase();
    if (
      ext === '.js' ||
      ext === '.jsx' ||
      ext === '.ts' ||
      ext === '.tsx' ||
      ext === '.mjs' ||
      ext === '.cjs'
    ) {
      parseJsFile(file.content, file.path, add);
    } else if (ext === '.py') {
      parsePythonFile(file.content, file.path, add);
    } else if (ext === '.java' || ext === '.kt' || ext === '.kts') {
      parseJavaFile(file.content, file.path, add);
    } else if (ext === '.go') {
      parseGoFile(file.content, file.path, add);
    } else if (ext === '.rs') {
      parseRustFile(file.content, file.path, add);
    } else if (['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'].includes(ext)) {
      parseCppFile(file.content, file.path, add);
    } else if (ext === '.c') {
      parseCFile(file.content, file.path, add);
    } else if (ext === '.h') {
      parseCppFile(file.content, file.path, add);
      parseCFile(file.content, file.path, add);
    }
  }

  return [...found.values()];
}

function maxRisk(levels: RiskLevel[]): RiskLevel {
  if (levels.includes('high')) return 'high';
  if (levels.includes('medium')) return 'medium';
  return 'low';
}

export function buildFlowsFromEndpoints(
  endpoints: NormalizedEndpoint[],
  locale?: string | null,
): NormalizedFlow[] {
  const isEn = normalizeLocale(locale) === 'en-US';
  const groups = new Map<string, NormalizedEndpoint[]>();
  for (const endpoint of endpoints) {
    const name = endpoint.tags[0] ?? endpoint.path.split('/').filter(Boolean)[0] ?? 'default';
    const list = groups.get(name) ?? [];
    list.push(endpoint);
    groups.set(name, list);
  }
  return [...groups.entries()].map(([name, items]) => ({
    name,
    description: isEn
      ? `${name} related endpoints: ${items.map((item) => `${item.method} ${item.path}`).join(', ')}`
      : `${name} 相关接口：${items.map((item) => `${item.method} ${item.path}`).join('、')}`,
    endpointRefs: items.map((item) => `${item.method} ${item.path}`),
    riskLevel: maxRisk(items.map((item) => item.riskLevel)),
  }));
}
