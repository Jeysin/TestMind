import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { describe, expect, it } from 'vitest';
import { ensureCertificateAuthority } from './cert';
import { dispatchRequest } from './dispatch';
import { startGatewayServer } from './server';
import { createGatewayState, type GatewayDouble } from './types';

function doubles(): GatewayDouble[] {
  return [
    {
      slug: 'sms',
      template: 'sms',
      hosts: ['sms.example.com'],
      config: {
        scenarios: [
          {
            id: 'limit',
            name: '触发限流',
            fault: 'rate_limit',
            when: { contains: 'limit-me' },
          },
          { id: 'success', name: '正常', default: true },
        ],
      },
    },
    {
      slug: 'mail',
      template: 'email',
      hosts: ['mail.example.com'],
      config: { scenarios: [{ id: 'success', default: true }] },
    },
    {
      slug: 'wx',
      template: 'wechat',
      hosts: ['api.weixin.qq.com'],
      config: {
        users: [{ jsCode: 'good-code', openid: 'openid-alice', unionid: 'union-1' }],
        scenarios: [
          { id: 'bad', name: '无效 code', fault: 'invalid', when: { jsCode: 'bad-code' } },
          { id: 'success', name: '正常', default: true },
        ],
      },
    },
    {
      slug: 'pay',
      template: 'http_stub',
      hosts: ['pay.example.com'],
      config: {
        scenarios: [
          {
            id: 'once-503',
            name: '首次 503',
            status: 503,
            body: { error: 'unavailable' },
            when: { path: '/pay', method: 'POST' },
            times: 1,
          },
          {
            id: 'custom',
            name: '自定义',
            status: 201,
            body: { ok: 'created' },
            headers: { 'x-custom': 'yes' },
            when: { header: 'x-scenario', headerValue: 'created' },
          },
          { id: 'success', name: '默认成功', default: true },
        ],
      },
    },
  ];
}

