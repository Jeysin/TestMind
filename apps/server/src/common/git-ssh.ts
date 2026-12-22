import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type GitProxyProtocol = 'http' | 'socks5';

export interface GitProxyConfig {
  protocol: GitProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

function shellQuote(value: string): string {
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const NETWORK_ERROR_PATTERN =
  /Connection timed out|Connection refused|Network is unreachable|No route to host|Could not resolve hostname|Temporary failure in name resolution|Name or service not known|Connection reset|Operation timed out|ECONNREFUSED|ETIMEDOUT|ProxyCommand|proxy command|closed by remote host|Broken pipe|unexpected disconnect|early EOF|过早的文件结束符|Connection closed by|kex_exchange_identification/i;

const TRANSIENT_NETWORK_ERROR_PATTERN =
  /closed by remote host|Broken pipe|unexpected disconnect|early EOF|过早的文件结束符|Connection reset|Connection closed by/i;

const SSH_AUTH_ERROR_PATTERN =
  /Permission denied|publickey|Host key verification failed|Authentication failed|No more authentication methods/i;

/** Whether a Git/SSH command failure is caused by network, proxy or DNS reachability. */
export function isGitNetworkError(message: string): boolean {
  return NETWORK_ERROR_PATTERN.test(message);
}

/** Whether a failure looks like a transient connection drop that is safe to retry. */
export function isGitTransientError(message: string): boolean {
  return TRANSIENT_NETWORK_ERROR_PATTERN.test(message);
}

/** Remove noisy clone/known_hosts lines from Git stderr before surfacing it to users. */
export function cleanGitErrorDetail(message: string): string {
  return message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 && !/^(正克隆到|Cloning into|Warning: Permanently added)/i.test(line),
    )
    .join('\n')
    .slice(0, 800);
}

/** Whether a Git/SSH command failure is caused by SSH key or host authentication. */
export function isGitAuthError(message: string): boolean {
  return SSH_AUTH_ERROR_PATTERN.test(message);
}

/** Extract stderr (or fallback message) from a failed child process error. */
export function extractProcessError(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as { stderr?: string | Buffer; message?: string };
    const stderr =
      typeof candidate.stderr === 'string'
        ? candidate.stderr
        : Buffer.isBuffer(candidate.stderr)
          ? candidate.stderr.toString('utf8')
          : '';
    const text = stderr.trim() || (candidate.message ?? '').trim();
    if (text) return text.slice(0, 800);
  }
  return String(error).slice(0, 800);
}

/** Build a standard proxy URL (with credentials when present) for Git / libcurl. */
export function buildGitProxyUrl(proxy: GitProxyConfig): string {
  const scheme = proxy.protocol === 'socks5' ? 'socks5h' : 'http';
  const username = proxy.username ?? '';
  const password = proxy.password ?? '';
  const auth = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
  const host =
    proxy.host.includes(':') && !proxy.host.startsWith('[') ? `[${proxy.host}]` : proxy.host;
  return `${scheme}://${auth}${host}:${proxy.port}`;
}

function proxyEnv(proxy: GitProxyConfig): NodeJS.ProcessEnv {
  const url = buildGitProxyUrl(proxy);
  return {
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
  };
}

/**
 * Tiny stdio proxy tunnel used as SSH ProxyCommand so SSH remotes can also go
 * through HTTP CONNECT or SOCKS5 proxies without external binaries (nc/ncat).
 */
