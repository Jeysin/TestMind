#!/usr/bin/env node
/**
 * M1 API smoke test.
 * Requires a running server (default http://localhost:3000) with PostgreSQL/RustFS/Valkey ready.
 * Exercises: setup/login/refresh, API tokens, projects, members, RBAC, environments,
 * secrets, model configs, iterations, requirements, audit logs.
 */
const BASE_URL = (process.env.TESTMIND_SERVER_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_EMAIL = process.env.TESTMIND_ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.TESTMIND_ADMIN_PASSWORD ?? 'Admin12345!';
const suffix = Date.now();

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function request(path, { method = 'GET', token, body, expectedStatus } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE_URL}/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : undefined;
  } catch {
    payload = text;
  }
  if (expectedStatus !== undefined) {
    assert(
      response.status === expectedStatus,
      `${method} ${path} expected ${expectedStatus}, got ${response.status}: ${text.slice(0, 300)}`,
    );
  } else if (!response.ok) {
    throw new Error(`${method} ${path} failed with ${response.status}: ${text.slice(0, 300)}`);
  }
  return { status: response.status, data: payload };
}

async function main() {
  console.log(`[m1-smoke] target: ${BASE_URL}`);

  // 1. setup / login
  const status = await request('/auth/setup-status');
  console.log('[m1-smoke] setupRequired =', status.data.setupRequired);
  let auth;
  if (status.data.setupRequired) {
    const setup = await request('/auth/setup', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: 'TestMind Admin' },
      expectedStatus: 201,
    });
    auth = setup.data;
  } else {
    const login = await request('/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      expectedStatus: 201,
    });
    auth = login.data;
  }
  assert(auth.accessToken && auth.refreshToken && auth.user.email === ADMIN_EMAIL, 'login tokens');
  console.log('[m1-smoke] authenticated as', auth.user.email);

  const me = await request('/auth/me', { token: auth.accessToken });
  assert(me.data.id === auth.user.id, 'me returns current user');

  // 2. refresh rotation
  const refreshed = await request('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: auth.refreshToken },
    expectedStatus: 201,
  });
  assert(refreshed.data.accessToken && refreshed.data.refreshToken, 'refresh tokens issued');
  await request('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: auth.refreshToken },
    expectedStatus: 401,
  });
  console.log('[m1-smoke] refresh rotation ok');

  // 3. API token auth
  const apiToken = await request('/auth/api-tokens', {
    method: 'POST',
    token: refreshed.data.accessToken,
    body: { name: `smoke-${suffix}`, scopes: ['projects:read'], expiresInDays: 7 },
    expectedStatus: 201,
  });
  assert(apiToken.data.token.startsWith('tm_'), 'api token prefix');
  const meByToken = await request('/auth/me', { token: apiToken.data.token });
  assert(meByToken.data.id === auth.user.id, 'api token authenticates');
  await request(`/auth/api-tokens/${apiToken.data.apiToken.id}`, {
    method: 'DELETE',
    token: refreshed.data.accessToken,
  });
  await request('/auth/me', { token: apiToken.data.token, expectedStatus: 401 });
  console.log('[m1-smoke] API token create/use/revoke ok');

  const token = refreshed.data.accessToken;

  // 4. project lifecycle
  const project = await request('/projects', {
    method: 'POST',
    token,
    body: { name: `Smoke Project ${suffix}`, description: 'M1 smoke test project' },
    expectedStatus: 201,
  });
  const projectId = project.data.id;
  assert(project.data.role === 'owner', 'creator is owner');
  const projects = await request('/projects', { token });
  assert(
    projects.data.items.some((item) => item.id === projectId),
    'created project appears in list',
  );
  await request(`/projects/${projectId}`, {
    method: 'PATCH',
    token,
    body: { description: 'Updated by smoke test' },
  });
  console.log('[m1-smoke] project create/list/update ok');

  // 5. create a second user + member + RBAC
  const memberEmail = `member-${suffix}@example.com`;
  await request('/users', {
    method: 'POST',
    token,
    body: { email: memberEmail, password: 'Member12345!', name: 'Smoke Member', role: 'user' },
    expectedStatus: 201,
  });
  const memberLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: memberEmail, password: 'Member12345!' },
    expectedStatus: 201,
  });
  const memberToken = memberLogin.data.accessToken;
  await request(`/projects/${projectId}/members`, {
    method: 'POST',
    token,
    body: { email: memberEmail, role: 'member' },
    expectedStatus: 201,
  });
  const memberProjects = await request('/projects', { token: memberToken });
  assert(
    memberProjects.data.items.some((item) => item.id === projectId),
    'member sees project',
  );
  await request(`/projects/${projectId}`, {
    method: 'PATCH',
    token: memberToken,
    body: { name: 'Should Fail' },
    expectedStatus: 403,
  });
  console.log('[m1-smoke] member invite + RBAC (member cannot update project) ok');

  // 6. environment / secret
  const env = await request(`/projects/${projectId}/environments`, {
    method: 'POST',
    token,
    body: {
      name: 'staging',
      baseUrl: 'https://staging.example.com',
      variables: { tenant: 'demo' },
    },
    expectedStatus: 201,
  });
  const envId = env.data.id;
  const secret = await request(`/projects/${projectId}/secrets`, {
    method: 'POST',
    token,
    body: {
      key: 'API_TOKEN',
      value: 'super-secret-value',
      environmentId: envId,
      description: 'demo',
    },
    expectedStatus: 201,
  });
  assert(secret.data.valueMasked === '********', 'secret value is masked');
  assert(
    !JSON.stringify(secret.data).includes('super-secret-value'),
    'secret value never returned',
  );
  console.log('[m1-smoke] environment + encrypted secret ok');

  // 7. model config (masked api key, default handling)
  const model = await request(`/projects/${projectId}/model-configs`, {
    method: 'POST',
    token,
    body: {
      name: 'Smoke Model',
      provider: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1',
      apiKey: 'sk-smoke-secret-key-1234',
      isDefault: true,
    },
    expectedStatus: 201,
  });
  assert(model.data.apiKeyMasked === '****1234', 'model api key masked');
  assert(!JSON.stringify(model.data).includes('sk-smoke-secret-key'), 'model api key not returned');
  await request(`/projects/${projectId}/model-configs/${model.data.id}`, {
    method: 'PATCH',
    token,
    body: { model: 'gpt-4.1-mini' },
  });
  console.log('[m1-smoke] model config CRUD + masking ok');

  // 8. iterations + requirements
  const iteration = await request(`/projects/${projectId}/iterations`, {
    method: 'POST',
    token,
    body: {
      name: 'Sprint 1',
      goal: 'M1',
      status: 'active',
      startAt: '2026-12-20',
      endAt: '2026-12-31',
    },
    expectedStatus: 201,
  });
  const requirement = await request(`/projects/${projectId}/requirements`, {
    method: 'POST',
    token,
    body: {
      title: 'Support project management',
      description: 'M1 requirement',
      priority: 'high',
      status: 'open',
      iterationId: iteration.data.id,
    },
    expectedStatus: 201,
  });
  assert(requirement.data.iterationId === iteration.data.id, 'requirement links iteration');
  const requirements = await request(`/projects/${projectId}/requirements?priority=high`, {
    token,
  });
  assert(requirements.data.items.length >= 1, 'requirements list filter works');
  console.log('[m1-smoke] iteration + requirement CRUD ok');

  // 9. overview + audit logs
  const overview = await request(`/projects/${projectId}/overview`, { token });
  assert(overview.data.counts.members === 2, 'overview members count');
  assert(overview.data.counts.environments === 1, 'overview environments count');
  assert(overview.data.counts.secrets === 1, 'overview secrets count');
  assert(overview.data.counts.modelConfigs === 1, 'overview model config count');
  const audit = await request(`/projects/${projectId}/audit-logs`, { token });
  assert(audit.data.items.length > 0, 'audit logs recorded');
  assert(
    audit.data.items.some((item) => item.action.includes('/environments')),
    'audit log captures environment creation',
  );
  console.log('[m1-smoke] overview + audit logs ok');

  // 10. readiness
  const ready = await request('/readyz');
  assert(ready.data.status === 'ok', 'readyz is ok');
  console.log('[m1-smoke] readyz ok');

  console.log('[m1-smoke] ALL CHECKS PASSED');
}

main().catch((error) => {
  console.error('[m1-smoke] FAILED:', error.message);
  process.exitCode = 1;
});
