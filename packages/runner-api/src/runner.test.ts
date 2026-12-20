import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { evaluateAssertions } from './assertions';
import { executeApiCase } from './runner';
import { assertUrlAllowed, isPrivateAddress } from './ssrf';
import { extractFromResponse, redactValue, renderTemplate } from './variables';

describe('assertion engine', () => {
  const context = {
    status: 200,
    headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' },
    body: { id: '1', title: 'demo', items: [{ price: 10 }], status: 'open' },
    durationMs: 42,
  };

  it('evaluates status, field, required, type and header assertions', () => {
    const results = evaluateAssertions(
      [
        { type: 'status', expected: 200 },
        { type: 'header', path: 'x-request-id', expected: 'req-1' },
        { type: 'jsonRequired', path: '$', fields: ['id', 'title'] },
        { type: 'jsonType', path: '$.items', expected: 'array' },
        { type: 'jsonField', path: '$.items[0].price', expected: 10 },
        { type: 'jsonField', path: '$.id', operator: 'regex', expected: '^\\d+$' },
        { type: 'jsonField', path: '$.status', operator: 'equals', expected: 'open' },
      ],
      context,
    );
    expect(results.every((item) => item.passed)).toBe(true);
  });

  it('reports expected vs actual for failures', () => {
    const [statusResult, fieldResult] = evaluateAssertions(
      [
        { type: 'status', expected: 201 },
        { type: 'jsonField', path: '$.id', expected: '2' },
      ],
      context,
    );
    expect(statusResult.passed).toBe(false);
    expect(statusResult.expected).toBe(201);
    expect(statusResult.actual).toBe(200);
    expect(fieldResult.passed).toBe(false);
  });

  it('validates JSON schema and business rules', () => {
    const [schemaResult, ruleResult, timeResult] = evaluateAssertions(
      [
        {
          type: 'schema',
          schema: {
            type: 'object',
            required: ['id', 'title'],
            properties: { id: { type: 'string' }, title: { type: 'string' } },
          },
        },
        { type: 'businessRule', expression: "status === 200 && body.status === 'open'" },
        { type: 'responseTime', expected: 100 },
      ],
      context,
    );
    expect(schemaResult.passed).toBe(true);
    expect(ruleResult.passed).toBe(true);
    expect(timeResult.passed).toBe(true);
  });
});

describe('variables, redaction and extraction', () => {
  it('renders placeholders and secret references', () => {
    const rendered = renderTemplate(
      { url: '{{base}}/todos/{{id}}', token: '{{secret:API_TOKEN}}' },
      { base: 'http://example.com', id: '1' },
      { API_TOKEN: 'top-secret' },
    );
    expect(rendered).toEqual({ url: 'http://example.com/todos/1', token: 'top-secret' });
    expect(() => renderTemplate('{{missing}}', {}, {})).toThrow('Unresolved variable');
  });

  it('redacts sensitive keys and secret values', () => {
    const redacted = redactValue(
      {
        headers: { authorization: 'Bearer top-secret' },
        body: { password: 'p', note: 'token is top-secret' },
      },
      ['top-secret'],
    ) as { headers: { authorization: string }; body: { password: string; note: string } };
    expect(redacted.headers.authorization).toBe('***');
    expect(redacted.body.password).toBe('***');
    expect(redacted.body.note).toBe('token is ***');
  });

  it('extracts variables from body, headers and status', () => {
    const extracted = extractFromResponse(
      [
        { name: 'todoId', path: '$.id' },
        { name: 'requestId', path: 'x-request-id', source: 'header' },
        { name: 'code', path: '', source: 'status' },
      ],
      { id: 'abc' },
      { 'x-request-id': 'req-9' },
      201,
    );
    expect(extracted).toEqual({ todoId: 'abc', requestId: 'req-9', code: '201' });
  });
});

describe('SSRF guard', () => {
  it('detects private addresses', () => {
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('10.0.0.5')).toBe(true);
    expect(isPrivateAddress('192.168.1.1')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });

  it('blocks loopback by default, allows in local test mode, always blocks metadata', async () => {
    await expect(assertUrlAllowed('http://127.0.0.1:3000/test')).rejects.toThrow('SSRF blocked');
    await expect(
      assertUrlAllowed('http://127.0.0.1:3000/test', { allowPrivateNetwork: true }),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertUrlAllowed('http://169.254.169.254/latest/meta-data', { allowPrivateNetwork: true }),
    ).rejects.toThrow('metadata');
    await expect(assertUrlAllowed('ftp://example.com/file')).rejects.toThrow(
      'Unsupported protocol',
    );
  });
});

describe('HTTP runner', () => {
  it('executes requests with variables, scripts, extraction and assertions', async () => {
    const server = createServer((req, res) => {
      const auth = req.headers.authorization;
      if (req.url?.startsWith('/todos') && req.method === 'POST') {
        if (auth !== 'Bearer secret-token') {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(201, { 'content-type': 'application/json', 'x-request-id': 'req-123' });
        res.end(JSON.stringify({ id: 'todo-1', title: 'created', owner: 'tester' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const result = await executeApiCase({
        case: {
          method: 'POST',
          path: '/todos',
          scenario: 'positive',
          request: {
            body: { title: '{{title}}' },
            headers: { 'x-trace': '{{trace}}' },
            auth: true,
          },
          variables: [{ name: 'title', example: 'demo' }],
          scripts: {
            pre: "setVariable('trace', 'trace-' + variables.title);",
            post: 'setVariable("owner", response.body.owner);',
          },
          extractions: [{ name: 'createdId', path: '$.id' }],
          assertions: [
            { type: 'status', expected: 201 },
            { type: 'jsonField', path: '$.title', expected: 'created' },
            { type: 'header', path: 'x-request-id', expected: 'req-123' },
            { type: 'businessRule', expression: "status === 201 && body.owner === 'tester'" },
          ],
        },
        environment: { baseUrl: `http://127.0.0.1:${port}`, variables: {} },
        secrets: { AUTH_TOKEN: 'secret-token' },
        datasetRow: { title: 'demo' },
        allowPrivateNetwork: true,
      });
      expect(result.status).toBe('passed');
      expect(result.assertions).toHaveLength(4);
      expect(result.extractedVariables.createdId).toBe('todo-1');
      expect(result.extractedVariables.owner).toBe('tester');
      expect(JSON.stringify(result.request)).not.toContain('secret-token');
      expect(result.request.headers).toMatchObject({ authorization: '***' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('returns failed for assertion mismatch and error for SSRF', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const failed = await executeApiCase({
        case: {
          method: 'GET',
          path: '/health',
          assertions: [{ type: 'status', expected: 201 }],
        },
        environment: { baseUrl: `http://127.0.0.1:${port}` },
        allowPrivateNetwork: true,
      });
      expect(failed.status).toBe('failed');

      const blocked = await executeApiCase({
        case: { method: 'GET', path: '/health', assertions: [{ type: 'status', expected: 200 }] },
        environment: { baseUrl: `http://127.0.0.1:${port}` },
      });
      expect(blocked.status).toBe('error');
      expect(blocked.error).toContain('SSRF blocked');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
