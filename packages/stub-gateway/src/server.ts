import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Duplex } from 'node:stream';
import tls from 'node:tls';
import {
  type CertificateAuthority,
  CertificateIssuer,
  type PreloadedCertificate,
} from './cert';
import { dispatchRequest, parseRequestTarget } from './dispatch';
import {
  createGatewayState,
  type GatewayConfig,
  type GatewayResponse,
  type GatewayState,
  type InvocationEvent,
} from './types';

export interface GatewayServerOptions {
  port: number;
  /** Optional direct HTTPS listener (e.g. 443) used when /etc/hosts points mocked domains at the gateway. */
  tlsPort?: number;
  host?: string;
  getConfig: () => GatewayConfig | Promise<GatewayConfig>;
  report?: (event: InvocationEvent) => void | Promise<void>;
  state?: GatewayState;
  ca?: CertificateAuthority | null;
  /** Leaf certificates issued on the host, keyed by lower-cased mocked host. */
  preloadedCerts?: Record<string, PreloadedCertificate>;
  tlsWorkDir?: string;
  opensslBin?: string;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface RunningGateway {
  port: number;
  tlsPort?: number;
  server: http.Server;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendResponse(
  res: http.ServerResponse,
  response: GatewayResponse,
  headOnly: boolean,
): void {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    ...response.headers,
  };
  let payload: Buffer;
  if (typeof response.body === 'string') {
    payload = Buffer.from(response.body, 'utf8');
  } else if (Buffer.isBuffer(response.body)) {
    payload = response.body;
    if (!headers['content-type']) headers['content-type'] = 'application/octet-stream';
  } else if (response.body === undefined || response.body === null) {
    payload = Buffer.alloc(0);
  } else {
    payload = Buffer.from(JSON.stringify(response.body), 'utf8');
  }
  headers['content-length'] = String(payload.length);
  res.writeHead(response.status, headers);
  if (headOnly) res.end();
  else res.end(payload);
}

function readRequestBody(req: http.IncomingMessage): Promise<{ raw?: string; body?: unknown }> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return Promise.resolve({});
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (contentType.includes('application/json')) {
        try {
          resolve({ raw, body: JSON.parse(raw) });
          return;
        } catch {
          resolve({ raw });
          return;
        }
      }
      if (contentType.includes('application/x-www-form-urlencoded')) {
        const parsed: Record<string, string> = {};
        new URLSearchParams(raw).forEach((value, key) => {
          parsed[key] = value;
        });
        resolve({ raw, body: parsed });
        return;
      }
      resolve({ raw });
    });
    req.on('error', () => resolve({}));
  });
}

function stripPort(authority: string): string {
  const value = authority.trim().toLowerCase();
  return value.replace(/:\d+$/, '');
}

/**
 * Starts a gateway HTTP server that can act as:
 *  - direct stub endpoint (`/api/stub/<projectId>/<slug>/...`),
 *  - HTTP forward proxy (absolute-URI requests, default-deny + egress events),
 *  - HTTPS interception point (CONNECT + on-the-fly certificates signed by the local CA).
 */
