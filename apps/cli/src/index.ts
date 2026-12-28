#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { APP_NAME, APP_VERSION } from '@testmind/shared';
import { Command } from 'commander';
import { type CliConfig, type CliUser, loadConfig, saveConfig } from './config';

const program = new Command();

program.name('testmind').description(`${APP_NAME} CLI`).version(APP_VERSION);

async function apiFetch<T>(config: CliConfig, path: string, init: RequestInit = {}): Promise<T> {
  if (!config.token) {
    throw new Error(
      'Not logged in. Run: testmind login --token <token> or --email <email> --password <password>',
    );
  }
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${config.token}`);
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`${config.serverUrl}${path}`, { ...init, headers });
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : undefined;
  if (!response.ok) {
    const error = (payload as { error?: { message?: string } } | undefined)?.error;
    throw new Error(error?.message ?? `Request failed with status ${response.status}`);
  }
  return payload as T;
}

async function apiFetchText(config: CliConfig, path: string): Promise<string> {
  if (!config.token) {
    throw new Error(
      'Not logged in. Run: testmind login --token <token> or --email <email> --password <password>',
    );
  }
  const response = await fetch(`${config.serverUrl}${path}`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  const text = await response.text();
  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // keep default message
    }
    throw new Error(message);
  }
  return text;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

program
  .command('config')
  .description('View or update CLI configuration')
  .argument('[action]', 'get | set', 'get')
  .argument('[key]', 'serverUrl | token')
  .argument('[value]')
  .action((action: string, key?: string, value?: string) => {
    const config = loadConfig();

    if (action === 'get') {
      if (key === 'serverUrl' || key === 'token') {
        console.log(config[key] ?? '');
      } else {
        printJson(config);
      }
      return;
    }

    if (action === 'set') {
      if (key !== 'serverUrl' && key !== 'token') {
        console.error('Usage: testmind config set <serverUrl|token> <value>');
        process.exitCode = 1;
        return;
      }
      if (!value) {
        console.error(`Missing value for ${key}`);
        process.exitCode = 1;
        return;
      }
      saveConfig({ ...config, [key]: value });
      console.log(`Saved ${key}`);
      return;
    }

    console.error('Usage: testmind config <get|set> [key] [value]');
    process.exitCode = 1;
  });

program
  .command('login')
  .description('Save an API token, or log in with email and password')
  .option('-t, --token <token>', 'API token created in TestMind')
  .option('-e, --email <email>', 'Account email')
  .option('-p, --password <password>', 'Account password')
  .action(async (options: { token?: string; email?: string; password?: string }) => {
    const config = loadConfig();

    if (options.token) {
      saveConfig({ ...config, token: options.token });
      console.log(`Token saved for ${config.serverUrl}`);
      return;
    }

    if (options.email && options.password) {
      try {
        const response = await fetch(`${config.serverUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: options.email, password: options.password }),
        });
        const payload = (await response.json()) as
          | { accessToken: string; refreshToken: string; user: CliUser }
          | { error?: { message?: string } };
        if (!response.ok || !('accessToken' in payload)) {
          const message = 'error' in payload ? payload.error?.message : undefined;
          throw new Error(message ?? `Login failed with status ${response.status}`);
        }
        saveConfig({
          ...config,
          token: payload.accessToken,
          refreshToken: payload.refreshToken,
          user: payload.user,
        });
        console.log(`Logged in as ${payload.user.email}`);
      } catch (error) {
        console.error(`Login failed: ${(error as Error).message}`);
        process.exitCode = 1;
      }
      return;
    }

    console.error('Usage: testmind login --token <token> | --email <email> --password <password>');
    process.exitCode = 1;
  });

