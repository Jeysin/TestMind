import net from 'node:net';
import type { GitProxyConfig } from './git-ssh';

export interface ProxyProbeTarget {
  host: string;
  port: number;
}

export interface ProxyProbeResult {
  ok: boolean;
  stage: 'tcp' | 'auth' | 'proxy' | 'target' | 'done';
  message: string;
  latencyMs: number;
  tcpLatencyMs: number;
  targetVerified: boolean;
}

function connectTcp(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`连接超时（${timeoutMs}ms）`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

function createReader(socket: net.Socket) {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let socketError: Error | null = null;
  const waiters: Array<() => void> = [];
  const wake = () => {
    for (const resolve of waiters.splice(0)) resolve();
  };
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    wake();
  });
  socket.on('error', (error) => {
    socketError = error;
    wake();
  });
  socket.on('close', () => {
    ended = true;
    wake();
  });
  const waitForData = async () => {
    if (socketError) throw socketError;
    if (ended) throw new Error('代理连接已关闭');
    await new Promise<void>((resolve) => waiters.push(resolve));
  };
  return {
    async read(bytes: number): Promise<Buffer> {
      while (buffer.length < bytes) await waitForData();
      const chunk = buffer.subarray(0, bytes);
      buffer = buffer.subarray(bytes);
      return chunk;
    },
    async readUntil(marker: string, maxBytes: number): Promise<Buffer> {
      const markerBuffer = Buffer.from(marker, 'utf8');
      let index = buffer.indexOf(markerBuffer);
      while (index === -1) {
        if (buffer.length > maxBytes) throw new Error('代理响应数据过长');
        await waitForData();
        index = buffer.indexOf(markerBuffer);
      }
      const chunk = buffer.subarray(0, index + markerBuffer.length);
      buffer = buffer.subarray(index + markerBuffer.length);
      return chunk;
    },
  };
}

function socksReplyMessage(code: number): string {
  const messages: Record<number, string> = {
    1: '通用失败',
    2: '规则不允许连接',
    3: '网络不可达',
    4: '主机不可达',
    5: '连接被拒绝',
    6: 'TTL 已过期',
    7: '不支持的命令',
    8: '不支持的地址类型',
  };
  return messages[code] ?? `错误码 ${code}`;
}

/**
 * Probe a configured proxy from the server side:
 * TCP reachability -> proxy handshake/auth -> optional CONNECT to target host:port.
 */
export async function probeNetworkProxy(input: {
  proxy: GitProxyConfig;
  target?: ProxyProbeTarget;
  timeoutMs?: number;
}): Promise<ProxyProbeResult> {
  const { proxy, target } = input;
  const timeoutMs = input.timeoutMs ?? 8000;
  const startedAt = Date.now();
  const host = proxy.host.replace(/^\[|\]$/g, '');
  let stage: ProxyProbeResult['stage'] = 'tcp';
  const result = (
    ok: boolean,
    message: string,
    tcpLatencyMs: number,
    targetVerified = false,
  ): ProxyProbeResult => ({
    ok,
    stage: ok ? 'done' : stage,
    message,
    latencyMs: Date.now() - startedAt,
    tcpLatencyMs,
    targetVerified,
  });

  let socket: net.Socket;
  try {
    socket = await connectTcp(host, proxy.port, timeoutMs);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return result(false, `无法连接代理服务器 ${host}:${proxy.port}（${detail}）`, 0);
  }
  const tcpLatencyMs = Date.now() - startedAt;
  socket.setTimeout(timeoutMs, () => socket.destroy(new Error(`代理响应超时（${timeoutMs}ms）`)));
  const reader = createReader(socket);

  try {
    if (proxy.protocol === 'socks5') {
      stage = 'auth';
      const hasAuth = Boolean(proxy.username);
      socket.write(Buffer.from(hasAuth ? [5, 2, 0, 2] : [5, 1, 0]));
      const greeting = await reader.read(2);
      if (greeting[0] !== 5) return result(false, '代理返回了无效的 SOCKS5 握手响应', tcpLatencyMs);
      const method = greeting[1];
      if (method === 2 && hasAuth) {
        const user = Buffer.from(proxy.username ?? '', 'utf8');
        const pass = Buffer.from(proxy.password ?? '', 'utf8');
        socket.write(
          Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]),
        );
        const auth = await reader.read(2);
        if (auth[0] !== 1 || auth[1] !== 0) {
          return result(false, 'SOCKS5 代理认证失败，请检查用户名与密码', tcpLatencyMs);
        }
      } else if (method !== 0) {
        return result(
          false,
          hasAuth
            ? 'SOCKS5 代理拒绝了认证方式'
            : 'SOCKS5 代理需要用户名密码认证，请填写代理用户名与密码',
          tcpLatencyMs,
        );
      }
      if (!target) {
        return result(
          true,
          `SOCKS5 代理连接成功${hasAuth ? '，认证通过' : ''}（TCP ${tcpLatencyMs} ms）`,
          tcpLatencyMs,
        );
      }
      stage = 'target';
      const hostBuf = Buffer.from(target.host, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(target.port, 0);
      socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBuf.length]), hostBuf, portBuf]));
      const replyHead = await reader.read(4);
      if (replyHead[0] !== 5) return result(false, '代理返回了无效的 SOCKS5 响应', tcpLatencyMs);
      if (replyHead[1] !== 0) {
        return result(
          false,
          `SOCKS5 代理无法连接目标 ${target.host}:${target.port}（${socksReplyMessage(replyHead[1] ?? 0)}）`,
          tcpLatencyMs,
        );
      }
      const atyp = replyHead[3];
      if (atyp === 1) {
        await reader.read(6);
      } else if (atyp === 3) {
        const lengthByte = await reader.read(1);
        await reader.read((lengthByte[0] ?? 0) + 2);
      } else if (atyp === 4) {
        await reader.read(18);
      }
      return result(
        true,
        `代理连接成功${hasAuth ? '，认证通过' : ''}；目标 ${target.host}:${target.port} 经代理连通（${Date.now() - startedAt} ms）`,
        tcpLatencyMs,
        true,
      );
    }

    // HTTP proxy
    if (!target) {
      return result(
        true,
        `代理端口 ${host}:${proxy.port} TCP 连接成功（HTTP 代理建议填写测试目标以验证 CONNECT 隧道）`,
        tcpLatencyMs,
      );
    }
    stage = 'target';
    const targetLabel = `${target.host}:${target.port}`;
    const authHeader = proxy.username
      ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64')}\r\n`
      : '';
    socket.write(`CONNECT ${targetLabel} HTTP/1.1\r\nHost: ${targetLabel}\r\n${authHeader}\r\n`);
    const header = (await reader.readUntil('\r\n\r\n', 16384)).toString('utf8');
    const statusLine = header.split('\r\n')[0] ?? '';
    const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/i.exec(statusLine);
    const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
    if (statusCode !== 200) {
      return result(
        false,
        statusCode === 407
          ? 'HTTP 代理认证失败，请检查用户名与密码'
          : `HTTP 代理无法连接目标 ${targetLabel}（${statusLine || '无响应状态'}）`,
        tcpLatencyMs,
      );
    }
    return result(
      true,
      `代理连接成功${proxy.username ? '，认证通过' : ''}；目标 ${targetLabel} 经代理连通（${Date.now() - startedAt} ms）`,
      tcpLatencyMs,
      true,
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return result(false, `代理探测失败：${detail}`, tcpLatencyMs);
  } finally {
    socket.destroy();
  }
}