export function startGatewayServer(options: GatewayServerOptions): Promise<RunningGateway> {
  const state = options.state ?? createGatewayState();
  const report = (event: InvocationEvent): void => {
    if (!options.report) return;
    try {
      void Promise.resolve(options.report(event)).catch((error) => {
        options.log?.('gateway report failed', { error: String(error) });
      });
    } catch (error) {
      options.log?.('gateway report threw', { error: String(error) });
    }
  };
  const issuer = options.ca
    ? new CertificateIssuer(
        options.ca,
        options.tlsWorkDir ?? join(tmpdir(), 'testmind-gateway-certs'),
        options.opensslBin ?? 'openssl',
        options.preloadedCerts ?? {},
      )
    : null;

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const startedAt = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    try {
      const bodyInfo = await readRequestBody(req);
      const config = await options.getConfig();
      const headers = req.headers as Record<string, string | string[] | undefined>;
      const hostHeader = headers.host ?? '';
      const result = await dispatchRequest({
        doubles: config.doubles ?? [],
        state,
        method,
        url: rawUrl,
        host: typeof hostHeader === 'string' ? hostHeader : '',
        headers,
        ...(bodyInfo.raw !== undefined ? { rawBody: bodyInfo.raw } : {}),
        ...(bodyInfo.body !== undefined ? { body: bodyInfo.body } : {}),
      });
      if (!result.matched || !result.outcome) {
        const target = parseRequestTarget({ url: rawUrl, host: String(hostHeader), headers });
        const isProxyRequest = /^https?:\/\//i.test(rawUrl);
        if (isProxyRequest) {
          report({
            kind: 'egress_blocked',
            host: target.host,
            method,
            path: target.path,
            query: target.query,
            requestHeaders: {
              ...(typeof headers.authorization === 'string' ? { authorization: '[redacted]' } : {}),
            },
            durationMs: Date.now() - startedAt,
            timestamp: new Date().toISOString(),
          });
          sendResponse(
            res,
            {
              status: 403,
              headers: { 'content-type': 'application/json; charset=utf-8' },
              body: {
                error: 'egress_blocked',
                message: `未声明的外部依赖被出站守卫阻断：${target.host}`,
                host: target.host,
              },
            },
            method === 'HEAD',
          );
          return;
        }
        sendResponse(
          res,
          {
            status: 404,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: { error: 'not_found', message: '未找到匹配的依赖替身' },
          },
          method === 'HEAD',
        );
        return;
      }
      const { response, event } = result.outcome;
      report(event);
      sendResponse(res, response, method === 'HEAD');
    } catch (error) {
      options.log?.('gateway request failed', { error: String(error), url: rawUrl });
      if (!res.headersSent) {
        sendResponse(
          res,
          {
            status: 500,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: { error: 'gateway_error', message: '依赖替身网关处理请求时发生错误' },
          },
          false,
        );
      } else {
        res.end();
      }
    }
  };

  const tlsHttpServer = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  tlsHttpServer.on('clientError', (_error, socket) => {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  });

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  server.on('clientError', (_error, socket) => {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  });

  server.on('connect', (req: http.IncomingMessage, clientSocket: Duplex, head: Buffer) => {
    const startedAt = Date.now();
    const authority = String(req.url ?? '');
    const host = stripPort(authority);
    void (async () => {
      try {
        if (!host) {
          clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          return;
        }
        const config = await options.getConfig();
        const matched = (config.doubles ?? []).find((item) =>
          item.hosts.some((itemHost) => itemHost.toLowerCase() === host),
        );
        let context: tls.SecureContext | null = null;
        if (matched && issuer) {
          try {
            context = issuer.getContext(host);
          } catch (error) {
            options.log?.('gateway cert issue failed', { host, error: String(error) });
            clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
            return;
          }
        }
        if (!matched || !context) {
          report({
            kind: 'egress_blocked',
            host,
            method: 'CONNECT',
            path: authority,
            query: {},
            durationMs: Date.now() - startedAt,
            timestamp: new Date().toISOString(),
          });
          clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          return;
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) clientSocket.unshift(head);
        const tlsSocket = new tls.TLSSocket(clientSocket, {
          isServer: true,
          secureContext: context,
        });
        const destroy = (): void => {
          try {
            tlsSocket.destroy();
          } catch {
            // ignore
          }
          try {
            clientSocket.destroy();
          } catch {
            // ignore
          }
        };
        tlsSocket.on('error', destroy);
        clientSocket.on('error', destroy);
        tlsSocket.on('close', () => clientSocket.destroy());
        clientSocket.on('close', () => {
          try {
            tlsSocket.destroy();
          } catch {
            // ignore
          }
        });
        tlsHttpServer.emit('connection', tlsSocket);
      } catch (error) {
        options.log?.('gateway connect failed', { host, error: String(error) });
        try {
          clientSocket.end('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
        } catch {
          // ignore
        }
      }
    })();
  });

  let directTlsServer: https.Server | null = null;
  if (options.tlsPort !== undefined && options.tlsPort >= 0 && options.ca && issuer) {
    const fallback = issuer.getKeyCert('localhost');
    directTlsServer = https.createServer(
      {
        key: fallback.key,
        cert: fallback.cert,
        SNICallback: (servername, callback) => {
          void Promise.resolve(options.getConfig())
            .then((config) => {
              const host = String(servername ?? '').toLowerCase();
              const allowed = (config.doubles ?? []).some((item) =>
                item.hosts.some((itemHost) => itemHost.toLowerCase() === host),
              );
              if (!allowed) {
                callback(new Error(`host ${host} is not mocked by this gateway`));
                return;
              }
              try {
                callback(null, issuer.getContext(host));
              } catch (error) {
                callback(error as Error);
              }
            })
            .catch((error) => callback(error as Error));
        },
      },
      (req, res) => {
        void handleRequest(req, res);
      },
    );
    directTlsServer.on('tlsClientError', (error) => {
      options.log?.('direct tls client error', { error: String(error) });
    });
    directTlsServer.on('clientError', (_error, socket) => {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    });
  }

  return new Promise((resolve, reject) => {
    const startTls = (): Promise<number | undefined> => {
      if (!directTlsServer) return Promise.resolve(undefined);
      return new Promise((done, fail) => {
        directTlsServer?.once('error', fail);
        directTlsServer?.listen(options.tlsPort as number, options.host ?? '0.0.0.0', () => {
          directTlsServer?.removeListener('error', fail);
          const address = directTlsServer?.address();
          done(typeof address === 'object' && address ? address.port : options.tlsPort);
        });
      });
    };
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => {
      server.removeListener('error', reject);
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : options.port;
      void startTls()
        .then((tlsPort) => {
          resolve({
            port,
            ...(tlsPort !== undefined ? { tlsPort } : {}),
            server,
            close: () =>
              new Promise<void>((done) => {
                tlsHttpServer.close();
                if (directTlsServer) {
                  directTlsServer.close();
                  directTlsServer.closeAllConnections?.();
                }
                server.close(() => done());
                server.closeAllConnections?.();
              }),
          });
        })
        .catch(reject);
    });
  });
}
