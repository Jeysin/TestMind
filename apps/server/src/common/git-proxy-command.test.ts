import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { withGitNetwork } from './git-ssh';

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

describe('git proxy command', () => {
  it('tunnels stdin/stdout through an HTTP CONNECT proxy', async () => {
    const echo = net.createServer((socket) => {
      socket.on('error', () => {});
      socket.on('data', (chunk) => socket.write(chunk));
    });
    const proxy = net.createServer((client) => {
      client.on('error', () => {});
      let head = '';
      const onData = (chunk: Buffer) => {
        head += chunk.toString('utf8');
        const headerEnd = head.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        client.removeListener('data', onData);
        const firstLine = head.split('\r\n')[0] ?? '';
        const match = /^CONNECT ([^:]+):(\d+)/.exec(firstLine);
        if (!match) {
          client.destroy();
          return;
        }
        const upstream = net.connect(Number(match[2]), match[1], () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          const rest = head.slice(headerEnd + 4);
          if (rest) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        upstream.on('error', () => client.destroy());
      };
      client.on('data', onData);
    });

    const echoPort = await listen(echo);
    const proxyPort = await listen(proxy);
    const handle = withGitNetwork({
      privateKey: 'dummy-key',
      proxy: { protocol: 'http', host: '127.0.0.1', port: proxyPort },
    });
    try {
      const sshCommand = handle.env.GIT_SSH_COMMAND ?? '';
      const scriptPath = /'([^']*proxy-command\.cjs)'/.exec(sshCommand)?.[1];
      expect(scriptPath).toBeTruthy();
      if (!scriptPath || !existsSync(scriptPath)) throw new Error('proxy command script missing');

      const child = spawn(process.execPath, [scriptPath, '127.0.0.1', String(echoPort)], {
        env: handle.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const output = await new Promise<string>((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
          if (stdout.includes('ping-pong')) resolve(stdout);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('exit', (code) => {
          if (!stdout.includes('ping-pong')) {
            reject(new Error(`proxy command exited ${code}: ${stderr}`));
          }
        });
        child.stdin.write('ping-pong');
      });
      expect(output).toContain('ping-pong');
      child.kill();
    } finally {
      handle.cleanup();
      echo.close();
      proxy.close();
    }
  });
});
