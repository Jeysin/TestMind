import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { startGatewayServer } from '../server';
import { createGatewayState, type GatewayConfig, type InvocationEvent } from '../types';

function loadConfig(): GatewayConfig {
  const configPath = process.env.GATEWAY_CONFIG_FILE;
  let config: GatewayConfig;
  if (configPath) {
    if (!existsSync(configPath)) {
      throw new Error(`gateway config file not found: ${configPath}`);
    }
    config = JSON.parse(readFileSync(configPath, 'utf8')) as GatewayConfig;
  } else if (process.env.GATEWAY_CONFIG) {
    config = JSON.parse(process.env.GATEWAY_CONFIG) as GatewayConfig;
  } else {
    throw new Error('GATEWAY_CONFIG_FILE or GATEWAY_CONFIG is required');
  }
  const caCertPath = process.env.GATEWAY_CA_CERT ?? config.caCertPath;
  const caKeyPath = process.env.GATEWAY_CA_KEY ?? config.caKeyPath;
  return {
    doubles: Array.isArray(config.doubles) ? config.doubles : [],
    ...(caCertPath ? { caCertPath } : {}),
    ...(caKeyPath ? { caKeyPath } : {}),
    tlsCerts: Array.isArray(config.tlsCerts) ? config.tlsCerts : [],
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.GATEWAY_PORT ?? 18085);
  const tlsPort = process.env.GATEWAY_TLS_PORT ? Number(process.env.GATEWAY_TLS_PORT) : undefined;
  const spoolFile = process.env.GATEWAY_SPOOL_FILE ?? '';
  const serverUrl = process.env.GATEWAY_SERVER_URL ?? '';
  const token = process.env.GATEWAY_TOKEN ?? '';
  const config = loadConfig();
  const ca =
    config.caCertPath && config.caKeyPath
      ? { certPath: config.caCertPath, keyPath: config.caKeyPath }
      : null;

  const preloadedCerts: Record<string, { key: string; cert: string }> = {};
  for (const item of config.tlsCerts ?? []) {
    try {
      preloadedCerts[item.host.toLowerCase()] = {
        key: readFileSync(item.keyPath, 'utf8'),
        cert: readFileSync(item.certPath, 'utf8'),
      };
    } catch (error) {
      console.error(`[testmind-gateway] failed to read tls cert for ${item.host}:`, error);
    }
  }

  const report = (event: InvocationEvent): void => {
    if (spoolFile) {
      appendFileSync(spoolFile, `${JSON.stringify(event)}\n`);
      return;
    }
    if (serverUrl) {
      void fetch(`${serverUrl.replace(/\/$/, '')}/api/isolation/gateway/invocations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(event),
      }).catch(() => undefined);
    }
  };

  const running = await startGatewayServer({
    port,
    ...(tlsPort !== undefined && Number.isFinite(tlsPort) ? { tlsPort } : {}),
    host: '0.0.0.0',
    getConfig: () => config,
    report,
    state: createGatewayState(),
    ca,
    preloadedCerts,
    log: (message, meta) => {
      console.error(`[testmind-gateway] ${message}`, meta ?? '');
    },
  });
  console.log(
    `[testmind-gateway] listening on :${running.port}${running.tlsPort ? ` (https :${running.tlsPort})` : ''} with ${config.doubles.length} double(s)${
      ca ? ', tls interception enabled' : ''
    }`,
  );
  const shutdown = (): void => {
    void running.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void main().catch((error) => {
  console.error('[testmind-gateway] failed to start:', error);
  process.exit(1);
});