describe('stub gateway dispatch', () => {
  it('serves sms template with side-channel code and scenario matching', async () => {
    const state = createGatewayState();
    const first = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: '/api/stub/p1/sms/v1/sms/send',
      headers: { host: 'testmind.local' },
      body: { phone: '13800000000', content: '您的验证码是 482913，5 分钟内有效' },
    });
    expect(first.matched).toBe(true);
    expect(first.outcome?.response.status).toBe(200);
    expect(first.outcome?.event.kind).toBe('stub');
    expect(first.outcome?.event.result).toMatchObject({
      phone: '13800000000',
      code: '482913',
    });
    expect(first.outcome?.event.template).toBe('sms');
    expect(first.outcome?.event.path).toBe('/v1/sms/send');

    const limited = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: 'http://sms.example.com/send',
      host: 'sms.example.com',
      body: { phone: '13800000000', content: 'limit-me 验证码 111111' },
    });
    expect(limited.outcome?.response.status).toBe(429);
    expect(limited.outcome?.event.matchedScenario).toBe('limit');
    expect(limited.outcome?.event.matchedFault).toBe('rate_limit');
  });

  it('generates a deterministic code when the template has no digits', async () => {
    const state = createGatewayState();
    const first = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: 'http://sms.example.com/send',
      host: 'sms.example.com',
      body: { phone: '13800000001', content: '验证码已发送' },
    });
    expect(first.outcome?.event.result?.code).toMatch(/^\d{6}$/);
  });

  it('serves email template and extracts links', async () => {
    const outcome = await dispatchRequest({
      doubles: doubles(),
      state: createGatewayState(),
      method: 'POST',
      url: 'http://mail.example.com/send',
      host: 'mail.example.com',
      body: {
        to: 'alice@example.com',
        subject: '重置密码',
        html: '<p>验证码 778899</p><a href="https://app.example.com/reset?token=abc">reset</a>',
      },
    });
    expect(outcome.outcome?.response.status).toBe(200);
    expect(outcome.outcome?.event.result).toMatchObject({
      to: 'alice@example.com',
      subject: '重置密码',
      code: '778899',
      links: ['https://app.example.com/reset?token=abc'],
    });
  });

  it('serves wechat template paths and trigger scenarios', async () => {
    const state = createGatewayState();
    const login = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'GET',
      url: 'http://api.weixin.qq.com/sns/jscode2session?appid=wx1&js_code=good-code',
      host: 'api.weixin.qq.com',
    });
    expect(login.outcome?.response.body).toMatchObject({
      openid: 'openid-alice',
      unionid: 'union-1',
    });
    expect(login.outcome?.event.result).toMatchObject({
      openid: 'openid-alice',
      jsCode: 'good-code',
    });

    const token = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'GET',
      url: 'http://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential',
      host: 'api.weixin.qq.com',
    });
    expect(token.outcome?.response.body).toMatchObject({ expires_in: 7200 });
    expect(
      String((token.outcome?.response.body as { access_token?: string })?.access_token),
    ).toMatch(/^tm_at_/);

    const invalid = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'GET',
      url: 'http://api.weixin.qq.com/sns/jscode2session?js_code=bad-code',
      host: 'api.weixin.qq.com',
    });
    expect(invalid.outcome?.response.status).toBe(200);
    expect(invalid.outcome?.response.body).toEqual({ errcode: 40029, errmsg: 'invalid code' });
    expect(invalid.outcome?.event.matchedFault).toBe('invalid');
  });

  it('honours ordered scenarios with times and header triggers', async () => {
    const state = createGatewayState();
    const first = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: 'http://pay.example.com/pay',
      host: 'pay.example.com',
      body: { amount: 1 },
    });
    expect(first.outcome?.response.status).toBe(503);
    const second = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: 'http://pay.example.com/pay',
      host: 'pay.example.com',
      body: { amount: 1 },
    });
    expect(second.outcome?.response.status).toBe(200);
    expect(second.outcome?.event.matchedScenario).toBe('success');

    const created = await dispatchRequest({
      doubles: doubles(),
      state,
      method: 'POST',
      url: 'http://pay.example.com/orders',
      host: 'pay.example.com',
      headers: { 'x-scenario': 'created' },
      body: {},
    });
    expect(created.outcome?.response.status).toBe(201);
    expect(created.outcome?.response.headers['x-custom']).toBe('yes');
  });

  it('records upstream responses in record mode and replays explicit scenarios', async () => {
    const recordDouble: GatewayDouble = {
      slug: 'pay',
      template: 'http_stub',
      hosts: ['pay.example.com'],
      config: {
        upstream: 'https://real.example.com',
        record: true,
        scenarios: [{ id: 'success', default: true }],
      },
    };
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(JSON.stringify({ id: 'order-1', status: 'paid' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const recorded = await dispatchRequest({
      doubles: [recordDouble],
      state: createGatewayState(),
      method: 'POST',
      url: 'http://pay.example.com/pay?channel=wx',
      host: 'pay.example.com',
      headers: { 'content-type': 'application/json' },
      body: { amount: 10 },
      fetchImpl,
    });
    expect(calls[0]?.url).toBe('https://real.example.com/pay?channel=wx');
    expect(recorded.outcome?.event.kind).toBe('recorded');
    expect(recorded.outcome?.response.status).toBe(201);
    expect(recorded.outcome?.response.body).toEqual({ id: 'order-1', status: 'paid' });

    const matchedDouble: GatewayDouble = {
      ...recordDouble,
      config: {
        ...recordDouble.config,
        scenarios: [
          { id: 'promoted', when: { method: 'POST', path: '/pay' }, status: 200, body: { ok: 1 } },
        ],
      },
    };
    const replayed = await dispatchRequest({
      doubles: [matchedDouble],
      state: createGatewayState(),
      method: 'POST',
      url: 'http://pay.example.com/pay',
      host: 'pay.example.com',
      body: {},
      fetchImpl,
    });
    expect(replayed.outcome?.event.kind).toBe('stub');
    expect(replayed.outcome?.event.matchedScenario).toBe('promoted');
    expect(calls).toHaveLength(1);
  });
});

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

describe('stub gateway server', () => {
  it('proxies declared hosts and blocks undeclared egress', async () => {
    const events: Array<Record<string, unknown>> = [];
    const gateway = await startGatewayServer({
      port: 0,
      host: '127.0.0.1',
      getConfig: () => ({ doubles: doubles() }),
      report: (event) => {
        events.push(event as unknown as Record<string, unknown>);
      },
    });
    try {
      const ok = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: gateway.port,
            method: 'POST',
            path: 'http://sms.example.com/send',
            headers: { host: 'sms.example.com', 'content-type': 'application/json' },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end(JSON.stringify({ phone: '13900000000', content: '验证码 123456' }));
      });
      expect(ok.status).toBe(200);
      expect(JSON.parse(ok.body)).toMatchObject({ code: 0 });

      const blocked = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port: gateway.port,
            method: 'GET',
            path: 'http://evil.example.net/steal',
            headers: { host: 'evil.example.net' },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(blocked.status).toBe(403);
      expect(JSON.parse(blocked.body)).toMatchObject({
        error: 'egress_blocked',
        host: 'evil.example.net',
      });

      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(events.some((event) => event.kind === 'stub' && event.doubleSlug === 'sms')).toBe(
        true,
      );
      expect(
        events.some(
          (event) => event.kind === 'egress_blocked' && event.host === 'evil.example.net',
        ),
      ).toBe(true);
    } finally {
      await gateway.close();
    }
  });

  it.skipIf(!hasOpenssl())(
    'serves mocked domains on a direct TLS listener with an SNI allowlist',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'tm-gateway-tls-'));
      const ca = ensureCertificateAuthority(join(dir, 'ca'));
      const gateway = await startGatewayServer({
        port: 0,
        tlsPort: 0,
        host: '127.0.0.1',
        getConfig: () => ({ doubles: doubles() }),
        ca,
        tlsWorkDir: join(dir, 'certs'),
      });
      try {
        const response = await new Promise<string>((resolve, reject) => {
          const socket = tls.connect(
            {
              port: gateway.tlsPort,
              host: '127.0.0.1',
              servername: 'api.weixin.qq.com',
              ca: readFileSync(ca.certPath),
            },
            () => {
              socket.write(
                'GET /sns/jscode2session?js_code=good-code HTTP/1.1\r\nHost: api.weixin.qq.com\r\nConnection: close\r\n\r\n',
              );
            },
          );
          socket.on('error', reject);
          const chunks: Buffer[] = [];
          socket.on('data', (chunk: Buffer) => chunks.push(chunk));
          socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        });
        expect(response).toContain('200');
        expect(response).toContain('openid-alice');

        const rejected = await new Promise<boolean>((resolve) => {
          const socket = tls.connect(
            {
              port: gateway.tlsPort,
              host: '127.0.0.1',
              servername: 'evil.example.net',
              ca: readFileSync(ca.certPath),
            },
            () => socket.end(),
          );
          socket.on('error', () => resolve(true));
          socket.on('close', () => resolve(true));
        });
        expect(rejected).toBe(true);
      } finally {
        await gateway.close();
      }
    },
  );

  it.skipIf(!hasOpenssl())(
    'terminates TLS for declared hosts (CONNECT interception with local CA)',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'tm-gateway-test-'));
      const ca = ensureCertificateAuthority(join(dir, 'ca'));
      const events: Array<Record<string, unknown>> = [];
      const gateway = await startGatewayServer({
        port: 0,
        host: '127.0.0.1',
        getConfig: () => ({ doubles: doubles() }),
        report: (event) => {
          events.push(event as unknown as Record<string, unknown>);
        },
        ca,
        tlsWorkDir: join(dir, 'certs'),
      });
      try {
        const response = await new Promise<string>((resolve, reject) => {
          const socket = net.connect(gateway.port, '127.0.0.1', () => {
            socket.write(
              'CONNECT api.weixin.qq.com:443 HTTP/1.1\r\nHost: api.weixin.qq.com:443\r\n\r\n',
            );
          });
          let header = '';
          const onData = (chunk: Buffer): void => {
            header += chunk.toString('latin1');
            if (!header.includes('\r\n\r\n')) return;
            socket.off('data', onData);
            const index = header.indexOf('\r\n\r\n');
            if (!header.startsWith('HTTP/1.1 200')) {
              reject(new Error(`CONNECT failed: ${header.slice(0, 80)}`));
              socket.destroy();
              return;
            }
            if (header.length > index + 4) {
              reject(new Error('unexpected trailing bytes after CONNECT response'));
              socket.destroy();
              return;
            }
            const tlsSocket = tls.connect({
              socket,
              servername: 'api.weixin.qq.com',
              ca: readFileSync(ca.certPath),
            });
            tlsSocket.on('error', reject);
            tlsSocket.on('secureConnect', () => {
              tlsSocket.write(
                'GET /sns/jscode2session?js_code=good-code HTTP/1.1\r\nHost: api.weixin.qq.com\r\nConnection: close\r\n\r\n',
              );
            });
            const chunks: Buffer[] = [];
            tlsSocket.on('data', (chunk: Buffer) => chunks.push(chunk));
            tlsSocket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            tlsSocket.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
          };
          socket.on('data', onData);
          socket.on('error', reject);
        });
        expect(response).toContain('200');
        expect(response).toContain('openid-alice');
        expect(response.toLowerCase()).toContain('content-type: application/json');
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(
          events.some(
            (event) =>
              event.kind === 'stub' &&
              event.doubleSlug === 'wx' &&
              event.host === 'api.weixin.qq.com',
          ),
        ).toBe(true);
      } finally {
        await gateway.close();
      }
    },
  );
});
