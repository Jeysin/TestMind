import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchTextSafely } from './safe-fetch';

describe('fetchTextSafely', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === '/ok') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('openapi: 3.1.0');
        return;
      }
      if (request.url === '/large') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('x'.repeat(4096));
        return;
      }
      if (request.url === '/redirect') {
        response.writeHead(302, { location: '/ok' });
        response.end();
        return;
      }
      if (request.url === '/redirect-metadata') {
        response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
        response.end();
        return;
      }
      if (request.url === '/slow') {
        setTimeout(() => {
          response.writeHead(200, { 'content-type': 'text/plain' });
          response.end('late');
        }, 200);
        return;
      }
      response.writeHead(404);
      response.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('fetches text when private network access is explicitly allowed', async () => {
    const result = await fetchTextSafely(`${baseUrl}/ok`, { allowPrivateNetwork: true });
    expect(result.text).toBe('openapi: 3.1.0');
  });

  it('blocks private network addresses by default', async () => {
    await expect(fetchTextSafely(`${baseUrl}/ok`, { allowPrivateNetwork: false })).rejects.toThrow(
      /SSRF blocked/,
    );
  });

  it('rejects non-http protocols', async () => {
    await expect(
      fetchTextSafely('file:///etc/passwd', { allowPrivateNetwork: true }),
    ).rejects.toThrow(/Unsupported protocol/);
  });

  it('follows validated redirects and blocks redirects to metadata endpoints', async () => {
    const redirected = await fetchTextSafely(`${baseUrl}/redirect`, {
      allowPrivateNetwork: true,
    });
    expect(redirected.text).toBe('openapi: 3.1.0');

    await expect(
      fetchTextSafely(`${baseUrl}/redirect-metadata`, { allowPrivateNetwork: true }),
    ).rejects.toThrow(/SSRF blocked/);
  });

  it('enforces the maximum response size', async () => {
    await expect(
      fetchTextSafely(`${baseUrl}/large`, { allowPrivateNetwork: true, maxBytes: 1024 }),
    ).rejects.toThrow(/Response too large/);
  });

  it('enforces the timeout', async () => {
    await expect(
      fetchTextSafely(`${baseUrl}/slow`, { allowPrivateNetwork: true, timeoutMs: 30 }),
    ).rejects.toThrow(/timed out/);
  });
});
