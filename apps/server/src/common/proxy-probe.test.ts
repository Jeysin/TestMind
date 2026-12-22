import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { probeNetworkProxy } from './proxy-probe';

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
}

describe('probeNetworkProxy', () => {
  it('verifies an HTTP CONNECT proxy with basic credentials and target', async () => {
    let connectRequest = '';
    const proxy = net.createServer((client) => {
      client.on('error', () => {});
      client.on('data', (chunk) => {
        connectRequest += chunk.toString('utf8');
        if (!connectRequest.includes('\r\n\r\n')) return;
        client.end('HTTP/1.1 200 Connection Established\r\n\r\n');
      });
    });
    const port = await listen(proxy);
    try {
      const result = await probeNetworkProxy({
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port,
          username: 'tester',
          password: 'secret',
        },
        target: { host: 'gitlab.example.com', port: 443 },
      });
      expect(result.ok).toBe(true);
      expect(result.targetVerified).toBe(true);
      expect(result.message).toContain('gitlab.example.com:443');
      expect(connectRequest).toContain('CONNECT gitlab.example.com:443 HTTP/1.1');
      expect(connectRequest).toContain('Proxy-Authorization: Basic ');
    } finally {
      proxy.close();
    }
  });

  it('reports HTTP proxy authentication failure', async () => {
    const proxy = net.createServer((client) => {
      client.on('error', () => {});
      client.on('data', () => {
        client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      });
    });
    const port = await listen(proxy);
    try {
      const result = await probeNetworkProxy({
        proxy: { protocol: 'http', host: '127.0.0.1', port },
        target: { host: 'gitlab.example.com', port: 443 },
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain('认证失败');
    } finally {
      proxy.close();
    }
  });

  it('verifies a SOCKS5 proxy handshake and target connect', async () => {
    const socks = net.createServer((client) => {
      client.on('error', () => {});
      let buffer = Buffer.alloc(0);
      let stage: 'greeting' | 'connect' = 'greeting';
      client.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (stage === 'greeting' && buffer.length >= 2) {
          const methods = buffer[1] ?? 0;
          if (buffer.length < 2 + methods) return;
          buffer = buffer.subarray(2 + methods);
          client.write(Buffer.from([5, 0]));
          stage = 'connect';
        }
        if (stage === 'connect' && buffer.length >= 5) {
          const hostLength = buffer[4] ?? 0;
          if (buffer.length < 5 + hostLength + 2) return;
          client.end(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        }
      });
    });
    const port = await listen(socks);
    try {
      const result = await probeNetworkProxy({
        proxy: { protocol: 'socks5', host: '127.0.0.1', port },
        target: { host: 'gitlab.example.com', port: 443 },
      });
      expect(result.ok).toBe(true);
      expect(result.targetVerified).toBe(true);
    } finally {
      socks.close();
    }
  });

  it('fails at the tcp stage when the proxy port is unreachable', async () => {
    const temp = net.createServer();
    const port = await listen(temp);
    await new Promise<void>((resolve) => temp.close(() => resolve()));
    const result = await probeNetworkProxy({
      proxy: { protocol: 'http', host: '127.0.0.1', port },
      timeoutMs: 1500,
    });
    expect(result.ok).toBe(false);
    expect(result.stage).toBe('tcp');
    expect(result.message).toContain('无法连接代理服务器');
  });
});