const PROXY_COMMAND_SCRIPT = [
  "'use strict';",
  "const net = require('node:net');",
  "const { URL } = require('node:url');",
  '',
  'const proxyUrl = process.env.TESTMIND_GIT_PROXY_URL;',
  'const host = process.argv[2];',
  'const port = Number(process.argv[3]);',
  'if (!proxyUrl || !host || !port) {',
  "  process.stderr.write('proxy command: missing proxy or target host/port\\n');",
  '  process.exit(1);',
  '}',
  'let url;',
  'try { url = new URL(proxyUrl); } catch {',
  "  process.stderr.write('proxy command: invalid proxy url\\n');",
  '  process.exit(1);',
  '}',
  '',
  "const isSocks = url.protocol.indexOf('socks') === 0;",
  "const proxyHost = url.hostname.replace(/^\\[|\\]$/g, '');",
  "const defaultPort = isSocks ? 1080 : url.protocol === 'https:' ? 443 : 8080;",
  'const proxyPort = Number(url.port) || defaultPort;',
  "const username = decodeURIComponent(url.username || '');",
  "const password = decodeURIComponent(url.password || '');",
  'const socket = net.connect({ host: proxyHost, port: proxyPort });',
  'let buffer = Buffer.alloc(0);',
  'let connected = false;',
  "let socksStage = 'greeting';",
  'process.stdin.pause();',
  '',
  'function fail(message) {',
  "  process.stderr.write('proxy command: ' + message + '\\n');",
  '  socket.destroy();',
  '  process.exit(1);',
  '}',
  'function openTunnel() {',
  '  if (connected) return;',
  '  connected = true;',
  '  if (buffer.length > 0) process.stdout.write(buffer);',
  '  buffer = Buffer.alloc(0);',
  "  socket.removeListener('data', onData);",
  '  socket.pipe(process.stdout);',
  '  process.stdin.pipe(socket);',
  '  process.stdin.resume();',
  '}',
  'function sendSocksConnect() {',
  "  const hostBuf = Buffer.from(host, 'utf8');",
  '  const portBuf = Buffer.alloc(2);',
  '  portBuf.writeUInt16BE(port, 0);',
  '  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBuf.length]), hostBuf, portBuf]));',
  "  socksStage = 'connect';",
  '}',
  'function sendSocksAuth() {',
  "  const userBuf = Buffer.from(username, 'utf8');",
  "  const passBuf = Buffer.from(password, 'utf8');",
  '  socket.write(Buffer.concat([Buffer.from([1, userBuf.length]), userBuf, Buffer.from([passBuf.length]), passBuf]));',
  "  socksStage = 'auth';",
  '}',
  'function onSocksData() {',
  "  if (socksStage === 'greeting') {",
  '    if (buffer.length < 2) return;',
  "    if (buffer[0] !== 5) return fail('invalid SOCKS version');",
  '    const method = buffer[1];',
  '    buffer = buffer.subarray(2);',
  '    if (method === 0) { sendSocksConnect(); return; }',
  '    if (method === 2 && username) { sendSocksAuth(); return; }',
  "    return fail('SOCKS5 authentication method rejected');",
  '  }',
  "  if (socksStage === 'auth') {",
  '    if (buffer.length < 2) return;',
  "    if (buffer[0] !== 1 || buffer[1] !== 0) return fail('SOCKS5 authentication failed');",
  '    buffer = buffer.subarray(2);',
  '    sendSocksConnect();',
  '    return;',
  '  }',
  "  if (socksStage === 'connect') {",
  '    if (buffer.length < 5) return;',
  "    if (buffer[0] !== 5) return fail('invalid SOCKS response');",
  "    if (buffer[1] !== 0) return fail('SOCKS5 connect failed with code ' + buffer[1]);",
  '    const atyp = buffer[3];',
  '    let length;',
  '    if (atyp === 1) length = 10;',
  '    else if (atyp === 3) length = 4 + 1 + buffer[4] + 2;',
  '    else if (atyp === 4) length = 22;',
  "    else return fail('unsupported SOCKS5 address type');",
  '    if (buffer.length < length) return;',
  '    buffer = buffer.subarray(length);',
  '    openTunnel();',
  '  }',
  '}',
  'function onData(chunk) {',
  '  buffer = Buffer.concat([buffer, chunk]);',
  '  if (isSocks) { onSocksData(); return; }',
  "  const headerEnd = buffer.indexOf('\\r\\n\\r\\n');",
  '  if (headerEnd === -1) {',
  "    if (buffer.length > 32768) fail('proxy response headers too large');",
  '    return;',
  '  }',
  "  const header = buffer.subarray(0, headerEnd).toString('utf8');",
  "  const statusLine = header.split('\\r\\n')[0] || '';",
  '  if (!/^HTTP\\/\\d(?:\\.\\d)?\\s+200/i.test(statusLine)) {',
  "    fail('HTTP CONNECT failed: ' + statusLine);",
  '    return;',
  '  }',
  '  buffer = buffer.subarray(headerEnd + 4);',
  '  openTunnel();',
  '}',
  "socket.on('connect', () => {",
  '  if (isSocks) {',
  '    const methods = username ? [0, 2] : [0];',
  '    socket.write(Buffer.from([5, methods.length, ...methods]));',
  '  } else {',
  "    const target = host.includes(':') ? '[' + host + ']:' + port : host + ':' + port;",
  "    let auth = '';",
  '    if (username) {',
  "      auth = 'Proxy-Authorization: Basic ' + Buffer.from(username + ':' + password).toString('base64') + '\\r\\n';",
  '    }',
  "    socket.write('CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target + '\\r\\n' + auth + '\\r\\n');",
  '  }',
  '});',
  "socket.on('data', onData);",
  "socket.on('error', (err) => fail(err.message));",
  "socket.on('close', () => {",
  '  if (!connected) process.exitCode = 1;',
  '});',
  "process.stdin.on('end', () => socket.end());",
  "process.stdin.on('error', () => {});",
].join('\n');

export interface GitNetworkOptions {
  privateKey?: string;
  proxy?: GitProxyConfig | null;
}

/**
 * Creates a temporary network sandbox for Git operations:
 * - writes the SSH key into a 0600 temp file and injects GIT_SSH_COMMAND
 * - applies HTTP/SOCKS5 proxy env vars for HTTPS remotes
 * - tunnels SSH remotes through the configured proxy via ProxyCommand
 */
export function withGitNetwork(options: GitNetworkOptions): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (options.proxy) {
    Object.assign(env, proxyEnv(options.proxy), {
      TESTMIND_GIT_PROXY_URL: buildGitProxyUrl(options.proxy),
    });
  }
  if (!options.privateKey) {
    delete env.TESTMIND_GIT_PROXY_URL;
    return { env, cleanup: () => {} };
  }

  const dir = mkdtempSync(join(tmpdir(), 'testmind-git-ssh-'));
  const keyPath = join(dir, 'id_ed25519');
  const knownHostsPath = join(dir, 'known_hosts');
  writeFileSync(
    keyPath,
    options.privateKey.endsWith('\n') ? options.privateKey : `${options.privateKey}\n`,
    {
      mode: 0o600,
    },
  );
  writeFileSync(knownHostsPath, '', { mode: 0o600 });
  const commandParts = [
    'ssh',
    '-i',
    shellQuote(keyPath),
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    `UserKnownHostsFile=${shellQuote(knownHostsPath)}`,
  ];
  if (options.proxy) {
    const scriptPath = join(dir, 'proxy-command.cjs');
    writeFileSync(scriptPath, PROXY_COMMAND_SCRIPT, { mode: 0o600 });
    const proxyCommand = `ProxyCommand=${posixQuote(process.execPath)} ${posixQuote(scriptPath)} %h %p`;
    commandParts.push('-o', shellQuote(proxyCommand));
  }
  env.GIT_SSH_COMMAND = commandParts.join(' ');
  return {
    env,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Backwards-compatible helper for SSH-only Git operations. */
export function withGitSshKey(privateKey: string): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  return withGitNetwork({ privateKey });
}
