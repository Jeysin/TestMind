import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  'metadata.azure.com',
]);

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('fe80')) return true;
  if (lower.startsWith('::ffff:')) {
    return isPrivateIpv4(lower.slice('::ffff:'.length));
  }
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPrivateIpv4(address);
  if (version === 6) return isPrivateIpv6(address);
  return false;
}

export interface SsrfOptions {
  allowPrivateNetwork?: boolean;
}

/**
 * SSRF guard: only http(s), blocks cloud metadata endpoints and (by default) private/loopback IPs.
 * Set SSRF_ALLOW_PRIVATE_NETWORK=true (or allowPrivateNetwork) for local integration testing.
 */
export async function assertUrlAllowed(rawUrl: string, options: SsrfOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Unsupported protocol: ${url.protocol}`);
  }
  const hostname = url.hostname.toLowerCase();
  if (METADATA_HOSTS.has(hostname) || hostname === '169.254.169.254') {
    throw new Error(`SSRF blocked: metadata endpoint ${hostname}`);
  }

  const allowPrivate =
    options.allowPrivateNetwork ?? process.env.SSRF_ALLOW_PRIVATE_NETWORK === 'true';
  if (allowPrivate) {
    return url;
  }

  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new Error(`SSRF blocked: private address ${host}`);
    }
    return url;
  }

  let addresses: Array<{ address: string }> = [];
  try {
    addresses = await lookup(host, { all: true });
  } catch (error) {
    throw new Error(`DNS lookup failed for ${host}: ${(error as Error).message}`);
  }
  if (addresses.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${host}`);
  }
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      throw new Error(`SSRF blocked: ${host} resolves to private address ${entry.address}`);
    }
  }
  return url;
}