async function waitForTask(
  config: CliConfig,
  projectId: string,
  taskId: string,
): Promise<Record<string, unknown>> {
  for (;;) {
    const task = await apiFetch<Record<string, unknown>>(
      config,
      `/api/projects/${projectId}/generation-tasks/${taskId}`,
    );
    const status = String(task.status ?? '');
    if (['succeeded', 'failed', 'cancelled'].includes(status)) {
      return task;
    }
    process.stdout.write(`\r[task] ${status} ${task.progress ?? 0}% ${task.stage ?? ''}   `);
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
}

program
  .command('scan')
  .description('Import an OpenAPI document or scan a Git repository (multi-language routes)')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--openapi <urlOrFile>', 'OpenAPI URL or local file path')
  .option('--git', 'Scan the Git repository configured on the project')
  .option('--repo <repoUrl>', 'Remote Git repository URL (saved to the project before scanning)')
  .option(
    '--branch <branch>',
    'Git branch (optional, saved to the project when --repo/--git is used)',
  )
  .action(
    async (options: {
      project: string;
      openapi?: string;
      git?: boolean;
      repo?: string;
      branch?: string;
    }) => {
      try {
        const config = loadConfig();
        if (!options.openapi && !options.repo && !options.git) {
          throw new Error('Provide --openapi <url|file>, --git or --repo <url>');
        }
        let model: Record<string, unknown>;
        if (options.repo || options.git) {
          if (options.repo || options.branch) {
            await apiFetch<Record<string, unknown>>(config, `/api/projects/${options.project}`, {
              method: 'PATCH',
              body: JSON.stringify({
                ...(options.repo ? { repoUrl: options.repo } : {}),
                ...(options.branch ? { repoBranch: options.branch } : {}),
              }),
            });
          }
          model = await apiFetch<Record<string, unknown>>(
            config,
            `/api/projects/${options.project}/system-model/connect-git`,
            { method: 'POST' },
          );
        } else {
          const source = options.openapi as string;
          let body: Record<string, unknown>;
          if (/^https?:\/\//i.test(source)) {
            body = { sourceType: 'url', url: source };
          } else {
            const { readFileSync } = await import('node:fs');
            const { basename } = await import('node:path');
            body = {
              sourceType: 'file',
              filename: basename(source),
              content: readFileSync(source, 'utf8'),
            };
          }
          model = await apiFetch<Record<string, unknown>>(
            config,
            `/api/projects/${options.project}/system-model/import-openapi`,
            { method: 'POST', body: JSON.stringify(body) },
          );
        }
        console.log(
          `System model v${model.version}: ${model.title} — ${model.summary ?? ''} (endpoints: ${Array.isArray(model.endpoints) ? model.endpoints.length : 0})`,
        );
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

const generate = program.command('generate').description('Generate test plans or API cases');

generate
  .command('plan')
  .description('Generate a test plan from the latest system model')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--prompt <text>', 'Optional prompt to further guide AI on top of built-in prompt')
  .action(async (options: { project: string; prompt?: string }) => {
    try {
      const config = loadConfig();
      const prompt = options.prompt?.trim();
      const task = await apiFetch<Record<string, unknown>>(
        config,
        `/api/projects/${options.project}/generation-tasks`,
        {
          method: 'POST',
          body: JSON.stringify({ type: 'test_plan', ...(prompt ? { prompt } : {}) }),
        },
      );
      const finished = await waitForTask(config, options.project, String(task.id));
      console.log();
      printJson(finished.result ?? finished);
      if (finished.status !== 'succeeded') process.exitCode = 1;
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

generate
  .command('cases')
  .description('Generate API test cases from the latest system model')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--plan <planId>', 'Optional test plan ID')
  .option('--prompt <text>', 'Optional prompt to further guide AI on top of built-in prompt')
  .action(async (options: { project: string; plan?: string; prompt?: string }) => {
    try {
      const config = loadConfig();
      const prompt = options.prompt?.trim();
      const task = await apiFetch<Record<string, unknown>>(
        config,
        `/api/projects/${options.project}/generation-tasks`,
        {
          method: 'POST',
          body: JSON.stringify({
            type: 'api_cases',
            ...(options.plan ? { planId: options.plan } : {}),
            ...(prompt ? { prompt } : {}),
          }),
        },
      );
      const finished = await waitForTask(config, options.project, String(task.id));
      console.log();
      printJson(finished.result ?? finished);
      if (finished.status !== 'succeeded') process.exitCode = 1;
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

program
  .command('whoami')
  .description('Show the currently authenticated user')
  .action(async () => {
    try {
      const user = await apiFetch<CliUser>(loadConfig(), '/api/auth/me');
      printJson(user);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

const project = program.command('project').description('Project commands');

project
  .command('list')
  .description('List projects')
  .action(async () => {
    try {
      const result = await apiFetch<{
        items: Array<{ id: string; name: string; syncStatus?: string; role?: string }>;
      }>(loadConfig(), '/api/projects?page=1&pageSize=100');
      for (const item of result.items) {
        console.log(`${item.id}\t${item.name}\t${item.syncStatus ?? '-'}\t${item.role ?? ''}`);
      }
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

project
  .command('create')
  .description('Create a project')
  .requiredOption('-n, --name <name>', 'Project name')
  .option('-d, --description <description>', 'Project description')
  .option('-r, --repo <repoUrl>', 'Remote Git repository URL (optional)')
  .option('-b, --branch <branch>', 'Git branch (optional, defaults to repository default branch)')
  .action(
    async (options: { name: string; description?: string; repo?: string; branch?: string }) => {
      try {
        const created = await apiFetch<{ id: string; name: string }>(
          loadConfig(),
          '/api/projects',
          {
            method: 'POST',
            body: JSON.stringify({
              name: options.name,
              description: options.description,
              ...(options.repo ? { repoUrl: options.repo } : {}),
              ...(options.branch ? { repoBranch: options.branch } : {}),
            }),
          },
        );
        console.log(`Created project ${created.name} (${created.id})`);
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

project
  .command('get <projectId>')
  .description('Show project overview')
  .action(async (projectId: string) => {
    try {
      const overview = await apiFetch<unknown>(loadConfig(), `/api/projects/${projectId}/overview`);
      printJson(overview);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

interface RunSummary {
  status: string;
  progress?: number;
  passRate?: number;
  total?: number;
  completed?: number;
  passed?: number;
  failed?: number;
  errors?: number;
  durationMs?: number;
  endpointCoverage?: { covered: number; total: number; ratio: number };
}

interface RunReport {
  summary: RunSummary;
  results: Array<{
    caseName: string;
    status: string;
    durationMs: number;
    error?: string | null;
    failedAssertions?: Array<{
      message?: string;
      type?: string;
      expected?: unknown;
      actual?: unknown;
    }>;
  }>;
}

async function waitForRun(
  config: CliConfig,
  projectId: string,
  runId: string,
  quiet = false,
): Promise<Record<string, unknown>> {
  for (;;) {
    const run = await apiFetch<Record<string, unknown>>(
      config,
      `/api/projects/${projectId}/runs/${runId}`,
    );
    const status = String(run.status ?? '');
    const stats = (run.stats ?? {}) as RunSummary;
    if (['succeeded', 'failed', 'cancelled'].includes(status)) {
      return run;
    }
    if (!quiet) {
      process.stdout.write(
        `\r[run] ${status} ${stats.progress ?? 0}% ${stats.completed ?? 0}/${stats.total ?? 0}   `,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
}

const run = program.command('run').description('Execute test suites');

run
  .command('suite <name>')
  .description('Run a test suite by name and wait for the result')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--env <environmentId>', 'Environment ID')
  .option('--data-set <dataSetId>', 'Test data set ID')
  .option('--json', 'Output the run result as JSON')
  .action(
    async (
      name: string,
      options: { project: string; env?: string; dataSet?: string; json?: boolean },
    ) => {
      try {
        const config = loadConfig();
        const suites = await apiFetch<{ items: Array<{ id: string; name: string }> }>(
          config,
          `/api/projects/${options.project}/suites`,
        );
        const suite = suites.items.find((item) => item.name === name);
        if (!suite) {
          throw new Error(`Suite not found: ${name}`);
        }
        const created = await apiFetch<{ id: string }>(
          config,
          `/api/projects/${options.project}/suites/${suite.id}/run`,
          {
            method: 'POST',
            body: JSON.stringify({
              ...(options.env ? { environmentId: options.env } : {}),
              ...(options.dataSet ? { dataSetId: options.dataSet } : {}),
            }),
          },
        );
        const finished = await waitForRun(
          config,
          options.project,
          created.id,
          Boolean(options.json),
        );
        const report = await apiFetch<RunReport>(
          config,
          `/api/projects/${options.project}/runs/${created.id}/report`,
        );
        if (!options.json) console.log();
        if (options.json) {
          printJson({ run: finished, report });
        } else {
          const summary = report.summary;
          console.log(
            `Run ${created.id}: ${finished.status} — passed ${summary.passed ?? 0}/${summary.completed ?? 0} (${Math.round((summary.passRate ?? 0) * 100)}%), duration ${summary.durationMs ?? 0}ms, coverage ${Math.round((summary.endpointCoverage?.ratio ?? 0) * 100)}%`,
          );
          for (const item of report.results.filter((result) => result.status !== 'passed')) {
            const reasons =
              item.error ??
              (item.failedAssertions ?? [])
                .map((assertion) => assertion.message ?? `assertion ${assertion.type} failed`)
                .join('; ');
            console.log(`  FAIL ${item.caseName}: ${reasons}`);
          }
        }
        if (finished.status !== 'succeeded') process.exitCode = 1;
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

program
  .command('export')
  .description('Export test assets as JSON or YAML')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('-f, --format <format>', 'json | yaml', 'json')
  .option('-o, --output <file>', 'Output file path (defaults to stdout)')
  .option('--status <status>', 'Filter cases by status')
  .option('--tag <tag>', 'Filter cases by tag')
  .option('--type <type>', 'Filter cases by type (api | ui_web | ui_desktop)')
  .option('--include-versions', 'Include case version history')
  .action(
    async (options: {
      project: string;
      format: string;
      output?: string;
      status?: string;
      tag?: string;
      type?: string;
      includeVersions?: boolean;
    }) => {
      try {
        if (!['json', 'yaml'].includes(options.format)) {
          throw new Error('format must be json or yaml');
        }
        const params = new URLSearchParams({ format: options.format });
        if (options.status) params.set('status', options.status);
        if (options.tag) params.set('tag', options.tag);
        if (options.type) params.set('type', options.type);
        if (options.includeVersions) params.set('includeVersions', 'true');
        const text = await apiFetchText(
          loadConfig(),
          `/api/projects/${options.project}/assets/export?${params.toString()}`,
        );
        if (options.output) {
          writeFileSync(options.output, text, 'utf8');
          console.log(`Exported to ${options.output}`);
        } else {
          process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
        }
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

interface ChangeDiffSummary {
  total?: number;
  breaking?: number;
  nonBreaking?: number;
}

interface ChangeImpactSummary {
  affectedCases?: number;
  willFail?: number;
  assertionUpdate?: number;
  coverageGap?: number;
  needsReview?: number;
}

interface ProposalSummary {
  id: string;
  type: string;
  status: string;
  title: string;
  confidence: number;
  caseId: string | null;
  caseName?: string | null;
  rationale?: string;
  diff?: Array<Record<string, unknown>>;
  appliedCaseId?: string | null;
  appliedVersion?: number | null;
}

interface ChangeEventSummary {
  id: string;
  title: string;
  status: string;
  source: string;
  provider: string;
  summary: string;
  error?: string | null;
  diff?: { summary?: ChangeDiffSummary; degraded?: boolean; confidence?: number };
  impact?: { summary?: ChangeImpactSummary };
  proposals?: ProposalSummary[];
}

function printChangeEvent(event: ChangeEventSummary, options: { json?: boolean } = {}) {
  if (options.json) {
    printJson(event);
    return;
  }
  const diffSummary = event.diff?.summary ?? {};
  const impactSummary = event.impact?.summary ?? {};
  console.log(`事件 ${event.id}: ${event.title}`);
  console.log(
    `  状态: ${event.status} | 来源: ${event.source}/${event.provider}${event.diff?.degraded ? ` | 降级置信度 ${Math.round((event.diff.confidence ?? 0) * 100)}%` : ''}`,
  );
  if (event.summary) console.log(`  摘要: ${event.summary}`);
  if (event.error) console.log(`  错误: ${event.error}`);
  console.log(
    `  变更: 共 ${diffSummary.total ?? 0}（破坏性 ${diffSummary.breaking ?? 0}）| 影响: 会失败 ${impactSummary.willFail ?? 0}，断言需更新 ${impactSummary.assertionUpdate ?? 0}，需人工确认 ${impactSummary.needsReview ?? 0}，可新增覆盖 ${impactSummary.coverageGap ?? 0}`,
  );
  const proposals = event.proposals ?? [];
  if (proposals.length > 0) {
    console.log('  更新建议:');
    for (const proposal of proposals) {
      console.log(
        `    ${proposal.id} [${proposal.status}] ${proposal.type} ${proposal.title} (置信度 ${Math.round((proposal.confidence ?? 0) * 100)}%)`,
      );
    }
  }
}

const sync = program
  .command('sync')
  .description('Change awareness: events, impact analysis and update proposals');

sync
  .command('events')
  .description('List change events')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--status <status>', 'Filter by status')
  .option('--json', 'Output JSON')
  .action(async (options: { project: string; status?: string; json?: boolean }) => {
    try {
      const params = new URLSearchParams({ page: '1', pageSize: '50' });
      if (options.status) params.set('status', options.status);
      const result = await apiFetch<{ items: ChangeEventSummary[] }>(
        loadConfig(),
        `/api/projects/${options.project}/change-events?${params.toString()}`,
      );
      if (options.json) {
        printJson(result);
        return;
      }
      if (result.items.length === 0) {
        console.log('No change events found');
        return;
      }
      for (const event of result.items) {
        const diffSummary = event.diff?.summary ?? {};
        const impactSummary = event.impact?.summary ?? {};
        console.log(
          `${event.id}\t${event.status}\t${event.source}/${event.provider}\tchanges=${diffSummary.total ?? 0} (breaking ${diffSummary.breaking ?? 0})\taffected=${impactSummary.affectedCases ?? 0}\t${event.title}`,
        );
      }
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

sync
  .command('openapi')
  .description('Detect changes by comparing a new OpenAPI document with the latest system model')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('-f, --file <file>', 'Local OpenAPI file path')
  .option('-u, --url <url>', 'OpenAPI URL')
  .option('--filename <name>', 'Source filename label')
  .option('--apply', 'Apply the new OpenAPI document as a new system model version')
  .option('--json', 'Output JSON')
  .action(
    async (options: {
      project: string;
      file?: string;
      url?: string;
      filename?: string;
      apply?: boolean;
      json?: boolean;
    }) => {
      try {
        if (!options.file && !options.url) {
          throw new Error('Provide --file <path> or --url <url>');
        }
        const body: Record<string, unknown> = {};
        if (options.file) {
          body.content = readFileSync(options.file, 'utf8');
          body.filename = options.filename ?? options.file.split(/[\\/]/).pop();
        }
        if (options.url) body.url = options.url;
        if (options.filename) body.filename = options.filename;
        if (options.apply) body.apply = true;
        const event = await apiFetch<ChangeEventSummary>(
          loadConfig(),
          `/api/projects/${options.project}/change-events/openapi`,
          { method: 'POST', body: JSON.stringify(body) },
        );
        printChangeEvent(event, options);
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

sync
  .command('git')
  .description('Detect code changes between two commits of a repository')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--repo <repoUrl>', 'Remote Git repository URL (optional, defaults to project config)')
  .requiredOption('--base <commit>', 'Base commit SHA')
  .requiredOption('--head <commit>', 'Head commit SHA')
  .option('--branch <branch>', 'Branch name (optional, defaults to project config)')
  .option('--json', 'Output JSON')
  .action(
    async (options: {
      project: string;
      repo?: string;
      base: string;
      head: string;
      branch?: string;
      json?: boolean;
    }) => {
      try {
        const event = await apiFetch<ChangeEventSummary>(
          loadConfig(),
          `/api/projects/${options.project}/change-events/git`,
          {
            method: 'POST',
            body: JSON.stringify({
              ...(options.repo ? { repoUrl: options.repo } : {}),
              baseCommit: options.base,
              headCommit: options.head,
              ...(options.branch ? { branch: options.branch } : {}),
            }),
          },
        );
        printChangeEvent(event, options);
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

sync
  .command('show <eventId>')
  .description('Show change event detail with diff, impact and proposals')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--json', 'Output JSON')
  .action(async (eventId: string, options: { project: string; json?: boolean }) => {
    try {
      const event = await apiFetch<ChangeEventSummary>(
        loadConfig(),
        `/api/projects/${options.project}/change-events/${eventId}`,
      );
      printChangeEvent(event, options);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

sync
  .command('apply <eventId>')
  .description('Apply an OpenAPI change event as a new system model version')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--json', 'Output JSON')
  .action(async (eventId: string, options: { project: string; json?: boolean }) => {
    try {
      const result = await apiFetch<{
        alreadyApplied?: boolean;
        model?: { version?: number; title?: string };
      }>(loadConfig(), `/api/projects/${options.project}/change-events/${eventId}/apply`, {
        method: 'POST',
      });
      if (options.json) {
        printJson(result);
        return;
      }
      console.log(
        `System model v${result.model?.version ?? '?'} applied${result.alreadyApplied ? ' (already applied)' : ''}`,
      );
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

sync
  .command('proposals')
  .description('List update proposals')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--event <eventId>', 'Filter by change event')
  .option('--status <status>', 'Filter by status (pending | accepted | rejected)')
  .option('--json', 'Output JSON')
  .action(async (options: { project: string; event?: string; status?: string; json?: boolean }) => {
    try {
      const params = new URLSearchParams({ page: '1', pageSize: '100' });
      if (options.event) params.set('changeEventId', options.event);
      if (options.status) params.set('status', options.status);
      const result = await apiFetch<{ items: ProposalSummary[] }>(
        loadConfig(),
        `/api/projects/${options.project}/update-proposals?${params.toString()}`,
      );
      if (options.json) {
        printJson(result);
        return;
      }
      if (result.items.length === 0) {
        console.log('No update proposals found');
        return;
      }
      for (const proposal of result.items) {
        console.log(
          `${proposal.id}\t${proposal.status}\t${proposal.type}\tconfidence=${Math.round((proposal.confidence ?? 0) * 100)}%\t${proposal.title}`,
        );
      }
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

sync
  .command('accept <proposalId>')
  .description('Accept an update proposal and apply it to the test asset')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--run-affected', 'Rerun suites affected by the change event after accepting')
  .option('--env <environmentId>', 'Environment ID for affected suite runs')
  .option('--data-set <dataSetId>', 'Data set ID for affected suite runs')
  .option('--comment <comment>', 'Review comment')
  .option('--json', 'Output JSON')
  .action(
    async (
      proposalId: string,
      options: {
        project: string;
        runAffected?: boolean;
        env?: string;
        dataSet?: string;
        comment?: string;
        json?: boolean;
      },
    ) => {
      try {
        const result = await apiFetch<{
          proposal: ProposalSummary;
          case: { id: string; name: string; version: number; method: string; path: string };
          affectedRuns?: { runs?: Array<{ run?: { id: string; name: string }; error?: string }> };
        }>(loadConfig(), `/api/projects/${options.project}/update-proposals/${proposalId}/accept`, {
          method: 'POST',
          body: JSON.stringify({
            ...(options.runAffected ? { runAffectedSuites: true } : {}),
            ...(options.env ? { environmentId: options.env } : {}),
            ...(options.dataSet ? { dataSetId: options.dataSet } : {}),
            ...(options.comment ? { comment: options.comment } : {}),
          }),
        });
        if (options.json) {
          printJson(result);
          return;
        }
        console.log(
          `Accepted proposal ${proposalId}: ${result.case.method} ${result.case.path} · ${result.case.name} (v${result.case.version})`,
        );
        const runs = result.affectedRuns?.runs ?? [];
        if (runs.length > 0) {
          for (const item of runs) {
            console.log(
              item.run
                ? `  affected run: ${item.run.id} ${item.run.name}`
                : `  affected run failed: ${item.error ?? 'unknown error'}`,
            );
          }
        }
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

sync
  .command('reject <proposalId>')
  .description('Reject an update proposal')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .option('--note <note>', 'Review note')
  .option('--json', 'Output JSON')
  .action(
    async (proposalId: string, options: { project: string; note?: string; json?: boolean }) => {
      try {
        const proposal = await apiFetch<ProposalSummary>(
          loadConfig(),
          `/api/projects/${options.project}/update-proposals/${proposalId}/reject`,
          {
            method: 'POST',
            body: JSON.stringify({ ...(options.note ? { note: options.note } : {}) }),
          },
        );
        if (options.json) {
          printJson(proposal);
          return;
        }
        console.log(`Rejected proposal ${proposalId}`);
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

sync
  .command('run-affected')
  .description('Rerun suites affected by a change event')
  .requiredOption('-p, --project <projectId>', 'Project ID')
  .requiredOption('--event <eventId>', 'Change event ID')
  .option('--env <environmentId>', 'Environment ID')
  .option('--data-set <dataSetId>', 'Data set ID')
  .option('--json', 'Output JSON')
  .action(
    async (options: {
      project: string;
      event: string;
      env?: string;
      dataSet?: string;
      json?: boolean;
    }) => {
      try {
        const result = await apiFetch<{
          suites: Array<{ id: string; name: string }>;
          runs: Array<{ suiteName: string; run?: { id: string; name: string }; error?: string }>;
        }>(
          loadConfig(),
          `/api/projects/${options.project}/change-events/${options.event}/run-affected`,
          {
            method: 'POST',
            body: JSON.stringify({
              ...(options.env ? { environmentId: options.env } : {}),
              ...(options.dataSet ? { dataSetId: options.dataSet } : {}),
            }),
          },
        );
        if (options.json) {
          printJson(result);
          return;
        }
        if (result.runs.length === 0) {
          console.log('No affected suites found');
          return;
        }
        for (const item of result.runs) {
          console.log(
            item.run
              ? `Suite ${item.suiteName}: created run ${item.run.id} (${item.run.name})`
              : `Suite ${item.suiteName}: failed to run — ${item.error ?? 'unknown error'}`,
          );
        }
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

run
  .command('retry-blocked <runId>')
  .description('Retry only blocked test cases from a previous run')
  .requiredOption('--project <projectId>', 'Project ID')
  .option('--json', 'Print raw JSON result')
  .action(async (runId: string, options: { project: string; json?: boolean }) => {
    try {
      const result = await apiFetch<{ id: string; name: string; status: string }>(
        loadConfig(),
        `/api/projects/${options.project}/runs/${runId}/retry-blocked`,
        { method: 'POST' },
      );
      if (options.json) {
        printJson(result);
        return;
      }
      console.log(`Created blocked-case retry run ${result.id} (${result.name})`);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

const data = program
  .command('data')
  .description('Test data resources, fixtures and readiness commands');

data
  .command('preflight')
  .description('Check test data readiness before running cases')
  .requiredOption('--project <projectId>', 'Project ID')
  .option('--env <environmentId>', 'Environment ID')
  .option('--suite <suiteId>', 'Test suite ID')
  .option('--plan <planId>', 'Test plan ID')
  .option('--cases <caseIds>', 'Comma separated test case IDs')
  .option('--dataset <dataSetId>', 'Test data set ID')
  .option('--fixtures <fixtureIds>', 'Comma separated fixture IDs')
  .option('--json', 'Print raw JSON result')
  .action(
    async (options: {
      project: string;
      env?: string;
      suite?: string;
      plan?: string;
      cases?: string;
      dataset?: string;
      fixtures?: string;
      json?: boolean;
    }) => {
      try {
        const body = {
          ...(options.env ? { environmentId: options.env } : {}),
          ...(options.suite ? { suiteId: options.suite } : {}),
          ...(options.plan ? { planId: options.plan } : {}),
          ...(options.cases
            ? {
                caseIds: options.cases
                  .split(',')
                  .map((id) => id.trim())
                  .filter(Boolean),
              }
            : {}),
          ...(options.dataset ? { dataSetId: options.dataset } : {}),
          ...(options.fixtures
            ? {
                fixtureIds: options.fixtures
                  .split(',')
                  .map((id) => id.trim())
                  .filter(Boolean),
              }
            : {}),
        };
        const result = await apiFetch<{
          summary: { total: number; ready: number; needsBinding: number; blocked: number };
          environmentPolicy: string;
          cases: Array<{
            caseId: string;
            name: string;
            readiness: string;
            requirements: Array<{
              variable: string;
              message?: string;
              suggestions?: Array<{ label: string }>;
            }>;
          }>;
        }>(loadConfig(), `/api/projects/${options.project}/runs/preflight`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (options.json) {
          printJson(result);
          return;
        }
        console.log(
          `Readiness: ${result.summary.ready} ready, ${result.summary.needsBinding} need binding, ${result.summary.blocked} blocked (policy: ${result.environmentPolicy})`,
        );
        for (const item of result.cases) {
          if (item.readiness === 'ready') continue;
          console.log(`- [${item.readiness}] ${item.name} (${item.caseId})`);
          for (const requirement of item.requirements) {
            if (requirement.suggestions === undefined) continue;
            const label =
              requirement.suggestions[0]?.label ?? requirement.message ?? requirement.variable;
            console.log(`    ${requirement.variable}: ${label}`);
          }
        }
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

data
  .command('resources')
  .description('List environment data resources')
  .requiredOption('--project <projectId>', 'Project ID')
  .requiredOption('--env <environmentId>', 'Environment ID')
  .option('--json', 'Print raw JSON result')
  .action(async (options: { project: string; env: string; json?: boolean }) => {
    try {
      const result = await apiFetch<{
        items: Array<{
          id: string;
          name: string;
          type: string;
          enabled: boolean;
          lastStatus: string;
        }>;
      }>(
        loadConfig(),
        `/api/projects/${options.project}/environments/${options.env}/data-resources`,
      );
      if (options.json) {
        printJson(result);
        return;
      }
      for (const item of result.items) {
        console.log(
          `${item.name} (${item.type}, ${item.enabled ? 'enabled' : 'disabled'}, status: ${item.lastStatus}) — ${item.id}`,
        );
      }
      if (result.items.length === 0) console.log('No data resources');
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

data
  .command('fixtures')
  .description('List data fixtures')
  .requiredOption('--project <projectId>', 'Project ID')
  .option('--status <status>', 'draft | approved | archived')
  .option('--json', 'Print raw JSON result')
  .action(async (options: { project: string; status?: string; json?: boolean }) => {
    try {
      const query = options.status ? `?status=${encodeURIComponent(options.status)}` : '';
      const result = await apiFetch<{
        items: Array<{
          id: string;
          name: string;
          status: string;
          source: string;
          provides: string[];
          referenceCount: number;
        }>;
      }>(loadConfig(), `/api/projects/${options.project}/data-fixtures${query}`);
      if (options.json) {
        printJson(result);
        return;
      }
      for (const item of result.items) {
        console.log(
          `${item.name} (${item.status}, ${item.source}, refs: ${item.referenceCount}, provides: ${item.provides.join(',') || '-'}) — ${item.id}`,
        );
      }
      if (result.items.length === 0) console.log('No data fixtures');
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  });

data
  .command('generate-fixtures')
  .description('Trigger AI/hybrid generation of data fixture drafts')
  .requiredOption('--project <projectId>', 'Project ID')
  .option('--env <environmentId>', 'Environment ID')
  .option('--cases <caseIds>', 'Comma separated test case IDs')
  .option('--prompt <prompt>', 'Optional generation guidance')
  .option('--json', 'Print raw JSON result')
  .action(
    async (options: {
      project: string;
      env?: string;
      cases?: string;
      prompt?: string;
      json?: boolean;
    }) => {
      try {
        const result = await apiFetch<{ id: string; status: string; type: string }>(
          loadConfig(),
          `/api/projects/${options.project}/generation-tasks`,
          {
            method: 'POST',
            body: JSON.stringify({
              type: 'data_fixtures',
              ...(options.env ? { environmentId: options.env } : {}),
              ...(options.cases
                ? {
                    caseIds: options.cases
                      .split(',')
                      .map((id) => id.trim())
                      .filter(Boolean),
                  }
                : {}),
              ...(options.prompt ? { prompt: options.prompt } : {}),
            }),
          },
        );
        if (options.json) {
          printJson(result);
          return;
        }
        console.log(`Started fixture generation task ${result.id} (${result.status})`);
      } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
      }
    },
  );

void program.parseAsync(process.argv);
